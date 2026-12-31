import { randomBytes } from 'node:crypto';
import { subscribe } from 'node:diagnostics_channel';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { Transaction } from '@mysten/sui/transactions';
import { fromKeychain } from './keychain.js';
import { FAKE_BOT_ID, fakeTelegram, gasKey, registerUnproven, seedFor, send, testUser } from './standin.js';

// Many people trading at the same moment, on Sui testnet: the enclave's code, real wallets with
// real limits, real DeepBook trades and the dev branch of the database. The hardware proof and
// Telegram are stand-ins (scripts/standin.ts), so Telegram's own sending limits are not measured.
//   pnpm stress 10 50 200   everyone in a group taps Buy at once; the last group then sells at once
//   pnpm stress --sweep     only bring back what an interrupted run left in the test wallets
// The test SUI comes from the test wallet and goes back to it at the end.

fromKeychain('DATABASE_URL', 'sui-tg-bot-database-url-dev');
// Neon's pooled address: the direct one runs out of connections in a rush (seen 2026-12-30).
process.env.DATABASE_URL = process.env.DATABASE_URL!.replace(/@(ep-[a-z0-9-]+?)(-pooler)?\./, '@$1-pooler.');
Object.assign(process.env, { LINK_SECRET: randomBytes(32).toString('hex'), PUBLIC_URL: 'https://bot.example' });

const args = process.argv.slice(2);
const groups = args.filter((a) => /^\d+$/.test(a)).map(Number);
const PEOPLE = Math.max(...groups, args.includes('--sweep') ? 200 : 0);
if (!(PEOPLE > 0 && PEOPLE <= 200)) throw new Error('Say how many people, up to 200: pnpm stress 10 50 200');
/** The smallest order the DEEP/SUI market takes is 10 DEEP, about 0.27 SUI (read 2026-12-30). */
const BUY = 300_000_000n;
const CHAT0 = 920_000_000 + Math.floor(Math.random() * 10_000) * 1_000;

const telegram = await fakeTelegram();
const { sent } = telegram;
const { client, holding, limitsOf, readConfig } = await import('../server/chain.js');
const { runBot } = await import('../enclave/run.js');
const { chatTag } = await import('../server/chat.js');
const { makeCode, makeViewCode } = await import('../server/code.js');
const { liveChain, liveStore } = await import('../server/deps.js');
const { DAY_MS, DEEP, SUI, limitTransaction } = await import('../shared/chain.js');
const store = liveStore();
const { neon } = await import('@neondatabase/serverless');
const sql = neon(process.env.DATABASE_URL!);

const people = Array.from({ length: PEOPLE }, (_, i) => {
	const key = Ed25519Keypair.fromSecretKey(seedFor(`stress ${i}`));
	return { key, address: key.toSuiAddress(), chat: CHAT0 + i, panel: 0 };
});
type Person = (typeof people)[number];

// === Measuring ===

let calls = 0;
const refused = new Map<number, number>();
const toSui = (r: any) => String(r?.origin ?? '').includes('sui.io');
subscribe('undici:request:create', (m: any) => void (toSui(m.request) && calls++));
subscribe('undici:request:headers', (m: any) => {
	const code = m.response.statusCode;
	if (toSui(m.request) && code >= 400) refused.set(code, (refused.get(code) ?? 0) + 1);
});
let beat = Date.now();
let slept = 0;
setInterval(() => {
	if (Date.now() - beat > 10_000) slept += Date.now() - beat;
	beat = Date.now();
}, 1_000).unref();
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const at = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] ?? NaN;
const spread = (ms: number[]) => {
	const s = ms.filter(Number.isFinite).sort((a, b) => a - b);
	return s.length ? `half within ${secs(at(s, 0.5))}, 95% within ${secs(at(s, 0.95))}, slowest ${secs(s.at(-1)!)}` : 'none';
};

/** Runs a job for each person, a few at a time. Returns what failed. */
async function each(list: Person[], job: (p: Person) => Promise<void>, width = 20) {
	const left = [...list];
	const failed: string[] = [];
	await Promise.all(
		Array.from({ length: width }, async () => {
			for (let p = left.shift(); p; p = left.shift()) {
				for (let tries = 1; ; tries++) {
					try {
						await job(p);
						break;
					} catch (e) {
						if (tries < 4) await new Promise((r) => setTimeout(r, 500 * tries));
						else {
							failed.push(`${p.chat - CHAT0}: ${e instanceof Error ? e.message : e}`);
							break;
						}
					}
				}
			}
		}),
	);
	return failed;
}

/** Signed by the person, with the network fee paid by the test gas account. */
async function signFor(p: Person, tx: Transaction) {
	tx.setSender(p.address);
	tx.setGasOwner(gasKey.toSuiAddress());
	tx.setGasPayment([]);
	const bytes = await tx.build({ client: client() });
	const signatures = (await Promise.all([p.key, gasKey].map((k) => k.signTransaction(bytes)))).map((s) => s.signature);
	const r = await client().core.executeTransaction({ transaction: bytes, signatures });
	const t = r.Transaction ?? r.FailedTransaction!;
	if (!t.status.success) throw new Error(t.status.error?.message ?? 'failed');
	await client().core.waitForTransaction({ digest: t.digest, timeout: 20_000 });
}

