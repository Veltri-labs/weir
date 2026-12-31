import { bcs } from '@mysten/sui/bcs';
import type { SuiClientTypes } from '@mysten/sui/client';
import { GrpcWebFetchTransport, SuiGrpcClient } from '@mysten/sui/grpc';
import type { Keypair } from '@mysten/sui/cryptography';
import { Transaction } from '@mysten/sui/transactions';
import { normalizeStructTag, normalizeSuiAddress, parseStructTag } from '@mysten/sui/utils';
import {
	APP_TYPE,
	CONFIG_ID,
	DEEP,
	DEEP_SUI_POOL,
	DEEPBOOK_PKG,
	GRPC_URL,
	LIMIT_NAME,
	NETWORK,
	PKG,
	PRICE_OBJECTS,
	isChatTag,
	SUI,
	sameAddress,
	sameType,
	type ExistingLimit,
} from '../shared/chain.js';
import { pooledFetch } from './net.js';
import { patient } from './share.js';

// Everything the bot reads from and writes to the chain. Reads that fail throw: the caller shows
// "unknown", never 0. Trades are built here, signed with the bot key, and their results are read
// back from the contract's own events (measured on chain, not taken from the request). Every
// trade carries the two Pyth price objects the contract checks it against.

const ask = patient(pooledFetch);
let _client: SuiGrpcClient | null = null;
export const client = () =>
	(_client ??= new SuiGrpcClient({
		network: NETWORK,
		transport: new GrpcWebFetchTransport({
			baseUrl: GRPC_URL,
			fetch: ask as unknown as typeof fetch,
		}),
	}));

export type Signers = {
	/** Made by the enclave when it started. It exists nowhere else. */
	bot: Keypair;
	/** Pays network fees and nothing else. No limit names it, so losing it risks only its own SUI. */
	gas: Keypair;
};
let _signers: Signers | null = null;
export const useSigners = (s: Signers) => void (_signers = s);
function signers(): Signers {
	if (!_signers) throw new Error('Only the enclave can trade');
	return _signers;
}

// === On-chain layouts ===

