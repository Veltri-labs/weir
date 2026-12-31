import { useEffect, useState } from 'react';
import { shortAddress, slushBrowseUrl } from '../shared/link';
import { connect, isRejection, onWalletsChange, signInWallets, type SuiAccount, type SuiWallet } from './wallet';

// Wallet picking shared by the limit and cancel pages: find wallets, connect one, and make sure
// it is the wallet this chat linked.

export type Connected = { wallet: SuiWallet; account: SuiAccount };

export function useWallets() {
	const [wallets, setWallets] = useState<SuiWallet[]>(() => signInWallets());
	const [waited, setWaited] = useState(false);
	useEffect(() => {
		const refresh = () => setWallets(signInWallets());
		const off = onWalletsChange(refresh);
		const t = setTimeout(() => {
			refresh();
			setWaited(true);
		}, 1500);
		return () => {
			off();
			clearTimeout(t);
		};
	}, []);
	return { wallets, waited };
}

export const problem = (e: unknown) => (isRejection(e) ? 'You closed the wallet window. Nothing was signed.' : e instanceof Error ? e.message : String(e));

export function WalletPicker({ address, onConnected, onError }: { /** The wallet this page is for. */ address: string; onConnected: (c: Connected) => void; onError: (message: string) => void }) {
	const { wallets, waited } = useWallets();
	const [busy, setBusy] = useState<string | null>(null);
	async function pick(wallet: SuiWallet) {
		setBusy(`Waiting for ${wallet.name}…`);
		try {
			onConnected({ wallet, account: await connect(wallet, address) });
		} catch (e) {
			onError(problem(e));
		} finally {
			setBusy(null);
		}
	}
	if (busy) return <p className="status-line">{busy}</p>;
	return (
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
	);
}

export const WalletLine = ({ address }: { address: string }) => (
	<p className="wallet-line">
		Wallet <b className="num">{shortAddress(address)}</b>
	</p>
);
