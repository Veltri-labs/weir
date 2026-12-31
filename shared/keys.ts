// What kind of key signs for a wallet, and the words the bot and the dashboard use for it.
//
// On Sui an address has a list of keys allowed to sign for it (address aliases, 0x2::address_alias).
// The list holds addresses, and an address does not say what kind of key is behind it. So a key's
// kind is only known once we have seen it sign, and a key we have not seen is "unknown", never fine.

/** `classical` is Ed25519 and ECDSA. `multisig` is any shared wallet, including Slush's hybrid accounts. */
export type KeyKind = 'mldsa65' | 'classical' | 'zklogin' | 'passkey' | 'multisig';

/**
 * Where an address is on the way to a post-quantum key:
 * add (only an old key) → test (a second key is there, never seen signing) → remove (the new key
 * works, an old one still can too) → done (every key on the list is ML-DSA-65).
 */
export type KeyStep = 'add' | 'test' | 'remove' | 'done' | 'unsupported' | 'unknown';

export type KeyStatus = 'secured' | 'upgrade' | 'unsupported' | 'unknown';
export type KeyReport = { status: KeyStatus; step: KeyStep; kinds: KeyKind[]; /** Weir's own key is ML-DSA-65 with no old key left. */ weirDone: boolean };

export function stepOf(allowed: string[], kindOf: (address: string) => KeyKind | undefined): KeyStep {
	const kinds = allowed.map(kindOf);
	if (!kinds.length) return 'unknown';
	if (kinds.every((k) => k === 'mldsa65')) return 'done';
	const seen = kinds.filter((k) => k !== undefined);
	const unseen = seen.length < kinds.length;
	if (seen.includes('mldsa65')) return unseen ? 'unknown' : 'remove';
	if (seen.some((k) => k !== 'classical')) return 'unsupported';
	if (!seen.length) return 'unknown';
	return unseen ? 'test' : 'add';
}

/** "Secured" needs both sides: the wallet, and the Weir key it trades through. */
export function report(wallet: KeyStep, weir: KeyStep, kinds: KeyKind[]): KeyReport {
	const weirDone = weir === 'done';
	const status: KeyStatus = wallet === 'done' ? (weirDone ? 'secured' : 'unsupported') : wallet === 'unsupported' || wallet === 'unknown' ? wallet : 'upgrade';
	return { status, step: wallet, kinds, weirDone };
}

export const STATUS_LABEL: Record<KeyStatus, string> = {
	secured: 'Post-quantum secured',
	upgrade: 'Upgrade available',
	unsupported: 'Not supported yet',
	unknown: 'Not checked yet',
};

/** One or two sentences on what the status means for this wallet. */
export function explain(r: KeyReport): string {
	switch (r.step) {
		case 'done':
			return r.weirDone
				? 'Your wallet and Weir both sign with ML-DSA-65 keys, and no old key is left on either.'
				: "Your wallet signs with an ML-DSA-65 key and no old key is left. Weir can't show the same for its own key right now, so this is not called secured.";
		case 'remove':
			return 'Your new key works. Your old key can still sign too, so one step is left: remove the old key in your wallet app.';
		case 'test':
			return "A second key was added to your wallet, but Weir has not seen it sign anything. Don't remove your old key until a small test transaction signed by the new one has worked.";
		case 'add':
			return 'Your wallet signs with an older kind of key. A large enough quantum computer could one day break it. None exists today, so this is optional: trading works the same either way.';
		case 'unsupported':
			return r.kinds.includes('zklogin')
				? "You sign in with an account like Google (zkLogin). Sui's sign-in is not post-quantum yet, so there is nothing to upgrade today. Everything works as before."
				: r.kinds.includes('passkey')
					? 'You sign with a passkey. No wallet we checked can upgrade those yet. Everything works as before.'
					: 'This wallet is shared between several keys, and Weir does not grade those yet. Everything works as before.';
		case 'unknown':
			return 'Weir has not seen every key that can sign for this wallet, so it cannot say. Everything works as before.';
	}
}

/**
 * What wallets offer, checked 2026-12-29. Slush: read from extension 26.23.1 itself (its labels are
 * quoted below); it is an alpha behind Developer mode and a switch Slush controls, for Ed25519
 * accounts from a recovery phrase. No other wallet was found to offer it. Check again before
 * changing this: steps that do not work are worse than none.
 */
export const SLUSH_STEPS = [
	'In the Slush extension, turn on Developer mode in Settings, then "Quantum-resistant accounts". Slush warns that this is an alpha and could lose funds, so only do it with a testnet wallet.',
	'Open the account\'s menu, tap "Quantum security", then "Upgrade". Slush adds the new key first, signed by your old one.',
	'Slush then has the new key itself sign "Retire the old key". That is the test: if the new key cannot sign, the old key stays.',
	'If Slush stops halfway, your account still works. Open "Quantum security" again to finish.',
];
export const WALLET_NOTE = 'Only for Slush accounts made from a recovery phrase. If you don\'t see "Quantum security", Slush has not opened it to you yet, and there is nothing else to do. We found no other wallet app that offers this today.';
export const BY_HAND = 'If your wallet lets you do it step by step, keep this order: add the new key, send a small test transaction signed by it, and only then remove the old key.';
export const NEVER = 'Weir never asks for your recovery phrase or secret key, and never adds a key to your wallet. Anyone who asks for them is trying to steal from you.';
