import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { DEEP_UNIT as DEEP, SUI_UNIT as SUI, fmt, formatUnits } from '../../shared/amounts';
import type { Dashboard, DashboardAnswer, DashboardTrade } from '../../shared/dashboard';
import { STATUS_LABEL, explain } from '../../shared/keys';
import { shortAddress } from '../../shared/link';
import { E_PATH } from '../brand/mark';
import { Wordmark } from '../Logo';

// Your side of Weir on one page, opened by a link from the bot. It shows and never spends:
// changing or ending a limit goes back to the bot, then to your wallet for a signature.

/** Opens the chat, where one tap on Start asks for the thing named. */
const bot = (start: 'dashboard' | 'limit' | 'cancel') => `https://t.me/WeirTradeBot?start=${start}`;
/** The view code from the link. It stays after the #, out of server logs. */
const code = location.hash.slice(1);
/** How often the page reads again while someone is looking at it. */
const EVERY_MS = 60_000;
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const signed = (v: bigint) => (v < 0n ? `−${fmt(-v, SUI)}` : `${v > 0n ? '+' : ''}${fmt(v, SUI)}`);

function timeLeft(ms: number) {
	const hours = Math.floor(ms / 3_600_000);
	if (hours < 1) return 'less than an hour left';
	const [n, unit] = hours < 48 ? [hours, 'hour'] : [Math.floor(hours / 24), 'day'];
	return `${n} ${unit}${n === 1 ? '' : 's'} left`;
}

class Refused extends Error {}

async function read(): Promise<DashboardAnswer> {
	const r = await fetch('/api/dashboard', { headers: { authorization: `Bearer ${code}` } }).catch(() => {
		throw new Error('No connection.');
	});
	const j = await r.json().catch(() => ({}));
	if (r.status === 401) throw new Refused(j.error);
	if (!r.ok) throw new Error(j.error ?? 'Something went wrong.');
	return j;
}

export function DashboardPage() {
	const [view, setView] = useState<DashboardAnswer | null>(null);
	const [error, setError] = useState<Error | null>(null);
	const [busy, setBusy] = useState(false);
	const running = useRef<Promise<DashboardAnswer | null> | null>(null);

	const load = useCallback(() => {
		setBusy(true);
		return (running.current ??= read()
			.then(
				(v) => {
					setView(v);
					setError(null);
					return v;
				},
				(e: Error) => {
					setError(e);
					return null;
				},
			)
			.finally(() => {
				running.current = null;
				setBusy(false);
			}));
	}, []);

	useEffect(() => {
		if (!code) return;
		load();
		// Read again only while the page is on screen, and at once when the person comes back to it.
		const tick = () => document.visibilityState === 'visible' && load();
		const t = setInterval(tick, EVERY_MS);
		document.addEventListener('visibilitychange', tick);
		return () => {
			clearInterval(t);
			document.removeEventListener('visibilitychange', tick);
		};
	}, [load]);

	let body: ReactNode;
	if (!code || error instanceof Refused) {
		body = (
			<Notice title={code ? 'Get a new link' : 'Open it from the bot'} text={`${error ? `${error.message} ` : ''}The bot gives you a link to your own dashboard. Tap below, then Start.`}>
				<Go href={bot('dashboard')}>Open the bot</Go>
			</Notice>
		);
	} else if (!view) {
		body = error ? (
			<Notice title="Could not load" text={`${error.message} Your money is not affected.`}>
				<button className="btn btn-line" onClick={load} disabled={busy}><span>Try again</span></button>
			</Notice>
		) : (
			<p className="status-line dash-loading">Reading the chain…</p>
		);
	} else if (!view.linked) {
		body = <Notice title="No wallet yet" text="Send /link to the bot to connect your Sui wallet, then open this page again." />;
	} else {
		body = <Panels v={view} />;
	}

	return (
		<div className="page dash">
			<header className="dash-top">
				<Wordmark height={20} />
				<span className="pill pill-live">Testnet</span>
			</header>
			<main>{body}</main>
			{view && (
				<footer className="dash-foot">
					<p aria-live="polite">{error ? `Could not refresh. These numbers are from ${clock(view.atMs)}.` : `Read at ${clock(view.atMs)}`}</p>
					<button className="dash-link" onClick={load} disabled={busy}>{busy ? 'Reading…' : 'Refresh'}</button>
				</footer>
			)}
		</div>
	);
}

