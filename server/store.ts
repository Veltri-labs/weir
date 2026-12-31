import { createHash } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import type { KeyKind } from '../shared/keys.js';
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

/** A signed payment, kept before it is sent. */
export type Payment = { digest: string; bytes: string; signature: string };
export type Gift = { slot: number; address: string; paid: boolean; payment: Payment | null };

export type Step = 'opened' | 'page' | 'linked' | 'limit';

export interface Store {
	/** Notes the first time a chat got this far. Only for counting, so it never throws. */
	reached(chatId: number, step: Step): Promise<void>;
	linkChat(chatId: number, address: string): Promise<void>;
	addressOf(chatId: number): Promise<string | null>;
	/**
	 * Forgets the chat's wallet, buttons and panel, and hides its earlier trades from it. Returns the
	 * panel it had. Trades, gifts and steps stay: they are the totals, and the one-gift rule.
	 */
	startOver(chatId: number): Promise<number | null>;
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
	/** Newest first, since the chat last started over. A trade that is still not certain always shows. */
	recentTrades(chatId: number, limit: number): Promise<TradeRow[]>;
	/** Counts one paid-for transaction. False, and nothing is counted, past `each` for this wallet or `all` for everyone in 24 hours. */
	takeFreeGas(address: string, each: number, all: number): Promise<boolean>;
	/** True while there are gifts left and neither this chat nor this wallet has had one. */
	giftOpen(chatId: number, address: string): Promise<boolean>;
	/** Remembers that this chat gave the right code. */
	codeGiven(chatId: number): Promise<void>;
	hasCode(chatId: number): Promise<boolean>;
	/** This chat's gift, taking a free one if it has none. 'used' when the wallet had one from another chat. */
	takeGift(chatId: number, address: string): Promise<Gift | 'used' | 'gone'>;
	/** Keeps the payment for a gift that has none yet. False if it already has one. */
	keepPayment(slot: number, p: Payment): Promise<boolean>;
	/** Paid, or failed on chain for certain: then nothing moved and a new payment may be made. */
	endPayment(slot: number, digest: string, paid: boolean): Promise<void>;
	/** The kinds of these keys, for the ones we have seen sign. */
	keyKinds(keys: string[]): Promise<Record<string, KeyKind>>;
	rememberKeys(kinds: Record<string, KeyKind>): Promise<void>;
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

const toGift = (r: Row): Gift => ({
	slot: Number(r.slot),
	address: String(r.address),
	paid: r.paid === true,
	payment: r.digest ? { digest: String(r.digest), bytes: String(r.bytes), signature: String(r.signature) } : null,
});

export function postgresStore(url = process.env.DATABASE_URL?.trim()): Store {
	if (!url) throw new Error('DATABASE_URL is not set');
	const sql = neon(url);
	const q = (text: string, params: unknown[] = []) => sql.query(text, params) as Promise<Row[]>;
	return {
		async reached(chatId, step) {
			await q('insert into steps (chat_id, step) values ($1, $2) on conflict do nothing', [chatId, step]).catch((e) => console.error('step not counted:', e instanceof Error ? e.message : String(e)));
		},
		async linkChat(chatId, address) {
			await q('insert into chats (chat_id, address) values ($1, $2) on conflict (chat_id) do update set address = excluded.address, linked_at = now()', [chatId, address]);
		},
		async addressOf(chatId) {
			const rows = await q('select address from chats where chat_id = $1', [chatId]);
			return rows[0] ? String(rows[0].address) : null;
		},
		async startOver(chatId) {
			// One statement, so a chat is never left half cleared.
			const rows = await q(
				'with r as (insert into resets (chat_id) values ($1) on conflict (chat_id) do update set at = now()) delete from chats where chat_id = $1 returning panel_message_id as panel',
				[chatId],
			);
			return rows[0]?.panel == null ? null : Number(rows[0].panel);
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
			const rows = await q(
				"select t.* from trades t left join resets r using (chat_id) where t.chat_id = $1 and (r.at is null or t.created_at > r.at or t.status in ('pending', 'unknown')) order by t.created_at desc limit $2",
				[chatId, limit],
			);
			return rows.map(toTrade);
		},
		async takeFreeGas(address, each, all) {
			const rows = await q(
				"insert into free_gas (address) select $1 from (select count(*) as everyone, count(*) filter (where address = $1) as mine from free_gas where at > now() - interval '24 hours') c where c.mine < $2 and c.everyone < $3 returning id",
				[address, each, all],
			);
			return rows.length === 1;
		},
		async giftOpen(chatId, address) {
			const rows = await q('select exists(select 1 from gifts where chat_id is null) and not exists(select 1 from gifts where chat_id = $1 or address = $2) as open', [chatId, address]);
			return rows[0]?.open === true;
		},
		async codeGiven(chatId) {
			await q('insert into gift_codes (chat_id) values ($1) on conflict do nothing', [chatId]);
		},
		async hasCode(chatId) {
			return (await q('select 1 from gift_codes where chat_id = $1', [chatId])).length > 0;
		},
		async takeGift(chatId, address) {
			const mine = async () => (await q('select * from gifts where chat_id = $1', [chatId]))[0];
			const had = await mine();
			if (had) return toGift(had);
			try {
				const rows = await q(
					'update gifts set chat_id = $1, address = $2, taken_at = now() where slot = (select slot from gifts where chat_id is null order by slot limit 1 for update skip locked) returning *',
					[chatId, address],
				);
				return rows[0] ? toGift(rows[0]) : 'gone';
			} catch (e) {
				if ((e as { code?: string }).code !== '23505') throw e;
				// A double tap finds its own gift. Otherwise the wallet had one from another chat.
				const row = await mine();
				return row ? toGift(row) : 'used';
			}
		},
		async keepPayment(slot, p) {
			return (await q('update gifts set digest = $2, bytes = $3, signature = $4 where slot = $1 and digest is null and not paid returning slot', [slot, p.digest, p.bytes, p.signature])).length === 1;
		},
		async endPayment(slot, digest, paid) {
			if (paid) await q('update gifts set paid = true where slot = $1 and digest = $2', [slot, digest]);
			else await q('update gifts set digest = null, bytes = null, signature = null where slot = $1 and digest = $2 and not paid', [slot, digest]);
		},
		async keyKinds(keys) {
			const rows = await q('select address, kind from wallet_keys where address = any($1)', [keys]);
			return Object.fromEntries(rows.map((r) => [String(r.address), r.kind as KeyKind]));
		},
		async rememberKeys(kinds) {
			for (const [address, kind] of Object.entries(kinds)) await q('insert into wallet_keys (address, kind) values ($1, $2) on conflict (address) do nothing', [address, kind]);
		},
	};
}

// === In memory (tests) ===

export function memoryStore(gifts = 0): Store & { steps: Set<string>; chats: Map<number, string>; trades: Map<string, TradeRow> } {
	const chats = new Map<number, string>();
	const panels = new Map<number, number>();
	const codes = new Set<string>();
	const buttons = new Map<number, object>();
	const trades = new Map<string, TradeRow>();
	const kinds: Record<string, KeyKind> = {};
	const paid: string[] = [];
	const withCode = new Set<number>();
	const given: (Gift & { chatId: number })[] = [];
	const steps = new Set<string>();
	const hidden = new Set<string>();
	return {
		steps,
		async reached(chatId, step) {
			steps.add(`${chatId}:${step}`);
		},
		chats,
		trades,
		async linkChat(chatId, address) {
			chats.set(chatId, address);
		},
		async addressOf(chatId) {
			return chats.get(chatId) ?? null;
		},
		async startOver(chatId) {
			const panel = panels.get(chatId) ?? null;
			for (const t of trades.values()) if (t.chatId === chatId) hidden.add(t.key);
			for (const m of [chats, panels, buttons]) m.delete(chatId);
			return panel;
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
			return [...trades.values()].filter((t) => t.chatId === chatId && (!hidden.has(t.key) || t.status === 'pending' || t.status === 'unknown')).sort((a, b) => +b.createdAt - +a.createdAt).slice(0, limit);
		},
		async takeFreeGas(address, each, all) {
			if (paid.length >= all || paid.filter((a) => a === address).length >= each) return false;
			paid.push(address);
			return true;
		},
		async giftOpen(chatId, address) {
			return given.length < gifts && !given.some((g) => g.chatId === chatId || g.address === address);
		},
		async codeGiven(chatId) {
			withCode.add(chatId);
		},
		async hasCode(chatId) {
			return withCode.has(chatId);
		},
		async takeGift(chatId, address) {
			const had = given.find((g) => g.chatId === chatId);
			if (had) return { ...had };
			if (given.some((g) => g.address === address)) return 'used';
			if (given.length >= gifts) return 'gone';
			const g = { slot: given.length + 1, chatId, address, paid: false, payment: null };
			given.push(g);
			return { ...g };
		},
		async keepPayment(slot, p) {
			const g = given[slot - 1]!;
			if (g.payment || g.paid) return false;
			g.payment = p;
			return true;
		},
		async endPayment(slot, digest, ok) {
			const g = given[slot - 1]!;
			if (g.payment?.digest !== digest) return;
			if (ok) g.paid = true;
			else if (!g.paid) g.payment = null;
		},
		async keyKinds(keys) {
			return Object.fromEntries(keys.filter((k) => kinds[k]).map((k) => [k, kinds[k]!]));
		},
		async rememberKeys(more) {
			Object.assign(kinds, more);
		},
	};
}
