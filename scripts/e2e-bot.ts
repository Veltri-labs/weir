import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import type { Transaction } from '@mysten/sui/transactions';
import { NEW_BOT_KEY, fromKeychain } from './keychain.js';
import { apiServer, listen, loadRoutes, readBody } from './local-api.js';

// The whole bot, end to end, on Sui testnet: the real API routes, the real bot key, the real
// contract and DeepBook, and the dev branch of the database. Two things are stand-ins: a local
// fake Telegram (it records what the bot sends) and a test key instead of the Slush app.
//   pnpm e2e:bot
//   pnpm e2e:bot --keep   leaves the test wallet with a limit and an open trade, to look at
//                         with pnpm preview:local <chat id>

fromKeychain('BOT_SECRET_KEY', NEW_BOT_KEY);
fromKeychain('TEST_USER_KEY', 'sui-tg-bot-testuser-testnet');
fromKeychain('DATABASE_URL', 'sui-tg-bot-database-url-dev');
const WEBHOOK_SECRET = randomBytes(16).toString('hex');
Object.assign(process.env, {
	TELEGRAM_BOT_TOKEN: '1:test',
	TG_WEBHOOK_SECRET: WEBHOOK_SECRET,
	LINK_SECRET: randomBytes(32).toString('hex'),
	PUBLIC_URL: 'https://bot.example',
});

const user = Ed25519Keypair.fromSecretKey(process.env.TEST_USER_KEY!);
const me = user.getPublicKey().toSuiAddress();
const CHAT = 900_000_000 + Math.floor(Math.random() * 1_000_000); // a fresh chat per run

let passed = 0;
const ok = (cond: unknown, what: string) => {
	if (!cond) throw new Error(`FAILED: ${what}`);
	passed++;
	console.log(`  ✓ ${what}`);
};

/** Reads the trade from the chain by the digest in its Suiscan link: it must have cleared the Pyth floor. */
async function clearedFloor(kind: 'buy' | 'sell', message: Sent | undefined) {
	const digest = message?.buttons.map((b) => /\/tx\/(\w+)/.exec(b.url ?? '')?.[1]).find(Boolean);
	const t = digest ? await checkTrade(kind, digest) : null;
	const r = t?.status === 'success' ? t.result : null;
	const got = r?.kind === 'buy' ? r.deepReceived : r?.kind === 'sell' ? r.suiGross : 0n;
	ok(r && r.floor > 0n && got >= r.floor, `on chain it cleared the Pyth floor: ${got} ≥ ${r?.floor ?? '?'} (${kind === 'buy' ? 'DEEP' : 'SUI'} base units)`);
}

// === Fake Telegram ===

type Button = { text: string; url?: string; callback_data?: string; style?: string; copy_text?: { text: string } };
type Sent = { method: string; chat_id?: number; message_id?: number; text?: string; caption?: string; buttons: Button[]; at: number };
const sent: Sent[] = [];
let nextMessageId = 100;
/** Each message's buttons as they are now, after any edits. */
const shown = new Map<number, Button[]>();

const telegram = createServer(async (req, res) => {
	const method = req.url!.split('/').pop()!;
	const raw = await readBody(req);
	let p: Record<string, any> = {};
	if ((req.headers['content-type'] ?? '').includes('json')) p = JSON.parse(raw.toString() || '{}');
	else {
		// multipart (sendPhoto): pull out the text fields
		for (const m of raw.toString('latin1').matchAll(/name="(chat_id|caption|reply_markup)"\r\n\r\n([\s\S]*?)\r\n--/g)) p[m[1]] = m[2];
		if (p.reply_markup) p.reply_markup = JSON.parse(Buffer.from(p.reply_markup, 'latin1').toString('utf8'));
		if (p.caption) p.caption = Buffer.from(p.caption, 'latin1').toString('utf8');
	}
	const message_id = method.startsWith('edit') ? p.message_id : nextMessageId++;
	const buttons: Button[] = (p.reply_markup?.inline_keyboard ?? []).flat();
	sent.push({ method, chat_id: Number(p.chat_id), message_id, text: p.text, caption: p.caption, buttons, at: Date.now() });
	if (/^(send|edit)/.test(method)) shown.set(message_id, buttons);
	const result = method === 'getMe' ? { id: 1, is_bot: true, username: 'sui_test_trader_bot' } : method === 'answerCallbackQuery' ? true : { message_id };
	res.setHeader('content-type', 'application/json');
	res.end(JSON.stringify({ ok: true, result }));
});

// === The API routes, served the way Vercel would ===

const site = apiServer(await loadRoutes(['telegram', 'link', 'me', 'limit', 'dashboard']));

const tgPort = await listen(telegram);
const sitePort = await listen(site);
process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${tgPort}`;
const SITE = `http://127.0.0.1:${sitePort}`;

