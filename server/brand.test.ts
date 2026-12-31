import assert from 'node:assert/strict';
import { test } from 'node:test';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import { profile } from '../brand/copy.js';
import { cellsOf, E_PATH, W_PATH, WATER_PATH, WORD_GLYPHS } from '../src/brand/mark.js';
import { ICONS } from '../src/brand/icons.js';
import { linkPath, slushBrowseUrl } from '../shared/link.js';
import { meter } from '../shared/meter.js';
import { linkCard } from './card.js';

test('the link card scans back to the exact link, also at the size a phone shows it', async () => {
	const link = slushBrowseUrl(`https://sui-tg-bot-five.vercel.app${linkPath('A'.repeat(32))}`);
	const png = PNG.sync.read(await linkCard(link));
	const { width, height, data } = png;
	assert.equal(jsQR(new Uint8ClampedArray(data), width, height)?.data, link);
	// Every third pixel: 360 wide, about a chat photo on a phone.
	const small = { w: width / 3, h: height / 3 };
	const px = new Uint8ClampedArray(small.w * small.h * 4);
	for (let y = 0; y < small.h; y++) for (let x = 0; x < small.w; x++) px.set(data.subarray((y * 3 * width + x * 3) * 4, (y * 3 * width + x * 3) * 4 + 4), (y * small.w + x) * 4);
	assert.equal(jsQR(px, small.w, small.h)?.data, link);
});

test('the limit meter never looks full after a spend or empty while money is left', () => {
	assert.equal(meter(10n, 10n), '▰'.repeat(10));
	assert.equal(meter(999n, 1000n), `${'▰'.repeat(9)}▱`);
	assert.equal(meter(1n, 1000n), `▰${'▱'.repeat(9)}`);
	assert.equal(meter(0n, 10n), '▱'.repeat(10));
	assert.equal(meter(20n, 10n), '▰'.repeat(10));
	assert.equal(meter(-1n, 10n), '▱'.repeat(10));
	assert.equal(meter(1n, 0n), '');
});

test('the W is the gauge E turned a quarter, with water level with the low wall', () => {
	const key = (cells: [number, number][]) => cells.map(([c, r]) => `${c},${r}`).sort().join(' ');
	assert.equal(key(cellsOf(W_PATH).map(([c, r]) => [4 - r, c])), key(cellsOf(E_PATH)));
	assert.deepEqual(cellsOf(WATER_PATH), [[3, 2], [3, 3]]);
	assert.ok(!cellsOf(W_PATH).some(([c, r]) => c === 2 && r < 2), 'the middle wall stops where the water does');
	assert.equal(cellsOf(WORD_GLYPHS[3]!.path).length, 16);
});

test('icons are 5 by 5 and carry the money colour', () => {
	for (const [name, rows] of Object.entries(ICONS)) {
		assert.ok(rows.length === 5 && rows.every((r) => /^[.#o]{5}$/.test(r)), name);
		assert.ok(rows.some((r) => r.includes('o')), name);
	}
});

test('the Telegram profile fits the limits and says testnet', () => {
	assert.ok(profile.name.length <= 64);
	assert.ok(profile.about.length <= 120, String(profile.about.length));
	assert.ok(profile.description.length <= 512, String(profile.description.length));
	assert.match(profile.about, /testnet/i);
	assert.match(profile.description, /testnet/i);
	for (const c of profile.commands) assert.ok(/^[a-z0-9_]{1,32}$/.test(c.command) && c.description.length <= 256);
});
