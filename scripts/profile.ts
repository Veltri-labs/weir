import { readFileSync } from 'node:fs';
import { profile } from '../brand/copy.js';
import { tg } from '../server/tg.js';

// Gives the bot its name, texts, commands and moving picture. Safe to run again: it only
// changes what differs.
//   pnpm profile   (reads TELEGRAM_BOT_TOKEN from .env.local)
// The picture above the description has no API. Add brand/out/telegram-description.png in
// @BotFather: Edit Bot > Edit Description Picture.

const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not set');
const api = process.env.TELEGRAM_API_BASE?.trim() || 'https://api.telegram.org';

const me = await tg<{ username: string; first_name: string }>('getMe', {});
const done: string[] = [];

if (me.first_name !== profile.name) {
	await tg('setMyName', { name: profile.name });
	done.push('name');
}
const now = await tg<{ short_description: string }>('getMyShortDescription', {});
if (now.short_description !== profile.about) {
	await tg('setMyShortDescription', { short_description: profile.about });
	done.push('about');
}
const text = await tg<{ description: string }>('getMyDescription', {});
if (text.description !== profile.description) {
	await tg('setMyDescription', { description: profile.description });
	done.push('description');
}
await tg('setMyCommands', { commands: profile.commands });
done.push('commands');

// Every upload is a new file to Telegram, so the picture is only sent when asked for.
if (process.argv.includes('--picture')) {
	const form = new FormData();
	// Telegram shows this moment wherever the picture can't move: the W full of water.
	form.set('photo', JSON.stringify({ type: 'animated', animation: 'attach://film', main_frame_timestamp: 3 }));
	form.set('film', new Blob([new Uint8Array(readFileSync(new URL('../brand/out/avatar-moving.mp4', import.meta.url)))], { type: 'video/mp4' }), 'weir.mp4');
	const r = await fetch(`${api}/bot${token}/setMyProfilePhoto`, { method: 'POST', body: form });
	const j = (await r.json().catch(() => null)) as { ok: boolean; description?: string } | null;
	if (!j?.ok) throw new Error(`setMyProfilePhoto: ${j?.description ?? `HTTP ${r.status}`}`);
	done.push('picture');
}
console.log(`@${me.username}: set ${done.join(', ')}.`);
