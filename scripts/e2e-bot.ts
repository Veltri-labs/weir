import { randomBytes } from 'node:crypto';
import { MLDSA65Keypair } from '@mysten/sui/keypairs/mldsa65';
import type { Transaction } from '@mysten/sui/transactions';
import { fromKeychain } from './keychain.js';
import { apiServer, listen, loadRoutes } from './local-api.js';
import { FAKE_BOT_ID, fakeTelegram, fundGas, gasKey, owner, registerUnproven, testUser, type Sent } from './standin.js';

// The whole bot, end to end, on Sui testnet: the code that runs in the enclave, the pages' API
// routes, DeepBook, and the dev branch of the database. Three things are stand-ins
// (scripts/standin.ts): the hardware proof, a local fake Telegram, and a test key instead of the
// Slush app. Then someone who controls everything outside the enclave tries to make it trade.
//   pnpm e2e:bot
//   pnpm e2e:bot --keep   leaves the test wallet with a limit and an open trade, to look at
//                         with pnpm preview:local <chat id>

fromKeychain('DATABASE_URL', 'sui-tg-bot-database-url-dev');
Object.assign(process.env, { LINK_SECRET: randomBytes(32).toString('hex'), PUBLIC_URL: 'https://bot.example' });

const user = testUser;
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

const telegram = await fakeTelegram();
const { sent, shown } = telegram;
const site = apiServer(await loadRoutes(['link', 'me', 'limit', 'dashboard']));
const SITE = `http://127.0.0.1:${await listen(site)}`;

// === Helpers ===

const { client, checkTrade, holding, limitsOf, pickLimit, runTrade, useSigners, readConfig } = await import('../server/chain.js');
const { runBot } = await import('../enclave/run.js');
const { makeCode, makeViewCode } = await import('../server/code.js');
const { liveChain, liveStore } = await import('../server/deps.js');
const { limitTransaction, cancelTransaction, withdrawAll, DAY_MS, GAS_RESERVE_MIST, SUI, DEEP } = await import('../shared/chain.js');
const { BOT_NAME, linkMessage } = await import('../shared/link.js');

async function api(path: string, init?: { body?: unknown; headers?: Record<string, string> }) {
	const r = await fetch(`${SITE}${path}`, {
		method: init?.body === undefined ? 'GET' : 'POST',
		headers: { 'content-type': 'application/json', ...init?.headers },
		body: init?.body === undefined ? undefined : JSON.stringify(init.body),
	});
	return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, any> };
}

const start = () =>
	runBot({ botId: FAKE_BOT_ID, gas: gasKey, register: async (bot, gas) => void (await registerUnproven(bot, gas)), deps: { store: liveStore(), chain: liveChain, site: 'https://bot.example', code: makeCode, viewCode: makeViewCode }, checkMs: 3_000, log: (l) => console.log(`    enclave: ${l}`) });
let bot: Awaited<ReturnType<typeof start>>;

/** Hands the bot an update and waits until it has finished with it. */
async function update(u: object, chat = CHAT) {
	const from = sent.length;
	const id = telegram.push(u);
	while (bot.taken() < id) await new Promise((r) => setTimeout(r, 10));
	await bot.idle();
	return sent.slice(from).filter((m) => m.chat_id === chat || m.method === 'answerCallbackQuery');
}
const say = (text: string, chat = CHAT, replyTo?: string) =>
	update({ message: { message_id: telegram.newMessageId(), text, chat: { id: chat, type: 'private' }, ...(replyTo ? { reply_to_message: { text: replyTo } } : {}) } }, chat);
