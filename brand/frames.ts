import { bloom, grain, lanes, still, type Scene } from '../src/brand/river';
import { colours as c, gaugeMarks, inks, markAt, markSvg, wordSvg } from '../src/brand/mark';
import { line } from './copy';

// Every still picture, as one page each: /brand/frames.html?f=<name>. brand/build.ts takes the
// screenshots at the exact upload sizes. `window.at(t)` steps the moving logo for the videos.

const root = document.getElementById('frame')!;
const q = new URLSearchParams(location.search);
const name = q.get('f') ?? 'og';

const el = (html: string, style = '', cls = '') => {
	const d = document.createElement('div');
	d.className = `abs ${cls}`;
	d.style.cssText = style;
	d.innerHTML = html;
	root.append(d);
	return d;
};

/** Paints the river behind everything. Drawn at the picture's own pixel size. */
function river(w: number, h: number, scene: Scene, opts: { count?: number; seed?: number; light?: number; shade?: [number, number, number, number, string][] } = {}) {
	const dpr = devicePixelRatio;
	const can = document.createElement('canvas');
	can.width = w * dpr;
	can.height = h * dpr;
	const ctx = can.getContext('2d')!;
	ctx.fillStyle = c.river;
	ctx.fillRect(0, 0, can.width, can.height);
	const scale = (Math.min(w, h) / 800) * dpr;
	still(ctx, lanes(scene, can.width, can.height, opts.count ?? 3600, opts.seed ?? 11), { light: opts.light ?? 0.46, scale: Math.max(0.7, scale) });
	bloom(ctx, 30 * scale, 0.5);
	bloom(ctx, 4 * scale, 0.3);
	// Dark where the words go: [x, y, radiusX, radiusY] in 0–1.
	for (const [x, y, rx, ry, col] of opts.shade ?? []) {
		ctx.save();
		ctx.translate(x * can.width, y * can.height);
		ctx.scale(rx * can.width, ry * can.height);
		const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
		g.addColorStop(0, col);
		g.addColorStop(0.55, col.replace(/[\d.]+\)$/, '0.6)'));
		g.addColorStop(1, 'rgba(7,19,27,0)');
		ctx.fillStyle = g;
		ctx.fillRect(-1, -1, 2, 2);
		ctx.restore();
	}
	grain(ctx, 3, 1);
	root.append(can);
}

const NIGHT = 'rgba(7,19,27,0.94)';

/** The river across the top right, the channel led off towards the bottom right. */
const across: Scene = {
	main: [[-0.08, 0.1], [0.16, 0.16], [0.4, 0.26], [0.62, 0.24], [0.86, 0.14], [1.1, 0.2]],
	channel: [[-0.08, 0.1], [0.16, 0.18], [0.4, 0.36], [0.6, 0.56], [0.8, 0.72], [1.06, 1.06]],
	mainWidth: [0.34, 0.34, 0.36, 0.3, 0.28, 0.32],
	channelWidth: [0.34, 0.34, 0.2, 0.15, 0.15, 0.2],
	split: 0.34,
	spill: 0.62,
	side: 1,
	led: 0.32,
	back: 0.42,
};

/** The same river running top to bottom on the right, for wide pictures with words on the left. */
const down: Scene = {
	main: [[0.5, -0.12], [0.6, 0.12], [0.76, 0.36], [0.88, 0.6], [0.9, 0.84], [0.98, 1.14]],
	channel: [[0.5, -0.12], [0.6, 0.12], [0.72, 0.4], [0.68, 0.68], [0.62, 0.9], [0.6, 1.16]],
	mainWidth: [0.4, 0.4, 0.36, 0.3, 0.3, 0.34],
	channelWidth: [0.4, 0.4, 0.2, 0.15, 0.15, 0.18],
	split: 0.3,
	spill: 0.6,
	side: 1,
	led: 0.34,
	back: 0.42,
};

const word = (h: number, x: number, y: number, ink = inks.onRiver) => el(wordSvg(ink).replace('<svg ', `<svg height="${h}" `), `left:${x}px;top:${y}px`);
const gauge = (w: number, h: number, units: number, ground: string = c.gauge) => {
	// A gauge board on the right edge: black Es on enamel, a number at every mark.
	const unit = h / units;
	const s = unit / 60;
	const x = w - s * 122;
	el(
		`<svg width="${s * 122}" height="${h}" viewBox="0 0 122 ${units * 60}"><rect width="122" height="${units * 60}" fill="${ground}"/><g transform="translate(6 5)">${gaugeMarks(units, c.ink)}</g></svg>` +
			Array.from({ length: units }, (_, i) => `<span class="abs pixel" style="left:${s * 74}px;top:${i * unit + s * 1}px;font-size:${s * 58}px;line-height:1;color:${c.ink}">${units - i}</span>`).join(''),
		`left:${x}px;top:0;height:${h}px;width:${s * 122}px`,
	);
};

const size = (w: number, h: number, ground: string = c.river) => {
	root.style.width = `${w}px`;
	root.style.height = `${h}px`;
	root.style.background = ground;
};