const TypeName = bcs.struct('TypeName', { name: bcs.string() });
const Window = bcs.enum('Window', { PeriodicMs: bcs.u64(), CalendarMonths: bcs.u8() });
const RateLimit = bcs.enum('RateLimit', {
	Windowed: bcs.struct('Windowed', { limit: bcs.u256(), spent: bcs.u256(), anchor_ms: bcs.option(bcs.u64()), index: bcs.u64(), window: Window }),
});
const Settings = bcs.struct('Settings', {
	funder: bcs.Address,
	spender: bcs.option(bcs.Address),
	app: bcs.option(TypeName),
	lifetime_cap: bcs.option(bcs.u256()),
	start_timestamp_ms: bcs.option(bcs.u64()),
	expiration_timestamp_ms: bcs.option(bcs.u64()),
	rate_limit: bcs.option(RateLimit),
	name: bcs.string(),
});
const AllowanceBcs = bcs.struct('Allowance', { id: bcs.Address, settings: Settings, current_spend: bcs.u256() });
const CapBcs = bcs.struct('AllowanceCap', { id: bcs.Address, allowance: bcs.Address });
const MarketBcs = bcs.struct('Market', {
	base: TypeName,
	base_decimals: bcs.u8(),
	base_feed: bcs.vector(bcs.u8()),
	sui_feed: bcs.vector(bcs.u8()),
	max_slippage_bps: bcs.u64(),
});
const Bytes = bcs.vector(bcs.u8());
const CodeBcs = bcs.struct('Code', { pcr0: Bytes, pcr1: Bytes, pcr2: Bytes });
const ChangeBcs = bcs.enum('Change', { Code: CodeBcs, List: bcs.struct('List', { pool: bcs.Address, market: MarketBcs }), Upgrade: Bytes });
const PendingBcs = bcs.struct('Pending', { change: ChangeBcs, ready_at_ms: bcs.u64() });
const UpgradeCapBcs = bcs.struct('UpgradeCap', { id: bcs.Address, package: bcs.Address, version: bcs.u64(), policy: bcs.u8() });
const ConfigBcs = bcs.struct('Config', {
	id: bcs.Address,
	version: bcs.u64(),
	status: bcs.enum('Status', { Setup: null, Live: null, Paused: null }),
	bot: bcs.option(bcs.Address),
	proved_at_ms: bcs.u64(),
	code: bcs.option(CodeBcs),
	treasury: bcs.Address,
	fee_bps: bcs.u64(),
	max_price_age_secs: bcs.u64(),
	max_conf_bps: bcs.u64(),
	markets: bcs.struct('VecMap', { contents: bcs.vector(bcs.struct('Entry', { key: bcs.Address, value: MarketBcs })) }),
	delay_ms: bcs.u64(),
	next_change: bcs.u64(),
	pending: bcs.struct('VecMap', { contents: bcs.vector(bcs.struct('Entry', { key: bcs.u64(), value: PendingBcs })) }),
	upgrade_cap: bcs.option(UpgradeCapBcs),
});
const I64 = bcs.struct('I64', { negative: bcs.bool(), magnitude: bcs.u64() });
const PythPrice = bcs.struct('Price', { price: I64, conf: bcs.u64(), expo: I64, timestamp: bcs.u64() });
const PriceInfoObjectBcs = bcs.struct('PriceInfoObject', {
	id: bcs.Address,
	price_info: bcs.struct('PriceInfo', {
		attestation_time: bcs.u64(),
		arrival_time: bcs.u64(),
		price_feed: bcs.struct('PriceFeed', {
			price_identifier: bcs.struct('PriceIdentifier', { bytes: bcs.vector(bcs.u8()) }),
			price: PythPrice,
			ema_price: PythPrice,
		}),
	}),
});
export const LimitSetEventBcs = bcs.struct('LimitSetEvent', { funder: bcs.Address, coin: TypeName, lifetime_cap: bcs.u256(), expires_at_ms: bcs.u64(), name: bcs.string() });
export const BoughtEventBcs = bcs.struct('BoughtEvent', {
	funder: bcs.Address,
	allowance_id: bcs.Address,
	pool_id: bcs.Address,
	base: TypeName,
	sui_spent: bcs.u64(),
	fee: bcs.u64(),
	sui_refunded: bcs.u64(),
	base_received: bcs.u64(),
	floor: bcs.u64(),
});
export const SoldEventBcs = bcs.struct('SoldEvent', {
	funder: bcs.Address,
	allowance_id: bcs.Address,
	pool_id: bcs.Address,
	base: TypeName,
	base_spent: bcs.u64(),
	base_refunded: bcs.u64(),
	sui_gross: bcs.u64(),
	fee: bcs.u64(),
	sui_received: bcs.u64(),
	floor: bcs.u64(),
});
export const eventType = (name: string) => normalizeStructTag(`${PKG}::trade::${name}`);

// TypeName strings have no 0x prefix.
const typeNameIs = (name: string, type: string) => sameType(`0x${name}`, type);

// === Reads ===

export type Market = { poolId: string; baseDecimals: number; baseFeed: string; suiFeed: string; maxSlippageBps: bigint };
/** A change to the enclave's code, the markets or the contract, waiting in public. */
export type PendingChange = { number: number; kind: 'code' | 'market' | 'upgrade'; readyAtMs: number };
export type BotConfig = {
	live: boolean;
	/** The enclave that proved itself last. Null while none has. */
	bot: string | null;
	feeBps: bigint;
	maxPriceAgeSecs: number;
	markets: Market[];
	/** PCR0 of the approved enclave image. */
	code: string | null;
	delayMs: number;
	pending: PendingChange[];
};

const hex = (bytes: number[]) => `0x${bytes.map((b) => b.toString(16).padStart(2, '0')).join('')}`;

