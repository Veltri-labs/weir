import type { VercelRequest } from '@vercel/node';
import { handleUpdate, type Update } from '../server/bot.js';
import { liveDeps } from '../server/deps.js';
import { body, fail, route, sameSecret } from '../server/http.js';

// Telegram calls this for every update (setWebhook in scripts/webhook.ts). Only requests that
// carry our secret header are handled.

export default route({
	POST: async (req: VercelRequest) => {
		if (!sameSecret(req.headers['x-telegram-bot-api-secret-token'], process.env.TG_WEBHOOK_SECRET?.trim())) {
			return fail(401, 'Not from Telegram');
		}
		try {
			await handleUpdate(body(req) as Update, liveDeps());
		} catch (e) {
			// Telegram retries any non-200 answer. Trades are keyed so a retry can't repeat one,
			// but answering 200 keeps a broken update from looping.
			console.error('telegram update failed:', e instanceof Error ? e.stack : String(e));
		}
		return { ok: true };
	},
});
