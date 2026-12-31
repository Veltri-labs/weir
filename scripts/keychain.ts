import { execFileSync } from 'node:child_process';

/** The bot's first key (Ed25519) and the one replacing it (ML-DSA-65). */
export const OLD_BOT_KEY = 'sui-tg-bot-spender-testnet';
export const NEW_BOT_KEY = 'sui-tg-bot-spender-mldsa65-testnet';
/** The giveaway pool's key (ML-DSA-65). It holds only what is being given away. */
export const POOL_KEY = 'weir-gift-pool-mldsa65-testnet';

// Local scripts read secrets from the macOS Keychain (Vercel has them as env vars instead).
export function fromKeychain(envName: string, service: string): void {
	if (process.env[envName]) return;
	try {
		process.env[envName] = execFileSync('security', ['find-generic-password', '-a', process.env.USER ?? '', '-s', service, '-w'], { encoding: 'utf8' }).trim();
	} catch {
		throw new Error(`${envName} is not set and Keychain has no "${service}"`);
	}
}