export async function readConfig(): Promise<BotConfig> {
	const { object } = await client().core.getObject({ objectId: CONFIG_ID, include: { content: true } });
	const c = ConfigBcs.parse(object.content);
	return {
		live: c.status.$kind === 'Live',
		bot: c.bot && normalizeSuiAddress(c.bot),
		feeBps: BigInt(c.fee_bps),
		maxPriceAgeSecs: Number(c.max_price_age_secs),
		markets: c.markets.contents.map(({ key, value: m }) => ({
			poolId: normalizeSuiAddress(key),
			baseDecimals: m.base_decimals,
			baseFeed: hex(m.base_feed),
			suiFeed: hex(m.sui_feed),
			maxSlippageBps: BigInt(m.max_slippage_bps),
		})),
		code: c.code && hex(c.code.pcr0),
		delayMs: Number(c.delay_ms),
		pending: c.pending.contents.map(({ key, value }) => ({ number: Number(key), kind: ({ Code: 'code', List: 'market', Upgrade: 'upgrade' } as const)[value.change.$kind], readyAtMs: Number(value.ready_at_ms) })),
	};
}

export type OraclePrice = { objectId: string; feed: string; value: bigint; expo: number; conf: bigint; publishedSecs: number };

/** A Pyth price object as stored on chain. The contract checks feed, age and confidence again. */
export async function readPrice(objectId: string): Promise<OraclePrice> {
	const { object } = await client().core.getObject({ objectId, include: { content: true } });
	const p = PriceInfoObjectBcs.parse(object.content).price_info.price_feed;
	const signed = (i: { negative: boolean; magnitude: string }) => (i.negative ? -1n : 1n) * BigInt(i.magnitude);
	return {
		objectId,
		feed: hex(p.price_identifier.bytes),
		value: signed(p.price.price),
		expo: Number(signed(p.price.expo)),
		conf: BigInt(p.price.conf),
		publishedSecs: Number(p.price.timestamp),
	};
}

/** Time left for signing and sending once prices have been read. */
export const PRICE_SEND_MARGIN_SECS = 10;

export type TradePrices = { base: OraclePrice; sui: OraclePrice };

/**
 * The listed market for DEEP/SUI and its two price objects, if both are young enough to still
 * pass the contract's age check when the trade lands. Otherwise a reason, and nothing is sent.
 */
export type PriceCheck = { ok: true; prices: TradePrices } | { ok: false; error: string };

export async function tradePrices(nowSecs = Math.floor(Date.now() / 1000), known?: BotConfig): Promise<PriceCheck> {
	const config = known ?? (await readConfig());
	const market = config.markets.find((m) => sameAddress(m.poolId, DEEP_SUI_POOL));
	if (!market) return { ok: false, error: 'DEEP is not a listed market right now. Nothing was spent.' };
	const baseId = PRICE_OBJECTS[market.baseFeed];
	const suiId = PRICE_OBJECTS[market.suiFeed];
	if (!baseId || !suiId) return { ok: false, error: 'This market uses a price feed the bot does not know. Nothing was spent.' };
	const [base, sui] = await Promise.all([readPrice(baseId), readPrice(suiId)]);
	if (base.feed !== market.baseFeed || sui.feed !== market.suiFeed) return { ok: false, error: 'A price object does not match its feed. Nothing was spent.' };
	const oldest = Math.min(base.publishedSecs, sui.publishedSecs);
	if (nowSecs - oldest >= config.maxPriceAgeSecs - PRICE_SEND_MARGIN_SECS) {
		return { ok: false, error: 'The price feed has not updated for a moment. Nothing was spent. Try again in a minute.' };
	}
	return { ok: true, prices: { base, sui } };
}

export type Limit = ExistingLimit & {
	funder: string;
	cap: bigint;
	spent: bigint;
	expiresAtMs: number;
	/** Who can spend it now: the current bot, or the one from before the last restart. */
	spender: string;
	/** The chat the user signed it for. Check it before trading (chatTag in server/chat.ts). */
	chatTag: string;
};

