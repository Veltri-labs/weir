import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
	DAY_MS,
	DEEP,
	GAS_RESERVE_MIST,
	MAX_DAYS,
	SUI,
	WALLET_CHAIN,
	cancelTransaction,
	faucetUrl,
	fmt,
	limitTransaction,
	needsSui,
	sameAddress,
	toUnits,
	txUrl,
	withdrawAll,
	type ExistingLimit,
} from '../shared/chain';
import { isAddress, shortAddress } from '../shared/link';
import { DeadLink, DeadLinkError, EXPIRED, answer, useRunsOut, type Ask } from './DeadLink';
import { RollText } from './RollText';
import { Top } from './Top';
import { WalletLine, WalletPicker, problem, type Connected } from './useWallet';
import { onChain, signAndExecute, signOnly } from './wallet';

// The pages that open in Slush from the bot: set a limit, end it, and send coins. The wallet signs,
// and the server checks the result on chain before the bot says anything in the chat. When Weir
// pays the gas (Lofi holders) or coins are sent, the server builds the transaction (server/gas.ts).

type Limit = ExistingLimit & { cap: bigint; spent: bigint; expiresAtMs: number };
type Holding = { total: bigint; trading: bigint; coins: bigint };
type Me = { address: string; msLeft: number; live: boolean; feeBps: bigint; freeGas: boolean; limits: Limit[]; sui: Holding; deep: Holding };
type Step = { s: 'form' } | { s: 'busy'; what: string } | { s: 'done'; digest: string; bot: string | null } | { s: 'signed'; digest: string; message: string } | { s: 'error'; message: string };

const hold = (h: Record<string, string>): Holding => ({ total: BigInt(h.total), trading: BigInt(h.trading), coins: BigInt(h.coins) });

function useMe(code: string, ask: Ask) {
	const [me, setMe] = useState<Me | null>(null);
	const [error, setError] = useState<Error | null>(null);
	const load = () =>
		fetch(`/api/me?code=${encodeURIComponent(code)}`)
			.then(async (r) => {
				if (r.status === 404) throw new DeadLinkError('Link your wallet first.', 'link');
				const j = await answer<any>(r);
				setMe({
					address: j.address,
					msLeft: j.msLeft,
					live: j.live,
					feeBps: BigInt(j.feeBps),
					freeGas: j.freeGas === true,
					limits: j.limits.map((l: Record<string, string>) => ({ ...l, cap: BigInt(l.cap), spent: BigInt(l.spent), expiresAtMs: Number(l.expiresAtMs) })),
					sui: hold(j.sui),
					deep: hold(j.deep),
				});
			})
			.catch((e) => setError(e instanceof Error ? e : new Error(String(e))));
	useEffect(() => {
		load();
	}, [code]);
	// Test SUI from the faucet lands while this page waits in the background.
	const waiting = me !== null && needsSui(me.sui);
	useEffect(() => {
		if (!waiting) return;
		const back = () => void (document.visibilityState === 'visible' && load());
		document.addEventListener('visibilitychange', back);
		return () => document.removeEventListener('visibilitychange', back);
	}, [waiting, code]);
	const over = error && (error instanceof DeadLinkError ? <DeadLink message={error.message} ask={error.ask ?? ask} /> : <p className="err">{error.message}</p>);
	return { me, over, load };
}

async function post(code: string, digest: string, action: 'set' | 'end' | 'send'): Promise<string | null> {
	// The chain may need a moment to show the transaction; try a few times before giving up.
	for (let i = 0; ; i++) {
		const r = await fetch('/api/limit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, digest, action }) });
		const j = await r.json().catch(() => ({}));
		if (r.ok) return j.bot ?? null;
		if (i >= 3 || r.status !== 404) throw new Error(j.error ?? `Request failed (${r.status})`);
		await new Promise((res) => setTimeout(res, 1500));
	}
}

type Built = { bytes: string; paidBy: 'weir' | 'you'; gasSignature: string | null };

/** Has the server build the transaction, the wallet sign it, and the server send it. Returns its digest. */
async function throughWeir(code: string, conn: Connected, wanted: Record<string, unknown>, say: (what: string) => void): Promise<string> {
	const ask = async <T,>(more: Record<string, unknown>) =>
		answer<T>(await fetch('/api/gas', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, ...more }) }));
	say('Getting it ready…');
	const built = await ask<Built>(wanted);
	say(`${built.paidBy === 'weir' ? 'Weir pays the gas.' : 'You pay the gas for this one.'} Approve in ${conn.wallet.name}…`);
	const signature = await signOnly(conn.wallet, conn.account, built.bytes, WALLET_CHAIN);
	say('Sending it…');
	return (await ask<{ digest: string }>({ step: 'submit', bytes: built.bytes, signature, gasSignature: built.gasSignature })).digest;
}

