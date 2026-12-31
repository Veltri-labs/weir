import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { InlineButton, TgApi } from './tg.js';

// Every button the enclave sends carries a seal: made with a key that lives only in the enclave's
// memory, for one chat. Anyone holding the bot token can send a message with buttons, but a tap on
// a button the enclave did not make does nothing.
//
// This is also what stops an order running twice. Trades only start from a button, a trade button
// works once, and after a restart the key is gone, so every button from before it is dead.

const SEAL_BYTES = 18; // seconds (4) + nonce (4) + mac (10), 24 characters
const MAC_BYTES = 10;
/** A trade button left this long is dead, whatever the panel's own rule says. */
export const MONEY_TTL_SECS = 600;
/** Telegram allows 64 bytes of data on a button. */
const MAX_DATA = 64;

export const isMoney = (data: string) => /^(p:[bs]|ok):/.test(data);
export type Opened = { ok: true; data: string } | { ok: false; why: 'unknown' | 'expired' | 'used' };

export function makeSealer(now: () => number = Date.now) {
	const key = randomBytes(32);
	/** Seals of trade buttons already tapped, with when they can be forgotten. */
	const used = new Map<string, number>();
	const mac = (chatId: number, data: string, head: Buffer) => createHmac('sha256', key).update(JSON.stringify([chatId, data])).update(head).digest().subarray(0, MAC_BYTES);
	return {
		seal(chatId: number, data: string): string {
			const head = Buffer.alloc(8);
			head.writeUInt32BE(Math.floor(now() / 1000), 0);
			randomBytes(4).copy(head, 4);
			const out = `${data}~${Buffer.concat([head, mac(chatId, data, head)]).toString('base64url')}`;
			if (Buffer.byteLength(out) > MAX_DATA) throw new Error('Button data is too long');
			return out;
		},
		/** Checks a tap. A trade button opens once. */
		open(chatId: number, sealed: string): Opened {
			const at = sealed.lastIndexOf('~');
			const raw = Buffer.from(sealed.slice(at + 1), 'base64url');
			if (at < 0 || raw.length !== SEAL_BYTES || raw.toString('base64url') !== sealed.slice(at + 1)) return { ok: false, why: 'unknown' };
			const data = sealed.slice(0, at);
			const head = raw.subarray(0, 8);
			if (!timingSafeEqual(raw.subarray(8), mac(chatId, data, head))) return { ok: false, why: 'unknown' };
			if (!isMoney(data)) return { ok: true, data };
			const secs = Math.floor(now() / 1000);
			const made = head.readUInt32BE(0);
			if (secs - made > MONEY_TTL_SECS) return { ok: false, why: 'expired' };
			for (const [k, until] of used) if (until < secs) used.delete(k);
			const id = raw.toString('base64url');
			if (used.has(id)) return { ok: false, why: 'used' };
			used.set(id, made + MONEY_TTL_SECS + 1);
			return { ok: true, data };
		},
	};
}
export type Sealer = ReturnType<typeof makeSealer>;

/** Telegram, with every button sealed on its way out. */
export function sealedTelegram(tg: TgApi, sealer: Sealer): TgApi {
	const seal = (chatId: number, rows: InlineButton[][]) => rows.map((row) => row.map((b) => ('callback_data' in b ? { ...b, callback_data: sealer.seal(chatId, b.callback_data) } : b)));
	return {
		...tg,
		sendMessage: (c, text, b) => tg.sendMessage(c, text, b && seal(c, b)),
		sendPhoto: (c, png, caption, b) => tg.sendPhoto(c, png, caption, seal(c, b)),
		editMessage: (c, m, text, b) => tg.editMessage(c, m, text, b && seal(c, b)),
		editButtons: (c, m, b) => tg.editButtons(c, m, seal(c, b)),
	};
}
