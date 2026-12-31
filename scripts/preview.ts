import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { makeCode, makeViewCode } from '../server/code.js';
import { dashboardPath } from '../shared/link.js';
import { fromKeychain } from './keychain.js';
import { apiServer, listen, loadRoutes } from './local-api.js';

// The built site plus the API on this machine, against the dev database and testnet, with
// Telegram calls switched off. Prints limit, cancel, send and dashboard links for a chat linked in the
// dev database (pnpm e2e:bot links one; pass its chat id).
//   pnpm build && pnpm preview:local <chatId>

const chatId = Number(process.argv[2]);
if (!Number.isSafeInteger(chatId)) throw new Error('Usage: pnpm preview:local <chatId>');
fromKeychain('DATABASE_URL', 'sui-tg-bot-database-url-dev');
const port = Number(process.env.PORT ?? 5312);
Object.assign(process.env, {
	LINK_SECRET: randomBytes(32).toString('hex'),
	TELEGRAM_BOT_TOKEN: '1:local',
	TELEGRAM_API_BASE: 'http://127.0.0.1:9', // nothing listens there: messages are dropped
	PUBLIC_URL: 'https://localhost.invalid',
});
await listen(apiServer(await loadRoutes(['me', 'limit', 'gas', 'link', 'dashboard']), resolve('dist')), port);
const base = `http://127.0.0.1:${port}`;
console.log(`site   ${base}/`);
console.log(`limit  ${base}/limit/${makeCode(chatId)}`);
console.log(`cancel ${base}/cancel/${makeCode(chatId)}`);
console.log(`send   ${base}/send/${makeCode(chatId)}`);
console.log(`dash   ${base}${dashboardPath(makeViewCode(chatId))}`);
