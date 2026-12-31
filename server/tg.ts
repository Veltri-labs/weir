// Minimal Telegram Bot API client: JSON calls, and multipart for photos.

function token(): string {
	const t = process.env.TELEGRAM_BOT_TOKEN?.trim();
	if (!t) throw new Error('TELEGRAM_BOT_TOKEN is not set');
	return t;
}

// Tests point this at a local fake Telegram; in production it is unset.
const api = () => process.env.TELEGRAM_API_BASE?.trim() || 'https://api.telegram.org';

type TgResult<T> = { ok: true; result: T } | { ok: false; description?: string; error_code?: number };

async function parse<T>(method: string, r: Response): Promise<T> {
	const j = (await r.json().catch(() => null)) as TgResult<T> | null;
	if (!j) throw new Error(`Telegram ${method}: HTTP ${r.status}`);
	if (!j.ok) throw new Error(`Telegram ${method}: ${j.description ?? 'failed'}`);
	return j.result;
}

export async function tg<T = unknown>(method: string, params: Record<string, unknown>): Promise<T> {
	const r = await fetch(`${api()}/bot${token()}/${method}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(params),
	});
	return parse<T>(method, r);
}

/**
 * `style` colours a button (Bot API 9.4): green buys, red sells, blue goes to the wallet. Older
 * apps ignore it and show the plain button. `copy_text` copies up to 256 characters (7.11).
 */
export type InlineButton = { text: string; style?: 'primary' | 'success' | 'danger' } & (
	| { url: string }
	| { callback_data: string }
	| { copy_text: { text: string } }
);

export async function sendPhoto(chatId: number, png: Buffer, caption: string, buttons: InlineButton[][]) {
	const form = new FormData();
	form.set('chat_id', String(chatId));
	form.set('caption', caption);
	form.set('reply_markup', JSON.stringify({ inline_keyboard: buttons }));
	form.set('photo', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'weir.png');
	const r = await fetch(`${api()}/bot${token()}/sendPhoto`, { method: 'POST', body: form });
	return parse('sendPhoto', r);
}

const markup = (buttons?: InlineButton[][]) => (buttons ? { reply_markup: { inline_keyboard: buttons } } : {});

/**
 * Marks every full wallet address as code, which Telegram copies on a tap. It copies exactly the
 * text shown, so a shortened address is left alone: copying "0x1234…abcd" would be useless.
 * Entities, not parse_mode, so no other text ever needs escaping.
 */
export function copyable(text: string): { entities?: { type: 'code'; offset: number; length: number }[] } {
	const entities = [...text.matchAll(/\b0x[0-9a-f]{64}\b/g)].map((m) => ({ type: 'code' as const, offset: m.index, length: m[0].length }));
	return entities.length ? { entities } : {};
}

export const sendMessage = (chatId: number, text: string, buttons?: InlineButton[][]) =>
	tg<{ message_id: number }>('sendMessage', { chat_id: chatId, text, ...copyable(text), link_preview_options: { is_disabled: true }, ...markup(buttons) });

export const editMessage = (chatId: number, messageId: number, text: string, buttons?: InlineButton[][]) =>
	tg('editMessageText', { chat_id: chatId, message_id: messageId, text, ...copyable(text), link_preview_options: { is_disabled: true }, ...markup(buttons ?? []) }).catch((e: Error) => {
		// Editing to the same text is not an error worth failing a trade over.
		if (!/message is not modified/.test(e.message)) throw e;
	});

/** Changes only the buttons, e.g. to take them off a panel that is no longer the current one. */
export const editButtons = (chatId: number, messageId: number, buttons: InlineButton[][]) =>
	tg('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: buttons } }).catch((e: Error) => {
		if (!/message is not modified|message to edit not found/.test(e.message)) throw e;
	});

/** Asks for a typed answer: Telegram opens the keyboard as a reply to this message. */
export const ask = (chatId: number, text: string, placeholder: string) =>
	tg<{ message_id: number }>('sendMessage', { chat_id: chatId, text, reply_markup: { force_reply: true, input_field_placeholder: placeholder } });

export const answerCallback = (id: string, text?: string) => tg('answerCallbackQuery', { callback_query_id: id, ...(text ? { text } : {}) }).catch(() => {});

/** The Telegram calls the bot makes, so tests can swap in a fake. */
export type TgApi = {
	sendMessage: typeof sendMessage;
	sendPhoto: typeof sendPhoto;
	editMessage: typeof editMessage;
	editButtons: typeof editButtons;
	ask: typeof ask;
	answerCallback: typeof answerCallback;
};
export const telegram: TgApi = { sendMessage, sendPhoto, editMessage, editButtons, ask, answerCallback };

let me: Promise<{ username?: string }> | null = null;
export const botUsername = async () => {
	me ??= tg<{ username?: string }>('getMe', {});
	return (await me).username ?? null;
};
