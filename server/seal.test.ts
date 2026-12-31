import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MONEY_TTL_SECS, isMoney, makeSealer, sealedTelegram } from './seal.js';
import type { TgApi } from './tg.js';

const BUY = 'p:b:300000000:abc123';
const no = (why: string) => ({ ok: false, why });

test('a trade button works once, in its own chat', () => {
	const s = makeSealer();
	const b = s.seal(7, BUY);
	assert.deepEqual(s.open(8, b), no('unknown'));
	assert.deepEqual(s.open(7, b), { ok: true, data: BUY });
	assert.deepEqual(s.open(7, b), no('used'));
	assert.deepEqual(s.open(7, s.seal(7, BUY)), { ok: true, data: BUY }, 'another button for the same amount is another order');
});

test('a changed, made-up or older button does nothing', () => {
	const s = makeSealer();
	const b = s.seal(7, BUY);
	assert.deepEqual(s.open(7, b.replace('300000000', '900000000')), no('unknown'));
	assert.deepEqual(makeSealer().open(7, b), no('unknown'), 'after a restart the key is gone');
	for (const x of ['', '~', BUY, `${BUY}~`, `${BUY}~AAAA`, `${b}A`, `${b}=`]) assert.deepEqual(s.open(7, x), no('unknown'), x);
	for (let i = b.lastIndexOf('~') + 1; i < b.length; i++) assert.equal(s.open(7, b.slice(0, i) + (b[i] === 'A' ? 'B' : 'A') + b.slice(i + 1)).ok, false);
});

test('a trade button dies after ten minutes, other buttons stay', () => {
	let now = 1_800_000_000_000;
	const s = makeSealer(() => now);
	const [buy, again, menu] = [s.seal(7, BUY), s.seal(7, BUY), s.seal(7, 'e:b')];
	now += MONEY_TTL_SECS * 1000;
	assert.equal(s.open(7, buy).ok, true);
	assert.deepEqual(s.open(7, buy), no('used'), 'still remembered in its last second');
	now += 1000;
	assert.deepEqual(s.open(7, again), no('expired'));
	assert.equal(s.open(7, menu).ok && s.open(7, menu).ok, true);
});

test('which buttons move money', () => {
	for (const d of ['p:b:1:x', 'p:s:1:x', 'ok:key']) assert.equal(isMoney(d), true, d);
	for (const d of ['p:r', 'e:b', 'okay', 'no:key']) assert.equal(isMoney(d), false, d);
});

test('every way of sending a button seals it, and leaves links alone', async () => {
	const s = makeSealer();
	const got: string[] = [];
	const keep = (rows: unknown) => void got.push(...(rows as { callback_data?: string; url?: string }[][]).flat().map((b) => b.callback_data ?? b.url!));
	const tg = sealedTelegram(
		{ sendMessage: async (_c: number, _t: string, b: unknown) => keep(b), sendPhoto: async (_c: number, _p: Buffer, _t: string, b: unknown) => keep(b), editMessage: async (_c: number, _m: number, _t: string, b: unknown) => keep(b), editButtons: async (_c: number, _m: number, b: unknown) => keep(b) } as unknown as TgApi,
		s,
	);
	const rows = [[{ text: 'x', callback_data: 'e:b' }, { text: 'y', url: 'https://weirtrade.xyz' }]];
	await tg.sendMessage(7, '', rows);
	await tg.sendPhoto(7, Buffer.alloc(0), '', rows);
	await tg.editMessage(7, 1, '', rows);
	await tg.editButtons(7, 1, rows);
	assert.equal(got.length, 8);
	for (const [i, d] of got.entries()) i % 2 ? assert.equal(d, 'https://weirtrade.xyz') : assert.deepEqual(s.open(7, d), { ok: true, data: 'e:b' });
});