// === Helpers ===

const { client, checkTrade, holding, limitsOf } = await import('../server/chain.js');
const { limitTransaction, cancelTransaction, withdrawAll, DAY_MS, GAS_RESERVE_MIST, SUI, DEEP } = await import('../shared/chain.js');
const { linkMessage } = await import('../shared/link.js');

async function api(path: string, init?: { body?: unknown; headers?: Record<string, string> }) {
	const r = await fetch(`${SITE}${path}`, {
		method: init?.body === undefined ? 'GET' : 'POST',
		headers: { 'content-type': 'application/json', ...init?.headers },
		body: init?.body === undefined ? undefined : JSON.stringify(init.body),
	});
	return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, any> };
}

let updateId = 1;
async function say(text: string) {
	const from = sent.length;
	const r = await api('/api/telegram', { body: { update_id: updateId++, message: { message_id: nextMessageId++, text, chat: { id: CHAT, type: 'private' } } }, headers: { 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET } });
	if (r.status !== 200) throw new Error(`webhook ${r.status}`);
	return sent.slice(from);
}

async function tap(message: Sent, data: string) {
	taps++;
	const from = sent.length;
	await api('/api/telegram', {
		body: { update_id: updateId++, callback_query: { id: `cb${updateId}`, data, message: { message_id: message.message_id, chat: { id: CHAT, type: 'private' } } } },
		headers: { 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET },
	});
	return sent.slice(from);
}

/** Messages that can still move money. The rule (docs/UX.md) allows exactly one. */
const live = () => [...shown].filter(([, b]) => b.some((x) => /^(p:[bs]|ok):/.test(x.callback_data ?? ''))).map(([id]) => id);
const onePanel = (when: string) => ok(live().length === 1, `one live panel ${when}`);
/** The button on the one live panel whose label matches. */
const onPanel = (label: RegExp) => {
	const [id] = live();
	const b = shown.get(id!)?.find((x) => label.test(x.text));
	if (!b?.callback_data) throw new Error(`no ${label} on the panel`);
	return { message: { method: 'sendMessage', message_id: id, buttons: [], at: 0 } as Sent, data: b.callback_data };
};
let taps = 0;
const lastSaid = () => [...sent].reverse().find((m) => m.method === 'sendMessage')?.text ?? '';
const textOf = (s: Sent[]) => s.map((m) => m.text ?? m.caption ?? '').join('\n---\n');
const codeIn = (s: Sent[], page: string) => {
	for (const m of s) for (const b of m.buttons) {
		const hit = b.url && new RegExp(`/${page}/([A-Za-z0-9_-]{32})`).exec(decodeURIComponent(b.url));
		if (hit) return hit[1];
	}
	throw new Error(`no /${page}/ button in: ${textOf(s)}`);
};
const button = (s: Sent[], data: RegExp) => {
	for (const m of s) for (const b of m.buttons) if (b.callback_data && data.test(b.callback_data)) return { message: m, data: b.callback_data };
	throw new Error(`no button ${data} in: ${textOf(s)}`);
};

async function userSigns(tx: Transaction) {
	const r = await client().core.signAndExecuteTransaction({ transaction: tx, signer: user });
	await client().core.waitForTransaction({ result: r, timeout: 20_000 });
	const t = r.Transaction ?? r.FailedTransaction!;
	if (!t.status.success) throw new Error(`user tx failed: ${t.status.error?.message}`);
	return t.digest;
}