export const remaining = (l: Limit) => (l.cap > l.spent ? l.cap - l.spent : 0n);
export const isActive = (l: Limit, now = Date.now()) => l.expiresAtMs > now && remaining(l) > 0n;

/** The wallet's limits for this contract, any coin and any chat. */
export async function limitsOf(owner: string): Promise<Limit[]> {
	const caps: { id: string; allowance: string }[] = [];
	let cursor: string | null = null;
	do {
		const page: SuiClientTypes.ListOwnedObjectsResponse<{ content: true }> = await client().core.listOwnedObjects({ owner, type: '0x2::allowance::AllowanceCap', include: { content: true }, cursor, limit: 50 });
		for (const o of page.objects) caps.push(CapBcs.parse(o.content));
		cursor = page.hasNextPage ? page.cursor : null;
	} while (cursor);
	if (!caps.length) return [];

	const { objects } = await client().core.getObjects({ objectIds: caps.map((c) => c.allowance), include: { content: true } });
	const limits: Limit[] = [];
	objects.forEach((o, i) => {
		if (o instanceof Error) return; // revoked or not found
		const a = AllowanceBcs.parse(o.content);
		const s = a.settings;
		const coinType = coinOfAllowance(o.type);
		if (!coinType || !s.app || !typeNameIs(s.app.name, APP_TYPE)) return;
		if (!s.spender || !sameAddress(s.funder, owner)) return;
		const chatTag = s.name.startsWith(LIMIT_NAME) ? s.name.slice(LIMIT_NAME.length) : '';
		if (s.lifetime_cap === null || s.expiration_timestamp_ms === null || !isChatTag(chatTag)) return; // our contract never issues these
		limits.push({
			allowanceId: normalizeSuiAddress(a.id),
			capId: normalizeSuiAddress(caps[i].id),
			coinType: normalizeStructTag(coinType),
			funder: normalizeSuiAddress(s.funder),
			cap: BigInt(s.lifetime_cap),
			spent: BigInt(a.current_spend),
			expiresAtMs: Number(s.expiration_timestamp_ms),
			spender: normalizeSuiAddress(s.spender),
			chatTag,
		});
	});
	return limits;
}

// 0x2::allowance::Allowance<0x2::balance::Balance<C>> -> C
function coinOfAllowance(type: string): string | null {
	const outer = parseStructTag(type);
	const inner = outer.typeParams[0];
	if (outer.module !== 'allowance' || outer.name !== 'Allowance' || typeof inner !== 'object' || inner.name !== 'Balance') return null;
	const coin = inner.typeParams[0];
	return typeof coin === 'object' ? normalizeStructTag(coin) : null;
}

/** The limit trades should use for this coin: active, the latest end date first. */
export function pickLimit(limits: Limit[], coinType: string, now = Date.now()): Limit | null {
	return limits.filter((l) => sameType(l.coinType, coinType) && isActive(l, now)).sort((a, b) => b.expiresAtMs - a.expiresAtMs)[0] ?? null;
}

export type Holding = { total: bigint; trading: bigint; coins: bigint };

export async function holding(owner: string, coinType: string): Promise<Holding> {
	const { balance } = await client().core.getBalance({ owner, coinType });
	return { total: BigInt(balance.balance), trading: BigInt(balance.addressBalance), coins: BigInt(balance.coinBalance) };
}

// === Quotes (simulated against the live order book; nothing is signed) ===

async function simulateU64s(build: (tx: Transaction) => void): Promise<bigint[]> {
	const tx = new Transaction();
	tx.setSender(normalizeSuiAddress('0x0'));
	build(tx);
	const r = await client().core.simulateTransaction({ transaction: tx, include: { commandResults: true }, checksEnabled: false });
	if (r.$kind !== 'Transaction') throw new Error('Quote failed');
	const out = r.commandResults?.at(-1)?.returnValues ?? [];
	return out.map((v) => BigInt(bcs.u64().parse(v.bcs)));
}

