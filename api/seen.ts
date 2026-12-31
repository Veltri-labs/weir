import type { VercelRequest } from '@vercel/node';
import { readCode } from '../server/code.js';
import { body, route } from '../server/http.js';
import { sendMessage } from '../server/tg.js';

// Test diagnostics for the phone test: when a link page opens, the bot says in the chat which
// wallets that browser offers. Inside the Slush app the Slush wallet shows up with no extension
// installed; in Telegram's or the phone's own browser no wallet does. Remove after the test.

const clean = (s: unknown, max: number) => String(s ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, max);

export default route({
	POST: async (req: VercelRequest) => {
		const b = body(req);
		const check = readCode(b.code);
		if (!check.ok) return { ok: false };
		const wallets = (Array.isArray(b.wallets) ? b.wallets : []).slice(0, 6).map((w) => clean(w, 40)).filter(Boolean);
		await sendMessage(
			check.chatId,
			[
				'The link page opened.',
				`Wallets this browser offers: ${wallets.length ? wallets.join(', ') : 'none'}`,
				`Browser: ${clean(b.ua, 220) || 'unknown'}`,
			].join('\n'),
		);
		return { ok: true };
	},
});
