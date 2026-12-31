// The river, seen from above and drawn as a long exposure: thousands of thin streaks of light.
//
// It is laid out like Dujiangyan. The main river runs through; part of it is led off into a
// channel; and whatever the channel can't take runs back over a low wall. Blue is your
// wallet. Amber is what the bot may use. The same code draws the still pictures and moves on
// the home page.

export type Point = readonly [x: number, y: number];
export type Scene = {
	/** Centre lines in 0–1 of the picture. Both must start together: the channel leaves the river. */
	main: Point[];
	channel: Point[];
	/** Widths along each line, in fractions of the shorter side. */
	mainWidth: number[];
	channelWidth: number[];
	/** Where along the line (0–1) the channel leaves, and where the overflow runs back. */
	split: number;
	spill: number;
	/** Which edge of the river the channel leaves from: 1 is right of the flow, -1 is left. */
	side: 1 | -1;
	/** Share of the river led off, and share of that which runs back. */
	led: number;
	back: number;
};

type Rgb = [number, number, number];
const BLUES: Rgb[] = [
	[22, 52, 74],
	[36, 82, 108],
	[62, 122, 150],
	[122, 172, 192],
	[232, 236, 226],
];
const AMBERS: Rgb[] = [
	[120, 36, 6],
	[196, 74, 4],
	[238, 124, 4],
	[252, 156, 20],
	[255, 218, 150],
];

