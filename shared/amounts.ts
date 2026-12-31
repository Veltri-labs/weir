// Amounts are integer base units end to end and formatted only for display. Kept apart from
// chain.ts so the dashboard can show money without loading the Sui SDK.

export type Unit = { symbol: string; decimals: number };
export const SUI_UNIT: Unit = { symbol: 'SUI', decimals: 9 };
export const DEEP_UNIT: Unit = { symbol: 'DEEP', decimals: 6 };

/** Exact decimal text -> base units. Null for anything that isn't a plain positive number. */
export function toUnits(text: string, decimals: number): bigint | null {
	const m = /^(\d{1,15})(?:\.(\d+))?$/.exec(text.trim());
	if (!m) return null;
	const frac = m[2] ?? '';
	if (frac.length > decimals) return null;
	return BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
}

export function formatUnits(v: bigint, decimals: number, maxFrac = 4): string {
	const neg = v < 0n;
	const a = neg ? -v : v;
	const base = 10n ** BigInt(decimals);
	const whole = a / base;
	let frac = (a % base).toString().padStart(decimals, '0').slice(0, maxFrac).replace(/0+$/, '');
	if (!frac && a % base !== 0n && whole === 0n) frac = '0'.repeat(maxFrac - 1) + '1'; // never show a dust amount as 0
	return `${neg ? '-' : ''}${whole.toLocaleString('en-US')}${frac ? `.${frac}` : ''}`;
}

export const fmt = (v: bigint, t: Unit, maxFrac = 4) => `${formatUnits(v, t.decimals, maxFrac)} ${t.symbol}`;
