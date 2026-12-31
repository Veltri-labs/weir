import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connect, type SuiWallet } from '../src/wallet.js';

// Slush gives a site it knows the account used last, without asking.
const slush = (first: string[], afterForget: string[], canForget = true) => {
	let known = true;
	const log: string[] = [];
	const give = () => (known ? first : afterForget).map((address) => ({ address }));
	const wallet = {
		accounts: [],
		features: {
			'standard:connect': { connect: async () => (log.push('ask'), { accounts: give() }) },
			...(canForget ? { 'standard:disconnect': { disconnect: async () => void (log.push('forget'), (known = false)) } } : {}),
		},
	} as unknown as SuiWallet;
	return { wallet, log };
};

test('the linked account is used, wherever it is in the list', async () => {
	const s = slush(['0xa', '0xb'], []);
	assert.equal((await connect(s.wallet, '0xb')).address, '0xb');
	assert.deepEqual(s.log, ['ask']);
});

test('when the wallet offers another account it is asked again, once', async () => {
	const s = slush(['0xa'], ['0xb']);
	assert.equal((await connect(s.wallet, '0xb')).address, '0xb');
	assert.deepEqual(s.log, ['ask', 'forget', 'ask']);
	const still = slush(['0xa'], ['0xa']);
	assert.equal((await connect(still.wallet, '0xb')).address, '0xa');
	assert.equal(still.log.length, 3);
});

test('linking takes whichever account the person shares', async () => {
	const s = slush(['0xa'], ['0xb']);
	assert.equal((await connect(s.wallet)).address, '0xa');
	assert.deepEqual(s.log, ['ask']);
});