const FreeGas = () => <p className="perk">❄️ Lofi holder: Weir pays the gas.</p>;

const when = (ms: number) => new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const activeLimit = (me: Me) => me.limits.filter((l) => l.coinType === SUI.type && l.expiresAtMs > Date.now()).sort((a, b) => b.expiresAtMs - a.expiresAtMs)[0] ?? null;

function Shell({ eyebrow, title, lede, children, side }: { eyebrow: string; title: string[]; lede: string; children: ReactNode; side: ReactNode }) {
	return (
		<>
			<Top bare />
			<main className="link wrap">
				<div className="panel">
					<p className="eyebrow">{eyebrow}</p>
					<h1 className="display link-title">
						{title.map((line, i) => (
							<span key={line} className="line">
								<RollText text={line} delay={150 + i * 240} />
							</span>
						))}
					</h1>
					<p className="lede">{lede}</p>
					{children}
				</div>
				<div className="facts">{side}</div>
			</main>
			<footer className="foot"><div className="wrap">Sui testnet. No real money.</div></footer>
		</>
	);
}

const Rows = ({ title, items, mark }: { title: string; items: string[]; mark: 'yes' | 'no' }) => (
	<div>
		<h3 className="ledger-h">{title}</h3>
		{items.map((t) => (
			<div key={t} className="row">
				<span className={`mark ${mark}`}>{mark === 'yes' ? '✓' : '✕'}</span>
				<span>{t}</span>
			</div>
		))}
	</div>
);

function Done({ digest, bot, text }: { digest: string; bot: string | null; text: string }) {
	return (
		<>
			<p className="linked-ok">{text}</p>
			<p className="muted">Go back to Telegram. Weir has sent you a message.</p>
			<div className="actions">
				{bot && (
					<a className="btn btn-accent" href={`https://t.me/${bot}`}>
						<span>Back to Telegram</span>
						<span className="arr" aria-hidden="true">→</span>
					</a>
				)}
				<a className="btn btn-line" href={txUrl(digest)} target="_blank" rel="noreferrer">
					<span>View on Suiscan</span>
					<span className="arr" aria-hidden="true">↗</span>
				</a>
			</div>
		</>
	);
}

const Signed = ({ digest, message }: { digest: string; message: string }) => (
	<div role="alert">
		<p className="err">You signed, but Weir could not confirm it: {message}</p>
		<p className="muted">Don’t sign again yet. Look at the transaction, or send /balance to the bot to see your limit.</p>
		<a className="btn btn-line" href={txUrl(digest)} target="_blank" rel="noreferrer">
			<span>View on Suiscan</span>
			<span className="arr" aria-hidden="true">↗</span>
		</a>
	</div>
);

/** Signing would fail for lack of gas, so the free coins come first. */
function NoSui({ address, check }: { address: string; check: () => Promise<void> }) {
	const [looked, setLooked] = useState<'no' | 'busy' | 'yes'>('no');
	return (
		<>
			<p className="linked-ok">First, get test SUI</p>
			<p className="muted">
				Your wallet {shortAddress(address)} has none yet. It’s free and worth nothing. The button opens Sui’s faucet with your address filled in. Then come back here.
			</p>
			<div className="actions">
				<a className="btn btn-accent" href={faucetUrl(address)} target="_blank" rel="noreferrer">
					<span>Get free test SUI</span>
					<span className="arr" aria-hidden="true">↗</span>
				</a>
				<button className="btn btn-line" disabled={looked === 'busy'} onClick={() => (setLooked('busy'), void check().then(() => setLooked('yes')))}>
					<span>{looked === 'busy' ? 'Checking…' : 'I have it, check again'}</span>
				</button>
			</div>
			{looked === 'yes' && <p className="err" role="status">Nothing has arrived yet. It can take a few seconds.</p>}
		</>
	);
}

