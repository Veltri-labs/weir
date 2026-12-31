import { execFileSync } from 'node:child_process';
import type { Keypair } from '@mysten/sui/cryptography';
import { Transaction } from '@mysten/sui/transactions';
import { client } from '../server/chain.js';
import { CONFIG_ID, PKG } from '../shared/deployment.js';

/** Asks the hardware to sign for this address. The helper is the only thing that can talk to it. */
const prove = (address: string) => Buffer.from(execFileSync('/weir-helper', ['attest', address.replace(/^0x/, '')], { encoding: 'utf8', timeout: 10_000 }).trim(), 'hex');

export function registerTx(proof: Uint8Array): Transaction {
	const tx = new Transaction();
	const document = tx.moveCall({ target: '0x2::nitro_attestation::load_nitro_attestation', arguments: [tx.pure.vector('u8', [...proof]), tx.object.clock()] });
	tx.moveCall({ target: `${PKG}::trade::register_bot`, arguments: [tx.object(CONFIG_ID), document, tx.object.clock()] });
	return tx;
}

/** Hands the hardware's proof to the contract. The gas account sends it; it could be anyone. */
export async function register(bot: string, gas: Keypair): Promise<void> {
	const tx = registerTx(prove(bot));
	tx.setSender(gas.toSuiAddress());
	tx.setGasPayment([]);
	const r = await client().core.signAndExecuteTransaction({ transaction: tx, signer: gas });
	if (r.$kind !== 'Transaction') throw new Error(`The contract refused this enclave: ${r.FailedTransaction.status.error?.message}`);
}
