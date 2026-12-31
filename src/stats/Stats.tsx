import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { SUI_UNIT as SUI, fmt } from '../../shared/amounts';
import type { Day, Stats } from '../../shared/stats';
import { Wordmark } from '../Logo';

// The team's private numbers. The password stays in this tab only.

const KEY = 'weir-stats';
const sui = (v: string | null) => (v === null ? 'Unknown' : fmt(BigInt(v), SUI));
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const STEPS: [keyof Stats['funnel'], string][] = [
	['opened', 'Opened the bot'],
	['page', 'Opened the link page'],
	['linked', 'Linked a wallet'],
	['claimed', 'Claimed the free SUI'],
	['limit', 'Set a limit'],
	['traded', 'Made a trade'],
];

export function StatsPage() {
	const [password, setPassword] = useState(() => sessionStorage.getItem(KEY) ?? '');
	const [stats, setStats] = useState<Stats | null>(null);
	const [error, setError] = useState('');
	const [busy, setBusy] = useState(false);
	const [shown, setShown] = useState(false);

	const load = useCallback(async (pw: string) => {
		setBusy(true);
		try {
			const r = await fetch('/api/stats', { headers: { authorization: `Bearer ${pw}` } });
			const j = await r.json().catch(() => ({}));
			if (r.status === 401) {
				sessionStorage.removeItem(KEY);
				setStats(null);
			}
			if (!r.ok) throw new Error(j.error ?? 'Something went wrong.');
			sessionStorage.setItem(KEY, pw);
			setStats(j);
			setError('');
		} catch (e) {
			setError(e instanceof TypeError ? 'No connection.' : (e as Error).message);
		} finally {
			setBusy(false);
		}
	}, []);

	useEffect(() => {
		const saved = sessionStorage.getItem(KEY);
		if (saved) void load(saved);
	}, [load]);

	const open = !!stats;
	useEffect(() => {
		if (!open) return;
		const t = setInterval(() => document.visibilityState === 'visible' && void load(sessionStorage.getItem(KEY) ?? ''), 60_000);
		return () => clearInterval(t);
	}, [open, load]);

	return (
		<div className="page dash stats">
			<header className="dash-top">
				<Wordmark />
				<span className="pill pill-live">Testnet</span>
			</header>
			{error && <p className="dash-alert" role="alert">{error}{stats ? ' These numbers are from the last time it worked.' : ''}</p>}
			{stats ? (
				<Numbers s={stats} />
			) : (
				<form
					className="stats-gate"
					onSubmit={(e: FormEvent) => {
						e.preventDefault();
						void load(password.trim());
					}}
				>
					<h1 className="display">Stats</h1>
					<label htmlFor="pw">Password</label>
					<input id="pw" type={shown ? 'text' : 'password'} autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
					<label className="stats-show"><input type="checkbox" checked={shown} onChange={(e) => setShown(e.target.checked)} />Show password</label>
					<button className="btn btn-accent" disabled={busy || !password.trim()}><span>{busy ? 'Opening…' : 'Open'}</span></button>
				</form>
			)}
			{stats && (
				<footer className="dash-foot">
					<span>Read {new Date(stats.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>
					<button className="dash-link" onClick={() => load(password.trim())} disabled={busy}>{busy ? 'Reading…' : 'Refresh'}</button>
				</footer>
			)}
		</div>
	);
}

function Numbers({ s }: { s: Stats }) {
	const most = Math.max(1, ...STEPS.map(([k]) => s.funnel[k]));
	return (
		<main>
			<section>
				<h1 className="eyebrow">Where people get to</h1>
				<ol className="stats-funnel">
					{STEPS.map(([k, name]) => (
						<li key={k}>
							<span>{name}</span>
							<b className="num">{s.funnel[k]}</b>
							<i style={{ width: `${(s.funnel[k] / most) * 100}%` }} aria-hidden="true" />
						</li>
					))}
				</ol>
				<p className="muted small">Different Telegram chats. Counted from 31 December 2026; anyone who left before linking earlier than that is missing.</p>
			</section>

			<div className="stats-pair">
				<section>
					<h2 className="eyebrow">Free 10 SUI</h2>
					<p className="dash-mid">{s.gifts.paid} of {s.gifts.all}</p>
					<p className="muted small">claimed and paid</p>
					<dl>
						<Row name="Left">{s.gifts.all - s.gifts.taken}</Row>
						{s.gifts.taken > s.gifts.paid && <Row name="Taken, not confirmed">{s.gifts.taken - s.gifts.paid}</Row>}
						<Row name="In the pool">{sui(s.poolMist)}</Row>
					</dl>
				</section>
				<section>
					<h2 className="eyebrow">Trades</h2>
					<p className="dash-mid">{s.trades.ok}</p>
					<p className="muted small">{s.trades.buys} buys, {s.trades.sells} sells</p>
					<dl>
						<Row name="Volume">{sui(s.trades.volumeMist)}</Row>
						<Row name="Fees">{sui(s.trades.feesMist)}</Row>
						<Row name="At the Lofi fee">{s.trades.atLofiFee}</Row>
						<Row name="Failed">{s.trades.failed}</Row>
						{s.trades.unclear > 0 && <Row name="Not confirmed">{s.trades.unclear}</Row>}
					</dl>
				</section>
			</div>

			<div className="stats-pair">
				<Bars title="New wallets linked" days={s.days} of={(d) => d.linked} say={(d) => String(d.linked)} />
				<Bars title="Trades" days={s.days} of={(d) => d.trades} say={(d) => String(d.trades)} />
			</div>

			<section>
				<h2 className="eyebrow">Running costs</h2>
				<dl>
					<Row name="Bot’s gas left">{sui(s.gasMist)}</Row>
					<Row name="Gas paid for Lofi holders, last 24 hours">{s.paidGas.day}</Row>
					<Row name="Gas paid for Lofi holders, all time">{s.paidGas.all}</Row>
				</dl>
			</section>

			{s.failures.length > 0 && (
				<section>
					<h2 className="eyebrow">Why trades failed</h2>
					<dl>{s.failures.map((f) => <Row key={f.why} name={f.why}>{f.n}</Row>)}</dl>
				</section>
			)}

			<section>
				<details>
					<summary className="dash-link">Every day as a table</summary>
					<div className="stats-scroll">
						<table>
							<thead><tr><th>Day (UTC)</th><th>Opened</th><th>Linked</th><th>Traders</th><th>Trades</th><th>Volume</th></tr></thead>
							<tbody>
								{[...s.days].reverse().map((d) => (
									<tr key={d.day}><td>{day(d.day)}</td><td>{d.opened}</td><td>{d.linked}</td><td>{d.traders}</td><td>{d.trades}</td><td>{sui(d.volumeMist)}</td></tr>
								))}
							</tbody>
						</table>
					</div>
				</details>
			</section>
		</main>
	);
}

const Row = ({ name, children }: { name: string; children: React.ReactNode }) => (
	<div className="dash-row"><dt>{name}</dt><dd className="num">{children}</dd></div>
);

/** One number a day for 30 days. The line under it names the day being looked at. */
function Bars({ title, days, of, say }: { title: string; days: Day[]; of: (d: Day) => number; say: (d: Day) => string }) {
	const [at, setAt] = useState<number | null>(null);
	const top = Math.max(1, ...days.map(of));
	const d = at === null ? null : days[at]!;
	return (
		<section>
			<h2 className="eyebrow">{title}, by day</h2>
			<p className="stats-read"><b className="num">{d ? say(d) : days.reduce((n, x) => n + of(x), 0)}</b> <span className="muted small">{d ? day(d.day) : 'in the last 30 days'}</span></p>
			<div className="stats-bars" onPointerLeave={() => setAt(null)} role="img" aria-label={`${title} for each of the last 30 days, at most ${top} in a day. The table below has every number.`}>
				{days.map((x, i) => (
					<span key={x.day} className={i === at ? 'on' : ''} onPointerEnter={() => setAt(i)} onPointerDown={() => setAt(i)}>
						<i style={{ height: `${(of(x) / top) * 100}%` }} />
					</span>
				))}
			</div>
			<p className="stats-ends muted small"><span>{day(days[0]!.day)}</span><span>most in a day: {days.some((x) => of(x) > 0) ? top : 0}</span><span>{day(days.at(-1)!.day)}</span></p>
		</section>
	);
}