async function tap(message: Sent, data: string, chat = CHAT) {
	taps++;
	return update({ callback_query: { id: `cb${Math.random()}`, data, message: { message_id: message.message_id, chat: { id: chat, type: 'private' } } } }, chat);
}
/** Waits for something the bot says by itself, after seeing it on chain or in the database. */
async function hears(re: RegExp, from: number, secs = 25) {
	for (let i = 0; i < secs * 4; i++) {
		const m = sent.slice(from).find((x) => x.chat_id === CHAT && re.test(x.text ?? ''));
		if (m) return bot.idle().then(() => m);
		await new Promise((r) => setTimeout(r, 250));
	}
	return null;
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

async function assertRejects(p: Promise<unknown>, re: RegExp, what: string) {
	const e = await p.then(() => null, (x) => x);
	ok(e && re.test(String(e.message)), what);
}

try {
	console.log(`chat ${CHAT}, test wallet ${me}\n`);

	// DEEP left in the trading balance would be sold below without this chat having bought it.
	const [leftover, deepLeft] = await Promise.all([limitsOf(me), holding(me, DEEP.type)]);
	if (leftover.length || deepLeft.trading > 0n) {
		await userSigns(cancelTransaction({ sender: me, limits: leftover, withdraw: [{ coinType: DEEP.type, amount: deepLeft.trading }] }));
		console.log(`Cleared ${leftover.length} limits and ${deepLeft.trading} DEEP units left by an earlier run.\n`);
	}

	await fundGas(100_000_000n);
	console.log('0. The enclave starts');
	await assertRejects(runBot({ botId: 999, gas: gasKey, register: async () => {}, deps: {} as never }), /only runs its own Telegram bot/, 'the code refuses to run any other Telegram bot');
	await assertRejects(registerUnproven(me, gasKey, [[...Buffer.alloc(48, 9)], [...Buffer.alloc(48, 9)], [...Buffer.alloc(48, 9)]]), /EWrongCode|approved code/, 'the contract refuses a bot running other code');
	bot = await start();
	ok((await readConfig()).bot === bot.address, `the contract took the key the enclave made: ${bot.address.slice(0, 10)}…`);

	console.log('\n1. /start, then link the wallet');
	let out = await say('/start');
	ok(out.some((m) => m.method === 'sendPhoto'), 'bot sends the link card with a QR code');
	const linkCode = codeIn(out, 'link');
	ok(out.some((m) => m.buttons.some((b) => b.url?.startsWith('https://my.slush.app/browse/'))), '"Open in Slush" opens the page in the Slush app');
	let r = await api(`/api/link?code=${linkCode}`);
	ok(r.status === 200 && r.json.msLeft > 800_000, 'the page is told the link is good, and for how long');
	const { signature } = await user.signPersonalMessage(new TextEncoder().encode(linkMessage(linkCode)));
	let mark = sent.length;
	r = await api('/api/link', { body: { code: linkCode, address: me, signature } });
	ok(r.status === 200, 'link accepted for a valid wallet signature');
	ok(await hears(/^Linked\..*\n0x0422[0-9a-f]{60}\n/, mark), 'bot says "Linked" with the full address');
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
	await liveStore().setButtons(CHAT, { buy: [300_000_000n] }); // the test wallet holds little
	mark = sent.length;
	const limitDigest = await userSigns(
		limitTransaction({ sender: me, bot: meData.bot, chatTag: meData.chatTag, depositMist: deposit, capMist: cap, expiresAtMs: Date.now() + 7 * DAY_MS, replace: meData.limits }),
	);
	r = await api('/api/limit', { body: { code: limitCode, digest: limitDigest, action: 'set' } });
	ok(r.status === 200 && r.json.bot === BOT_NAME, 'server checks the signed limit on chain');
	ok(await hears(/^Limit set: Weir may spend up to 2 SUI/, mark), 'bot sees it on chain and answers with a panel that starts "Limit set: up to 2 SUI"');
	onePanel('after the limit is set');

	console.log('\n4. One tap on the panel buys, then the same tap again');
	taps = 0;
	const buy = onPanel(/^Buy with 0\.3 SUI$/);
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
	out = await say('/buy 1.8');
	ok(/more than your limit has left \(1\.7 SUI\)/.test(textOf(out)), 'asking for 1.8 SUI with 1.7 SUI left is refused before anything is sent');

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
	ok(/SUI: [\d.]+/.test(textOf(out)) && /DEEP: [\d.]+/.test(textOf(out)) && /Buy limit: 1\.7 SUI left of 2 SUI/.test(textOf(out)), 'the panel shows SUI, DEEP and "1.7 SUI left of 2 SUI"');
	onePanel('after /balance');
	out = await say('/history');
	ok((textOf(out).match(/✓ /g) ?? []).length === 2, 'history shows the buy and the sell');

	console.log('\n8. The dashboard');
	const viewCode = [...shown.values()].flat().map((b) => /^https:\/\/bot\.example\/dashboard#(.{32})$/.exec(b.url ?? '')?.[1]).filter(Boolean).pop();
	ok(viewCode, 'the panel has a button that opens it');
	const dashboard = (c?: string) => api('/api/dashboard', { headers: c ? { authorization: `Bearer ${c}` } : {} });
	r = await dashboard(viewCode);
	const view = r.json;
	ok(r.status === 200 && view.address === me && view.limit.cap === '2000000000' && view.limit.left === '1700000000', 'it shows this wallet and "1.7 SUI left of 2 SUI"');
	ok(view.trades.length === 2 && view.trades.every((t: any) => t.status === 'success' && t.proof), 'and both trades, with their proof');
	const [soldRow, boughtRow] = view.trades;
	ok(BigInt(view.profit.sold) === BigInt(soldRow.sui) - BigInt(boughtRow.sui) && view.profit.openDeep === '0', `profit is what the sale paid less what the buy cost: ${view.profit.sold} MIST`);
	ok((await dashboard()).status === 401 && (await dashboard(limitCode)).status === 401, 'no code is refused, and so is a code made for the wallet pages');
	ok((await api(`/api/me?code=${viewCode}`)).status === 410, 'and a dashboard code does not open the wallet pages');

	console.log('\n8b. Buttons of your own');
	const reply = (to: string, text: string) => say(text, CHAT, to);
	out = await say('/buttons');
	const change = button(out, /^e:b~/);
	out = await reply((await tap(change.message, change.data)).pop()!.text!, '0.3 0.35 50');
	ok(/Saved\. Your buy buttons: 0\.3 SUI, 0\.35 SUI, 50 SUI/.test(textOf(out)) && /Your 50 SUI button needs a bigger limit/.test(textOf(out)), 'three amounts are saved, and the one past the limit is explained');
	onePanel('after the buttons change');
	const own = onPanel(/^Buy with 0\.3 SUI$/);
	out = await tap(own.message, own.data);
	ok(/^Bought/.test(out.filter((m) => m.method === 'editMessageText').pop()?.text ?? ''), 'and a button with a chosen amount buys');
	ok((await dashboard(viewCode)).json.limit.left === '1400000000', 'spending exactly 0.3 SUI of the limit');

	if (process.argv.includes('--keep')) {
		console.log(`\nKept. ${passed} checks passed. To look at it: pnpm build && pnpm preview:local ${CHAT}`);
		process.exit(0);
	}

	console.log('\n8c. Someone who controls everything outside the enclave');
	const spent = async () => pickLimit(await limitsOf(me), SUI.type)!.spent;
	const before = await spent();
	const panel = { method: 'sendMessage', message_id: live()[0], buttons: [], at: 0 } as Sent;
	const made = onPanel(/^Buy with 0\.3 SUI$/).data;
	for (const [what, data] of [
		['a button they made up', `p:b:300000000:${Math.floor(Date.now() / 1000).toString(36)}`],
		['a real seal on a bigger amount', made.replace('300000000', '700000000')],
	] as const) {
		out = await tap(panel, data);
		ok(!out.some((m) => /^(Buying|Bought)/.test(m.text ?? '')) && (await spent()) === before, `${what} does nothing`);
	}
	const THIEF = CHAT + 1;
	await liveStore().linkChat(THIEF, me); // they own the database, so they can write this
	out = await say('/buy 0.3', THIEF);
	ok(/no active limit/i.test(textOf(out)), 'putting this wallet on their own chat in the database gives them no limit');
	out = await tap(panel, onPanel(/^Buy with 0\.3 SUI$/).data, THIEF);
	ok(!out.some((m) => /^(Buying|Bought)/.test(m.text ?? '')) && (await spent()) === before, "and this chat's button does nothing in theirs");
	const own1 = MLDSA65Keypair.generate();
	useSigners({ bot: own1, gas: gasKey });
	const theft = await runTrade('buy', pickLimit(await limitsOf(me), SUI.type)!, 300_000_000n, 0n, async () => {});
	ok(theft.status === 'failed' && (await spent()) === before, `a key of their own cannot trade on the limit: ${theft.status === 'failed' ? theft.error : theft.status}`);

	console.log('\n8d. The enclave restarts');
	const old = onPanel(/^Buy with 0\.3 SUI$/);
	const first = bot.address;
	bot.stop();
	bot = await start();
	ok(bot.address !== first && (await readConfig()).bot === bot.address, 'it comes back with a new key, and the contract follows');
	out = await tap(old.message, old.data);
	ok(!out.some((m) => /^(Buying|Bought)/.test(m.text ?? '')) && (await spent()) === before, 'a button from before the restart does not trade');
	for (let i = 0; i < 40 && pickLimit(await limitsOf(me), SUI.type)!.spender === first; i++) await new Promise((r) => setTimeout(r, 500));
	ok(pickLimit(await limitsOf(me), SUI.type)!.spender === bot.address, 'the enclave moved the limit to its new key, and the wallet signed nothing');
	const again = onPanel(/^Buy with 0\.3 SUI$/);
	out = await tap(again.message, again.data);
	const after = out.filter((m) => m.method === 'editMessageText').pop();
	ok(/^Bought/.test(after?.text ?? ''), `a fresh button trades on the same limit: ${after?.text?.split('\n')[0]}`);
	console.log(`    ${after?.buttons.find((b) => b.url)?.url}`);
	const now = pickLimit(await limitsOf(me), SUI.type)!;
	ok(now.spender === bot.address && now.spent === before + 300_000_000n, 'and the limit kept what was already spent');

	console.log('\n8e. The owner queues new enclave code');
	mark = sent.length;
	const zeros = `vector[${Array(48).fill('7u8').join(',')}]`;
	owner('approve_code', zeros, zeros, zeros, '@0x6');
	ok(await hears(/^A change to Weir is coming on .*:\nNew code for the sealed machine/, mark), 'everyone with a live limit is told before it can happen');
	const waiting = (await readConfig()).pending.at(-1)!;
	let early = '';
	try {
		early = owner('apply', String(waiting.number), '@0x6');
	} catch (e) {
		const { stdout, stderr } = e as { stdout?: string; stderr?: string };
		early = `${stdout}${stderr}`;
	}
	ok(/ETooEarly/.test(early) && (await readConfig()).bot === bot.address, 'and the owner cannot make it early');
	owner('drop_change', String(waiting.number));

	console.log('\n9. /cancel: end the limit and take the balance back');
	out = await say('/cancel');
	const cancelCode = codeIn(out, 'cancel');
	r = await api(`/api/me?code=${cancelCode}`);
	const end = r.json;
	mark = sent.length;
	const cancelDigest = await userSigns(
		cancelTransaction({
			sender: me,
			limits: end.limits,
			withdraw: withdrawAll({ trading: BigInt(end.sui.trading), coins: BigInt(end.sui.coins) }, { trading: BigInt(end.deep.trading) }),
		}),
	);
	r = await api('/api/limit', { body: { code: cancelCode, digest: cancelDigest, action: 'end' } });
	ok(r.status === 200 && (await hears(/^Your limit has ended/, mark)), 'bot answers with a panel that says the limit has ended');
	ok(!(shown.get(live()[0] ?? -1) ?? []).some((b) => /^p:b/.test(b.callback_data ?? '')), 'and that panel has no buy button');
	out = await say('/buy 1');
	ok(/no active limit/i.test(textOf(out)), 'and the bot cannot buy any more');

	console.log('\n10. Someone else\'s transaction cannot be passed off as yours');
	out = await say('/limit');
	r = await api('/api/limit', { body: { code: codeIn(out, 'limit'), digest: '7GLA6TAvyHTSMxexckoYxitkGr7szFuv2XBb9HTP8Kr7', action: 'set' } });
	ok(r.status === 403, 'a digest signed by another wallet is refused');

	console.log(`\nAll ${passed} checks passed.`);
} finally {
	bot!?.stop();
	telegram.close();
	site.close();
}
process.exit(0);
