import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_COUNTED, dashboardOf, profitOf } from './dashboard.js';
import { VIEW_TTL_MS, makeCode, makeViewCode, readCode, readViewCode } from './code.js';
import { memoryStore } from './store.js';
import type { Dashboard } from '../shared/dashboard.js';
import { DEEP, SUI } from '../shared/chain.js';

process.env.LINK_SECRET = 'test-secret-that-is-long-enough-0123456789'; // gitleaks:allow (test value)
const T0 = 1_766_400_000_000;
const ME = `0x${'ab'.repeat(32)}`;

// === Who may look ===

test('a view code names its chat for 24 hours', () => {
	const c = makeViewCode(42, T0);
	assert.deepEqual(readViewCode(c, T0 + VIEW_TTL_MS), { ok: true, chatId: 42, issuedAt: T0 });
	assert.deepEqual(readViewCode(c, T0 + VIEW_TTL_MS + 1000), { ok: false, why: 'expired' });
	const raw = Buffer.from(c, 'base64url');
	raw[7] ^= 1; // chat 42 becomes chat 43
	assert.deepEqual(readViewCode(raw.toString('base64url'), T0), { ok: false, why: 'forged' });
	for (const none of [undefined, '', 7, 'short']) assert.deepEqual(readViewCode(none, T0), { ok: false, why: 'malformed' });
});

test('a view code cannot link a wallet, and a link code cannot look', () => {
	assert.deepEqual(readCode(makeViewCode(42, T0), T0), { ok: false, why: 'forged' });
	assert.deepEqual(readViewCode(makeCode(42, T0), T0), { ok: false, why: 'forged' });
});

// === Profit ===

const buy = (sui: bigint, deep: bigint) => ({ kind: 'buy' as const, sui, deep, fee: 0n });
const sell = (sui: bigint, deep: bigint) => ({ kind: 'sell' as const, sui, deep, fee: 0n });

test('profit uses the average cost of the DEEP bought', () => {
	// 10 for 100 and 10 for 200: 15 each. Selling 10 for 180 makes 30, and 10 are left at 150.
	assert.deepEqual(profitOf([buy(100n, 10n), buy(200n, 10n), sell(180n, 10n)]), { sold: 30n, held: 10n, cost: 150n, outside: 0n });
});

test('DEEP that Weir never bought is not counted as profit', () => {
	assert.deepEqual(profitOf([sell(500n, 10n)]), { sold: 0n, held: 0n, cost: 0n, outside: 10n });
	// Half of this sale was bought through Weir, so half of what it paid counts: 100 against 80.
	assert.deepEqual(profitOf([buy(80n, 10n), sell(200n, 20n)]), { sold: 20n, held: 0n, cost: 0n, outside: 10n });
});

test('selling everything leaves no cost behind, whatever the rounding', () => {
	const p = profitOf([buy(100n, 3n), sell(33n, 1n), sell(33n, 1n), sell(33n, 1n)]);
	assert.deepEqual(p, { sold: -1n, held: 0n, cost: 0n, outside: 0n });
});

// === The whole answer ===

const limit = { allowanceId: '0x1', capId: '0x2', coinType: SUI.type, funder: ME, cap: 5_000n, spent: 5_000n, expiresAtMs: T0 + 1000 };
function setup(over: Record<string, unknown> = {}) {
	const store = memoryStore();
	const chain = {
		readConfig: async () => ({ live: true, feeBps: 50n }),
		limitsOf: async () => [limit],
		holding: async (_a: string, type: string) => (type === DEEP.type ? { total: 100n, trading: 40n, coins: 60n } : { total: 7n, trading: 5n, coins: 2n }),
		quoteSell: async (spend: bigint) => ({ spend, suiGross: spend * 2n, fee: 0n, suiOut: spend * 2n, deepUnfilled: 0n }),
		remaining: (l: typeof limit) => l.cap - l.spent,
		allowedKeys: async (all: string[]) => all.map((a) => [a]),
		seenOnChain: async () => ({ [ME]: 'classical' }),
		lofiOf: async () => null,
		signGift: async () => ({ digest: 'd', bytes: '', signature: '' }),
		sendGift: async () => 'paid',
		...over,
	};
	const d = { store, chain, now: () => T0 } as unknown as Parameters<typeof dashboardOf>[1];
	const trade = async (key: string, chatId: number, status: 'success' | 'unknown' | 'failed') => {
		await store.startTrade({ key, chatId, kind: 'buy', amount: 100n });
		await store.updateTrade(key, { status, digest: `D${key}`, ...(status === 'success' ? { result: { suiSpent: '100', suiRefunded: '10', fee: '1', deepReceived: '50', floor: '1' } } : {}) });
	};
	return { store, d, trade, read: async (id = 42) => (await dashboardOf(id, d)) as Dashboard };
}

test('a person sees their own trades and nobody else’s', async () => {
	const t = setup();
	await t.store.linkChat(42, ME);
	await t.trade('a', 42, 'success');
	await t.trade('b', 43, 'success');
	const v = await t.read();
	assert.deepEqual(v.trades.map((x) => x.id), ['a']);
	// A dashboard link that leaks can look, and must not carry anything that can act.
	assert.doesNotMatch(JSON.stringify(v), /\/(link|limit|cancel)\//);
	assert.deepEqual(await dashboardOf(43, t.d), { linked: false, atMs: T0 });
});

test('numbers add up: worth, open profit, and a used-up limit shows 0 left', async () => {
	const t = setup();
	await t.store.linkChat(42, ME);
	await t.trade('a', 42, 'success');
	await t.trade('u', 42, 'unknown');
	await t.trade('f', 42, 'failed');
	const v = await t.read();
	assert.equal(v.deepWorth, '200');
	assert.deepEqual(v.limit, { cap: '5000', left: '0', expiresAtMs: T0 + 1000 });
	// Bought 50 for 90; selling them pays 100 now.
	assert.deepEqual(v.profit, { sold: '0', open: '10', openDeep: '50', openCost: '90', outsideDeep: '0', unconfirmed: 1 });
	assert.equal(v.trades.find((x) => x.id === 'f')!.sui, null);
});

test('what cannot be read is null, never 0', async () => {
	const down = async () => {
		throw new Error('down');
	};
	const t = setup({ readConfig: down, limitsOf: down, holding: down, quoteSell: down });
	await t.store.linkChat(42, ME);
	await t.trade('a', 42, 'success');
	const v = await t.read();
	assert.deepEqual([v.trading, v.limit, v.sui, v.deep, v.deepWorth, v.profit!.open], [null, null, null, null, null, null]);
});

test('DEEP the order book cannot take has no value shown', async () => {
	const t = setup({ quoteSell: async (spend: bigint) => ({ spend, suiGross: 10n, fee: 0n, suiOut: 10n, deepUnfilled: spend / 2n }) });
	await t.store.linkChat(42, ME);
	assert.equal((await t.read()).deepWorth, null);
});

test('with too many trades to count, profit is unknown', async () => {
	const t = setup();
	await t.store.linkChat(42, ME);
	for (let i = 0; i <= MAX_COUNTED; i++) await t.trade(`t${i}`, 42, 'success');
	const v = await t.read();
	assert.equal(v.profit, null);
	assert.equal(v.trades.length, 50);
});

test('the wallet key status is on the page, and unknown when it cannot be read', async () => {
	const a = setup();
	await a.store.linkChat(42, ME);
	assert.equal((await a.read()).key?.status, 'upgrade');
	const b = setup({ allowedKeys: async () => { throw new Error('down'); } });
	await b.store.linkChat(42, ME);
	assert.equal((await b.read()).key, null);
});
