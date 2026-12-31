import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyable } from './tg.js';

const address = `0x${'8d'.repeat(32)}`;

test('a full address is marked to copy on tap', () => {
	const text = `✅ Linked:\n${address}\n\nNext, set a limit.`;
	const [e, ...rest] = copyable(text).entities ?? [];
	assert.equal(rest.length, 0);
	assert.equal(e.type, 'code');
	assert.equal(text.slice(e.offset, e.offset + e.length), address);
});

test('a shortened address and plain text are left alone', () => {
	assert.deepEqual(copyable('Weir · 0x1234…abcd · Sui testnet'), {});
	assert.deepEqual(copyable('No trades yet.'), {});
});