/** Wallet checks shared by both pages. Returns a message when this wallet can't be used. */
function walletProblem(c: Connected, me: Me): string | null {
	if (!sameAddress(c.account.address, me.address)) {
		return `This is wallet ${shortAddress(c.account.address)}, but Weir is linked to ${shortAddress(me.address)}. Switch account in your wallet, or send /link to link this one.`;
	}
	if (!onChain(c.account, WALLET_CHAIN)) return 'Your wallet is not on Testnet. In Slush, switch the network to Testnet, then reload.';
	return null;
}

const CAPS = ['1', '5', '10', '25'];
const DAYS = [1, 7, 30, MAX_DAYS];

export function LimitPage({ code }: { code: string }) {
	const { me, over, load } = useMe(code, 'limit');
	const [conn, setConn] = useState<Connected | null>(null);
	const [preset, setPreset] = useState('5');
	// What is typed under "Other"; null while a preset is chosen. Kept apart from the presets so
	// that typing 100 does not turn into the "1 SUI" button at its first digit.
	const [other, setOther] = useState<string | null>(null);
	const cap = other ?? preset;
	const [days, setDays] = useState(7);
	const [step, setStep] = useState<Step>({ s: 'form' });
	const [ranOut, setRanOut] = useState(false);
	useRunsOut(me && me.msLeft, () => setRanOut(true));
	const dead = over || (ranOut && (step.s === 'form' || step.s === 'error') && <DeadLink message={EXPIRED} ask="limit" />);

	const capMist = toUnits(cap, SUI.decimals);
	const plan = useMemo(() => {
		if (!me || !capMist || capMist <= 0n) return null;
		// Move in what the limit needs beyond the trading balance, keeping some SUI for gas.
		const want = capMist > me.sui.trading ? capMist - me.sui.trading : 0n;
		const keep = me.freeGas ? 0n : GAS_RESERVE_MIST;
		const canMove = me.sui.coins > keep ? me.sui.coins - keep : 0n;
		const deposit = want < canMove ? want : canMove;
		return { deposit, short: want - deposit, usable: me.sui.trading + deposit };
	}, [me, capMist]);

	const current = me && activeLimit(me);
	const expiresAtMs = Date.now() + days * DAY_MS - (days === MAX_DAYS ? 10 * 60_000 : 0);

	async function sign() {
		if (!me || !conn || !capMist || !plan) return;
		const bad = walletProblem(conn, me);
		if (bad) return setStep({ s: 'error', message: bad });
		try {
			setStep({ s: 'busy', what: `Approve in ${conn.wallet.name}…` });
			const digest = me.freeGas
				? await throughWeir(code, conn, { action: 'set', capMist: String(capMist), days }, (what) => setStep({ s: 'busy', what }))
				: await signAndExecute(conn.wallet, conn.account, limitTransaction({ sender: me.address, depositMist: plan.deposit, capMist, expiresAtMs, replace: me.limits }), WALLET_CHAIN);
			setStep({ s: 'busy', what: 'Checking it on chain…' });
			await post(code, digest, 'set').then(
				(bot) => setStep({ s: 'done', digest, bot }),
				// It is signed and sent: never offer to sign it again.
				(e) => setStep({ s: 'signed', digest, message: problem(e) }),
			);
		} catch (e) {
			setStep({ s: 'error', message: problem(e) });
		}
	}

	return (
		<Shell
			eyebrow="Limit · Testnet"
			title={['Set your', 'limit']}
			lede="Choose how much SUI Weir may spend on DEEP, and until when. You sign once, in your own wallet."
			side={
				<>
					<Rows
						title="With this limit Weir can"
						mark="yes"
						items={[`Buy DEEP with up to ${capMist ? fmt(capMist, SUI) : '…'}`, 'Sell that DEEP back to SUI', 'Send everything to your own wallet']}
					/>
					<Rows title="It can’t" mark="no" items={['Send your money anywhere else', `Spend after ${when(expiresAtMs)}`, 'See your secret key']} />
				</>
			}
		>
			{dead}
			{!dead && !me && <p className="status-line">Loading your wallet…</p>}
			{me && !dead && needsSui(me.sui) && step.s === 'form' && <NoSui address={me.address} check={load} />}
			{me && !dead && !(needsSui(me.sui) && step.s === 'form') && step.s !== 'done' && step.s !== 'signed' && (
				<>
					{current && (
						<p className="muted small">
							Current limit: {fmt(current.cap - current.spent, SUI)} left of {fmt(current.cap, SUI)}, ends {when(current.expiresAtMs)}. A new limit replaces it.
						</p>
					)}
					{!me.live && <p className="err">Trading is paused right now. You can still set a limit.</p>}
					<div className="field">
						<span className="ledger-h">Weir may spend</span>
						<div className="chips">
							{CAPS.map((c) => (
								<button key={c} className={`chip ${other === null && preset === c ? 'on' : ''}`} onClick={() => (setPreset(c), setOther(null))}>
									{c} SUI
								</button>
							))}
							<input className={`chip chip-input ${other === null ? '' : 'on'}`} inputMode="decimal" aria-label="Other amount in SUI" value={other ?? ''} placeholder="Other" onChange={(e) => setOther(e.target.value.replace(',', '.'))} />
						</div>
					</div>
					<div className="field">
						<span className="ledger-h">Until</span>
						<div className="chips">
							{DAYS.map((n) => (
								<button key={n} className={`chip ${days === n ? 'on' : ''}`} onClick={() => setDays(n)}>
									{n === 1 ? '1 day' : `${n} days`}
								</button>
							))}
						</div>
					</div>
					{!capMist && <p className="err">Enter an amount of SUI, like 5.</p>}
					{plan && (
						<p className="muted small">
							{plan.deposit > 0n
								? `${fmt(plan.deposit, SUI)} moves into your trading balance in the same signature, so Weir can use it. It stays in your wallet.`
								: plan.short === 0n && `Your trading balance (${fmt(me.sui.trading, SUI)}) already covers this.`}
							{plan.short > 0n && ` Your wallet is ${fmt(plan.short, SUI)} short, so Weir can spend up to ${fmt(plan.usable, SUI)} for now.`}
						</p>
					)}

					{!conn && step.s === 'form' && <WalletPicker onConnected={setConn} onError={(m) => setStep({ s: 'error', message: m })} />}
					{conn && step.s === 'form' && (
						<>
							<WalletLine address={conn.account.address} />
							<button className="btn btn-accent" disabled={!plan} onClick={sign}>
								<span>Sign the limit</span>
								<span className="arr" aria-hidden="true">→</span>
							</button>
							{me.freeGas && <FreeGas />}
							<p className="muted small">One signature. You can end it any time with /cancel.</p>
						</>
					)}
					{step.s === 'busy' && <p className="status-line">{step.what}</p>}
					{step.s === 'error' && (
						<>
							<p className="err">{step.message}</p>
							<button className="btn btn-line" onClick={() => setStep({ s: 'form' })}>
								<span>Try again</span>
								<span className="arr" aria-hidden="true">→</span>
							</button>
						</>
					)}
				</>
			)}
			{step.s === 'signed' && <Signed digest={step.digest} message={step.message} />}
			{step.s === 'done' && <Done digest={step.digest} bot={step.bot} text="Limit set" />}
		</Shell>
	);
}

