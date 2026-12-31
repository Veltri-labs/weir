import { Transaction } from '@mysten/sui/transactions';
import { MLDSA65Keypair } from '@mysten/sui/keypairs/mldsa65';
import { fromBase64, toBase64 } from '@mysten/sui/utils';
import { client } from './chain.js';
import type { Payment } from './store.js';
import { SUI, sendTransaction } from '../shared/chain.js';
import { POOL_ADDRESS } from '../shared/deployment.js';

// Free test SUI for the first people to try Weir, paid from a pool wallet with its own key. The pool
// holds only what is being given away, so nothing here can touch the gas that pays for trades.

export const GIFT_MIST = 10_000_000_000n;

/** Is this the code from the post? With no code set, nothing is right, so the claim is closed. */
export function rightCode(text: string): boolean {
	const code = process.env.GIFT_CODE?.trim().toLowerCase();
	return !!code && text.trim().toLowerCase() === code;
}

function poolKey(): MLDSA65Keypair {
	const secret = process.env.GIFT_SECRET_KEY?.trim();
	if (!secret) throw new Error('GIFT_SECRET_KEY is not set');
	const key = MLDSA65Keypair.fromSecretKey(secret);
	if (key.toSuiAddress() !== POOL_ADDRESS) throw new Error('GIFT_SECRET_KEY is not the key of the pool in shared/deployment.ts');
	return key;
}

/** Signed but not sent, so it can be written down first. Building runs it against the chain. */
export async function signGift(to: string): Promise<Payment> {
	const tx: Transaction = sendTransaction({ sender: POOL_ADDRESS, to, coinType: SUI.type, fromCoins: 0n, fromTrading: GIFT_MIST, coinIds: null });
	tx.setGasPayment([]);
	const bytes = await tx.build({ client: client() });
	const { signature } = await poolKey().signTransaction(bytes);
	return { digest: await tx.getDigest(), bytes: toBase64(bytes), signature };
}

/** Sends it. The same signed payment can be sent any number of times and happens once. */
export async function sendGift(p: Payment): Promise<'paid' | 'failed' | 'unknown'> {
	const read = (r: { $kind: string; Transaction?: { status: { success: boolean } } }) => (r.$kind === 'Transaction' && r.Transaction?.status.success ? 'paid' : 'failed');
	try {
		return read(await client().core.executeTransaction({ transaction: fromBase64(p.bytes), signatures: [p.signature] }));
	} catch {
		// It may still have gone through. Only the chain can say.
		return client().core.waitForTransaction({ digest: p.digest, timeout: 10_000 }).then(read, () => 'unknown' as const);
	}
}