const frames: Record<string, () => void> = {
	avatar() {
		size(640, 640, c.gauge);
		el(markSvg(inks.onGauge).replace('<svg ', '<svg width="330" '), 'left:155px;top:150px');
	},

	'avatar-moving'() {
		size(640, 640, c.gauge);
		const box = el('', 'left:155px;top:150px;width:330px;height:330px');
		(window as unknown as { at: (t: number) => void }).at = (t) => {
			box.innerHTML = `<svg width="330" height="330" viewBox="0 0 50 50" overflow="visible">${markAt(t + 1.2, inks.onGauge, { turn: false })}</svg>`;
		};
	},

	'logo-moving'() {
		size(1080, 1080, c.river);
		const box = el('', 'left:290px;top:290px;width:500px;height:500px');
		(window as unknown as { at: (t: number) => void }).at = (t) => {
			box.innerHTML = `<svg width="500" height="500" viewBox="0 0 50 50" overflow="visible">${markAt(t, inks.onRiver)}</svg>`;
		};
	},

	// The picture above "What can this bot do?". Small on phones, so three things only.
	'telegram-description'() {
		size(640, 360);
		river(640, 360, down, { count: 2600, shade: [[0.16, 0.55, 0.62, 1.1, NIGHT]] });
		word(58, 36, 38);
		el('Trade from<br>Telegram.<br>Keep your key.', 'left:34px;bottom:34px;font-size:45px', 'pixel');
	},


	og() {
		size(1200, 630);
		river(1200, 630, down, { count: 3800, shade: [[0.14, 0.55, 0.6, 1.1, NIGHT]] });
		word(92, 64, 62);
		el('Trade from<br>Telegram.<br>Keep your key.', 'left:62px;bottom:104px;font-size:80px', 'pixel');
		el('Your own wallet · A limit you sign · Sui testnet', 'left:66px;bottom:56px;font-size:17px', 'mono soft');
	},

	// The link preview until launch.
	'og-soon'() {
		size(1200, 630);
		river(1200, 630, down, { count: 3800, shade: [[0.14, 0.55, 0.6, 1.1, NIGHT]] });
		word(150, 64, 190);
		el('Coming to Sui', `left:64px;bottom:176px;font-size:60px;color:${c.gauge}`, 'pixel');
	},

	// Phones cut 125 px off each side, and the profile photo covers the bottom left.
	'x-header'() {
		size(1500, 500);
		river(1500, 500, across, { count: 3600, seed: 7, shade: [[0.2, 0.62, 0.36, 0.42, 'rgba(7,19,27,0.8)']] });
		el(line.replace('. ', '.<br>'), 'left:150px;top:196px;font-size:54px', 'pixel');
	},

	'post-1-intro'() {
		size(1600, 900);
		river(1600, 900, down, { count: 4600, shade: [[0.14, 0.55, 0.6, 1.1, NIGHT]] });
		word(110, 90, 90);
		el('Your river.<br>Your limit.<br>Your key.', 'left:88px;bottom:150px;font-size:118px', 'pixel');
		el('A Telegram trading bot for Sui · Testnet', 'left:94px;bottom:84px;font-size:24px', 'mono soft');
	},

	'post-2-name'() {
		size(1600, 900, c.enamel);
		const ink = c.ink;
		el('水', `left:84px;top:120px;font-size:430px;line-height:1;color:${ink};font-family:'Hiragino Mincho ProN','Songti SC',serif`);
		el('堰', `left:600px;top:120px;font-size:430px;line-height:1;color:${ink};font-family:'Hiragino Mincho ProN','Songti SC',serif`);
		el('Sui · Water', `left:96px;top:600px;font-size:26px;color:${ink}`, 'mono');
		el('Weir · The low wall', `left:612px;top:600px;font-size:26px;color:${ink}`, 'mono');
		el('It doesn’t own the river.', `left:90px;bottom:84px;font-size:92px;color:${ink}`, 'pixel');
		gauge(1600, 900, 9);
	},

	'post-3-logo'() {
		size(1600, 900, c.gauge);
		const at = (body: string, x: number) => el(`<svg width="300" height="300" viewBox="0 0 50 50" overflow="visible">${body}</svg>`, `left:${x}px;top:190px`);
		at(`<path fill="${c.ink}" transform="rotate(90 25 25)" d="M0 0H10V40H20V20H30V40H40V0H50V50H0Z"/>`, 110);
		at(`<path fill="${c.ink}" transform="rotate(38 25 25)" d="M0 0H10V40H20V20H30V40H40V0H50V50H0Z"/>`, 640);
		at(markAt(4.4, inks.onGauge), 1180);
		const lab = (t: string, x: number) => el(t, `left:${x}px;top:560px;font-size:24px;color:${c.ink}`, 'mono');
		lab('The mark on a<br>river gauge', 112);
		lab('Turned on<br>its side', 660);
		lab('A W, and a weir<br>with water in it', 1182);
		el('River gauges already wear our logo.', `left:106px;bottom:84px;font-size:66px;color:${c.ink}`, 'pixel');
	},

	'post-4-limit'() {
		size(1600, 900);
		river(1600, 900, { ...across, main: across.main.map(([x, y]) => [x, y + 0.06] as const), channel: across.channel.map(([x, y]) => [x, y + 0.04] as const) }, { count: 4600, seed: 7, shade: [[0.16, 0.86, 0.5, 0.48, 'rgba(7,19,27,0.94)']] });
		el('Past the limit,<br>it stays yours.', 'left:88px;bottom:176px;font-size:104px', 'pixel');
		word(46, 92, 772);
		el('Your limit is a Sui allowance you sign.<br>The chain enforces it.', 'left:310px;bottom:80px;font-size:19px', 'mono soft');
	},
};

document.fonts.load('500 40px "Geist Pixel"');
await Promise.all([document.fonts.load('500 40px "Geist Pixel"'), document.fonts.load('500 20px "Geist Mono"'), document.fonts.load('400 20px "Geist"')]);
const draw = frames[name];
if (!draw) throw new Error(`No frame called ${name}`);
draw();
document.body.dataset.ready = '1';
