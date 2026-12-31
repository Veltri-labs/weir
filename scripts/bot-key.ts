import { spawnSync } from 'node:child_process';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { MLDSA65Keypair } from '@mysten/sui/keypairs/mldsa65';
import type { Keypair } from '@mysten/sui/cryptography';
import { Transaction } from '@mysten/sui/transactions';
import { client } from '../server/chain.js';
import { aliasListId, allowedKeys, seenOnChain } from '../server/keys.js';
import { BOT_ADDRESS, BOT_KEYS, txUrl } from '../shared/chain.js';
import { NEW_BOT_KEY, OLD_BOT_KEY, fromKeychain } from './keychain.js';

// Moves the bot's address to an ML-DSA-65 key without changing the address, so limits people have
// already signed keep working. Testnet.
//   pnpm bot-key            show which keys can sign for the bot
//   pnpm bot-key create     make the new key, straight into the Keychain (never printed)
//   pnpm bot-key add        let the new key sign too (signed by the old key)
//   pnpm bot-key retire --live-bot-uses-new-key
//                           remove the old key (signed by the new key). The live bot stops trading
//                           if it still has the old one, so deploy the new key first.

const what = process.argv[2] ?? 'status';
const load = (service: string) => {
	delete process.env.BOT_K;
	fromKeychain('BOT_K', service);
	return process.env.BOT_K!;
};

async function send(tx: Transaction, signer: Keypair, label: string) {
	tx.setSender(BOT_ADDRESS);
	const r = await client().core.signAndExecuteTransaction({ transaction: tx, signer });
	const t = r.Transaction ?? r.FailedTransaction!;
	if (!t.status.success) throw new Error(`${label} failed: ${t.status.error?.message}`);
	await client().core.waitForTransaction({ digest: t.digest, timeout: 20_000 });
	console.log(`${label}: ${txUrl(t.digest)}`);
}
const call = (fn: string, args: (tx: Transaction) => any[]) => {
	const tx = new Transaction();
	tx.moveCall({ target: `0x2::address_alias::${fn}`, arguments: args(tx) });
	return tx;
};
const list = aliasListId(BOT_ADDRESS);

if (what === 'create') {
	const there = spawnSync('security', ['find-generic-password', '-a', process.env.USER ?? '', '-s', NEW_BOT_KEY]).status === 0;
	if (there) throw new Error('The new key already exists. Nothing was changed.');
	const key = MLDSA65Keypair.generate();
	// Through stdin, so the secret never shows in the process list.
	const r = spawnSync('security', ['-i'], { input: `add-generic-password -a "${process.env.USER}" -s "${NEW_BOT_KEY}" -w "${key.getSecretKey()}"\n`, encoding: 'utf8' });
	if (r.status !== 0 || MLDSA65Keypair.fromSecretKey(load(NEW_BOT_KEY)).toSuiAddress() !== key.toSuiAddress()) throw new Error('The Keychain did not store the key');
	console.log(`new key's address: ${key.toSuiAddress()}\nPut it in BOT_KEYS in shared/chain.ts.`);
} else if (what === 'add') {
	const old = Ed25519Keypair.fromSecretKey(load(OLD_BOT_KEY));
	const next = MLDSA65Keypair.fromSecretKey(load(NEW_BOT_KEY)).toSuiAddress();
	if (old.toSuiAddress() !== BOT_ADDRESS || BOT_KEYS[next] !== 'mldsa65') throw new Error('These are not the keys in shared/chain.ts');
	const [now] = await allowedKeys([BOT_ADDRESS]);
	if (now!.includes(next)) throw new Error('The new key can already sign');
	const exists = await client().core.getObject({ objectId: list }).then(() => true, (e) => { if (e?.reason === 'notFound') return false; throw e; });
	if (!exists) await send(call('enable', (tx) => [tx.object('0xa')]), old, 'turned the key list on');
	await send(call('add', (tx) => [tx.object(list), tx.pure.address(next)]), old, 'added the new key');
} else if (what === 'retire') {
	if (!process.argv.includes('--live-bot-uses-new-key')) throw new Error('Deploy the new key to the live bot and see it trade first. Then add --live-bot-uses-new-key.');
	const key = MLDSA65Keypair.fromSecretKey(load(NEW_BOT_KEY));
	const [now] = await allowedKeys([BOT_ADDRESS]);
	if (!now!.includes(key.toSuiAddress())) throw new Error('The new key cannot sign yet');
	if (!(await seenOnChain(BOT_ADDRESS, [key.toSuiAddress()]))[key.toSuiAddress()]) throw new Error('The new key has not signed for the bot recently. Trade once first.');
	await send(call('remove', (tx) => [tx.object(list), tx.pure.address(BOT_ADDRESS)]), key, 'removed the old key');
}
const [keys] = await allowedKeys([BOT_ADDRESS]);
console.log(`keys that can sign for the bot ${BOT_ADDRESS}:`);
for (const k of keys!) console.log(`  ${k}  ${BOT_KEYS[k] ?? 'UNKNOWN'}`);
