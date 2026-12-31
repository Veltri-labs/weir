import { publicUrl } from '../server/http.js';
import { tg } from '../server/tg.js';

// Points the bot at this deployment. Run after deploying:
//   pnpm webhook   (reads .env.local)
// Its name, texts, commands and picture are set by pnpm profile.

const secret = process.env.TG_WEBHOOK_SECRET?.trim();
if (!secret) throw new Error('TG_WEBHOOK_SECRET is not set');

await tg('setWebhook', { url: `${publicUrl()}/api/telegram`, secret_token: secret, allowed_updates: ['message', 'callback_query'], drop_pending_updates: true });
const info = await tg<{ url: string; pending_update_count: number; last_error_message?: string }>('getWebhookInfo', {});
const me = await tg<{ username: string }>('getMe', {});
console.log(`@${me.username} -> ${info.url} (pending ${info.pending_update_count}${info.last_error_message ? `, last error: ${info.last_error_message}` : ''})`);
