import { useEffect, useRef, useState } from 'react';
import { linkMessage, shortAddress, slushBrowseUrl } from '../shared/link';
import { linkPage } from './content';
import { DeadLink, DeadLinkError, EXPIRED, answer, useRunsOut } from './DeadLink';
import { RollText } from './RollText';
import { Top } from './Top';
import { connect, isRejection, onWalletsChange, signInWallets, signMessage, type SuiAccount, type SuiWallet } from './wallet';

type Step =
	| { s: 'checking' }
	| { s: 'dead'; message: string }
	| { s: 'choose' }
	| { s: 'busy'; what: string }
	| { s: 'connected'; wallet: SuiWallet; account: SuiAccount }
	| { s: 'done'; address: string; bot: string | null }
	| { s: 'error'; message: string };

const post = async <T,>(path: string, data: unknown) =>
	answer<T>(await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }));

export function Link({ code }: { code: string }) {
	const [wallets, setWallets] = useState<SuiWallet[]>(() => signInWallets());
	const [waited, setWaited] = useState(false);
	const [step, setStep] = useState<Step>({ s: 'checking' });
	const [msLeft, setMsLeft] = useState<number | null>(null);
	const reported = useRef(false);

	useEffect(() => {
		const refresh = () => setWallets(signInWallets());
		const off = onWalletsChange(refresh);
		// Wallets inject themselves after load; give them a moment before reporting what we see.
		const t = setTimeout(() => {
			refresh();
			setWaited(true);
			if (reported.current) return;
			reported.current = true;
			post('/api/seen', { code, wallets: signInWallets().map((w) => w.name), ua: navigator.userAgent }).catch(() => {});
		}, 2000);
		return () => {
			off();
			clearTimeout(t);
		};
	}, [code]);

	useEffect(() => {
		fetch(`/api/link?code=${encodeURIComponent(code)}`)
			.then((r) => answer<{ msLeft: number }>(r))
			.then(
				(a) => {
					setMsLeft(a.msLeft);
					setStep({ s: 'choose' });
				},
				// Only a clear "no" stops here. If the check itself fails, the server checks again at the end.
				(e) => setStep(e instanceof DeadLinkError ? { s: 'dead', message: e.message } : { s: 'choose' }),
			);
	}, [code]);
	// While the wallet is open the server decides, so an answer on its way is not thrown away.
	useRunsOut(msLeft, () => setStep((now) => (now.s === 'busy' || now.s === 'done' ? now : { s: 'dead', message: EXPIRED })));

	const fail = (e: unknown) =>
		setStep(e instanceof DeadLinkError ? { s: 'dead', message: e.message } : { s: 'error', message: isRejection(e) ? 'You closed the wallet window. Nothing was signed.' : e instanceof Error ? e.message : String(e) });

	async function pick(wallet: SuiWallet) {
		setStep({ s: 'busy', what: `Waiting for ${wallet.name}…` });
		try {
			setStep({ s: 'connected', wallet, account: await connect(wallet) });
		} catch (e) {
			fail(e);
		}
	}

	async function sign(wallet: SuiWallet, account: SuiAccount) {
		setStep({ s: 'busy', what: `Approve the message in ${wallet.name}…` });
		try {
			const signature = await signMessage(wallet, account, new TextEncoder().encode(linkMessage(code)));
			setStep({ s: 'busy', what: 'Checking the signature…' });
			const r = await post<{ bot: string | null }>('/api/link', { code, address: account.address, signature });
			setStep({ s: 'done', address: account.address, bot: r.bot });
		} catch (e) {
			fail(e);
		}
	}

	// Which of the three steps the person is on, for the progress row.
	const at = step.s === 'done' ? 2 : step.s === 'connected' || (step.s === 'busy' && step.what.startsWith('Approve')) ? 1 : 0;

	return (
		<>
			<Top bare />
			<main className="link wrap">
				<div className="panel">
					<p className="eyebrow">{linkPage.eyebrow}</p>
					<h1 className="display link-title">
						{linkPage.title.map((line, i) => (
							<span key={line} className="line">
								<RollText text={line} delay={150 + i * 240} />
							</span>
						))}
					</h1>
					<p className="lede">{linkPage.lede}</p>

					<ol className="progress" aria-label="Progress">
						{linkPage.steps.map((label, i) => (
							<li key={label} className={i < at ? 'done' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}>
								<span className="num">{String(i + 1).padStart(2, '0')}</span> {label}
							</li>
						))}
					</ol>

					{step.s === 'checking' && <p className="status-line">Checking your link…</p>}
					{step.s === 'dead' && <DeadLink message={step.message} ask="link" />}

					{step.s === 'choose' && (
						<>
							{wallets.map((w) => (
								<button key={w.name} className="wallet" onClick={() => pick(w)}>
									{w.icon && <img src={w.icon} alt="" width={28} height={28} />}
									<span>Connect {w.name}</span>
									<span className="arr" aria-hidden="true">→</span>
								</button>
							))}
							{wallets.length === 0 && !waited && <p className="status-line">Looking for a wallet…</p>}
							{wallets.length === 0 && waited && (
								<div className="note">
									<p>
										<b>No Sui wallet in this browser.</b>
									</p>
									<p className="muted">On a phone, open this page in the Slush app. On a computer, install the Slush extension and reload.</p>
									<a className="btn btn-accent" href={slushBrowseUrl(location.href)}>
										<span>Open in Slush</span>
										<span className="arr" aria-hidden="true">→</span>
									</a>
								</div>
							)}
						</>
					)}

					{step.s === 'busy' && <p className="status-line">{step.what}</p>}

					{step.s === 'connected' && (
						<>
							<p className="wallet-line">
								Wallet <b className="num">{shortAddress(step.account.address)}</b>
							</p>
							<button className="btn btn-accent" onClick={() => sign(step.wallet, step.account)}>
								<span>Sign to link</span>
								<span className="arr" aria-hidden="true">→</span>
							</button>
							<p className="muted small">You sign a short message. It sends no money and approves no spending.</p>
						</>
					)}

					{step.s === 'done' && (
						<>
							<p className="linked-ok">Linked {shortAddress(step.address)}</p>
							<p className="muted">Go back to Telegram. Weir has sent you a message.</p>
							{step.bot && (
								<a className="btn btn-accent" href={`https://t.me/${step.bot}`}>
									<span>Back to Telegram</span>
									<span className="arr" aria-hidden="true">→</span>
								</a>
							)}
						</>
					)}

					{step.s === 'error' && (
						<>
							<p className="err">{step.message}</p>
							<button className="btn btn-line" onClick={() => setStep({ s: 'choose' })}>
								<span>Try again</span>
								<span className="arr" aria-hidden="true">→</span>
							</button>
						</>
					)}
				</div>

				<div className="facts">
					<div>
						<h3 className="ledger-h">Linking does</h3>
						{linkPage.does.map((d) => (
							<div key={d} className="row">
								<span className="mark yes">✓</span>
								<span>{d}</span>
							</div>
						))}
					</div>
					<div>
						<h3 className="ledger-h">Linking doesn’t</h3>
						{linkPage.doesNot.map((d) => (
							<div key={d} className="row">
								<span className="mark no">✕</span>
								<span>{d}</span>
							</div>
						))}
					</div>
				</div>
			</main>
			<footer className="foot"><div className="wrap">Sui testnet test. No real money.</div></footer>
		</>
	);
}
