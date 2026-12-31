import assert from 'node:assert/strict';
import { test } from 'node:test';
import { patient, shared } from './share.js';

test('a rush shares one read, and the next moment reads again', async () => {
	let reads = 0;
	let t = 0;
	const get = shared(async (n: number) => `${n}:${++reads}`, 1_000, (n) => String(n), () => t);
	assert.deepEqual(await Promise.all([get(1), get(1), get(1)]), ['1:1', '1:1', '1:1']);
	assert.equal(await get(2), '2:2');
	t = 999;
	assert.equal(await get(1), '1:1');
	t = 1_000;
	assert.equal(await get(1), '1:3');
});

test('a failed read is never kept', async () => {
	let reads = 0;
	const get = shared(async () => {
		if (++reads === 1) throw new Error('down');
		return reads;
	}, 60_000);
	await assert.rejects(get(), /down/);
	assert.equal(await get(), 2);
});

const answer = (status: number, after?: string) => ({ status, headers: { get: () => after ?? null } });

test('"too many requests" is asked again after a wait', async () => {
	const waits: number[] = [];
	const answers = [answer(429), answer(429, '2'), answer(200)];
	const r = await patient(async () => answers.shift()!, 6, async (ms) => void waits.push(ms))();
	assert.equal(r.status, 200);
	assert.ok(waits[0]! >= 250 && waits[0]! < 500 && waits[1]! >= 2_000 && waits[1]! <= 3_000);
});

test('it gives up in the end, and other errors are not asked again', async () => {
	let asked = 0;
	assert.equal((await patient(async () => (asked++, answer(429)), 3, async () => {})()).status, 429);
	assert.equal(asked, 3);
	asked = 0;
	assert.equal((await patient(async () => (asked++, answer(503)), 3, async () => {})()).status, 503);
	await assert.rejects(patient(async () => { asked++; throw new Error('cut off'); }, 3, async () => {})(), /cut off/);
	assert.equal(asked, 2);
});