export function CancelPage({ code }: { code: string }) {
	const { me, over } = useMe(code, 'cancel');
	const [conn, setConn] = useState<Connected | null>(null);
	const [takeBack, setTakeBack] = useState(true);
	const [step, setStep] = useState<Step>({ s: 'form' });
	const [ranOut, setRanOut] = useState(false);
	useRunsOut(me && me.msLeft, () => setRanOut(true));
	const dead = over || (ranOut && (step.s === 'form' || step.s === 'error') && <DeadLink message={EXPIRED} ask="cancel" />);
	const withdraw = !me ? [] : me.freeGas ? [{ coinType: SUI.type, amount: me.sui.trading }, { coinType: DEEP.type, amount: me.deep.trading }] : withdrawAll(me.sui, me.deep);
	const back = withdraw.filter((w) => w.amount > 0n);

	async function sign() {
		if (!me || !conn) return;
		const bad = walletProblem(conn, me);
		if (bad) return setStep({ s: 'error', message: bad });
		try {
			setStep({ s: 'busy', what: `Approve in ${conn.wallet.name}…` });
			const digest = me.freeGas
				? await throughWeir(code, conn, { action: 'end', takeBack: takeBack && back.length > 0 }, (what) => setStep({ s: 'busy', what }))
				: await signAndExecute(conn.wallet, conn.account, cancelTransaction({ sender: me.address, limits: me.limits, withdraw: takeBack ? withdraw : [] }), WALLET_CHAIN);
			setStep({ s: 'busy', what: 'Checking it on chain…' });
			await post(code, digest, 'end').then(
				(bot) => setStep({ s: 'done', digest, bot }),
				// It is signed and sent: never offer to sign it again.
				(e) => setStep({ s: 'signed', digest, message: problem(e) }),
			);
		} catch (e) {
			setStep({ s: 'error', message: problem(e) });
		}
	}

	return (
		<Shell
			eyebrow="Cancel · Testnet"
			title={['End your', 'limit']}
			lede="After this Weir cannot spend anything. Only your wallet can do this."
			side={
				<>
					<Rows title="Ending the limit" mark="yes" items={['Stops Weir at once', 'Keeps everything in your wallet', 'Works even if our server is down']} />
					<Rows title="It doesn’t" mark="no" items={['Need our permission', me?.freeGas ? 'Cost you anything' : 'Cost anything but gas']} />
				</>
			}
		>
			{dead}
			{!dead && !me && <p className="status-line">Loading your wallet…</p>}
			{me && !dead && step.s !== 'done' && step.s !== 'signed' && (
				<>
					<p className="muted small">
						{me.limits.length ? `${me.limits.length} limit${me.limits.length > 1 ? 's' : ''} to end (buy and sell).` : 'You have no limit right now.'}
					</p>
					{back.length > 0 && (
						<label className="check">
							<input type="checkbox" checked={takeBack} onChange={(e) => setTakeBack(e.target.checked)} />
							<span>Also move my trading balance back to ordinary coins: {back.map((w) => fmt(w.amount, w.coinType === SUI.type ? SUI : DEEP)).join(' and ')}</span>
						</label>
					)}
					{!conn && step.s === 'form' && <WalletPicker onConnected={setConn} onError={(m) => setStep({ s: 'error', message: m })} />}
					{conn && step.s === 'form' && (
						<>
							<WalletLine address={conn.account.address} />
							<button className="btn btn-accent" disabled={!me.limits.length && !(takeBack && back.length)} onClick={sign}>
								<span>{me.limits.length ? 'End my limit' : 'Move it back'}</span>
								<span className="arr" aria-hidden="true">→</span>
							</button>
							{me.freeGas && <FreeGas />}
						</>
					)}
					{step.s === 'busy' && <p className="status-line">{step.what}</p>}
					{step.s === 'error' && (
						<>
							<p className="err">{step.message}</p>
							<button className="btn btn-line" onClick={() => setStep({ s: 'form' })}>
								<span>Try again</span>
								<span className="arr" aria-hidden="true">→</span>
							</button>
						</>
					)}
				</>
			)}
			{step.s === 'signed' && <Signed digest={step.digest} message={step.message} />}
			{step.s === 'done' && <Done digest={step.digest} bot={step.bot} text="Limit ended" />}
		</Shell>
	);
}

