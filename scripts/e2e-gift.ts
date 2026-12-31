import { randomBytes } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { POOL_KEY, fromKeychain } from './keychain.js';

// The free gifts against the real dev database and testnet. Pays one real 10 SUI (test) gift from
// the pool to the test wallet; the rest are database rules.   pnpm e2e:gift
fromKeychain('GIFT_SECRET_KEY', POOL_KEY);
fromKeychain('TEST_USER_KEY', 'sui-tg-bot-testuser-testnet');
fromKeychain('DATABASE_URL', 'sui-tg-bot-database-url-dev');
Object.assign(process.env, { TELEGRAM_BOT_TOKEN: '1:test', LINK_SECRET: randomBytes(32).toString('hex'), PUBLIC_URL: 'https://bot.example' });
const { handleUpdate } = await import('../server/bot.js');
const { holding, settled } = await import('../server/chain.js');
const { liveDeps } = await import('../server/deps.js');
const { sendGift, GIFT_MIST } = await import('../server/gift.js');
const { SUI, txUrl } = await import('../shared/chain.js');

const me = Ed25519Keypair.fromSecretKey(process.env.TEST_USER_KEY!).toSuiAddress();
const live = liveDeps();
const sql = neon(process.env.DATABASE_URL!);
const ok = (c: unknown, what: string) => {
	if (!c) throw new Error(`FAILED: ${what}`);
	console.log(`  ✓ ${what}`);
};
const addr = () => `0x${randomBytes(32).toString('hex')}`;
const chat = 910_000_000 + Math.floor(Math.random() * 1_000_000);

await sql.query('delete from gifts');
await sql.query('insert into gifts (slot) select generate_series(1, 8)');
const said: string[] = [];
let n = 1;
const say = async (_c: number, t: string) => (said.push(t), { message_id: ++n });
const d = { ...live, tg: { sendMessage: say, editMessage: async () => {}, editButtons: async () => {}, answerCallback: async () => {}, sendPhoto: async () => {}, ask: say } as any };
const claim = () => handleUpdate({ callback_query: { id: 'c', data: 'm:claim', message: { message_id: 1, chat: { id: chat, type: 'private' } } } }, d);
await live.store.linkChat(chat, me);
await live.store.codeGiven(chat);
ok((await live.store.hasCode(chat)) && !(await live.store.hasCode(chat + 1)), 'the code is remembered for this chat only');
const before = await holding(me, SUI.type);
ok(await live.store.giftOpen(chat, me), 'the claim is open to a new wallet');
await Promise.all([claim(), claim(), claim()]);
const g = await live.store.takeGift(chat, me);
if (typeof g === 'string') throw new Error(g);
ok(g.paid && g.payment, `three taps at once are paid (${txUrl(g.payment!.digest)})`);
await settled(g.payment!.digest);
ok((await holding(me, SUI.type)).total - before.total === GIFT_MIST, 'the wallet got exactly 10 SUI, once');
ok((await sendGift(g.payment!)) !== 'failed', 'sending the same payment again is harmless');
await claim();
ok((await holding(me, SUI.type)).total - before.total === GIFT_MIST && /already had/.test(said.at(-1)!), 'and asking again pays nothing more');
ok(!(await live.store.giftOpen(chat, me)), 'the button is gone for them');
ok((await live.store.takeGift(chat + 1, me)) === 'used', 'the same wallet from another chat gets nothing');
const crowd = await Promise.all(Array.from({ length: 30 }, (_, i) => live.store.takeGift(chat + 10 + i, addr())));
ok(crowd.filter((x) => typeof x === 'object').length === 7 && crowd.filter((x) => x === 'gone').length === 23, '30 people at once for the last 7: exactly 7 get one');
const slots = crowd.flatMap((x) => (typeof x === 'object' ? [x.slot] : []));
ok(new Set(slots).size === 7, 'each a different one');
await sql.query('delete from gifts');
await sql.query('delete from gift_codes where chat_id = $1', [chat]);
await sql.query('delete from chats where chat_id = $1', [chat]);
console.log('all good');