export type BuyQuote = { spend: bigint; fee: bigint; deepOut: bigint; suiUnfilled: bigint };
export type SellQuote = { spend: bigint; suiGross: bigint; fee: bigint; suiOut: bigint; deepUnfilled: bigint };

export async function quoteBuy(spendMist: bigint, feeBps: bigint): Promise<BuyQuote> {
	const fee = (spendMist * feeBps) / 10_000n;
	const [deepOut, suiUnfilled] = await simulateU64s((tx) =>
		tx.moveCall({
			target: `${DEEPBOOK_PKG}::pool::get_base_quantity_out`,
			typeArguments: [DEEP.type, SUI.type],
			arguments: [tx.object(DEEP_SUI_POOL), tx.pure.u64(spendMist - fee), tx.object.clock()],
		}),
	);
	return { spend: spendMist, fee, deepOut, suiUnfilled };
}

export async function quoteSell(spendDeep: bigint, feeBps: bigint): Promise<SellQuote> {
	const [deepUnfilled, suiGross] = await simulateU64s((tx) =>
		tx.moveCall({
			target: `${DEEPBOOK_PKG}::pool::get_quote_quantity_out`,
			typeArguments: [DEEP.type, SUI.type],
			arguments: [tx.object(DEEP_SUI_POOL), tx.pure.u64(spendDeep), tx.object.clock()],
		}),
	);
	const fee = (suiGross * feeBps) / 10_000n;
	return { spend: spendDeep, suiGross, fee, suiOut: suiGross - fee, deepUnfilled };
}

export const withSlippage = (out: bigint, bps: bigint) => (out * (10_000n - bps)) / 10_000n;

// === Trades (signed by the bot) ===

/** `floor` is the least the contract would accept at the Pyth price: DEEP for a buy, SUI before the fee for a sell. */
export type Bought = { kind: 'buy'; suiSpent: bigint; fee: bigint; suiRefunded: bigint; deepReceived: bigint; floor: bigint };
export type Sold = { kind: 'sell'; deepSpent: bigint; deepRefunded: bigint; suiGross: bigint; fee: bigint; suiReceived: bigint; floor: bigint };
export type TradeOutcome =
	| { status: 'success'; digest: string; result: Bought | Sold }
	| { status: 'failed'; digest: string; error: string }
	/** Sent, but we could not see how it ended. Never retried automatically: it may have worked. */
	| { status: 'unknown'; digest: string; error: string };

/**
 * Fees come from the gas account's address balance, not from its coins: a coin can be in only one
 * transaction at a time, and several chats trade at once.
 */
function gasFromBalance(tx: Transaction) {
	tx.setGasOwner(signers().gas.toSuiAddress());
	tx.setGasPayment([]);
}

const MOVES_PER_TX = 100;

/**
 * Points limits from before a restart at this enclave's key. The contract lets anyone ask and
 * can choose no other address, so the gas account sends it and the user signs nothing. It can't be
 * part of the trade: the chain checks who may spend a limit before it runs anything.
 */
export async function moveLimits(limits: Limit[]): Promise<void> {
	const bot = signers().bot.toSuiAddress();
	const old = limits.filter((l) => !sameAddress(l.spender, bot));
	for (let i = 0; i < old.length; i += MOVES_PER_TX) {
		const tx = new Transaction();
		tx.setSender(signers().gas.toSuiAddress());
		gasFromBalance(tx);
		for (const l of old.slice(i, i + MOVES_PER_TX)) {
			tx.moveCall({ target: `${PKG}::trade::follow_bot`, typeArguments: [`0x2::balance::Balance<${l.coinType}>`], arguments: [tx.object(CONFIG_ID), tx.object(l.allowanceId)] });
		}
		const r = await client().core.signAndExecuteTransaction({ transaction: tx, signer: signers().gas });
		if (r.$kind !== 'Transaction') throw new Error(r.FailedTransaction.status.error?.message ?? 'Could not move the limit');
		await settled(r.Transaction.digest);
	}
}

