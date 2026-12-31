import { SUI, formatUnits, toUnits } from '../shared/chain.js';

// The one-tap sizes on a person's panel: SUI amounts to buy with, and shares of their DEEP to sell.

export type Buttons = { buy: bigint[]; sell: number[] };
export const DEFAULT_BUTTONS: Buttons = { buy: [500_000_000n, 1_000_000_000n], sell: [50, 100] };
export const MAX_EACH = 3;

/** Labels show four decimals, so a size with more would trade an amount its button doesn't say. */
const MAX_DECIMALS = 4;
const MAX_BUY = 1_000_000n * 10n ** BigInt(SUI.decimals);

export type Parsed<T> = { ok: true; sizes: T[] } | { ok: false; why: string };

const sorted = <T extends bigint | number>(sizes: T[]) => [...new Set(sizes)].sort((a, b) => (a < b ? -1 : 1));

/** "0.5 1 5". A comma inside a number is refused: "1,5" could be one amount or two. */
export function parseBuy(text: string): Parsed<bigint> {
	const words = text.replace(/sui/gi, ' ').split(/,\s+|\s+/).filter(Boolean);
	if (words.some((w) => w.includes(','))) return { ok: false, why: 'Put spaces between amounts and use a dot for decimals, like 0.5 1 5.' };
	if (!words.length || words.length > MAX_EACH) return { ok: false, why: `Send 1 to ${MAX_EACH} amounts of SUI, like 0.5 1 5.` };
	const sizes: bigint[] = [];
	for (const w of words) {
		const v = toUnits(w, SUI.decimals);
		if (v === null || v <= 0n || v > MAX_BUY) return { ok: false, why: `"${w.slice(0, 20)}" is not an amount I can use. Send amounts of SUI, like 0.5 1 5.` };
		if (v % 10n ** BigInt(SUI.decimals - MAX_DECIMALS) !== 0n) return { ok: false, why: `Use at most ${MAX_DECIMALS} decimals, like 0.1234.` };
		sizes.push(v);
	}
	return { ok: true, sizes: sorted(sizes) };
}

/** "25 50 all": whole percentages of the DEEP held. */
export function parseSell(text: string): Parsed<number> {
	const words = text.toLowerCase().split(/[\s,]+/).filter(Boolean);
	if (!words.length || words.length > MAX_EACH) return { ok: false, why: `Send 1 to ${MAX_EACH} percentages, like 25 50 100.` };
	const sizes: number[] = [];
	for (const w of words) {
		const n = w === 'all' ? 100 : w === 'half' ? 50 : /^\d{1,3}%?$/.test(w) ? parseInt(w, 10) : 0;
		if (n < 1 || n > 100) return { ok: false, why: `"${w.slice(0, 20)}" is not a share I can use. Send whole percentages from 1 to 100, like 25 50 100.` };
		sizes.push(n);
	}
	return { ok: true, sizes: sorted(sizes) };
}

export const buyName = (v: bigint) => `${formatUnits(v, SUI.decimals, MAX_DECIMALS)} SUI`;
export const sellName = (n: number) => (n === 100 ? 'all' : n === 50 ? 'half' : `${n}%`);

/** What the database holds. Anything it can't make sense of falls back to the usual buttons. */
export const buttonsToJson = (b: Partial<Buttons>) => ({ ...(b.buy && { buy: b.buy.map(String) }), ...(b.sell && { sell: b.sell }) });
export function buttonsFromJson(j: unknown): Buttons {
	const o = (j && typeof j === 'object' ? j : {}) as { buy?: unknown; sell?: unknown };
	const list = (v: unknown) => (Array.isArray(v) && v.length > 0 && v.length <= MAX_EACH ? v : null);
	const buy = list(o.buy)?.map((x) => (/^[1-9]\d{0,17}$/.test(String(x)) ? BigInt(String(x)) : null));
	const sell = list(o.sell)?.map((x) => (Number.isInteger(x) && x >= 1 && x <= 100 ? (x as number) : null));
	return {
		buy: buy && !buy.includes(null) ? (buy as bigint[]) : DEFAULT_BUTTONS.buy,
		sell: sell && !sell.includes(null) ? (sell as number[]) : DEFAULT_BUTTONS.sell,
	};
}
