// What /api/stats answers. Amounts are base units as text; null means it could not be read.
export type Day = { day: string; opened: number; linked: number; traders: number; trades: number; volumeMist: string };
export type Stats = {
	at: number;
	/** Different people at each step, in order. */
	funnel: { opened: number; page: number; linked: number; claimed: number; limit: number; traded: number };
	trades: { ok: number; failed: number; unclear: number; buys: number; sells: number; volumeMist: string; feesMist: string; atLofiFee: number };
	failures: { why: string; n: number }[];
	gifts: { all: number; taken: number; paid: number };
	paidGas: { day: number; all: number };
	/** The last 30 days, oldest first, in UTC. */
	days: Day[];
	poolMist: string | null;
	gasMist: string | null;
};
