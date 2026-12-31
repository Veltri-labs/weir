import { createHash } from 'node:crypto';

/**
 * The name a limit carries for its chat: the SHA-256 of the chat ID and that chat's salt. The salt
 * keeps chat IDs from being guessed from public data. It is not what makes the check safe: whoever
 * changes a salt can only make a chat lose its limits, never gain another chat's.
 */
export function chatTag(chatId: number, salt: string): string {
	if (!Number.isSafeInteger(chatId)) throw new Error('Bad chat id');
	if (!/^[0-9a-f]{64}$/.test(salt)) throw new Error('Bad salt');
	// Fixed lengths, so no two (chat, salt) pairs share the same bytes.
	const id = Buffer.alloc(8);
	id.writeBigInt64BE(BigInt(chatId));
	return createHash('sha256').update(id).update(Buffer.from(salt, 'hex')).digest('hex');
}
