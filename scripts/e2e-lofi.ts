import { randomBytes } from 'node:crypto';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { fromBase64 } from '@mysten/sui/utils';
import { NEW_BOT_KEY, fromKeychain } from './keychain.js';
import { apiServer, listen, loadRoutes } from './local-api.js';

// Free gas and sending, on the real testnet with a test wallet and the dev database. Who holds
// LOFI is read from the real mainnet.   pnpm e2e:lofi

fromKeychain('BOT_SECRET_KEY', NEW_BOT_KEY);
fromKeychain('TEST_USER_KEY', 'sui-tg-bot-testuser-testnet');
fromKeychain('DATABASE_URL', 'sui-tg-bot-database-url-dev');
Object.assign(process.env, { TELEGRAM_BOT_TOKEN: '1:test', LINK_SECRET: randomBytes(32).toString('hex'), PUBLIC_URL: 'https://bot.example' });

const { prepare, submit, CannotBuild } = await import('../server/gas.js');
const { holding, limitsOf, readSignedTx, settled } = await import('../server/chain.js');
const { makeCode } = await import('../server/code.js');
const { liveStore } = await import('../server/deps.js');
const { BOT_ADDRESS, DEEP, SUI, fmt, sameAddress, txUrl } = await import('../shared/chain.js');

const user = Ed25519Keypair.fromSecretKey(process.env.TEST_USER_KEY!);
const me = user.toSuiAddress();
/** The enclave tests' gas account (docs), so what is sent stays with the project. */
const FRIEND = '0x88fa23a5089c04f170bc454dd82ddd7d170c12d62a99fdcb81ea5ee92d5ebfd1';
/** Real holders on mainnet, found 2026-12-31. Only read: nothing is signed for them. */
const HOLDERS = { '1,000 LOFI': '0x7309c490c2749f1c9788e87ce7ad5f7bf8c939bc16bc870fc625d87cdf09ba18', 'a Yeti in a kiosk': '0x6f6380af200308badcab5686bd1e6013fd5ed9d65d58433ba0307ee746e0c0a0' };

let passed = 0;
const ok = (cond: unknown, what: string) => {
	if (!cond) throw new Error(`FAILED: ${what}`);
	passed++;
	console.log(`  ✓ ${what}`);
};
const suiOf = async () => {
	const h = await holding(me, SUI.type);
	return h.total;
};
async function signAndSend(p: Awaited<ReturnType<typeof prepare>>) {
	const { signature } = await user.signTransaction(fromBase64(p.bytes));
	const r = await submit(p.bytes, p.gasSignature ? [signature, p.gasSignature] : [signature]);
	if (!r.ok) throw new Error(`${r.digest}: ${r.error}`);
	await settled(r.digest);
	return r.digest;
}

console.log(`test wallet ${me}\n\n1. Weir pays: set a limit, send, cancel`);
let before = await suiOf();
let digest = await signAndSend(await prepare(me, { action: 'set', capMist: 300_000_000n, days: 1 }, true));
ok((await limitsOf(me)).some((l) => l.cap === 300_000_000n), `a 0.3 SUI limit is set (${txUrl(digest)})`);
ok((await suiOf()) === before, 'and the wallet has exactly the SUI it had: no gas taken');
ok((await holding(me, SUI.type)).trading >= 300_000_000n, 'with enough in the trading balance to use it');

digest = await signAndSend(await prepare(me, { action: 'send', coinType: SUI.type, amount: 10_000_000n, to: FRIEND }, true));
ok(before - (await suiOf()) === 10_000_000n, `sending 0.01 SUI takes exactly 0.01 SUI (${txUrl(digest)})`);
const seen = await readSignedTx(digest);
ok(sameAddress(seen.sender, me) && seen.sent.length === 1 && sameAddress(seen.sent[0]!.to, FRIEND) && seen.sent[0]!.amount === 10_000_000n, 'and the chain shows who got it, for the message in the chat');

const deep = await holding(me, DEEP.type);
if (deep.total >= 100_000n) {
	digest = await signAndSend(await prepare(me, { action: 'send', coinType: DEEP.type, amount: 100_000n, to: FRIEND }, true));
	ok(deep.total - (await holding(me, DEEP.type)).total === 100_000n, `DEEP can be sent too (${txUrl(digest)})`);
} else console.log('  – no DEEP in the test wallet, so sending DEEP was not tried');

before = await suiOf();
digest = await signAndSend(await prepare(me, { action: 'end', takeBack: true }, true));
let after = await holding(me, SUI.type);
ok((await limitsOf(me)).length === 0 && after.trading === 0n && after.total === before, `cancelling ends it and moves everything back, at no cost (${txUrl(digest)})`);