function tradeTx(kind: 'buy' | 'sell', limit: Limit, amount: bigint, minOut: bigint, prices: TradePrices): Transaction {
	const tx = new Transaction();
	const bot = signers().bot.toSuiAddress();
	tx.setSender(bot);
	gasFromBalance(tx);
	const withdrawal = tx.withdrawal({ from: 'allowance', allowance: limit.allowanceId, funder: limit.funder, amount, type: limit.coinType });
	tx.moveCall({
		target: `${PKG}::trade::${kind}`,
		typeArguments: [DEEP.type],
		arguments: [
			tx.object(CONFIG_ID),
			tx.object(limit.allowanceId),
			withdrawal,
			tx.object(DEEP_SUI_POOL),
			tx.object(prices.base.objectId),
			tx.object(prices.sui.objectId),
			tx.pure.u64(minOut),
			tx.object.clock(),
		],
	});
	return tx;
}

function parseOutcome(kind: 'buy' | 'sell', events: { eventType: string; bcs: Uint8Array }[]): Bought | Sold | null {
	if (kind === 'buy') {
		const e = events.find((x) => sameType(x.eventType, eventType('BoughtEvent')));
		if (!e) return null;
		const b = BoughtEventBcs.parse(e.bcs);
		return { kind, suiSpent: BigInt(b.sui_spent), fee: BigInt(b.fee), suiRefunded: BigInt(b.sui_refunded), deepReceived: BigInt(b.base_received), floor: BigInt(b.floor) };
	}
	const e = events.find((x) => sameType(x.eventType, eventType('SoldEvent')));
	if (!e) return null;
	const s = SoldEventBcs.parse(e.bcs);
	return {
		kind,
		deepSpent: BigInt(s.base_spent),
		deepRefunded: BigInt(s.base_refunded),
		suiGross: BigInt(s.sui_gross),
		fee: BigInt(s.fee),
		suiReceived: BigInt(s.sui_received),
		floor: BigInt(s.floor),
	};
}

/**
 * Builds, signs and sends one trade. `onDigest` runs before anything is sent, so the caller can
 * record the digest first: if the process dies mid-send, the trade can still be looked up.
 */
/** Waits until a transaction is indexed, so balances and limits read next include it. Never throws. */
export async function settled(digest: string): Promise<void> {
	if (!digest) return;
	await client().core.waitForTransaction({ digest, timeout: 20_000 }).catch(() => {});
}

export async function runTrade(
	kind: 'buy' | 'sell',
	limit: Limit,
	amount: bigint,
	/** The least the user must get. A promise lets the quote run while the prices are read. */
	minOut: bigint | Promise<bigint>,
	onDigest: (digest: string) => Promise<void>,
	opts: {
		/** The config the caller just read, to save reading it again. */
		config?: BotConfig;
		/** A price read the caller already started. */
		prices?: Promise<PriceCheck>;
		/** false: return as soon as the chain answers; call `settled` before reading balances. */
		wait?: boolean;
	} = {},
): Promise<TradeOutcome> {
	let bytes: Uint8Array;
	let tx: Transaction;
	try {
		// Fail closed: a price too old to pass the contract's check is not worth sending.
		const [p, least] = await Promise.all([opts.prices ?? tradePrices(undefined, opts.config), minOut]);
		if (!p.ok) return { status: 'failed', digest: '', error: p.error };
		await moveLimits([limit]);
		tx = tradeTx(kind, limit, amount, least, p.prices);
		bytes = await tx.build({ client: client() });
	} catch (e) {
		// Failed before signing: nothing was sent.
		return { status: 'failed', digest: '', error: errorText(e) };
	}
	const digest = await tx.getDigest();
	await onDigest(digest);
	const signatures = (await Promise.all([signers().bot, signers().gas].map((k) => k.signTransaction(bytes)))).map((s) => s.signature);
	try {
		const r = await client().core.executeTransaction({ transaction: bytes, signatures, include: { events: true } });
		if (opts.wait !== false) await settled(digest);
		return outcomeOf(kind, r as Done);
	} catch (e) {
		return checkTrade(kind, digest, errorText(e));
	}
}

