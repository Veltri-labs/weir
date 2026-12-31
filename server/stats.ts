import { neon } from '@neondatabase/serverless';
import { holding } from './chain.js';
import { BOT_ADDRESS, SUI } from '../shared/chain.js';
import { POOL_ADDRESS } from '../shared/deployment.js';
import type { Stats } from '../shared/stats.js';

// Everything on the private stats page. Totals only: no chat number or address ever leaves here.

/** SUI that changed hands in a trade: spent less what came back, or received plus the fee. */
const VOLUME = `case kind when 'buy' then (result->>'suiSpent')::numeric - (result->>'suiRefunded')::numeric else (result->>'suiReceived')::numeric + (result->>'fee')::numeric end`;
/** The fee is 0.5%, or 0.25% for Lofi holders. Under 0.4% can only be the second. */
const GROSS = `case kind when 'buy' then (result->>'suiSpent')::numeric else (result->>'suiReceived')::numeric + (result->>'fee')::numeric end`;

export async function readStats(url = process.env.DATABASE_URL?.trim()): Promise<Stats> {
	if (!url) throw new Error('DATABASE_URL is not set');
	const sql = neon(url);
	const q = (text: string) => sql.query(text) as Promise<Record<string, unknown>[]>;
	const balance = (a: string) => holding(a, SUI.type).then((h) => h.total.toString(), () => null);
	const [steps, totals, failures, gifts, gas, days, poolMist, gasMist] = await Promise.all([
		q('select step, count(*)::int as n from steps group by step'),
		q(`select count(*) filter (where status = 'success')::int as ok, count(*) filter (where status = 'failed')::int as failed,
			count(*) filter (where status in ('pending', 'unknown'))::int as unclear,
			count(*) filter (where status = 'success' and kind = 'buy')::int as buys, count(*) filter (where status = 'success' and kind = 'sell')::int as sells,
			count(distinct chat_id) filter (where status = 'success')::int as traders,
			coalesce(sum(${VOLUME}) filter (where status = 'success'), 0)::text as volume,
			coalesce(sum((result->>'fee')::numeric) filter (where status = 'success'), 0)::text as fees,
			count(*) filter (where status = 'success' and (result->>'fee')::numeric * 1000 < 4 * (${GROSS}))::int as lofi from trades`),
		q("select left(coalesce(error, 'No reason kept'), 140) as why, count(*)::int as n from trades where status = 'failed' group by 1 order by 2 desc, 1 limit 5"),
		q('select count(*)::int as all, count(chat_id)::int as taken, count(*) filter (where paid)::int as paid from gifts'),
		q("select count(*) filter (where at > now() - interval '24 hours')::int as day, count(*)::int as all from free_gas"),
		q(`with d as (select generate_series((now() at time zone 'utc')::date - 29, (now() at time zone 'utc')::date, interval '1 day')::date as day),
			s as (select (at at time zone 'utc')::date as day, count(*) filter (where step = 'opened')::int as opened, count(*) filter (where step = 'linked')::int as linked from steps group by 1),
			t as (select (created_at at time zone 'utc')::date as day, count(*)::int as trades, count(distinct chat_id)::int as traders, sum(${VOLUME})::text as volume from trades where status = 'success' group by 1)
			select to_char(d.day, 'YYYY-MM-DD') as day, coalesce(opened, 0) as opened, coalesce(linked, 0) as linked, coalesce(traders, 0) as traders, coalesce(trades, 0) as trades, coalesce(volume, '0') as volume
			from d left join s using (day) left join t using (day) order by d.day`),
		balance(POOL_ADDRESS),
		balance(BOT_ADDRESS),
	]);
	const at = (step: string) => Number(steps.find((s) => s.step === step)?.n ?? 0);
	const t = totals[0]!;
	const g = gifts[0]!;
	return {
		at: Date.now(),
		funnel: { opened: at('opened'), page: at('page'), linked: at('linked'), claimed: Number(g.paid), limit: at('limit'), traded: Number(t.traders) },
		trades: { ok: Number(t.ok), failed: Number(t.failed), unclear: Number(t.unclear), buys: Number(t.buys), sells: Number(t.sells), volumeMist: String(t.volume), feesMist: String(t.fees), atLofiFee: Number(t.lofi) },
		failures: failures.map((f) => ({ why: String(f.why), n: Number(f.n) })),
		gifts: { all: Number(g.all), taken: Number(g.taken), paid: Number(g.paid) },
		paidGas: { day: Number(gas[0]!.day), all: Number(gas[0]!.all) },
		days: days.map((d) => ({ day: String(d.day), opened: Number(d.opened), linked: Number(d.linked), traders: Number(d.traders), trades: Number(d.trades), volumeMist: String(d.volume) })),
		poolMist,
		gasMist,
	};
}
