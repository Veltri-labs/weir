import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bcs } from '@mysten/sui/bcs';
import { readLofi, type Mainnet } from './lofi.js';
import { memoryStore } from './store.js';
import { CannotBuild, readWanted } from './gas.js';
import { LOFI_NEEDED, YETI_TYPE, feeBpsFor } from '../shared/lofi.js';

// Who counts as a Lofi holder, with a fake mainnet. Checked against real holders on 2026-12-31.

const ME = `0x${'ab'.repeat(32)}`;
const id = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
const cap = bcs.struct('Cap', { id: bcs.Address, for: bcs.Address });
const personal = bcs.struct('Personal', { id: bcs.Address, cap: bcs.option(cap) });

type World = { lofi?: bigint | Error; loose?: number; kiosks?: Record<string, string[][] | Error>; personal?: string[] };

/** `kiosks` maps a kiosk to its pages of item types. */
function world(w: World): Mainnet {
	const list = (content: Uint8Array[]) => ({ objects: content.map((c) => ({ content: c })), hasNextPage: false, cursor: null });
	return {
		getBalance: async () => {
			if (w.lofi instanceof Error) throw w.lofi;
			return { balance: { balance: String(w.lofi ?? 0n) } };
		},
		listOwnedObjects: async ({ type }: { type: string }) => {
			if (type === YETI_TYPE) return list(Array.from({ length: w.loose ?? 0 }, () => new Uint8Array()));
			const mine = Object.keys(w.kiosks ?? {});
			if (/PersonalKioskCap/.test(type)) return list(mine.filter((k) => w.personal?.includes(k)).map((k) => personal.serialize({ id: id(1), cap: { id: id(2), for: k } }).toBytes()));
			return list(mine.filter((k) => !w.personal?.includes(k)).map((k) => cap.serialize({ id: id(1), for: k }).toBytes()));
		},
		listDynamicFields: async ({ parentId, cursor }: { parentId: string; cursor?: string | null }) => {
			const pages = w.kiosks![parentId]!;
			if (pages instanceof Error) throw pages;
			const i = Number(cursor ?? 0);
			return { dynamicFields: (pages[i] ?? []).map((valueType) => ({ $kind: 'DynamicObject', valueType })), hasNextPage: i + 1 < pages.length, cursor: String(i + 1) };
		},
	} as unknown as Mainnet;
}
const OTHER = '0x5::hat::Hat';

test('1,000 LOFI is enough, and one unit less is not', async () => {
	assert.equal(await readLofi(ME, world({ lofi: LOFI_NEEDED })), 'lofi');
	assert.equal(await readLofi(ME, world({ lofi: LOFI_NEEDED - 1n })), null);
});

test('a Yeti counts loose, in a kiosk, in a personal kiosk, and on a later page', async () => {
	assert.equal(await readLofi(ME, world({ loose: 1 })), 'yeti');
	assert.equal(await readLofi(ME, world({ kiosks: { [id(7)]: [[OTHER, YETI_TYPE]] } })), 'yeti');
	assert.equal(await readLofi(ME, world({ kiosks: { [id(7)]: [[YETI_TYPE]] }, personal: [id(7)] })), 'yeti');
	assert.equal(await readLofi(ME, world({ kiosks: { [id(7)]: [[OTHER], [OTHER], [YETI_TYPE]] } })), 'yeti');
	assert.equal(await readLofi(ME, world({ kiosks: { [id(7)]: [[OTHER]], [id(8)]: [[]] } })), null);
});

test('a failed read is unknown, never "none", unless the other one already says yes', async () => {
	const down = new Error('down');
	await assert.rejects(readLofi(ME, world({ lofi: down })));
	await assert.rejects(readLofi(ME, world({ kiosks: { [id(7)]: down } })));
	await assert.rejects(readLofi(ME, world({ kiosks: { [id(7)]: Array.from({ length: 30 }, () => [OTHER]) } })), 'too many pages to finish');
	assert.equal(await readLofi(ME, world({ lofi: down, loose: 1 })), 'yeti');
	assert.equal(await readLofi(ME, world({ lofi: LOFI_NEEDED, kiosks: { [id(7)]: down } })), 'lofi');
	assert.equal(await readLofi(ME, world({ kiosks: { [id(7)]: down, [id(8)]: [[YETI_TYPE]] } })), 'yeti');
});

test('holders pay half the set fee', () => {
	assert.equal(feeBpsFor(50n, 'lofi'), 25n);
	assert.equal(feeBpsFor(50n, null), 50n);
});

test('free gas stops at the daily number, for one wallet and for everyone', async () => {
	const s = memoryStore();
	assert.deepEqual([await s.takeFreeGas(ME, 2, 3), await s.takeFreeGas(ME, 2, 3), await s.takeFreeGas(ME, 2, 3)], [true, true, false]);
	assert.deepEqual([await s.takeFreeGas(id(9), 2, 3), await s.takeFreeGas(id(8), 2, 3)], [true, false]);
});

test('only a real amount, coin and full address can be sent', () => {
	const good = { action: 'send', coin: 'SUI', amount: '5', to: id(9) };
	assert.deepEqual({ ...readWanted(good) }.action, 'send');
	for (const bad of [{ amount: '0' }, { amount: '-1' }, { amount: '1.5' }, { amount: 5 }, { coin: 'USDC' }, { to: '0x5' }, { to: id(0) }, { to: 'name.sui' }]) {
		assert.throws(() => readWanted({ ...good, ...bad }), CannotBuild, JSON.stringify(bad));
	}
	for (const bad of [{ action: 'set', capMist: '1', days: 91 }, { action: 'set', capMist: '0', days: 1 }, { action: 'steal' }]) assert.throws(() => readWanted(bad), CannotBuild);
});
