import { randomBytes } from 'node:crypto';
import type { Keypair } from '@mysten/sui/cryptography';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { MLDSA65Keypair } from '@mysten/sui/keypairs/mldsa65';
import { Transaction } from '@mysten/sui/transactions';
import { fromKeychain } from './keychain.js';
import { apiServer, listen, loadRoutes } from './local-api.js';
import { FAKE_BOT_ID, fakeTelegram, fundGas, gasKey, registerUnproven, seedFor, send as sendAs, testUser } from './standin.js';

// Post-quantum wallets end to end on Sui testnet, through the real API routes and the bot as it runs
// in the enclave, with the key it makes itself (stand-ins: scripts/standin.ts):
//   A. a wallet made with an ML-DSA-65 key
//   B. an Ed25519 wallet upgraded through address aliases, stopping at every step on the way
//   pnpm e2e:pq
// Needs about 1.2 test SUI in the test wallet; what is left comes back at the end. The wallets'
// keys are derived from the test key and the run's name, so a crashed run can be recovered.

fromKeychain('DATABASE_URL', 'sui-tg-bot-database-url-dev');
Object.assign(process.env, { LINK_SECRET: randomBytes(32).toString('hex'), PUBLIC_URL: 'https://bot.example' });

const telegram = await fakeTelegram();
const { sent } = telegram;
const site = apiServer(await loadRoutes(['link', 'me', 'limit', 'dashboard']));
const SITE = `http://127.0.0.1:${await listen(site)}`;

const { holding, limitsOf, pickLimit, runTrade } = await import('../server/chain.js');
const { aliasListId, allowedKeys, keyIn } = await import('../server/keys.js');
const { DAY_MS, DEEP, GRAPHQL_URL, SUI, cancelTransaction, limitTransaction, txUrl, withdrawAll } = await import('../shared/chain.js');
const { linkMessage } = await import('../shared/link.js');
const { runBot } = await import('../enclave/run.js');
const { makeCode, makeViewCode } = await import('../server/code.js');
const { liveChain, liveStore } = await import('../server/deps.js');

await fundGas(100_000_000n);
const bot = await runBot({ botId: FAKE_BOT_ID, gas: gasKey, register: async (b, gas) => void (await registerUnproven(b, gas)), deps: { store: liveStore(), chain: liveChain, site: 'https://bot.example', code: makeCode, viewCode: makeViewCode }, log: () => {} });

