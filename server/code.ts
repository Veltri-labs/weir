import { createHmac, timingSafeEqual } from 'node:crypto';

// A link code names the Telegram chat it was made for and when, signed with LINK_SECRET.
// The server can tell which chat a wallet is linking to without storing anything, and a
// code cannot be forged for someone else's chat. Codes stop working after TTL_MS.

export const TTL_MS = 15 * 60_000;
const DATA_BYTES = 12; // chat id (8, signed) + issued-at seconds (4)
const MAC_BYTES = 12;
const CODE_RE = /^[A-Za-z0-9_-]{32}$/;

function secret(): Buffer {
	const s = process.env.LINK_SECRET?.trim();
	// Fail closed: without a strong secret, anyone could mint codes.
	if (!s || s.length < 32) throw new Error('LINK_SECRET is missing or shorter than 32 characters');
	return Buffer.from(s);
}

// A view code opens the dashboard and nothing else. Its signature covers a different message, so
// it can't be used to link a wallet, and a link code can't be used to look.
export const VIEW_TTL_MS = 24 * 3_600_000;
const VIEW = 'view:';

const mac = (data: Buffer, purpose = '') => createHmac('sha256', secret()).update(purpose).update(data).digest().subarray(0, MAC_BYTES);

export const makeCode = (chatId: number, now?: number) => make(chatId, now, '');
export const makeViewCode = (chatId: number, now?: number) => make(chatId, now, VIEW);

function make(chatId: number, now = Date.now(), purpose: string): string {
	if (!Number.isSafeInteger(chatId)) throw new Error('Bad chat id');
	const data = Buffer.alloc(DATA_BYTES);
	data.writeBigInt64BE(BigInt(chatId), 0);
	data.writeUInt32BE(Math.floor(now / 1000), 8);
	return Buffer.concat([data, mac(data, purpose)]).toString('base64url');
}

export type CodeCheck = { ok: true; chatId: number; issuedAt: number } | { ok: false; why: 'malformed' | 'forged' | 'expired' };

export const readCode = (input: unknown, now?: number) => read(input, now, '', TTL_MS);
/** For reporting what a wallet already signed: signing can outlast the link that opened the page. */
export const readCodeAfterSigning = (input: unknown, now?: number) => read(input, now, '', TTL_MS + 30 * 60_000);
/** How long a page may still use its code. */
export const msLeft = (issuedAt: number, now = Date.now()) => Math.max(0, issuedAt + TTL_MS - now);
export const readViewCode = (input: unknown, now?: number) => read(input, now, VIEW, VIEW_TTL_MS);

function read(input: unknown, now = Date.now(), purpose: string, ttlMs: number): CodeCheck {
	if (typeof input !== 'string' || !CODE_RE.test(input)) return { ok: false, why: 'malformed' };
	const raw = Buffer.from(input, 'base64url');
	if (raw.length !== DATA_BYTES + MAC_BYTES) return { ok: false, why: 'malformed' };
	const data = raw.subarray(0, DATA_BYTES);
	if (!timingSafeEqual(raw.subarray(DATA_BYTES), mac(data, purpose))) return { ok: false, why: 'forged' };
	const issuedAt = data.readUInt32BE(8) * 1000;
	// A minute of clock skew is allowed for codes "from the future".
	if (now - issuedAt > ttlMs || issuedAt - now > 60_000) return { ok: false, why: 'expired' };
	return { ok: true, chatId: Number(data.readBigInt64BE(0)), issuedAt };
}

/** Sent with status 410: the pages then offer a new link instead of "Try again". */
export const codeProblem = (why: 'malformed' | 'forged' | 'expired') =>
	why === 'expired' ? 'This link has expired. Links last 15 minutes.' : 'This link is not valid.';
