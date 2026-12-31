import { bcs } from '@mysten/sui/bcs';
import { parseSerializedSignature } from '@mysten/sui/cryptography';
import { MultiSigPublicKey } from '@mysten/sui/multisig';
import { deriveObjectID, normalizeStructTag, normalizeSuiAddress } from '@mysten/sui/utils';
import { publicKeyFromRawBytes, verifyPersonalMessageSignature } from '@mysten/sui/verify';
import { client, type BotConfig } from './chain.js';
import type { Store } from './store.js';
import { GRAPHQL_URL, sameAddress } from '../shared/chain.js';
import { report, stepOf, type KeyKind, type KeyReport } from '../shared/keys.js';

// Which keys may sign for an address, and what kind each one is.
//
// The list is always read from the chain. A key that derives to an address is NOT enough: once a
// wallet has moved to a new key and removed the old one, the old key still derives to the address
// but must be refused.

const AliasesBcs = bcs.struct('AddressAliases', { id: bcs.Address, aliases: bcs.struct('VecSet', { contents: bcs.vector(bcs.Address) }) });
const ALIASES_TYPE = normalizeStructTag('0x2::address_alias::AddressAliases');

/** Where Sui keeps an address's list. The object exists only once the address has turned lists on. */
export const aliasListId = (address: string) => deriveObjectID('0xa', '0x2::address_alias::AliasKey', bcs.Address.serialize(normalizeSuiAddress(address)).toBytes());

/** The keys allowed to sign for each address now. Throws if any list can't be read. */
export async function allowedKeys(addresses: string[]): Promise<string[][]> {
	const { objects } = await client().core.getObjects({ objectIds: addresses.map(aliasListId), include: { content: true } });
	return addresses.map((address, i) => {
		const o = objects[i];
		// Sui treats "no list" as "only its own key". Any other error is not that answer.
		if (o instanceof Error) {
			if ((o as Error & { reason?: string }).reason === 'notFound') return [normalizeSuiAddress(address)];
			throw o;
		}
		if (!o || normalizeStructTag(o.type) !== ALIASES_TYPE) throw new Error('Unexpected address alias object');
		const keys = AliasesBcs.parse(o.content).aliases.contents.map((a) => normalizeSuiAddress(a));
		if (!keys.length) throw new Error('Empty address alias list');
		return keys;
	});
}

type VerifyClient = NonNullable<Parameters<typeof verifyPersonalMessageSignature>[2]>['client'];

/**
 * The key that signed `message` for `address`, if the address allows it now. Null when the
 * signature is wrong or its key is not on the list. Throws when the list can't be read.
 */
export async function signerFor(
	address: string,
	message: Uint8Array,
	signature: string,
	/** zkLogin signatures are checked by the network they were made for; the rest need no network. */
	clients: VerifyClient[],
	allowed: (addresses: string[]) => Promise<string[][]> = allowedKeys,
): Promise<{ key: string; kind: KeyKind } | null> {
	const kind = kindOf(signature);
	if (!kind) return null;
	const [keys] = await allowed([address]);
	for (const key of keys!) {
		for (const c of kind === 'zklogin' || kind === 'multisig' ? clients : clients.slice(0, 1)) {
			try {
				await verifyPersonalMessageSignature(message, signature, { address: key, client: c });
				return { key, kind };
			} catch {
				// not this key, or not this network
			}
		}
	}
	return null;
}

function kindOf(signature: string): KeyKind | null {
	try {
		switch (parseSerializedSignature(signature).signatureScheme) {
			case 'MLDSA65':
				return 'mldsa65';
			case 'ED25519':
			case 'Secp256k1':
			case 'Secp256r1':
				return 'classical';
			case 'ZkLogin':
				return 'zklogin';
			case 'Passkey':
				return 'passkey';
			case 'MultiSig':
				return 'multisig';
			default:
				return null;
		}
	} catch {
		return null;
	}
}

/** Which of `keys` made this signature, and its kind. An address is a hash of the key's kind and bytes, so this needs no trust. */
export function keyIn(signature: string, keys: string[]): { key: string; kind: KeyKind } | null {
	const kind = kindOf(signature);
	if (!kind) return null;
	const p = parseSerializedSignature(signature);
	const pk = p.signatureScheme === 'MultiSig' ? new MultiSigPublicKey(p.multisig!.multisig_pk) : publicKeyFromRawBytes(p.signatureScheme, p.publicKey!);
	const key = keys.find((k) => pk.verifyAddress(k));
	return key ? { key, kind } : null;
}

/** Looks through the address's latest transactions for signatures by these keys. */
export async function seenOnChain(address: string, keys: string[]): Promise<Record<string, KeyKind>> {
	const r = await fetch(GRAPHQL_URL, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			query: 'query($a: SuiAddress!) { transactions(last: 20, filter: { sentAddress: $a }) { nodes { signatures { signatureBytes } } } }',
			variables: { a: address },
		}),
		signal: AbortSignal.timeout(8000),
	});
	const j = (await r.json()) as { data?: { transactions?: { nodes: { signatures: { signatureBytes: string }[] }[] } } };
	if (!j.data?.transactions) throw new Error('Could not read transactions');
	const found: Record<string, KeyKind> = {};
	for (const s of j.data.transactions.nodes.flatMap((n) => n.signatures)) {
		const hit = keyIn(s.signatureBytes, keys);
		if (hit) found[hit.key] = hit.kind;
	}
	return found;
}

export type KeyDeps = { store: Pick<Store, 'keyKinds' | 'rememberKeys'>; chain: { allowedKeys: typeof allowedKeys; seenOnChain: typeof seenOnChain; readConfig: () => Promise<Pick<BotConfig, 'bot'>> } };

/**
 * The wallet's status now. `look` also searches the chain for keys we have not seen sign; it is
 * slower, so the panel leaves it out. Throws when the lists can't be read.
 */
export async function keyReport(address: string, d: KeyDeps, look = false): Promise<KeyReport> {
	const { bot } = await d.chain.readConfig();
	const [mine, weir] = await d.chain.allowedKeys(bot ? [address, bot] : [address]);
	const known = await d.store.keyKinds(mine!);
	const unseen = mine!.filter((k) => !known[k]);
	if (look && unseen.length) {
		const found = await d.chain.seenOnChain(address, unseen).catch(() => ({}));
		Object.assign(known, found);
		await d.store.rememberKeys(found);
	}
	// The contract only takes a bot that proved it runs our code, and our code only makes ML-DSA-65
	// keys. Any other key on its list is one we know nothing about.
	const botKind = (k: string): KeyKind | undefined => (bot && sameAddress(bot, k) ? 'mldsa65' : undefined);
	return report(stepOf(mine!, (k) => known[k]), stepOf(weir ?? [], botKind), [...new Set(mine!.map((k) => known[k]).filter((k) => k !== undefined))]);
}
