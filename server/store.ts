import { createHash, randomBytes } from 'node:crypto';
import { neon, neonConfig } from '@neondatabase/serverless';
import type { KeyKind } from '../shared/keys.js';
import { pooledFetch } from './net.js';
import { buttonsFromJson, buttonsToJson, type Buttons } from './buttons.js';

// What the bot remembers: which wallet each chat linked, which link codes were used, and every
// trade it was asked to make. Everything about money is read from the chain, not from here.

export type TradeStatus = 'pending' | 'success' | 'failed' | 'unknown';
export type TradeRow = {
	key: string;
	chatId: number;
	kind: 'buy' | 'sell';
	amount: bigint;
	status: TradeStatus;
	digest: string | null;
	result: Record<string, string> | null;
	error: string | null;
	createdAt: Date;
};

export interface Store {
	linkChat(chatId: number, address: string): Promise<void>;
	addressOf(chatId: number): Promise<string | null>;
	/** The message id of the chat's current panel, if it has one. */
	panelOf(chatId: number): Promise<number | null>;
	/** Makes `messageId` the current panel (or clears it) and returns the one it replaced. */
	swapPanel(chatId: number, messageId: number | null): Promise<number | null>;
	/** The one-tap sizes on this chat's panel. */
	buttonsOf(chatId: number): Promise<Buttons>;
	/** Changes the given side only. Null goes back to the usual sizes. */
	setButtons(chatId: number, change: Partial<Buttons> | null): Promise<void>;
	/** True the first time a code is used, false after. */
	useCode(code: string): Promise<boolean>;
	codeUsed(code: string): Promise<boolean>;
	/** Records a trade as pending. Null if this key was already recorded (a repeat). */
	startTrade(t: { key: string; chatId: number; kind: 'buy' | 'sell'; amount: bigint }): Promise<TradeRow | null>;
	getTrade(key: string): Promise<TradeRow | null>;
	updateTrade(key: string, change: { status: TradeStatus; digest?: string; result?: Record<string, string>; error?: string }): Promise<void>;
	recentTrades(chatId: number, limit: number): Promise<TradeRow[]>;
	/** The kinds of these keys, for the ones we have seen sign. */
	keyKinds(keys: string[]): Promise<Record<string, KeyKind>>;
	rememberKeys(kinds: Record<string, KeyKind>): Promise<void>;
	/** This chat's salt for naming limits (server/chat.ts), made the first time it is asked for. */
	saltOf(chatId: number): Promise<string>;
	/** Every linked chat. */
	/** Every linked wallet, with the chats linked to it. */
	wallets(): Promise<Map<string, number[]>>;
	/** True the first time this chat is to be told about this change, false after. */
	startNotice(change: number, chatId: number): Promise<boolean>;
}

const hashCode = (code: string) => createHash('sha256').update(code).digest('hex');

// === Postgres (Neon) ===

type Row = Record<string, unknown>;
const toTrade = (r: Row): TradeRow => ({
	key: String(r.key),
	chatId: Number(r.chat_id),
	kind: r.kind as 'buy' | 'sell',
	amount: BigInt(String(r.amount)),
	status: r.status as TradeStatus,
	digest: (r.digest as string | null) ?? null,
	result: (r.result as Record<string, string> | null) ?? null,
	error: (r.error as string | null) ?? null,
	createdAt: new Date(String(r.created_at)),
});