console.log('\n1b. The same buy and sell in the chat, as a Lofi holder and as anyone else');
{
	const { handleUpdate } = await import('../server/bot.js');
	const { liveDeps } = await import('../server/deps.js');
	const { checkTrade } = await import('../server/chain.js');
	await signAndSend(await prepare(me, { action: 'set', capMist: 700_000_000n, days: 1 }, true));
	for (const [lofi, bps] of [['yeti', 25n], [null, 50n]] as const) {
		const id = 900_000_000 + Math.floor(Math.random() * 1_000_000);
		const texts = new Map<number, string>();
		const links = new Map<number, string>();
		let n = 100;
		const show = (m: number, text: string, b: { url?: string }[][] = []) => (texts.set(m, text), links.set(m, b.flat().map((x) => /\/tx\/(\w+)/.exec(x.url ?? '')?.[1]).find(Boolean) ?? ''));
		const live = liveDeps();
		// Only two things are stand-ins: Telegram, and who holds a Yeti.
		const d = {
			...live,
			chain: { ...live.chain, lofiOf: async () => lofi },
			tg: { sendMessage: async (_c: number, t: string, b: any) => (show(++n, t, b), { message_id: n }), editMessage: async (_c: number, m: number, t: string, b: any) => void show(m, t, b), editButtons: async () => {}, answerCallback: async () => {}, sendPhoto: async () => {}, ask: async () => ({ message_id: ++n }) } as any,
		};
		await liveStore().linkChat(id, me);
		const say = (text: string) => handleUpdate({ message: { message_id: 1, text, chat: { id, type: 'private' } } }, d);
		const tap = async (data: string) => {
			const m = n;
			await handleUpdate({ callback_query: { id: 'cb', data, message: { message_id: m, chat: { id, type: 'private' } } } }, d);
			return { text: texts.get(m)!, digest: links.get(m)! };
		};
		await say('/buy 0.3');
		const bought = await tap('ok:b:300000000');
		const b = await checkTrade('buy', bought.digest);
		ok(b.status === 'success' && b.result.fee === (300_000_000n * bps) / 10_000n, `${lofi ? 'holder' : 'anyone'}: ${bought.text.split('\n').slice(0, 2).join(' · ')} (${txUrl(bought.digest)})`);
		const got = b.status === 'success' && b.result.kind === 'buy' ? b.result.deepReceived : 0n;
		await say(`/sell ${Number(got) / 1e6}`);
		const sold = await tap(`ok:s:${got}`);
		const x = await checkTrade('sell', sold.digest);
		ok(x.status === 'success' && x.result.kind === 'sell' && x.result.fee === (x.result.suiGross * bps) / 10_000n, `${lofi ? 'holder' : 'anyone'}: ${sold.text.split('\n').slice(0, 2).join(' · ')} (${txUrl(sold.digest)})`);
	}
	await signAndSend(await prepare(me, { action: 'end', takeBack: true }, true));
}

console.log('\n2. The person pays');
after = await holding(me, SUI.type);
digest = await signAndSend(await prepare(me, { action: 'send', coinType: SUI.type, amount: 10_000_000n, to: FRIEND }, false));
const spent = after.total - (await suiOf());
ok(spent > 10_000_000n && spent < 30_000_000n, `the same send costs the sender gas: ${fmt(spent - 10_000_000n, SUI)}`);

console.log('\n3. What is refused');
const refused = async (p: Promise<unknown>, what: string) => ok(await p.then(() => false, (e) => e instanceof CannotBuild), what);
await refused(prepare(me, { action: 'send', coinType: SUI.type, amount: 10n ** 18n, to: FRIEND }, true), 'more than the wallet has');
await refused(prepare(me, { action: 'send', coinType: SUI.type, amount: 1n, to: me }, true), 'sending to yourself');
{
	// Someone who edits what they were given cannot use the bot's signature on it.
	const a = await prepare(me, { action: 'send', coinType: SUI.type, amount: 1_000n, to: FRIEND }, true);
	const b = await prepare(me, { action: 'send', coinType: SUI.type, amount: 2_000n, to: FRIEND }, true);
	const { signature } = await user.signTransaction(fromBase64(b.bytes));
	ok(await submit(b.bytes, [signature, a.gasSignature!]).then((r) => !r.ok, () => true), 'the bot’s gas signature moved onto another transaction');
}

console.log('\n4. The page’s own route, with real mainnet holders');
const site = apiServer(await loadRoutes(['gas', 'me']));
const port = await listen(site);
const chat = () => 900_000_000 + Math.floor(Math.random() * 1_000_000);
const call = async (path: string, body?: unknown) => {
	const r = await fetch(`http://127.0.0.1:${port}${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
	return { status: r.status, json: (await r.json()) as Record<string, any> };
};
try {
	for (const [why, address] of Object.entries(HOLDERS)) {
		const id = chat();
		await liveStore().linkChat(id, address);
		const code = makeCode(id);
		const [info, r] = [await call(`/api/me?code=${code}`), await call('/api/gas', { code, action: 'set', capMist: '1000000000', days: 7 })];
		ok(info.json.freeGas === true && r.status === 200 && r.json.paidBy === 'weir' && r.json.gasSignature, `${why}: Weir offers to pay`);
	}
	const id = chat();
	await liveStore().linkChat(id, me);
	const code = makeCode(id);
	const r = await call('/api/gas', { code, action: 'send', coin: 'SUI', amount: '1000', to: FRIEND });
	ok(r.status === 200 && r.json.paidBy === 'you' && r.json.gasSignature === null, 'a wallet with neither pays its own gas');
	const other = Ed25519Keypair.generate();
	const { bytes, signature } = await (async () => ({ bytes: r.json.bytes as string, signature: (await other.signTransaction(fromBase64(r.json.bytes))).signature }))();
	ok((await call('/api/gas', { code, step: 'submit', bytes, signature, gasSignature: null })).status >= 400, 'a signature from another wallet is refused');
	ok((await call('/api/gas', { code: 'x'.repeat(32), action: 'end' })).status === 410, 'and so is a made-up code');
} finally {
	site.close();
}
console.log(`\nAll ${passed} checks passed. Gas account left: ${fmt((await holding(BOT_ADDRESS, SUI.type)).trading, SUI)}.`);
process.exit(0);
