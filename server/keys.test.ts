import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Keypair } from '@mysten/sui/cryptography';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { MLDSA65Keypair } from '@mysten/sui/keypairs/mldsa65';
import { Secp256k1Keypair } from '@mysten/sui/keypairs/secp256k1';
import { Secp256r1Keypair } from '@mysten/sui/keypairs/secp256r1';
import { MultiSigPublicKey } from '@mysten/sui/multisig';
import { keyIn, signerFor } from './keys.js';
import { report, stepOf, type KeyKind } from '../shared/keys.js';

// Who may link a wallet, and what its key is called. No network: the chain's list is passed in.

const msg = new TextEncoder().encode('Link this wallet');
const sign = async (k: Keypair, m = msg) => (await k.signPersonalMessage(m)).signature;
const none = [undefined];
const list = (...keys: string[]) => async () => [keys];

test('every ordinary wallet type links with its own key', async () => {
	for (const k of [new Ed25519Keypair(), new Secp256k1Keypair(), new Secp256r1Keypair(), new MLDSA65Keypair()]) {
		const a = k.toSuiAddress();
		assert.equal((await signerFor(a, msg, await sign(k), none, list(a)))?.key, a, k.getKeyScheme());
	}
	const [x, y] = [new Ed25519Keypair(), new MLDSA65Keypair()];
	const shared = MultiSigPublicKey.fromPublicKeys({ threshold: 2, publicKeys: [x, y].map((k) => ({ publicKey: k.getPublicKey(), weight: 1 })) });
	const both = shared.combinePartialSignatures([await sign(x), await sign(y)]);
	assert.deepEqual(await signerFor(shared.toSuiAddress(), msg, both, none, list(shared.toSuiAddress())), { key: shared.toSuiAddress(), kind: 'multisig' });
});

test('an upgraded wallet links with its new key, and its removed old key is refused', async () => {
	const old = new Ed25519Keypair();
	const next = new MLDSA65Keypair();
	const a = old.toSuiAddress();
	assert.deepEqual(await signerFor(a, msg, await sign(next), none, list(a, next.toSuiAddress())), { key: next.toSuiAddress(), kind: 'mldsa65' });
	assert.ok(await signerFor(a, msg, await sign(old), none, list(a, next.toSuiAddress())), 'halfway, both work');
	// The old key still derives to the address. Only the list says it is gone.
	assert.equal(await signerFor(a, msg, await sign(old), none, list(next.toSuiAddress())), null);
});

test('a key not on the list, a changed message and junk are refused', async () => {
	const me = new Ed25519Keypair().toSuiAddress();
	const stranger = new MLDSA65Keypair();
	assert.equal(await signerFor(me, msg, await sign(stranger), none, list(me)), null);
	const k = new MLDSA65Keypair();
	assert.equal(await signerFor(k.toSuiAddress(), new TextEncoder().encode('Something else'), await sign(k), none, list(k.toSuiAddress())), null);
	for (const junk of ['', 'AAAA', 'not base64!']) assert.equal(await signerFor(me, msg, junk, none, list(me)), null);
});

test('when the list cannot be read, nothing is accepted', async () => {
	const k = new Ed25519Keypair();
	await assert.rejects(signerFor(k.toSuiAddress(), msg, await sign(k), none, async () => { throw new Error('down'); }), /down/);
});

test('a key is recognised by its signature alone', async () => {
	const k = new MLDSA65Keypair();
	const other = new Ed25519Keypair().toSuiAddress();
	assert.deepEqual(keyIn(await sign(k), [other, k.toSuiAddress()]), { key: k.toSuiAddress(), kind: 'mldsa65' });
	assert.equal(keyIn(await sign(k), [other]), null);
});

test('"secured" needs every key on both sides to be ML-DSA-65', () => {
	const kinds: Record<string, KeyKind> = { old: 'classical', pq: 'mldsa65', pq2: 'mldsa65', zk: 'zklogin', pass: 'passkey', multi: 'multisig' };
	const step = (...keys: string[]) => stepOf(keys, (k) => kinds[k]);
	assert.deepEqual([step('old'), step('old', '?'), step('old', 'pq'), step('pq'), step('pq', 'pq2')], ['add', 'test', 'remove', 'done', 'done']);
	assert.deepEqual([step('zk'), step('pass'), step('multi')], ['unsupported', 'unsupported', 'unsupported']);
	assert.deepEqual([step('?'), step('pq', '?'), step()], ['unknown', 'unknown', 'unknown'], 'a key nobody has seen is never called safe');
	assert.equal(report('done', 'done', []).status, 'secured');
	for (const weir of ['add', 'test', 'remove', 'unknown'] as const) assert.notEqual(report('done', weir, []).status, 'secured');
	for (const mine of ['add', 'test', 'remove', 'unsupported', 'unknown'] as const) assert.notEqual(report(mine, 'done', []).status, 'secured');
});
