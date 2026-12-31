// The limit as a row of ten cells, for a chat message. It never flatters: a full row means
// nothing is spent, an empty one means nothing is left, and anything between shows as between.

const CELLS = 10n;

export function meter(left: bigint, cap: bigint): string {
	if (cap <= 0n) return '';
	const l = left < 0n ? 0n : left > cap ? cap : left;
	let full = (l * CELLS) / cap; // rounds down
	if (l > 0n && full === 0n) full = 1n;
	return '▰'.repeat(Number(full)) + '▱'.repeat(Number(CELLS - full));
}