type Done = { $kind: 'Transaction' | 'FailedTransaction'; Transaction?: Tx; FailedTransaction?: Tx };
type Tx = { digest: string; status: { success: boolean; error: { message?: string } | null }; events?: { eventType: string; bcs: Uint8Array }[]; transaction?: { sender?: string } };

function outcomeOf(kind: 'buy' | 'sell', r: Done): TradeOutcome {
	const t = (r.Transaction ?? r.FailedTransaction)!;
	if (r.$kind !== 'Transaction' || !t.status.success) {
		return { status: 'failed', digest: t.digest, error: errorText(t.status.error?.message ?? 'The chain rejected the trade') };
	}
	const result = parseOutcome(kind, t.events ?? []);
	if (!result) return { status: 'unknown', digest: t.digest, error: 'Trade succeeded but its event was not found' };
	return { status: 'success', digest: t.digest, result };
}

/** Looks a sent trade up by digest. Anything we can't confirm stays 'unknown'. */
export async function checkTrade(kind: 'buy' | 'sell', digest: string, why = 'Still checking'): Promise<TradeOutcome> {
	try {
		const r = await client().core.waitForTransaction({ digest, include: { events: true }, timeout: 15_000 });
		return outcomeOf(kind, r as Done);
	} catch {
		return { status: 'unknown', digest, error: why };
	}
}

// === Checking transactions the user signed in their wallet ===

export type SignedTx = { sender: string; ok: boolean; events: { eventType: string; bcs: Uint8Array }[] };

export async function readSignedTx(digest: string): Promise<SignedTx> {
	const r = (await client().core.waitForTransaction({ digest, include: { events: true, transaction: true }, timeout: 20_000 })) as Done;
	const t = (r.Transaction ?? r.FailedTransaction)!;
	return { sender: normalizeSuiAddress(t.transaction?.sender ?? '0x0'), ok: r.$kind === 'Transaction' && t.status.success, events: t.events ?? [] };
}

export function limitEvents(tx: SignedTx) {
	return tx.events
		.filter((e) => sameType(e.eventType, eventType('LimitSetEvent')))
		.map((e) => {
			const v = LimitSetEventBcs.parse(e.bcs);
			return { funder: normalizeSuiAddress(v.funder), coinType: normalizeStructTag(`0x${v.coin.name}`), cap: BigInt(v.lifetime_cap), expiresAtMs: Number(v.expires_at_ms) };
		});
}

export function errorText(e: unknown): string {
	const m = e instanceof Error ? e.message : String(e);
	if (/EExceedsLifetimeCap|code 3\b/.test(m) || /allowance.*\b3\b/.test(m)) return 'This would go past your limit.';
	if (/EExpired/.test(m)) return 'Your limit has ended.';
	if (/ETooLittleOut|abort.*31\b|EMinimumQuantityOutNotMet/.test(m)) return 'The price moved too much. Nothing was spent.';
	if (/EBelowFloor/.test(m)) return 'The order book is too far from the Pyth price, so Weir did not trade. Nothing was spent.';
	if (/E_STALE_PRICE_UPDATE|pyth.*\b3\)/.test(m)) return 'The price feed has not updated for a moment. Nothing was spent. Try again in a minute.';
	if (/EUncertain/.test(m)) return 'Prices are moving too fast to trade safely. Nothing was spent.';
	if (/EWrongFeed/.test(m)) return 'A price object does not match its feed. Nothing was spent.';
	if (/EPoolNotAllowed/.test(m)) return 'DEEP is not a listed market right now. Nothing was spent.';
	if (/ENotBot|ENoBot|not the spender/.test(m)) return 'Weir is restarting. Nothing was spent. Try again in a minute.';
	if (/EPaused|abort.*\b10\b/.test(m)) return 'Trading is paused right now.';
	if (/InsufficientFunds|insufficient|withdraw/i.test(m)) return 'Not enough in your trading balance.';
	return m.length > 200 ? `${m.slice(0, 200)}…` : m;
}