const Go = ({ href, quiet, children }: { href: string; quiet?: boolean; children: ReactNode }) => (
	<a className={`btn ${quiet ? 'btn-line' : 'btn-accent'}`} href={href}><span>{children}</span></a>
);

const Notice = ({ title, text, children }: { title: string; text: string; children?: ReactNode }) => (
	<section className="dash-notice">
		<h1 className="display">{title}</h1>
		<p className="lede">{text}</p>
		{children}
	</section>
);

const Row = ({ name, note, children }: { name: string; note?: ReactNode; children: ReactNode }) => (
	<div className="dash-row">
		<dt>{name}</dt>
		<dd className="num">
			{children}
			{note && <small>{note}</small>}
		</dd>
	</div>
);

function Panels({ v }: { v: Dashboard }) {
	return (
		<>
			{v.trading === 'paused' && <p className="dash-alert">Trading is paused right now. You can still end your limit.</p>}
			<div className="dash-grid">
				<div>
					<Wallet v={v} />
					<Profit v={v} />
				</div>
				<div>
					<LimitCard v={v} />
					<Trades v={v} />
				</div>
			</div>
		</>
	);
}

function Wallet({ v }: { v: Dashboard }) {
	const total = v.sui && v.deepWorth !== null ? BigInt(v.sui.total) + BigInt(v.deepWorth) : null;
	const usable = (h: { total: string; trading: string }, t: typeof SUI) => (h.trading === h.total ? 'all in your trading balance' : `${fmt(BigInt(h.trading), t)} in your trading balance`);
	return (
		<section>
			<h1 className="eyebrow">Your wallet <span className="dash-address">{shortAddress(v.address)}</span></h1>
			<p className="dash-big">
				{total === null ? 'Unknown' : formatUnits(total, SUI.decimals, 2)}
				{total !== null && <span> SUI</span>}
			</p>
			<p className="muted small">{total === null ? 'Part of your balance could not be read or priced just now.' : 'Everything you hold here, with DEEP at what selling it would pay now.'}</p>
			<dl>
				<Row name="SUI" note={v.sui && usable(v.sui, SUI)}>{v.sui ? fmt(BigInt(v.sui.total), SUI) : 'Unknown'}</Row>
				<Row name="DEEP" note={v.deep && BigInt(v.deep.total) > 0n && <>{usable(v.deep, DEEP)}<br />{v.deepWorth === null ? 'no price right now' : `sells for about ${fmt(BigInt(v.deepWorth), SUI)}`}</>}>
					{v.deep ? fmt(BigInt(v.deep.total), DEEP) : 'Unknown'}
				</Row>
				<Row name="Wallet key" note={v.key ? <>{explain(v.key)}{v.key.status === 'upgrade' && ' Send /secure to the bot for the steps.'}</> : 'Could not be read just now.'}>
					{v.key ? STATUS_LABEL[v.key.status] : 'Unknown'}
				</Row>
			</dl>
		</section>
	);
}

// The river gauge: a full board is the whole limit, and the yellow water is what is left of it.
const MARKS = 5;
const Board = ({ ink }: { ink: string }) => (
	<svg viewBox={`0 0 62 ${MARKS * 60}`} preserveAspectRatio="none" aria-hidden="true">
		{Array.from({ length: MARKS }, (_, i) => (
			<path key={i} fill={ink} transform={`translate(6 ${i * 60 + 5})`} d={E_PATH} />
		))}
	</svg>
);

function LimitCard({ v }: { v: Dashboard }) {
	const { limit } = v;
	const has = limit !== null && limit !== 'none';
	const cap = has ? BigInt(limit.cap) : 0n;
	const left = has ? BigInt(limit.left) : 0n;
	const level = cap > 0n ? Number((left * 1000n) / cap) / 10 : 0;
	return (
		<section>
			<h2 className="eyebrow">What Weir may still spend</h2>
			<div className="dash-limit">
				{has && (
					<div className="dash-gauge" role="img" aria-label={`${Math.round(level)}% of your limit is left`}>
						<Board ink="#5d7580" />
						<div className="dash-water" style={{ clipPath: `inset(${100 - level}% 0 0 0)` }}>
							<Board ink="#0b0e10" />
						</div>
					</div>
				)}
				<div>
					<p className="dash-mid">{has ? fmt(left, SUI) : limit === null ? 'Unknown' : 'Nothing'}</p>
					<p className="muted">
						{has ? (
							<>
								of the {fmt(cap, SUI)} you signed
								<br />
								Ends {when(limit.expiresAtMs)}, {timeLeft(limit.expiresAtMs - v.atMs)}
							</>
						) : limit === null ? (
							'Your limit could not be read just now.'
						) : (
							'You have no active limit, so Weir cannot trade for you.'
						)}
					</p>
					<div className="dash-actions">
						<Go href={bot('limit')}>{limit === 'none' ? 'Set a limit' : 'Change limit'}</Go>
						{limit !== 'none' && <Go href={bot('cancel')} quiet>End it</Go>}
					</div>
					<p className="muted small">Opens the bot. Only your wallet’s signature can change it.</p>
				</div>
			</div>
		</section>
	);
}