export function random(seed: number) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const smooth = (a: number, b: number, v: number) => {
	const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
	return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Smooth 1-D noise, 0–1, for the light along a streak. */
function noise1(x: number, key: number) {
	const h = (n: number) => {
		const s = Math.sin(n * 127.1 + key * 311.7) * 43758.5453;
		return s - Math.floor(s);
	};
	const i = Math.floor(x);
	const f = x - i;
	return mix(h(i), h(i + 1), f * f * (3 - 2 * f));
}

/** Smooth 2-D noise, 0–1: slow swirls and patches of light that neighbouring streaks share. */
function noise2(x: number, y: number) {
	const h = (a: number, b: number) => {
		const s = Math.sin(a * 127.1 + b * 269.5) * 43758.5453;
		return s - Math.floor(s);
	};
	const i = Math.floor(x);
	const k = Math.floor(y);
	const f = (x - i) * (x - i) * (3 - 2 * (x - i));
	const g = (y - k) * (y - k) * (3 - 2 * (y - k));
	return mix(mix(h(i, k), h(i + 1, k), f), mix(h(i, k + 1), h(i + 1, k + 1), f), g);
}

function spline(points: Point[], t: number): Point {
	const n = points.length - 1;
	const at = Math.min(n - 1e-6, Math.max(0, t * n));
	const i = Math.floor(at);
	const f = at - i;
	const p = (k: number) => points[Math.min(n, Math.max(0, k))]!;
	const [a, b, c, d] = [p(i - 1), p(i), p(i + 1), p(i + 2)];
	const q = (k: 0 | 1) =>
		0.5 * (2 * b[k] + (c[k] - a[k]) * f + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * f * f + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * f * f * f);
	return [q(0), q(1)];
}
const along = (values: number[], t: number) => spline(values.map((v) => [v, 0] as const), t)[0];

type Centre = { x: Float32Array; y: Float32Array; nx: Float32Array; ny: Float32Array; w: Float32Array };
const STEPS = 220;

function centre(points: Point[], widths: number[], W: number, H: number): Centre {
	const c: Centre = { x: new Float32Array(STEPS + 1), y: new Float32Array(STEPS + 1), nx: new Float32Array(STEPS + 1), ny: new Float32Array(STEPS + 1), w: new Float32Array(STEPS + 1) };
	const unit = Math.min(W, H);
	for (let j = 0; j <= STEPS; j++) {
		const [x, y] = spline(points, j / STEPS);
		c.x[j] = x * W;
		c.y[j] = y * H;
		c.w[j] = along(widths, j / STEPS) * unit;
	}
	for (let j = 0; j <= STEPS; j++) {
		const a = Math.max(0, j - 1);
		const b = Math.min(STEPS, j + 1);
		const dx = c.x[b]! - c.x[a]!;
		const dy = c.y[b]! - c.y[a]!;
		const l = Math.hypot(dx, dy) || 1;
		c.nx[j] = -dy / l;
		c.ny[j] = dx / l;
	}
	return c;
}

type Lane = { x: Float32Array; y: Float32Array; warm: Float32Array; lit: Float32Array; shade: number; width: number; key: number; light: number; speed: number };

/** Every streak's path. Cheap enough to redo when the window changes size. */
export function lanes(scene: Scene, W: number, H: number, count: number, seed = 7): Lane[] {
	const rnd = random(seed);
	const main = centre(scene.main, scene.mainWidth, W, H);
	const chan = centre(scene.channel, scene.channelWidth, W, H);
	const unit = Math.min(W, H);
	const edge = 1 - 2 * scene.led; // lanes past this offset are led off
	const out: Lane[] = [];
	for (let i = 0; i < count; i++) {
		// Most streaks fill the river evenly; a few stray past its banks and are dimmer.
		const stray = rnd() < 0.2;
		const u = (rnd() * 2 - 1) * (stray ? 1.16 : 0.94);
		const led = u > edge;
		const inner = led ? ((u - edge) / (1 - edge)) * 2 - 1 : 0; // -1 is the side next to the river
		const back = led && inner < -1 + 2 * scene.back && rnd() < 0.86;
		const key = rnd() * 1000;
		const wander = (0.002 + rnd() ** 2 * 0.016) * unit;
		const spillAt = scene.spill + (rnd() - 0.5) * 0.055;
		const rejoin = edge + (rnd() - 0.35) * (1 - edge) * 1.1;
		const lane: Lane = {
			x: new Float32Array(STEPS + 1),
			y: new Float32Array(STEPS + 1),
			warm: new Float32Array(STEPS + 1),
			lit: new Float32Array(STEPS + 1),
			shade: Math.min(4, Math.floor(rnd() ** 2.4 * 5)),
			width: 0.5 + rnd() ** 4 * 2.6,
			key,
			light: (0.25 + rnd() * 0.75) * (stray ? 0.45 : 1) * (1 - Math.min(1, Math.abs(u)) ** 4 * 0.55),
			speed: 0.6 + rnd() * 0.9,
		};
		for (let j = 0; j <= STEPS; j++) {
			const s = j / STEPS;
			const swirl = (noise2(s * 9 + 3, u * 2.2 + 7) - 0.5) * 0.05 + (noise2(s * 26, u * 5) - 0.5) * 0.014;
			const n = (noise1(s * 7, key) - 0.5) * 2 * wander + swirl * unit;
			// Light lies on the water in patches, so the streaks have shape together.
			const patch = noise2(s * 6 + u * 1.9 + 20, u * 1.5 - s * 4) * 0.62 + noise2(s * 17 - u * 2.6, u * 3.1 + s * 6 + 40) * 0.42 + noise1(s * 13, key + 20) * 0.16;
			lane.lit[j] = 0.16 + patch ** 3.4 * 2;
			const mainAt = (o: number) => ((o * main.w[j]!) / 2 + n) * scene.side;
			let x = main.x[j]! + main.nx[j]! * mainAt(u);
			let y = main.y[j]! + main.ny[j]! * mainAt(u);
			let warm = 0;
			if (led) {
				const off = ((inner * chan.w[j]!) / 2 + n) * scene.side;
				const cx = chan.x[j]! + chan.nx[j]! * off;
				const cy = chan.y[j]! + chan.ny[j]! * off;
				const go = smooth(scene.split - 0.05, scene.split + 0.17, s);
				x = mix(x, cx, go);
				y = mix(y, cy, go);
				warm = smooth(scene.split + 0.03, scene.split + 0.15, s);
				if (back) {
					const ret = smooth(spillAt, spillAt + 0.18, s);
					const rough = (noise1(s * 46, key + 9) - 0.5) * 0.03 * unit * ret * (1 - ret) * 4;
					x = mix(x, main.x[j]! + main.nx[j]! * mainAt(rejoin), ret) + rough;
					y = mix(y, main.y[j]! + main.ny[j]! * mainAt(rejoin), ret) + rough;
					warm *= 1 - smooth(spillAt + 0.03, spillAt + 0.15, s);
				}
			}
			lane.x[j] = x;
			lane.y[j] = y;
			lane.warm[j] = warm;
		}
		out.push(lane);
	}
	return out;
}

function colour(l: Lane, j: number, alpha: number) {
	const b = BLUES[l.shade]!;
	const a = AMBERS[l.shade]!;
	const t = l.warm[j]!;
	return `rgba(${mix(b[0], a[0], t) | 0},${mix(b[1], a[1], t) | 0},${mix(b[2], a[2], t) | 0},${alpha.toFixed(3)})`;
}

/** The whole exposure at once, for a still picture. */
export function still(ctx: CanvasRenderingContext2D, ls: Lane[], opts: { light?: number; scale?: number } = {}) {
	const { light = 1, scale = 1 } = opts;
	ctx.save();
	ctx.globalCompositeOperation = 'lighter';
	ctx.lineCap = 'butt';
	for (const l of ls) {
		ctx.lineWidth = l.width * scale;
		for (let j = Math.floor(l.key) % 2; j < STEPS; j += 2) {
			const e = Math.min(STEPS, j + 2);
			const n = noise1((j / STEPS) * 9, l.key + 3) * (0.35 + 0.65 * noise1((j / STEPS) * 31, l.key + 5));
			// Blue stays the mood; the amber channel is the brightest thing in the picture.
			const alpha = l.light * light * l.lit[j]! * (0.06 + n * n * 1.9) * mix(0.62, 1.75, l.warm[j]!);
			if (alpha < 0.012) continue;
			ctx.strokeStyle = colour(l, j, Math.min(0.9, alpha));
			ctx.beginPath();
			ctx.moveTo(l.x[j]!, l.y[j]!);
			for (let k = j + 1; k <= e; k++) ctx.lineTo(l.x[k]!, l.y[k]!);
			ctx.stroke();
		}
	}
	ctx.restore();
}

/** One moment of the moving river: a short streak on every lane, `time` in seconds. */
export function moment(ctx: CanvasRenderingContext2D, ls: Lane[], time: number, opts: { light?: number; scale?: number } = {}) {
	const { light = 1, scale = 1 } = opts;
	ctx.save();
	ctx.globalCompositeOperation = 'lighter';
	for (const l of ls) {
		const at = (((time * 0.05 * l.speed + l.key) % 1) + 1) % 1;
		const j = Math.floor(at * STEPS);
		const e = Math.min(STEPS, j + 5);
		if (e <= j) continue;
		ctx.lineWidth = Math.min(1.4, l.width) * scale;
		ctx.strokeStyle = colour(l, j, Math.min(0.85, l.light * light * (0.3 + l.lit[j]!) * mix(0.62, 1.5, l.warm[j]!)));
		ctx.beginPath();
		ctx.moveTo(l.x[j]!, l.y[j]!);
		for (let k = j + 1; k <= e; k++) ctx.lineTo(l.x[k]!, l.y[k]!);
		ctx.stroke();
	}
	ctx.restore();
}

/** Light bleeding out of the bright parts, as on film. Call before the grain. */
export function bloom(ctx: CanvasRenderingContext2D, px: number, amount: number) {
	const { canvas } = ctx;
	const copy = document.createElement('canvas');
	copy.width = canvas.width;
	copy.height = canvas.height;
	copy.getContext('2d')!.drawImage(canvas, 0, 0);
	ctx.save();
	ctx.globalCompositeOperation = 'lighter';
	ctx.globalAlpha = amount;
	ctx.filter = `blur(${px}px) saturate(1.15)`;
	ctx.drawImage(copy, 0, 0);
	ctx.restore();
}

/** Colour film grain, stronger in the dark parts and nearly gone in bright light. */
export function grain(ctx: CanvasRenderingContext2D, seed = 3, amount = 1) {
	const { width, height } = ctx.canvas;
	const img = ctx.getImageData(0, 0, width, height);
	const rnd = random(seed);
	const d = img.data;
	for (let i = 0; i < d.length; i += 4) {
		const lum = (d[i]! * 0.3 + d[i + 1]! * 0.59 + d[i + 2]! * 0.11) / 255;
		const k = (1 - lum) ** 1.3 * 46 * amount;
		const v = (rnd() - 0.42) * k;
		d[i] = d[i]! + v + (rnd() - 0.5) * k * 0.9;
		d[i + 1] = d[i + 1]! + v + (rnd() - 0.5) * k * 0.7;
		d[i + 2] = d[i + 2]! + v + (rnd() - 0.5) * k * 1.1;
	}
	ctx.putImageData(img, 0, 0);
}
