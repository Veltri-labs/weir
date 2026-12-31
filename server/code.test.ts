import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linkMessage, slushBrowseUrl } from '../shared/link.js';
import { makeCode, msLeft, readCode, readCodeAfterSigning, TTL_MS } from './code.js';

process.env.LINK_SECRET = 'test-secret-that-is-long-enough-0123456789'; // gitleaks:allow (test value)

test('a code reads back to its chat', () => {
	const now = Date.UTC(2026, 11, 18, 12);
	for (const chat of [1, 5_123_456_789, -1001234567890]) {
		const code = makeCode(chat, now);
		assert.match(code, /^[A-Za-z0-9_-]{32}$/);
		assert.deepEqual(readCode(code, now + 1000), { ok: true, chatId: chat, issuedAt: now });
	}
});

test('an edited code is refused', () => {
	const raw = Buffer.from(makeCode(42), 'base64url');
	raw[7] ^= 1; // chat 42 becomes chat 43, keeping the old signature
	assert.deepEqual(readCode(raw.toString('base64url')), { ok: false, why: 'forged' });
});

test('a code signed with another secret is refused', () => {
	const code = makeCode(42);
	process.env.LINK_SECRET = 'a-different-secret-that-is-long-enough-xyz'; // gitleaks:allow (test value)
	assert.deepEqual(readCode(code), { ok: false, why: 'forged' });
	process.env.LINK_SECRET = 'test-secret-that-is-long-enough-0123456789'; // gitleaks:allow (test value)
});

test('a signature that outlasts the link can still be reported, for half an hour', () => {
	const now = Date.UTC(2026, 11, 26, 12);
	const code = makeCode(42, now);
	assert.equal(readCode(code, now + TTL_MS + 60_000).ok, false);
	assert.equal(readCodeAfterSigning(code, now + TTL_MS + 60_000).ok, true);
	assert.deepEqual(readCodeAfterSigning(code, now + TTL_MS + 31 * 60_000), { ok: false, why: 'expired' });
	assert.equal(msLeft(now, now + 60_000), TTL_MS - 60_000);
	assert.equal(msLeft(now, now + TTL_MS * 2), 0);
});

test('an old code is refused', () => {
	const now = Date.now();
	const code = makeCode(42, now);
	assert.equal(readCode(code, now + TTL_MS - 1000).ok, true);
	assert.deepEqual(readCode(code, now + TTL_MS + 1000), { ok: false, why: 'expired' });
});

test('junk is malformed, not an error', () => {
	for (const junk of [undefined, null, 42, '', 'abc', 'x'.repeat(32), '../../etc/passwd']) {
		assert.equal(readCode(junk).ok, false);
	}
});

test('no secret, no codes (fail closed)', () => {
	const saved = process.env.LINK_SECRET;
	process.env.LINK_SECRET = 'short';
	assert.throws(() => makeCode(42));
	delete process.env.LINK_SECRET;
	assert.throws(() => makeCode(42));
	process.env.LINK_SECRET = saved;
});

test('the Slush link wraps the page URL', () => {
	assert.equal(slushBrowseUrl('https://x.vercel.app/link/abc'), 'https://my.slush.app/browse/https%3A%2F%2Fx.vercel.app%2Flink%2Fabc');
	assert.match(linkMessage('CODE'), /Code: CODE$/);
});
