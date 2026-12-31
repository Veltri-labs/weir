import { neon } from '@neondatabase/serverless';
import { holding } from '../server/chain.js';
import { GIFT_MIST } from '../server/gift.js';
import { SUI, fmt } from '../shared/chain.js';
import { POOL_ADDRESS } from '../shared/deployment.js';
import { fromKeychain } from './keychain.js';

// Shows how many free gifts are left.   pnpm gifts
// Opens them, up to this many in all:   pnpm gifts 100
// Closes the ones nobody took:          pnpm gifts close

fromKeychain('DATABASE_URL', 'sui-tg-bot-database-url');
const sql = neon(process.env.DATABASE_URL!);
const arg = process.argv[2];
if (arg === 'close') await sql.query('delete from gifts where chat_id is null');
else if (arg) {
	const n = Number(arg);
	if (!Number.isInteger(n) || n < 1 || n > 1000) throw new Error('Give a number from 1 to 1000');
	const pool = await holding(POOL_ADDRESS, SUI.type);
	const [{ open }] = (await sql.query('select count(*)::int as open from gifts where not paid and slot <= $1', [n])) as [{ open: number }];
	const [{ made }] = (await sql.query('select count(*)::int as made from gifts where slot <= $1', [n])) as [{ made: number }];
	// A payment costs well under 0.01 SUI in gas, and the pool pays that too.
	const need = (GIFT_MIST + 10_000_000n) * BigInt(open + n - made);
	if (pool.trading < need) throw new Error(`The pool has ${fmt(pool.trading, SUI)} and these need ${fmt(need, SUI)}. Nothing was opened.`);
	await sql.query('insert into gifts (slot) select generate_series(1, $1::int) on conflict do nothing', [n]);
}
const [c] = await sql.query('select count(*)::int as all, count(chat_id)::int as taken, count(*) filter (where paid)::int as paid from gifts');
console.log(`${c!.all} gifts of ${fmt(GIFT_MIST, SUI)}: ${c!.taken} taken, ${c!.paid} paid, ${c!.all - c!.taken} left`);
if (c!.taken > c!.paid) console.log(`${c!.taken - c!.paid} taken but not confirmed: the person can send /claim again`);