let passed = 0;
async function api(path: string, body?: object, headers: Record<string, string> = {}) {
	const r = await fetch(`${SITE}${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
	return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
}

/** Sends a transaction for `sender`, signed by any key. */
const send = (tx: Transaction, sender: string, signer: Keypair) => sendAs(tx, signer, sender);

/** One person: a chat, an address, and whichever key they sign with now. */
function person(name: string, address: string) {
	const chat = 910_000_000 + Math.floor(Math.random() * 1_000_000);
	const lines: string[] = [];
	const ok = (cond: unknown, what: string, digest?: string) => {
		if (!cond) throw new Error(`FAILED (${name}): ${what}\n${lines.join('\n')}\nlast message: ${sent.filter((s) => s.chat_id === chat && s.text).at(-1)?.text}`);
		passed++;
		lines.push(`  ✓ ${what}${digest ? `\n      ${txUrl(digest)}` : ''}`);
	};
	const hook = async (u: object) => {
		const id = telegram.push(u);
		while (bot.taken() < id) await new Promise((r) => setTimeout(r, 10));
		await bot.idle();
	};
	const mine = (from: number) => sent.slice(from).filter((s) => s.chat_id === chat).map((s) => ({ ...s, text: s.text ?? s.caption ?? '' }));
	const say = async (text: string) => {
		const from = sent.length;
		await hook({ message: { message_id: telegram.newMessageId(), text, chat: { id: chat, type: 'private' } } });
		return mine(from);
	};
	const codeFor = async (page: 'link' | 'limit' | 'cancel') => {
		for (const b of (await say(`/${page}`)).flatMap((m) => m.buttons)) {
			const hit = b.url && new RegExp(`/${page}/([A-Za-z0-9_-]{32})`).exec(decodeURIComponent(b.url));
			if (hit) return hit[1]!;
		}
		throw new Error(`no ${page} code`);
	};
	return {
		chat, lines, ok, say,
		last: () => mine(0).filter((m) => m.text).at(-1)!.text,
		async link(key: Keypair, changed = false) {
			const code = await codeFor('link');
			const { signature } = await key.signPersonalMessage(new TextEncoder().encode(changed ? 'Send all my money' : linkMessage(code)));
			return (await api('/api/link', { code, address, signature })).status;
		},
		async status() {
			return /^Wallet key: (.*)$/m.exec((await say('/secure')).at(-1)!.text)?.[1];
		},
		async setLimit(key: Keypair, sui: bigint, deposit: bigint) {
			const code = await codeFor('limit');
			const me = (await api(`/api/me?code=${code}`)).json;
			const digest = await send(limitTransaction({ sender: address, bot: me.bot, chatTag: me.chatTag, depositMist: deposit, capMist: sui, expiresAtMs: Date.now() + DAY_MS, replace: me.limits }), address, key);
			const r = await api('/api/limit', { code, digest, action: 'set' });
			ok(r.status === 200, `limit set: ${Number(sui) / 1e9} SUI, signed with ${key.getKeyScheme()}`, digest);
		},
		/** Trades the way a person does: type it, tap the button. */
		async trade(cmd: string, why: string) {
			const card = (await say(cmd)).find((m) => m.buttons.some((b) => b.callback_data?.startsWith('ok:')));
			if (!card) throw new Error(`no quote for ${cmd}: ${mine(0).at(-1)?.text}`);
			const from = sent.length;
			await hook({ callback_query: { id: 'cb', data: card.buttons.find((b) => b.callback_data?.startsWith('ok:'))!.callback_data, message: { message_id: card.message_id, chat: { id: chat, type: 'private' } } } });
			const receipt = mine(from).filter((m) => m.method === 'editMessageText').at(-1);
			const digest = receipt?.buttons.map((b) => /\/tx\/(\w+)/.exec(b.url ?? '')?.[1]).find(Boolean);
			ok(/^(Bought|Sold) /.test(receipt?.text ?? ''), `${why}: ${receipt?.text.split('\n')[0]}`, digest);
			return digest!;
		},
		async overLimit() {
			ok((await say('/buy 5')).some((m) => /more than your limit has left/.test(m.text)), 'the bot refuses a trade over the limit');
			const limit = pickLimit(await limitsOf(address), SUI.type)!;
			// One unit past what is left, with the money there: only the limit can stop it.
			const over = limit.cap - limit.spent + 1n;
			const { trading } = await holding(address, SUI.type);
			const r = await runTrade('buy', limit, over, 0n, async () => {});
			ok(trading >= over && r.status === 'failed' && /past your limit/.test(r.error), `and so does the chain when it is sent anyway: ${r.status === 'failed' ? r.error : r.status}`);
		},
		async cancel(key: Keypair) {
			const code = await codeFor('cancel');
			const me = (await api(`/api/me?code=${code}`)).json;
			const back = withdrawAll({ trading: BigInt(me.sui.trading), coins: BigInt(me.sui.coins) }, { trading: BigInt(me.deep.trading) });
			const digest = await send(cancelTransaction({ sender: address, limits: me.limits, withdraw: back }), address, key);
			const r = await api('/api/limit', { code, digest, action: 'end' });
			ok(r.status === 200 && !(await limitsOf(address)).length, `limit cancelled, signed with ${key.getKeyScheme()}`, digest);
		},
	};
}

const refusedByChain = async (tx: Transaction, sender: string, signer: Keypair) => send(tx, sender, signer).then(() => null, (e: Error) => e.message);
const nudge = (address: string) => {
	const tx = new Transaction();
	const [c] = tx.splitCoins(tx.gas, [1n]);
	tx.transferObjects([c!], address);
	return tx;
};
const alias = (fn: string, args: (tx: Transaction) => any[]) => {
	const tx = new Transaction();
	tx.moveCall({ target: `0x2::address_alias::${fn}`, arguments: args(tx) });
	return tx;
};

const run = process.argv[2] ?? randomBytes(3).toString('hex');
const seed = (n: string) => seedFor(`e2e-pq:${run}:${n}`);
const bank = testUser;
const pq = MLDSA65Keypair.fromSeed(seed('a'));
const old = Ed25519Keypair.fromSecretKey(seed('b-old'));
const next = MLDSA65Keypair.fromSeed(seed('b-new'));
const stranger = MLDSA65Keypair.fromSeed(seed('stranger'));
const A = pq.toSuiAddress();
const B = old.toSuiAddress();
console.log(`run ${run}\nA (made post-quantum) ${A}\nB (upgraded)          ${B}`);

const fund = new Transaction();
{
	const [a, b] = fund.splitCoins(fund.gas, [470_000_000n, 720_000_000n]);
	fund.transferObjects([a!], A);
	fund.transferObjects([b!], B);
}

async function walletA() {
	const p = person('A', A);
	p.ok((await p.link(stranger)) === 401, 'a key that is not on the wallet’s list is refused');
	p.ok((await p.link(pq, true)) === 401, 'a changed message is refused');
	p.ok((await p.link(pq)) === 200, 'a wallet made with an ML-DSA-65 key links');
	let told = false;
	for (let i = 0; i < 100 && !told; i++) {
		await new Promise((r) => setTimeout(r, 250));
		told = sent.some((m) => m.chat_id === p.chat && /^Wallet key: /m.test(m.text ?? '') && /^Linked/.test(m.text ?? ''));
	}
	p.ok(told, 'and is told what kind of key it has');
	await p.setLimit(pq, 350_000_000n, 420_000_000n);
	const bought = await p.trade('/buy 0.3', 'buy');
	// The bot's side of the trade was signed by the key the enclave made.
	const g = (await (await fetch(GRAPHQL_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: `{transaction(digest:"${bought}"){signatures{signatureBytes}}}` }) })).json()) as any;
	const by = keyIn(g.data.transaction.signatures[0].signatureBytes, [bot.address]);
	p.ok(by?.kind === 'mldsa65', 'Weir signed that trade with its own ML-DSA-65 key');
	await p.overLimit();
	await p.trade('/sell all', 'sell');
	await p.cancel(pq);
	return p;
}

async function walletB() {
	const p = person('B', B);
	const list = aliasListId(B);
	p.ok((await p.link(old)) === 200, 'an Ed25519 wallet links as before');
	p.ok((await p.status()) === 'Upgrade available', 'status: Upgrade available');
	await p.setLimit(old, 650_000_000n, 650_000_000n);
	await p.trade('/buy 0.3', 'buy before the upgrade');

	await send(alias('enable', (tx) => [tx.object('0xa')]), B, old);
	p.ok(true, 'step 1, new key added (signed by the old key)', await send(alias('add', (tx) => [tx.object(list), tx.pure.address(next.toSuiAddress())]), B, old));
	p.ok((await p.status()) === 'Upgrade available' && /Don't remove your old key/.test(p.last()), 'stopped here: told not to remove the old key yet');
	await p.trade('/sell all', 'stopped here: the same limit still trades');

	p.ok(true, 'step 2, small test transaction signed by the new key', await send(nudge(B), B, next));
	p.ok((await p.status()) === 'Upgrade available' && /old key can still sign too/.test(p.last()), 'stopped here: told the old key can still sign');
	p.ok((await p.link(old)) === 200 && (await p.link(next)) === 200, 'stopped here: either key links the wallet');

	const before = await limitsOf(B);
	p.ok(true, 'step 3, old key removed (signed by the new key)', await send(alias('remove', (tx) => [tx.object(list), tx.pure.address(B)]), B, next));
	p.ok((await allowedKeys([B]))[0]!.join() === next.toSuiAddress(), 'the chain now lists only the new key');
	const [after, sui] = await Promise.all([limitsOf(B), holding(B, SUI.type)]);
	p.ok(before.length === 2 && after.map((l) => `${l.allowanceId}${l.cap}${l.spent}`).join() === before.map((l) => `${l.allowanceId}${l.cap}${l.spent}`).join() && sui.total > 0n, `same address, same limit, funds still there (${Number(sui.total) / 1e9} SUI)`);

	p.ok((await p.link(old)) === 401, 'the removed old key can no longer link the wallet');
	const no = await refusedByChain(nudge(B), B, old);
	p.ok(no && /signature/i.test(no), `and Sui refuses it too: ${no?.slice(0, 110)}`);
	p.ok((await p.link(stranger)) === 401, 'a key that is not on the list is refused');
	p.ok((await p.link(next)) === 200, 'the new key links the same address');
	const status = await p.status();
	p.ok(status === 'Post-quantum secured', `status: ${status}`);
	await p.trade('/buy 0.3', 'buy after the upgrade, on the limit the old key signed');
	await p.overLimit();
	await p.trade('/sell all', 'sell after the upgrade');
	await p.cancel(next);
	return p;
}

/** Everything left goes back to the test wallet. */
async function sweep(address: string, key: Keypair) {
	const [limits, sui, deep] = await Promise.all([limitsOf(address), holding(address, SUI.type), holding(address, DEEP.type)]);
	if (limits.length || sui.trading > 20_000_000n) await send(cancelTransaction({ sender: address, limits, withdraw: withdrawAll(sui, deep) }), address, key);
	const h = await holding(address, SUI.type);
	if (h.coins < 5_000_000n) return;
	const tx = new Transaction();
	tx.transferObjects([tx.gas], bank.toSuiAddress());
	await send(tx, address, key);
}

let failed: unknown;
try {
	// With a run's name, only brings back what that run left behind.
	const recover = !!process.argv[2];
	if (!recover) await send(fund, bank.toSuiAddress(), bank);
	const done = recover ? [] : await Promise.allSettled([walletA(), walletB()]);
	for (const [i, r] of done.entries()) {
		console.log(`\n${i ? 'B. Ed25519 wallet upgraded through address alias' : 'A. New ML-DSA-65 wallet'}`);
		if (r.status === 'fulfilled') console.log(r.value.lines.join('\n'));
		else console.log((failed = r.reason));
	}
	const [allowed] = await allowedKeys([B]);
	await Promise.all([sweep(A, pq), sweep(B, allowed!.includes(next.toSuiAddress()) ? next : old)]);
} finally {
	bot.stop();
	telegram.close();
	site.close();
}
console.log(failed ? `\nFAILED after ${passed} checks. Bring its test SUI back with: pnpm e2e:pq ${run}` : `\nAll ${passed} checks passed.`);
process.exit(failed ? 1 : 0);
