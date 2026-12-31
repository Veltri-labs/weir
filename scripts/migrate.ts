import { readFileSync } from 'node:fs';
import { neon } from '@neondatabase/serverless';
import { fromKeychain } from './keychain.js';

// Applies server/schema.sql (idempotent).   pnpm db:migrate
fromKeychain('DATABASE_URL', 'sui-tg-bot-database-url');
const sql = neon(process.env.DATABASE_URL!);
const statements = readFileSync(new URL('../server/schema.sql', import.meta.url), 'utf8')
	.split(/;\s*\n/)
	.map((s) => s.replace(/^\s*--.*$/gm, '').trim())
	.filter(Boolean);
for (const s of statements) await sql.query(s);
const tables = await sql.query("select table_name from information_schema.tables where table_schema = 'public' order by 1");
console.log(`applied ${statements.length} statements; tables: ${tables.map((t) => t.table_name).join(', ')}`);