/** Ends the limits and brings every coin back to the test wallet. */
async function sweep() {
	const home = testUser.toSuiAddress();
	const failed = await each(people, async (p) => {
		const [limits, sui, deep] = await Promise.all([limitsOf(p.address), holding(p.address, SUI.type), holding(p.address, DEEP.type)]);
		const back = [{ type: SUI.type, amount: sui.trading }, { type: DEEP.type, amount: deep.trading }].filter((b) => b.amount > 0n);
		if (!limits.length && !back.length) return;
		const tx = new Transaction();
		for (const l of limits) tx.moveCall({ target: '0x2::allowance::revoke', typeArguments: [`0x2::balance::Balance<${l.coinType}>`], arguments: [tx.object(l.capId), tx.object(l.allowanceId)] });
		for (const b of back) {
			const coin = tx.moveCall({ target: '0x2::coin::redeem_funds', typeArguments: [b.type], arguments: [tx.withdrawal({ amount: b.amount, type: b.type })] });
			tx.transferObjects([coin], home);
		}
		await signFor(p, tx);
	});
	console.log(failed.length ? `NOT brought back from ${failed.length} wallets; run pnpm stress --sweep\n  ${failed.slice(0, 5).join('\n  ')}` : 'Every test wallet is empty again.');
}

if (args.includes('--sweep')) {
	await sweep();
	process.exit(0);
}

// === Setting up ===

const buysOf = (i: number) => groups.filter((n) => i < n).length;
const need = people.reduce((sum, _, i) => sum + BUY * BigInt(buysOf(i)), 0n);
const [purse, gasBefore] = await Promise.all([holding(testUser.toSuiAddress(), SUI.type), holding(gasKey.toSuiAddress(), SUI.type)]);
/** Measured: 0.0162 SUI to set a limit, 0.0043 for a trade. Rounded up. */
const gasNeed = BigInt(PEOPLE) * 30_000_000n + BigInt(groups.reduce((a, b) => a + b, PEOPLE)) * 8_000_000n;
const gasTopUp = gasBefore.trading < gasNeed ? gasNeed - gasBefore.trading : 0n;
if (purse.coins < need + gasTopUp + 20_000_000n) {
	console.log(`The test wallet ${testUser.toSuiAddress()} has ${Number(purse.coins) / 1e9} test SUI and this needs ${Number(need + gasTopUp) / 1e9 + 0.02}.`);
	process.exit(1);
}
if (gasTopUp) {
	const tx = new Transaction();
	tx.moveCall({ target: '0x2::coin::send_funds', typeArguments: [SUI.type], arguments: [tx.splitCoins(tx.gas, [gasTopUp]), tx.pure.address(gasKey.toSuiAddress())] });
	await send(tx, testUser);
}

const bot = await runBot({
	botId: FAKE_BOT_ID,
	gas: gasKey,
	register: async (b, gas) => void (await registerUnproven(b, gas)),
	deps: { store, chain: liveChain, site: 'https://bot.example', code: makeCode, viewCode: makeViewCode },
	log: (l) => console.log(`    enclave: ${l}`),
});

const press = (p: Person, data: string) => telegram.push({ callback_query: { id: `cb${randomBytes(6).toString('hex')}`, data, message: { message_id: p.panel, chat: { id: p.chat, type: 'private' } } } });

/** Everyone asks for a panel at once, as after an announcement. */
async function panels(list: Person[]) {
	const from = sent.length;
	const t0 = Date.now();
	const c0 = calls;
	let last = 0;
	for (const p of list) last = telegram.push({ message: { message_id: telegram.newMessageId(), text: '/balance', chat: { id: p.chat, type: 'private' } } });
	while (bot.taken() < last) await new Promise((r) => setTimeout(r, 10));
	await bot.idle();
	const took: number[] = [];
	for (const p of list) {
		const m = sent.slice(from).filter((s) => s.chat_id === p.chat && s.method === 'sendMessage' && s.buttons.some((b) => /^p:/.test(b.callback_data ?? ''))).at(-1);
		p.panel = m?.message_id ?? 0;
		took.push(m ? m.at - t0 : NaN);
	}
	console.log(`  panels: ${took.filter(Number.isFinite).length} of ${list.length}, ${spread(took)} (${((calls - c0) / list.length).toFixed(1)} calls to Sui each)`);
}