try {
	console.log(`chat ${CHAT}, test wallet ${me}\n`);

	// DEEP left in the trading balance would be sold below without this chat having bought it.
	const [leftover, deepLeft] = await Promise.all([limitsOf(me), holding(me, DEEP.type)]);
	if (leftover.length || deepLeft.trading > 0n) {
		await userSigns(cancelTransaction({ sender: me, limits: leftover, withdraw: [{ coinType: DEEP.type, amount: deepLeft.trading }] }));
		console.log(`Cleared ${leftover.length} limits and ${deepLeft.trading} DEEP units left by an earlier run.\n`);
	}

	console.log('Webhook');
	ok((await api('/api/telegram', { body: {}, headers: { 'x-telegram-bot-api-secret-token': 'wrong' } })).status === 401, 'a request without our secret is refused');

	console.log('\n1. /start, then link the wallet');
	let out = await say('/start');
	ok(out.some((m) => m.method === 'sendPhoto'), 'bot sends the link card with a QR code');
	const linkCode = codeIn(out, 'link');
	ok(out.some((m) => m.buttons.some((b) => b.url?.startsWith('https://my.slush.app/browse/'))), '"Open in Slush" opens the page in the Slush app');
	let r = await api(`/api/link?code=${linkCode}`);
	ok(r.status === 200 && r.json.msLeft > 800_000, 'the page is told the link is good, and for how long');
	const { signature } = await user.signPersonalMessage(new TextEncoder().encode(linkMessage(linkCode)));
	r = await api('/api/link', { body: { code: linkCode, address: me, signature } });
	ok(r.status === 200, 'link accepted for a valid wallet signature');
	ok(/^Linked\..*\n0x0422[0-9a-f]{60}\n/.test(lastSaid()), 'bot says "Linked" with the full address');
	r = await api('/api/link', { body: { code: linkCode, address: me, signature } });
	ok(r.status === 410 && (await api(`/api/link?code=${linkCode}`)).status === 410, 'the same link code cannot be used twice, and the page is told so on opening');

	console.log('\n2. /buy before any limit');
	out = await say('/buy 1');
	ok(/no active limit/i.test(textOf(out)), 'bot asks for a limit first');

	console.log('\n3. /limit: set 2 SUI for 7 days in the "wallet"');
	out = await say('/limit');
	const limitCode = codeIn(out, 'limit');
	r = await api(`/api/me?code=${limitCode}`);
	ok(r.status === 200 && r.json.address === me, '/api/me returns the linked wallet');
	const meData = r.json;
	const cap = 2_000_000_000n;
	const trading = BigInt(meData.sui.trading);
	const coins = BigInt(meData.sui.coins);
	const want = cap > trading ? cap - trading : 0n;
	const deposit = want < coins - GAS_RESERVE_MIST ? want : coins > GAS_RESERVE_MIST ? coins - GAS_RESERVE_MIST : 0n;
	const limitDigest = await userSigns(
		limitTransaction({ sender: me, depositMist: deposit, capMist: cap, expiresAtMs: Date.now() + 7 * DAY_MS, replace: meData.limits }),
	);
	r = await api('/api/limit', { body: { code: limitCode, digest: limitDigest, action: 'set' } });
	ok(r.status === 200 && r.json.bot === 'sui_test_trader_bot', 'server checks the signed limit on chain');
	ok(/^Limit set: Weir may spend up to 2 SUI/.test(lastSaid()), 'bot answers with a panel that starts "Limit set: up to 2 SUI"');
	onePanel('after the limit is set');

	console.log('\n4. One tap on the panel buys, then the same tap again');
	taps = 0;
	const buy = onPanel(/^Buy with 1 SUI$/);
	let t0 = Date.now();
	out = await tap(buy.message, buy.data);
	const bought = out.filter((m) => m.method === 'editMessageText' && m.message_id === buy.message.message_id).pop();
	const timing = (o: Sent[], r?: Sent) => {
		const step = (re: RegExp) => o.find((m) => re.test(m.text ?? ''))?.at;
		const panel = o.find((m) => m.method === 'sendMessage')?.at;
		return `tap to the first answer ${(step(/^(Buying|Selling)/) ?? t0) - t0} ms, to receipt ${(r?.at ?? t0) - t0} ms, to next panel ${(panel ?? t0) - t0} ms`;
	};
	ok(/^Bought [\d.]+ DEEP for/.test(bought?.text ?? ''), `the panel became the receipt: ${bought?.text?.split('\n')[0]}`);
	console.log(`    U5 ${timing(out, bought)}`);
	ok(taps === 1, 'U3: one tap from "limit set" to the first trade');
	ok(bought?.buttons.some((b) => b.url?.includes('suiscan.xyz/testnet/tx/')) && bought?.buttons.some((b) => b.copy_text), 'with a Suiscan link and a copy button');
	await clearedFloor('buy', bought);
	ok(out.some((m) => m.method === 'sendMessage' && live().includes(m.message_id!)), 'and a fresh panel follows it');
	onePanel('after the buy');
	out = await tap(buy.message, buy.data);
	ok(out.some((m) => m.method === 'answerCallbackQuery') && !out.some((m) => /^Bought/.test(m.text ?? '')), 'a second tap does not buy again');
	onePanel('after the second tap');

	console.log('\n5. The limit holds');
	out = await say('/buy 1.5');
	ok(/more than your limit has left \(1 SUI\)/.test(textOf(out)), 'asking for 1.5 SUI with 1 SUI left is refused before anything is sent');

	console.log('\n6. One tap: sell all DEEP');
	const sell = onPanel(/^Sell all DEEP$/);
	t0 = Date.now();
	out = await tap(sell.message, sell.data);
	const sold = out.filter((m) => m.method === 'editMessageText' && m.message_id === sell.message.message_id).pop();
	ok(/^Sold [\d.]+ DEEP for [\d.]+ SUI/.test(sold?.text ?? ''), `the panel became the receipt: ${sold?.text?.split('\n')[0]}`);
	console.log(`    U5 ${timing(out, sold)}`);
	await clearedFloor('sell', sold);
	onePanel('after the sell');

	console.log('\n7. /balance and /history');
	out = await say('/balance');
	ok(/SUI: [\d.]+/.test(textOf(out)) && /DEEP: [\d.]+/.test(textOf(out)) && /Buy limit: 1 SUI left of 2 SUI/.test(textOf(out)), 'the panel shows SUI, DEEP and "1 SUI left of 2 SUI"');
	onePanel('after /balance');
	out = await say('/history');
	ok((textOf(out).match(/✓ /g) ?? []).length === 2, 'history shows the buy and the sell');

	console.log('\n8. The dashboard');
	const viewCode = [...shown.values()].flat().map((b) => /^https:\/\/bot\.example\/dashboard#(.{32})$/.exec(b.url ?? '')?.[1]).filter(Boolean).pop();
	ok(viewCode, 'the panel has a button that opens it');
	const dashboard = (c?: string) => api('/api/dashboard', { headers: c ? { authorization: `Bearer ${c}` } : {} });
	r = await dashboard(viewCode);
	const view = r.json;
	ok(r.status === 200 && view.address === me && view.limit.cap === '2000000000' && view.limit.left === '1000000000', 'it shows this wallet and "1 SUI left of 2 SUI"');
	ok(view.trades.length === 2 && view.trades.every((t: any) => t.status === 'success' && t.proof), 'and both trades, with their proof');
	const [soldRow, boughtRow] = view.trades;
	ok(BigInt(view.profit.sold) === BigInt(soldRow.sui) - BigInt(boughtRow.sui) && view.profit.openDeep === '0', `profit is what the sale paid less what the buy cost: ${view.profit.sold} MIST`);
	ok((await dashboard()).status === 401 && (await dashboard(limitCode)).status === 401, 'no code is refused, and so is a code made for the wallet pages');
	ok((await api(`/api/me?code=${viewCode}`)).status === 410, 'and a dashboard code does not open the wallet pages');

	console.log('\n8b. Buttons of your own');
	const reply = async (to: string, text: string) => {
		const from = sent.length;
		await api('/api/telegram', { body: { update_id: updateId++, message: { message_id: nextMessageId++, text, chat: { id: CHAT, type: 'private' }, reply_to_message: { text: to } } }, headers: { 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET } });
		return sent.slice(from);
	};
	out = await say('/buttons');
	const change = button(out, /^e:b$/);
	out = await reply((await tap(change.message, change.data)).pop()!.text!, '0.3 0.75 50');
	ok(/Saved\. Your buy buttons: 0\.3 SUI, 0\.75 SUI, 50 SUI/.test(textOf(out)) && /Your 50 SUI button needs a bigger limit/.test(textOf(out)), 'three amounts are saved, and the one past the limit is explained');
	onePanel('after the buttons change');
	const own = onPanel(/^Buy with 0\.3 SUI$/);
	out = await tap(own.message, own.data);
	ok(/^Bought/.test(out.filter((m) => m.method === 'editMessageText').pop()?.text ?? ''), 'and a button with a chosen amount buys');
	ok((await dashboard(viewCode)).json.limit.left === '700000000', 'spending exactly 0.3 SUI of the limit');

	if (process.argv.includes('--keep')) {
		console.log(`\nKept. ${passed} checks passed. To look at it: pnpm build && pnpm preview:local ${CHAT}`);
		process.exit(0);
	}

	console.log('\n9. /cancel: end the limit and take the balance back');
	out = await say('/cancel');
	const cancelCode = codeIn(out, 'cancel');
	r = await api(`/api/me?code=${cancelCode}`);
	const end = r.json;
	const cancelDigest = await userSigns(
		cancelTransaction({
			sender: me,
			limits: end.limits,
			withdraw: withdrawAll({ trading: BigInt(end.sui.trading), coins: BigInt(end.sui.coins) }, { trading: BigInt(end.deep.trading) }),
		}),
	);
	r = await api('/api/limit', { body: { code: cancelCode, digest: cancelDigest, action: 'end' } });
	ok(r.status === 200 && /^Your limit has ended/.test(lastSaid()), 'bot answers with a panel that says the limit has ended');
	ok(!(shown.get(live()[0] ?? -1) ?? []).some((b) => /^p:b/.test(b.callback_data ?? '')), 'and that panel has no buy button');
	out = await say('/buy 1');
	ok(/no active limit/i.test(textOf(out)), 'and the bot cannot buy any more');

	console.log('\n10. Someone else\'s transaction cannot be passed off as yours');
	out = await say('/limit');
	r = await api('/api/limit', { body: { code: codeIn(out, 'limit'), digest: '7GLA6TAvyHTSMxexckoYxitkGr7szFuv2XBb9HTP8Kr7', action: 'set' } });
	ok(r.status === 403, 'a digest signed by another wallet is refused');

	console.log(`\nAll ${passed} checks passed.`);
} finally {
	telegram.close();
	site.close();
}
