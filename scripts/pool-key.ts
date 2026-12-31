import { spawnSync } from 'node:child_process';
import { MLDSA65Keypair } from '@mysten/sui/keypairs/mldsa65';
import { POOL_KEY, fromKeychain } from './keychain.js';

// Makes the giveaway pool's key, straight into the Keychain, and prints only its address.
// If the key is already there, prints the address it has.   pnpm pool-key
try {
	fromKeychain('GIFT_SECRET_KEY', POOL_KEY);
} catch {
	const secret = new MLDSA65Keypair().getSecretKey();
	// Through stdin, so the key is never in a process list.
	const r = spawnSync('security', ['-i'], { input: `add-generic-password -a "${process.env.USER}" -s "${POOL_KEY}" -w "${secret}"\n` });
	if (r.status !== 0) throw new Error('The Keychain did not take the key');
	fromKeychain('GIFT_SECRET_KEY', POOL_KEY);
}
console.log(MLDSA65Keypair.fromSecretKey(process.env.GIFT_SECRET_KEY!).toSuiAddress());