const COINS = [SUI, DEEP];

export function SendPage({ code }: { code: string }) {
	const { me, over } = useMe(code, 'send');
	const [conn, setConn] = useState<Connected | null>(null);
	const [coin, setCoin] = useState(SUI);
	const [amount, setAmount] = useState('');
	const [to, setTo] = useState('');
	const [step, setStep] = useState<Step>({ s: 'form' });
	const [ranOut, setRanOut] = useState(false);
	useRunsOut(me && me.msLeft, () => setRanOut(true));
	const dead = over || (ranOut && (step.s === 'form' || step.s === 'error') && <DeadLink message={EXPIRED} ask="send" />);

	const have = me && (coin === SUI ? me.sui : me.deep);
	const keep = coin === SUI && me && !me.freeGas ? GAS_RESERVE_MIST : 0n;
	const most = have ? (have.coins > keep ? have.coins - keep : 0n) + have.trading : 0n;
	const units = toUnits(amount, coin.decimals);
	const target = to.trim().toLowerCase();
	const wrong =
		amount && !units
			? 'Enter an amount, like 1.5.'
			: units && units > most
				? `You can send up to ${fmt(most, coin)}.`
				: target && !isAddress(target)
					? 'That is not a full Sui address. It starts with 0x and has 64 characters after it.'
					: me && target && sameAddress(target, me.address)
						? 'That is your own address.'
						: null;
	const good = !!units && !!target && !wrong;
	const fromTrading = units && have ? units - (units < have.coins - keep ? units : have.coins > keep ? have.coins - keep : 0n) : 0n;

	async function sign() {
		if (!me || !conn || !good) return;
		const bad = walletProblem(conn, me);
		if (bad) return setStep({ s: 'error', message: bad });
		try {
			const digest = await throughWeir(code, conn, { action: 'send', coin: coin.symbol, amount: String(units), to: target }, (what) => setStep({ s: 'busy', what }));
			setStep({ s: 'busy', what: 'Checking it on chain…' });
			await post(code, digest, 'send').then(
				(bot) => setStep({ s: 'done', digest, bot }),
				// It is signed and sent: never offer to sign it again.
				(e) => setStep({ s: 'signed', digest, message: problem(e) }),
			);
		} catch (e) {
			setStep({ s: 'error', message: problem(e) });
		}
	}

	return (
		<Shell
			eyebrow="Send · Testnet"
			title={['Send', 'coins']}
			lede="Send SUI or DEEP from your own wallet to any Sui address. You sign it, and only you can."
			side={
				<>
					<Rows title="You sign" mark="yes" items={[units ? `${fmt(units, coin)} leaves your wallet` : 'The exact amount', target && isAddress(target) ? `It goes to ${shortAddress(target)}` : 'The exact address', me?.freeGas ? 'Weir pays the gas' : 'You pay a little gas']} />
					<Rows title="Weir can’t" mark="no" items={['Send your money by itself', 'Change the amount or the address', 'Get it back if the address is wrong']} />
				</>
			}
		>
			{dead}
			{!dead && !me && <p className="status-line">Loading your wallet…</p>}
			{me && !dead && step.s !== 'done' && step.s !== 'signed' && (
				<>
					<div className="field">
						<span className="ledger-h">Send</span>
						<div className="chips">
							{COINS.map((c) => (
								<button key={c.symbol} className={`chip ${coin === c ? 'on' : ''}`} onClick={() => (setCoin(c), setAmount(''))}>
									{c.symbol}
								</button>
							))}
							<input className={`chip chip-input ${amount ? 'on' : ''}`} inputMode="decimal" aria-label={`Amount of ${coin.symbol}`} value={amount} placeholder="Amount" onChange={(e) => setAmount(e.target.value.replace(',', '.'))} />
						</div>
						<p className="muted small">You can send up to {fmt(most, coin)}.</p>
					</div>
					<div className="field">
						<label className="ledger-h" htmlFor="to">To</label>
						<input id="to" className="address-input num" value={to} placeholder="0x…" autoComplete="off" autoCapitalize="off" spellCheck={false} onChange={(e) => setTo(e.target.value)} />
					</div>
					{wrong && <p className="err">{wrong}</p>}
					{good && fromTrading > 0n && <p className="muted small">{fmt(fromTrading, coin)} of it comes from your trading balance, so Weir will have less to trade with.</p>}
					{!conn && step.s === 'form' && <WalletPicker onConnected={setConn} onError={(m) => setStep({ s: 'error', message: m })} />}
					{conn && step.s === 'form' && (
						<>
							<WalletLine address={conn.account.address} />
							<button className="btn btn-accent" disabled={!good} onClick={sign}>
								<span>{units && !wrong ? `Send ${fmt(units, coin)}` : 'Send'}</span>
								<span className="arr" aria-hidden="true">→</span>
							</button>
							{me.freeGas && <FreeGas />}
						</>
					)}
					{step.s === 'busy' && <p className="status-line">{step.what}</p>}
					{step.s === 'error' && (
						<>
							<p className="err">{step.message}</p>
							<button className="btn btn-line" onClick={() => setStep({ s: 'form' })}>
								<span>Try again</span>
								<span className="arr" aria-hidden="true">→</span>
							</button>
						</>
					)}
				</>
			)}
			{step.s === 'signed' && <Signed digest={step.digest} message={step.message} />}
			{step.s === 'done' && <Done digest={step.digest} bot={step.bot} text="Sent" />}
		</Shell>
	);
}
