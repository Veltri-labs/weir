import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stillActive, type Limit } from './chain.js';
import { report } from '../src/report.js';

const limit = { expiresAtMs: Date.now() + 60_000, cap: 5n, spent: 0n } as Limit;
const now = async () => {};

test('a cancel that Sui shows a moment late still counts as ended', async () => {
	const seen = [[limit], [limit], []];
	assert.deepEqual(await stillActive('0x1', async () => seen.shift()!, now), []);
	assert.equal((await stillActive('0x1', async () => [limit], now)).length, 1, 'a limit that is really there is not called ended');
});

test('the page reports again while the answer may still change, and stops at a clear no', async () => {
	const real = globalThis.fetch;
	const answers = async (...statuses: (number | null)[]) => {
		let asked = 0;
		globalThis.fetch = (async () => {
			const s = statuses[Math.min(asked++, statuses.length - 1)];
			if (s === null) throw new TypeError('offline');
			return Response.json(s === 200 ? { bot: 'b' } : { error: `e${s}` }, { status: s });
		}) as typeof fetch;
		const said = await report('c', 'd', 'end', now).catch((e: Error) => e.message);
		return { said, asked };
	};
	try {
		assert.deepEqual(await answers(409, 200), { said: 'b', asked: 2 });
		assert.deepEqual(await answers(404, null, 502, 200), { said: 'b', asked: 4 });
		assert.deepEqual(await answers(403), { said: 'e403', asked: 1 });
		assert.deepEqual(await answers(409), { said: 'e409', asked: 5 });
	} finally {
		globalThis.fetch = real;
	}
});
