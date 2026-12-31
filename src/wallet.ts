import { getWallets, isWalletWithRequiredFeatureSet, type Wallet, type WalletWithRequiredFeatures } from '@mysten/wallet-standard';

// Taken from SuiHub Live's tested wallet code.

export type SuiWallet = WalletWithRequiredFeatures;
export type SuiAccount = SuiWallet['accounts'][number];

// Every Sui wallet in this browser that can sign a message.
export function signInWallets(): SuiWallet[] {
	return getWallets()
		.get()
		.filter((w: Wallet): w is SuiWallet => isWalletWithRequiredFeatureSet(w) && 'sui:signPersonalMessage' in w.features);
}

// Wallets register when their code loads, which can be after the page.
export function onWalletsChange(fn: () => void) {
	const api = getWallets();
	const offA = api.on('register', fn);
	const offB = api.on('unregister', fn);
	return () => {
		offA();
		offB();
	};
}

/**
 * `want` is the account the page needs. A wallet that already knows this site hands back the account
 * it used last without asking, so when that is another one it is told to forget the site and ask again.
 */
export async function connect(wallet: SuiWallet, want?: string): Promise<SuiAccount> {
	const ask = async () => {
		const { accounts } = await wallet.features['standard:connect'].connect();
		return accounts.length ? accounts : wallet.accounts;
	};
	let accounts = await ask();
	const has = () => accounts.find((a) => a.address === want);
	const forget = (wallet.features as Record<string, any>)['standard:disconnect'];
	if (want && accounts.length && !has() && forget) {
		await forget.disconnect();
		accounts = await ask();
	}
	const account = has() ?? accounts[0];
	if (!account) throw new Error('The wallet shared no account');
	return account;
}

export async function signMessage(wallet: SuiWallet, account: SuiAccount, message: Uint8Array): Promise<string> {
	const f = (wallet.features as Record<string, any>)['sui:signPersonalMessage'];
	if (!f) throw new Error(`${wallet.name} cannot sign messages`);
	const out = await f.signPersonalMessage({ message, account });
	return out.signature as string;
}

export const isRejection = (e: unknown) => /rejected|denied|declined|cancell?ed/i.test(e instanceof Error ? e.message : String(e));

// Signs and sends a transaction in the wallet; returns its digest.
export async function signAndExecute(wallet: SuiWallet, account: SuiAccount, transaction: { toJSON(): Promise<string> }, chain: `${string}:${string}`): Promise<string> {
	const f = (wallet.features as Record<string, any>)['sui:signAndExecuteTransaction'];
	if (!f) throw new Error(`${wallet.name} cannot sign transactions`);
	const out = await f.signAndExecuteTransaction({ transaction, account, chain });
	return out.digest as string;
}

export const onChain = (account: SuiAccount, chain: string) => account.chains.includes(chain as never);

/** Signs without sending, for a transaction whose gas someone else pays. Refuses if the wallet changed it. */
export async function signOnly(wallet: SuiWallet, account: SuiAccount, bytes: string, chain: `${string}:${string}`): Promise<string> {
	const f = (wallet.features as Record<string, any>)['sui:signTransaction'];
	if (!f) throw new Error(`${wallet.name} cannot sign transactions`);
	const { Transaction } = await import('@mysten/sui/transactions');
	const out = await f.signTransaction({ transaction: Transaction.from(bytes), account, chain });
	if (out.bytes !== bytes) throw new Error(`${wallet.name} changed the transaction, so it was not sent. Nothing was spent.`);
	return out.signature as string;
}
