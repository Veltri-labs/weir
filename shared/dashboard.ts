// What /api/dashboard answers. Amounts are strings of integer base units. A value that could not
// be read is null, which the page shows as unknown and never as 0.

import type { KeyReport } from './keys.js';

export type DashboardTrade = {
	id: string;
	kind: 'buy' | 'sell';
	status: 'pending' | 'success' | 'failed' | 'unknown';
	atMs: number;
	/** What went in and came out, after fees and refunds. Null unless the trade went through. */
	sui: string | null;
	deep: string | null;
	fee: string | null;
	/** What was asked for: SUI for a buy, DEEP for a sell. */
	asked: string;
	proof: string | null;
};

export type Dashboard = {
	linked: true;
	address: string;
	/** What kind of key the wallet signs with. Null when it could not be read. */
	key: KeyReport | null;
	/** Null when Weir's contract could not be read. */
	trading: 'live' | 'paused' | null;
	/** `total` is everything in the wallet; `trading` is the part Weir can use. */
	sui: { total: string; trading: string } | null;
	deep: { total: string; trading: string } | null;
	/** What selling all the DEEP in the wallet would pay now, after Weir's fee. */
	deepWorth: string | null;
	limit: { cap: string; left: string; expiresAtMs: number } | 'none' | null;
	profit: {
		/** Made or lost on DEEP already sold. */
		sold: string;
		/** On DEEP bought through Weir and not sold through it. Null when it can't be priced. */
		open: string | null;
		openDeep: string;
		openCost: string;
		/** DEEP sold that Weir never bought, so its cost is not known and it is left out. */
		outsideDeep: string;
		/** Trades whose result is not confirmed yet, left out. */
		unconfirmed: number;
	} | null;
	trades: DashboardTrade[];
	tradeCount: number;
	atMs: number;
};

export type DashboardAnswer = Dashboard | { linked: false; atMs: number };