function Profit({ v }: { v: Dashboard }) {
	const p = v.profit;
	if (p && v.tradeCount === 0) return null;
	const sold = p && BigInt(p.sold);
	const open = p && p.open !== null ? BigInt(p.open) : null;
	const total = sold !== null && open !== null ? sold + open : null;
	return (
		<section>
			<h2 className="eyebrow">Profit or loss from Weir trades</h2>
			<p className="dash-mid">{total === null ? 'Unknown' : signed(total)}</p>
			{!p ? (
				<p className="muted">There are too many trades to add up here.</p>
			) : (
				<>
					<dl>
						<Row name="DEEP you sold">{signed(sold!)}</Row>
						<Row name="DEEP not sold yet" note={BigInt(p.openDeep) > 0n && `${fmt(BigInt(p.openDeep), DEEP)}, cost ${fmt(BigInt(p.openCost), SUI)}`}>
							{open === null ? 'No price right now' : signed(open)}
						</Row>
					</dl>
					<p className="muted small">
						After Weir’s fees, at your average cost. Unsold DEEP is counted at what selling it would pay now.
						{BigInt(p.outsideDeep) > 0n && ` Leaves out ${fmt(BigInt(p.outsideDeep), DEEP)} you sold that was not bought through Weir.`}
						{p.unconfirmed > 0 && ` Leaves out ${p.unconfirmed} trade${p.unconfirmed === 1 ? '' : 's'} not confirmed yet.`}
					</p>
				</>
			)}
		</section>
	);
}

const NOT_DONE = { failed: 'Did not go through. Nothing was spent.', pending: 'Not confirmed yet. Send /history to check it.', unknown: 'Not confirmed yet. Send /history to check it.', success: '' };

function Trade({ t }: { t: DashboardTrade }) {
	const done = t.sui !== null && t.deep !== null;
	const deep = done ? BigInt(t.deep!) : 0n;
	const asked = fmt(BigInt(t.asked), t.kind === 'buy' ? SUI : DEEP);
	return (
		<li>
			<div className="dash-trade">
				<b>{done ? `${t.kind === 'buy' ? 'Bought' : 'Sold'} ${fmt(deep, DEEP)}` : `${t.kind === 'buy' ? 'Buy with' : 'Sell'} ${asked}`}</b>
				{done && <span className="num">{t.kind === 'buy' ? '−' : '+'}{fmt(BigInt(t.sui!), SUI)}</span>}
			</div>
			<p className="muted small">
				{when(t.atMs)}
				{done ? (
					<>
						{deep > 0n && ` · ${formatUnits((BigInt(t.sui!) * 10n ** BigInt(DEEP.decimals)) / deep, SUI.decimals, 5)} SUI each`}
						{` · fee ${fmt(BigInt(t.fee ?? 0), SUI)}`}
					</>
				) : (
					<> · {NOT_DONE[t.status]}</>
				)}
			</p>
			{t.proof && <a className="dash-link" href={t.proof} target="_blank" rel="noreferrer">See it on Suiscan ↗</a>}
		</li>
	);
}

function Trades({ v }: { v: Dashboard }) {
	return (
		<section>
			<h2 className="eyebrow">Trades</h2>
			{v.trades.length === 0 ? (
				<p className="muted">No trades yet. Tap Buy in the chat to make your first one.</p>
			) : (
				<ul className="dash-trades">{v.trades.map((t) => <Trade key={t.id} t={t} />)}</ul>
			)}
			{v.tradeCount > v.trades.length && <p className="muted small">Showing your latest {v.trades.length}.</p>}
		</section>
	);
}