/** Everyone taps the same button in the same moment. */
async function rush(list: Person[], kind: 'buy' | 'sell') {
	const label = kind === 'buy' ? /^p:b:/ : /^p:s:/;
	const from = sent.length;
	const t0 = Date.now();
	const c0 = calls;
	let last = 0;
	let missing = 0;
	for (const p of list) {
		const b = telegram.shown.get(p.panel)?.filter((x) => label.test(x.callback_data ?? '')).at(-1);
		if (b) last = press(p, b.callback_data!);
		else missing++;
	}
	while (bot.taken() < last) await new Promise((r) => setTimeout(r, 10));
	await bot.idle();
	const wall = Date.now() - t0;
	const mine = sent.slice(from);
	const heard = list.map((p) => (mine.find((s) => s.chat_id === p.chat && /^(Buying|Selling) /.test(s.text ?? ''))?.at ?? NaN) - t0);
	const receipts = list.map((p) => (mine.find((s) => s.chat_id === p.chat && s.message_id === p.panel && /^(Bought|Sold) /.test(s.text ?? ''))?.at ?? NaN) - t0);
	const rows = (await sql.query('select chat_id, status, error, digest from trades where chat_id between $1 and $2 and kind = $3 and created_at > $4', [CHAT0, CHAT0 + PEOPLE, kind, new Date(t0 - 2_000).toISOString()])) as { chat_id: string; status: string; error: string | null; digest: string | null }[];
	const count = new Map<string, number>();
	for (const r of rows) {
		const k = r.status === 'success' ? 'success' : `${r.status}: ${r.error ?? ''}${r.digest ? ' (sent)' : ' (not sent)'}`;
		count.set(k, (count.get(k) ?? 0) + 1);
	}
	const twice = rows.length - new Set(rows.map((r) => r.chat_id)).size;
	console.log(`  ${kind}: ${count.get('success') ?? 0} of ${list.length} traded, all finished after ${secs(wall)}`);
	console.log(`    "${kind === 'buy' ? 'Buying' : 'Selling'}…" shown: ${spread(heard)}`);
	console.log(`    receipt shown: ${spread(receipts)} (${((calls - c0) / list.length).toFixed(1)} calls to Sui each)`);
	for (const [k, n] of count) if (k !== 'success') console.log(`    ${n} × ${k}`);
	if (missing) console.log(`    ${missing} had no ${kind} button to tap`);
	if (rows.length + missing !== list.length) console.log(`    ${list.length - rows.length - missing} taps made no trade row`);
	if (twice) console.log(`    PROBLEM: ${twice} chats traded twice`);
	if (refused.size) console.log(`    Sui answered with errors so far: ${[...refused].map(([c, n]) => `${n} × HTTP ${c}`).join(', ')}`);
}

let failure: unknown;
try {
	console.log(`${PEOPLE} people, ${Number(BUY) / 1e9} test SUI a buy`);
	const tx = new Transaction();
	const coins = tx.splitCoins(tx.gas, people.map((_, i) => BUY * BigInt(buysOf(i))));
	people.forEach((p, i) => tx.moveCall({ target: '0x2::coin::send_funds', typeArguments: [SUI.type], arguments: [coins[i]!, tx.pure.address(p.address)] }));
	await send(tx, testUser);
	const spender = (await readConfig()).bot!;
	const t = Date.now();
	const failed = await each(people, async (p) => {
		await store.linkChat(p.chat, p.address);
		await store.rememberKeys({ [p.address]: 'classical' }); // as linking does, so the panel needn't look it up
		await store.setButtons(p.chat, { buy: [BUY], sell: [100] });
		const [limits, salt] = await Promise.all([limitsOf(p.address), store.saltOf(p.chat)]);
		if (limits.some((l) => l.chatTag === chatTag(p.chat, salt))) return; // set by a try whose answer was lost
		await signFor(p, limitTransaction({ sender: p.address, bot: spender, chatTag: chatTag(p.chat, salt), depositMist: 0n, capMist: BUY * 10n, expiresAtMs: Date.now() + DAY_MS, replace: limits }));
	});
	if (failed.length) throw new Error(`${failed.length} limits not set: ${failed[0]}`);
	console.log(`Every wallet has its limit (${secs(Date.now() - t)})`);

	for (const n of groups) {
		console.log(`\n${n} at once`);
		await panels(people.slice(0, n));
		await rush(people.slice(0, n), 'buy');
	}
	const all = people.slice(0, groups.at(-1));
	console.log(`\n${all.length} selling at once`);
	await panels(all);
	await rush(all, 'sell');
} catch (e) {
	failure = e;
} finally {
	bot.stop();
	console.log('');
	await sweep();
	// Only this run's chats, which no real chat can share.
	for (const table of ['trades', 'chat_salts', 'notices', 'chats']) await sql.query(`delete from ${table} where chat_id between $1 and $2`, [CHAT0, CHAT0 + PEOPLE - 1]);
	await sql.query('delete from wallet_keys where address = any($1)', [people.map((p) => p.address)]);
	const [after, gasAfter] = await Promise.all([holding(testUser.toSuiAddress(), SUI.type), holding(gasKey.toSuiAddress(), SUI.type)]);
	console.log(`Cost: ${(Number(purse.total + gasBefore.total - after.total - gasAfter.total) / 1e9).toFixed(3)} test SUI in all (fees, spread, network)`);
}
if (slept) console.log(`THROW THIS RUN AWAY: this computer stopped for ${secs(slept)} in the middle of it.`);
if (failure) console.error('\nFAILED', failure);
process.exit(failure ? 1 : 0);
