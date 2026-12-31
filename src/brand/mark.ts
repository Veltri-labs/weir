// The Weir logo, drawn once here and used by the site, the bot's pictures and the brand kit.
//
// River gauges are printed with an "E-pattern". Turn that E on its side and it is a W, and
// also a weir seen from the front: two channels with a low wall between them. The right
// channel is what the bot may use; the water stops level with the low wall.
//
// Everything sits on a 5 × 5 grid. One cell is 10 units, so a 15, 20, 25… px icon is sharp.

export const colours = {
	/** Black print on a gauge board. */
	ink: '#0b0e10',
	/** The river at night: the ground of every dark page and picture. */
	river: '#07131b',
	river2: '#0d202b',
	/** White enamel of a gauge board. */
	enamel: '#f4f0e4',
	/** Gauge yellow. Means one thing: the money the bot may use, up to your limit. */
	gauge: '#ffb000',
	/** Moving water: your wallet. Pictures only, never text or buttons. */
	water: '#2f86b0',
	waterLight: '#9fd3e8',
} as const;

export const CELL = 10;
/** The W without water: 50 × 50. */
export const W_PATH = 'M0 0H10V40H20V20H30V40H40V0H50V50H0Z';
/**
 * The water in the right channel, up to the top of the low wall. It reaches a unit under the
 * walls, which are drawn over it, so no hairline shows between them at odd sizes.
 */
export const WATER_PATH = 'M29 20H41V41H29Z';
/** The same shape turned a quarter: the gauge's E. */
export const E_PATH = 'M0 0H50V10H10V20H30V30H10V40H50V50H0Z';
const I_PATH = 'M0 0H10V50H0Z';
const R_PATH = 'M0 0H50V30H40V40H50V50H40V40H30V30H10V50H0ZM10 10V20H40V10Z';

/** "WEIR" on the same grid: 190 × 50. The W carries the water, so the word is the logo. */
export const WORD = { width: 190, height: 50 };

type Ink = { wall: string; water: string };

export const markPaths = ({ wall, water }: Ink) => `<path fill="${water}" d="${WATER_PATH}"/><path fill="${wall}" d="${W_PATH}"/>`;

export const wordPaths = (ink: Ink) =>
	`${markPaths(ink)}<path fill="${ink.wall}" transform="translate(60 0)" d="${E_PATH}"/><path fill="${ink.wall}" transform="translate(120 0)" d="${I_PATH}"/><path fill="${ink.wall}" fill-rule="evenodd" transform="translate(140 0)" d="${R_PATH}"/>`;

const svg = (w: number, h: number, body: string, label = 'Weir') =>
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${label}">${body}</svg>`;

export const inks: Record<'onRiver' | 'onEnamel' | 'onGauge', Ink> = {
	onRiver: { wall: colours.enamel, water: colours.gauge },
	onEnamel: { wall: colours.ink, water: colours.gauge },
	onGauge: { wall: colours.ink, water: colours.enamel },
};

export const markSvg = (ink: Ink) => svg(50, 50, markPaths(ink));
export const wordSvg = (ink: Ink) => svg(WORD.width, WORD.height, wordPaths(ink));

/** Logo on a square ground. `size` is how many cells wide the square is (the W takes 5). */
export const iconSvg = (ground: string, ink: Ink, size = 9, radius = 0) => {
	const s = size * CELL;
	const o = (s - 50) / 2;
	return svg(s, s, `<rect width="${s}" height="${s}" rx="${radius}" fill="${ground}"/><g transform="translate(${o} ${o})">${markPaths(ink)}</g>`);
};

// === The logo in motion ===

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const span = (t: number, from: number, to: number) => clamp((t - from) / (to - from));
const fall = (p: number) => p * p;
/** A quarter turn that overshoots a little and settles. */
const settle = (p: number) => (p <= 0 ? 0 : p >= 1 ? 1 : 1 - Math.exp(-6.5 * p) * Math.cos(9 * p) * (1 - p * 0.15));

export const MARK_SECONDS = 4.6;

/**
 * One frame at `t` seconds: the gauge's E turns into a W, two cells of water fill the right
 * channel up to the low wall, and a third one has no room, so it runs back over the wall.
 */
export function markAt(t: number, ink: Ink, opts: { turn?: boolean } = {}): string {
	const turn = opts.turn ?? true;
	const p = turn ? settle(span(t, 0.55, 1.45)) : 1;
	const angle = 90 * (1 - p);
	const walls = `<path fill="${ink.wall}" transform="rotate(${angle.toFixed(3)} 25 25)" d="${W_PATH}"/>`;
	// A touch taller than a cell, so no hairline shows between two of them.
	const cell = (x: number, y: number, o = 1) =>
		`<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="10" height="10.2" fill="${ink.water}"${o < 1 ? ` opacity="${o.toFixed(3)}"` : ''}/>`;
	const from = -34;
	const a = fall(span(t, 1.55, 1.9));
	const b = fall(span(t, 1.8, 2.1));
	let water = '';
	if (a > 0) water += cell(30, from + (30 - from) * a);
	if (b > 0) water += cell(30, from + (20 - from) * b);
	// The third cell: down to the water, across the low wall, down the other side, gone.
	const c = fall(span(t, 2.2, 2.46));
	if (c > 0) {
		const across = span(t, 2.56, 2.86);
		const slide = across * across * (3 - 2 * across);
		const down = fall(span(t, 2.86, 3.02));
		const gone = span(t, 3.02, 3.4);
		if (gone < 1) water += cell(30 - 20 * slide, from + (10 - from) * c + 20 * down, 1 - gone);
	}
	return water + walls;
}

// === The gauge board ===

/**
 * A strip of gauge board: E marks and their numbers. `units` marks, each 5 cells tall, read
 * upwards like a real one. Drawn with paths only; numbers are set by the page.
 */
export const gaugeMarks = (units: number, ink: string) =>
	Array.from({ length: units }, (_, i) => `<path fill="${ink}" transform="translate(0 ${i * 60})" d="${E_PATH}"/>`).join('');

/**
 * Which cells of a glyph are filled, read from its path, so a server without a browser can
 * paint it as plain squares. Our paths use only M, H, V and Z.
 */
export function cellsOf(path: string): [col: number, row: number][] {
	const lines: { x: number; from: number; to: number }[] = [];
	let [x, y, sx, sy] = [0, 0, 0, 0];
	const down = (nx: number, ny: number) => {
		if (nx === x && ny !== y) lines.push({ x, from: Math.min(y, ny), to: Math.max(y, ny) });
		[x, y] = [nx, ny];
	};
	for (const [, cmd, args = ''] of path.matchAll(/([MHVZ])([^MHVZ]*)/g)) {
		const [a = 0, b = 0] = args.trim().split(/[ ,]+/).map(Number);
		if (cmd === 'M') [x, y, sx, sy] = [a, b, a, b];
		else if (cmd === 'H') down(a, y);
		else if (cmd === 'V') down(x, a);
		else down(sx, sy);
	}
	const out: [number, number][] = [];
	for (let row = 0; row < 5; row++)
		for (let col = 0; col < 5; col++) {
			const cx = col * CELL + CELL / 2;
			const cy = row * CELL + CELL / 2;
			if (lines.filter((l) => l.x > cx && cy > l.from && cy < l.to).length % 2) out.push([col, row]);
		}
	return out;
}

/** The word as glyphs and where each starts, in cells. */
export const WORD_GLYPHS = [
	{ path: W_PATH, at: 0 },
	{ path: E_PATH, at: 6 },
	{ path: I_PATH, at: 12 },
	{ path: R_PATH, at: 14 },
];
