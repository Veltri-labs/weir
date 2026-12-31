import { PNG } from 'pngjs';
import QRCode from 'qrcode';
import { cellsOf, colours, E_PATH, WATER_PATH, WORD_GLYPHS } from '../src/brand/mark.js';

// The picture sent with /link: the Slush QR code on a gauge board, with the logo. Everything
// on it is a square on the logo's grid, so it is painted here without fonts or image files.

const WIDTH = 996;
const HEIGHT = 900;
/** The white square the code sits in, with its quiet margin inside. */
const PANEL = { x: 80, y: 196, size: 624 };
const BOARD_UNITS = 5;

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

export async function linkCard(url: string): Promise<Buffer> {
	const png = new PNG({ width: WIDTH, height: HEIGHT, colorType: 2 });
	const rect = (x: number, y: number, w: number, h: number, hex: string) => {
		const [r, g, b] = rgb(hex);
		for (let j = Math.max(0, y); j < Math.min(HEIGHT, y + h); j++)
			for (let i = Math.max(0, x); i < Math.min(WIDTH, x + w); i++) png.data.set([r, g, b, 255], (j * WIDTH + i) * 4);
	};
	const glyph = (path: string, x: number, y: number, cell: number, hex: string) => {
		for (const [c, r] of cellsOf(path)) rect(x + c * cell, y + r * cell, cell, cell, hex);
	};

	rect(0, 0, WIDTH, HEIGHT, colours.gauge);

	// Logo
	const cell = 16;
	for (const g of WORD_GLYPHS) glyph(g.path, PANEL.x + g.at * cell, 74, cell, colours.ink);
	glyph(WATER_PATH, PANEL.x, 74, cell, colours.enamel);

	// The gauge board down the right side, one mark for every fifth of the card.
	const unit = HEIGHT / BOARD_UNITS;
	const mark = unit / 6; // five cells of mark, one of gap
	const boardX = WIDTH - 7 * mark;
	rect(boardX, 0, WIDTH - boardX, HEIGHT, colours.enamel);
	for (let i = 0; i < BOARD_UNITS; i++) glyph(E_PATH, boardX + mark, Math.round(i * unit + mark / 2), mark, colours.ink);

	// The code: whole pixels per module, at least four modules of quiet space around it.
	rect(PANEL.x, PANEL.y, PANEL.size, PANEL.size, colours.enamel);
	const { modules } = QRCode.create(url, { errorCorrectionLevel: 'M' });
	const px = Math.floor(PANEL.size / (modules.size + 8));
	const start = Math.floor((PANEL.size - px * modules.size) / 2);
	for (let r = 0; r < modules.size; r++)
		for (let c = 0; c < modules.size; c++) if (modules.get(r, c)) rect(PANEL.x + start + c * px, PANEL.y + start + r * px, px, px, colours.ink);

	return PNG.sync.write(png, { colorType: 2 });
}
