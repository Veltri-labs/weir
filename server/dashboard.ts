import type { Deps } from './bot.js';
import { keyReport } from './keys.js';
import type { TradeRow } from './store.js';
import type { Dashboard, DashboardAnswer, DashboardTrade } from '../shared/dashboard.js';
import { DEEP, SUI, sameType, txUrl } from '../shared/chain.js';
import { feeBpsFor } from '../shared/lofi.js';

// The numbers behind the dashboard. It only reads: nothing here can sign, trade or change a row.

/** Trades sent to the page. */
const SHOWN = 50;
/** With more trades than this, profit is unknown rather than worked out from part of them. */
export const MAX_COUNTED = 1000;

type Filled = { kind: 'buy' | 'sell'; sui: bigint; deep: bigint; fee: bigint };

/** What a trade really moved, from the contract's own event. A buy's SUI includes the fee; a sell's is after it. */
export function filled(t: TradeRow): Filled | null {
	const r = t.result;
	if (t.status !== 'success' || !r) return null;
	return t.kind === 'buy'
		? { kind: 'buy', sui: BigInt(r.suiSpent) - BigInt(r.suiRefunded), deep: BigInt(r.deepReceived), fee: BigInt(r.fee) }
		: { kind: 'sell', sui: BigInt(r.suiReceived), deep: BigInt(r.deepSpent) - BigInt(r.deepRefunded), fee: BigInt(r.fee) };
}

/**
 * Profit at average cost, fees included. Selling DEEP that Weir never bought has no known cost,
 * so that part of a sale is counted apart and never shown as profit.
 */
export function profitOf(oldestFirst: Filled[]) {
	let held = 0n;
	let cost = 0n;
	let sold = 0n;
	let outside = 0n;
	for (const t of oldestFirst) {
		if (t.kind === 'buy') {
			held += t.deep;
			cost += t.sui;
			continue;
		}
		if (t.deep <= 0n) continue;
		const ours = t.deep < held ? t.deep : held;
		if (ours > 0n) {
			const costOfOurs = (cost * ours) / held;
			sold += (t.sui * ours) / t.deep - costOfOurs;
			held -= ours;
			cost -= costOfOurs;
		}
		outside += t.deep - ours;
	}
	return { sold, held, cost, outside };
}

const shown = (t: TradeRow): DashboardTrade => {
	const f = filled(t);
	return {
		id: t.key,
		kind: t.kind,
		status: t.status,
		atMs: +t.createdAt,
		sui: f && String(f.sui),
		deep: f && String(f.deep),
		fee: f && String(f.fee),
		asked: String(t.amount),
		proof: t.digest ? txUrl(t.digest) : null,
	};
};

const orNull = <T>(p: Promise<T>) => p.catch(() => null);

export async function dashboardOf(chatId: number, d: Pick<Deps, 'store' | 'chain' | 'now'>): Promise<DashboardAnswer> {
	const nowMs = (d.now ?? Date.now)();
	const address = await d.store.addressOf(chatId);
	if (!address) return { linked: false, atMs: nowMs };

	const [lofi, config, limits, sui, deep, rows, key] = await Promise.all([
		orNull(d.chain.lofiOf(address)),
		orNull(d.chain.readConfig()),
		orNull(d.chain.limitsOf(address)),
		orNull(d.chain.holding(address, SUI.type)),
		orNull(d.chain.holding(address, DEEP.type)),
		d.store.recentTrades(chatId, MAX_COUNTED + 1),
		orNull(keyReport(address, d, true)),
	]);
	const counted = rows.length <= MAX_COUNTED;
	const p = counted ? profitOf(rows.map(filled).filter((f) => f !== null).reverse()) : null;

	/** What selling this much would pay now. Null when it can't be read or the book can't take it. */
	const worth = async (amount: bigint | undefined): Promise<bigint | null> => {
		if (amount === undefined || !config) return null;
		if (amount === 0n) return 0n;
		const q = await orNull(d.chain.quoteSell(amount, feeBpsFor(config.feeBps, lofi)));
		// A crumb below the pool's smallest step never fills. More than 1% left over means there
		// are not enough buyers, and pricing only part of it would mislead.
		return q && q.suiOut > 0n && q.deepUnfilled * 100n <= amount ? q.suiOut : null;
	};
	const [deepWorth, openWorth] = await Promise.all([worth(deep?.total), worth(p?.held)]);

	// Unlike a trade, the page also shows a limit that is used up: 0 left is the useful answer.
	const limit = limits?.filter((l) => sameType(l.coinType, SUI.type) && l.expiresAtMs > nowMs).sort((a, b) => b.expiresAtMs - a.expiresAtMs)[0];
	const answer: Dashboard = {
		linked: true,
		address,
		key,
		trading: config && (config.live ? 'live' : 'paused'),
		sui: sui && { total: String(sui.total), trading: String(sui.trading) },
		deep: deep && { total: String(deep.total), trading: String(deep.trading) },
		deepWorth: deepWorth === null ? null : String(deepWorth),
		limit: !limits ? null : limit ? { cap: String(limit.cap), left: String(d.chain.remaining(limit)), expiresAtMs: limit.expiresAtMs } : 'none',
		profit: p && {
			sold: String(p.sold),
			open: openWorth === null ? null : String(openWorth - p.cost),
			openDeep: String(p.held),
			openCost: String(p.cost),
			outsideDeep: String(p.outside),
			unconfirmed: rows.filter((t) => t.status === 'pending' || t.status === 'unknown').length,
		},
		trades: rows.slice(0, SHOWN).map(shown),
		tradeCount: rows.length,
		atMs: nowMs,
	};
	return answer;
}