export function postgresStore(url = process.env.DATABASE_URL?.trim()): Store {
	if (!url) throw new Error('DATABASE_URL is not set');
	neonConfig.fetchFunction = pooledFetch;
	const sql = neon(url);
	const q = (text: string, params: unknown[] = []) => sql.query(text, params) as Promise<Row[]>;
	return {
		async linkChat(chatId, address) {
			await q('insert into chats (chat_id, address) values ($1, $2) on conflict (chat_id) do update set address = excluded.address, linked_at = now()', [chatId, address]);
		},
		async addressOf(chatId) {
			const rows = await q('select address from chats where chat_id = $1', [chatId]);
			return rows[0] ? String(rows[0].address) : null;
		},
		async panelOf(chatId) {
			const rows = await q('select panel_message_id from chats where chat_id = $1', [chatId]);
			return rows[0]?.panel_message_id == null ? null : Number(rows[0].panel_message_id);
		},
		async swapPanel(chatId, messageId) {
			const rows = await q(
				'update chats c set panel_message_id = $2 from (select panel_message_id as old from chats where chat_id = $1 for update) o where c.chat_id = $1 returning o.old',
				[chatId, messageId],
			);
			return rows[0]?.old == null ? null : Number(rows[0].old);
		},
		async buttonsOf(chatId) {
			const rows = await q('select buttons from chats where chat_id = $1', [chatId]);
			return buttonsFromJson(rows[0]?.buttons);
		},
		async setButtons(chatId, change) {
			await q("update chats set buttons = case when $2::jsonb is null then null else coalesce(buttons, '{}'::jsonb) || $2::jsonb end where chat_id = $1", [
				chatId,
				change && JSON.stringify(buttonsToJson(change)),
			]);
		},
		async useCode(code) {
			const rows = await q('insert into used_codes (code_hash) values ($1) on conflict do nothing returning code_hash', [hashCode(code)]);
			return rows.length === 1;
		},
		async codeUsed(code) {
			return (await q('select 1 from used_codes where code_hash = $1', [hashCode(code)])).length > 0;
		},
		async startTrade(t) {
			const rows = await q(
				'insert into trades (key, chat_id, kind, amount) values ($1, $2, $3, $4) on conflict (key) do nothing returning *',
				[t.key, t.chatId, t.kind, t.amount.toString()],
			);
			return rows[0] ? toTrade(rows[0]) : null;
		},
		async getTrade(key) {
			const rows = await q('select * from trades where key = $1', [key]);
			return rows[0] ? toTrade(rows[0]) : null;
		},
		async updateTrade(key, c) {
			await q(
				'update trades set status = $2, digest = coalesce($3, digest), result = coalesce($4::jsonb, result), error = $5, updated_at = now() where key = $1',
				[key, c.status, c.digest ?? null, c.result ? JSON.stringify(c.result) : null, c.error ?? null],
			);
		},
		async recentTrades(chatId, limit) {
			return (await q('select * from trades where chat_id = $1 order by created_at desc limit $2', [chatId, limit])).map(toTrade);
		},
		async keyKinds(keys) {
			const rows = await q('select address, kind from wallet_keys where address = any($1)', [keys]);
			return Object.fromEntries(rows.map((r) => [String(r.address), r.kind as KeyKind]));
		},
		async rememberKeys(kinds) {
			for (const [address, kind] of Object.entries(kinds)) await q('insert into wallet_keys (address, kind) values ($1, $2) on conflict (address) do nothing', [address, kind]);
		},
		async saltOf(chatId) {
			await q('insert into chat_salts (chat_id, salt) values ($1, $2) on conflict (chat_id) do nothing', [chatId, randomBytes(32).toString('hex')]);
			return String((await q('select salt from chat_salts where chat_id = $1', [chatId]))[0]!.salt);
		},
		async wallets() {
			const rows = await q('select address, array_agg(chat_id) as chats from chats where address is not null group by address');
			return new Map(rows.map((r) => [String(r.address), (r.chats as unknown[]).map(Number)]));
		},
		async startNotice(change, chatId) {
			return (await q('insert into notices (change, chat_id) values ($1, $2) on conflict do nothing returning change', [change, chatId])).length === 1;
		},
	};
}

// === In memory (tests) ===

export function memoryStore(): Store & { chats: Map<number, string>; trades: Map<string, TradeRow> } {
	const chats = new Map<number, string>();
	const panels = new Map<number, number>();
	const codes = new Set<string>();
	const buttons = new Map<number, object>();
	const trades = new Map<string, TradeRow>();
	const kinds: Record<string, KeyKind> = {};
	const salts = new Map<number, string>();
	const notices = new Set<string>();
	return {
		chats,
		trades,
		async linkChat(chatId, address) {
			chats.set(chatId, address);
		},
		async addressOf(chatId) {
			return chats.get(chatId) ?? null;
		},
		async panelOf(chatId) {
			return panels.get(chatId) ?? null;
		},
		async swapPanel(chatId, messageId) {
			const old = panels.get(chatId) ?? null;
			if (!chats.has(chatId)) return old;
			if (messageId === null) panels.delete(chatId);
			else panels.set(chatId, messageId);
			return old;
		},
		async buttonsOf(chatId) {
			return buttonsFromJson(buttons.get(chatId));
		},
		async setButtons(chatId, change) {
			if (change) buttons.set(chatId, { ...buttons.get(chatId), ...buttonsToJson(change) });
			else buttons.delete(chatId);
		},
		async useCode(code) {
			const h = hashCode(code);
			if (codes.has(h)) return false;
			codes.add(h);
			return true;
		},
		async codeUsed(code) {
			return codes.has(hashCode(code));
		},
		async startTrade(t) {
			if (trades.has(t.key)) return null;
			const row: TradeRow = { ...t, status: 'pending', digest: null, result: null, error: null, createdAt: new Date() };
			trades.set(t.key, row);
			return { ...row };
		},
		async getTrade(key) {
			const r = trades.get(key);
			return r ? { ...r } : null;
		},
		async updateTrade(key, c) {
			const r = trades.get(key);
			if (!r) return;
			trades.set(key, { ...r, status: c.status, digest: c.digest ?? r.digest, result: c.result ?? r.result, error: c.error ?? null });
		},
		async recentTrades(chatId, limit) {
			return [...trades.values()].filter((t) => t.chatId === chatId).sort((a, b) => +b.createdAt - +a.createdAt).slice(0, limit);
		},
		async keyKinds(keys) {
			return Object.fromEntries(keys.filter((k) => kinds[k]).map((k) => [k, kinds[k]!]));
		},
		async rememberKeys(more) {
			Object.assign(kinds, more);
		},
		async saltOf(chatId) {
			if (!salts.has(chatId)) salts.set(chatId, randomBytes(32).toString('hex'));
			return salts.get(chatId)!;
		},
		async wallets() {
			const out = new Map<string, number[]>();
			for (const [id, a] of chats) out.set(a, [...(out.get(a) ?? []), id]);
			return out;
		},
		async startNotice(change, chatId) {
			const k = `${change}:${chatId}`;
			return !notices.has(k) && !!notices.add(k);
		},
	};
}
