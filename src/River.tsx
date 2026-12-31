import { useEffect, useRef } from 'react';
import { lanes, moment, still, type Scene } from './brand/river';
import { reducedMotion } from './motion';

// The river behind the first screen. It appears the way a long exposure does, a few hundred
// streaks at a time, then keeps flowing. It stops while it is off screen or the tab is hidden,
// and with reduced motion it is one still picture.

const WIDE: Scene = {
	main: [[0.42, -0.12], [0.54, 0.08], [0.74, 0.24], [0.93, 0.44], [0.98, 0.74], [1.02, 1.14]],
	channel: [[0.42, -0.12], [0.54, 0.08], [0.68, 0.26], [0.68, 0.54], [0.57, 0.8], [0.44, 1.12]],
	mainWidth: [0.36, 0.36, 0.32, 0.28, 0.28, 0.3],
	channelWidth: [0.36, 0.36, 0.24, 0.24, 0.22, 0.26],
	split: 0.28,
	spill: 0.56,
	side: 1,
	led: 0.36,
	back: 0.4,
};
// On a phone the words come first, so the river keeps to the right edge until the demo below.
const TALL: Scene = {
	main: [[0.8, -0.1], [0.98, 0.1], [1.06, 0.3], [0.94, 0.5], [0.96, 0.76], [1.08, 1.1]],
	channel: [[0.8, -0.1], [0.98, 0.1], [1.04, 0.32], [0.66, 0.6], [0.4, 0.82], [0.1, 1.1]],
	mainWidth: [0.5, 0.5, 0.46, 0.4, 0.4, 0.44],
	channelWidth: [0.5, 0.5, 0.3, 0.3, 0.28, 0.32],
	split: 0.36,
	spill: 0.64,
	side: 1,
	led: 0.4,
	back: 0.36,
};

const EXPOSURE_FRAMES = 36;
const FPS = 30;

export function River({ calm = false }: { calm?: boolean }) {
	const ref = useRef<HTMLCanvasElement>(null);

	useEffect(() => {
		const canvas = ref.current;
		const ctx = canvas?.getContext('2d');
		if (!canvas || !ctx) return;
		const quiet = reducedMotion();
		let raf = 0;
		let visible = true;
		let restart = 0;

		const run = () => {
			cancelAnimationFrame(raf);
			const box = canvas.getBoundingClientRect();
			if (!box.width || !box.height) return;
			// Soft light needs no retina pixels; this keeps phones cool.
			const dpr = Math.min(1.5, window.devicePixelRatio || 1);
			const w = (canvas.width = Math.round(box.width * dpr));
			const h = (canvas.height = Math.round(box.height * dpr));
			const phone = box.width < 760;
			const scale = Math.max(0.8, (Math.min(w, h) / 900) * 1.1);
			const all = lanes(phone ? TALL : WIDE, w, h, phone ? 1300 : 2400, 11);
			const light = (phone ? 0.62 : 0.74) * (calm ? 0.6 : 1);

			const plate = document.createElement('canvas');
			plate.width = w;
			plate.height = h;
			const p = plate.getContext('2d')!;
			// Black, because the page adds this light to its own night colour.
			p.fillStyle = '#000';
			p.fillRect(0, 0, w, h);
			// Glow: the plate shrunk and stretched back is a cheap blur that every browser has.
			const glow = document.createElement('canvas');
			glow.width = Math.max(8, Math.round(w / 28));
			glow.height = Math.max(8, Math.round(h / 28));
			const g = glow.getContext('2d')!;

			const paint = () => {
				g.drawImage(plate, 0, 0, glow.width, glow.height);
				ctx.globalCompositeOperation = 'source-over';
				ctx.drawImage(plate, 0, 0);
				ctx.globalCompositeOperation = 'lighter';
				ctx.globalAlpha = 0.5;
				ctx.imageSmoothingQuality = 'high';
				ctx.drawImage(glow, 0, 0, w, h);
				ctx.globalAlpha = 1;
				ctx.globalCompositeOperation = 'source-over';
			};

			if (quiet) {
				still(p, all, { light, scale });
				paint();
				return;
			}

			let frame = 0;
			let last = 0;
			const per = Math.ceil(all.length / EXPOSURE_FRAMES);
			const flowing = all.filter((_, i) => i % 5 === 0);
			const base = document.createElement('canvas');
			base.width = w;
			base.height = h;
			const tick = (now: number) => {
				raf = requestAnimationFrame(tick);
				if (!visible || document.hidden || now - last < 1000 / FPS) return;
				last = now;
				if (frame < EXPOSURE_FRAMES) {
					still(p, all.slice(frame * per, (frame + 1) * per), { light, scale });
					paint();
					frame++;
					if (frame === EXPOSURE_FRAMES) base.getContext('2d')!.drawImage(canvas, 0, 0);
					return;
				}
				ctx.drawImage(base, 0, 0);
				moment(ctx, flowing, now / 1000, { light: calm ? 0.7 : 1, scale: scale * 1.2 });
			};
			raf = requestAnimationFrame(tick);
		};

		const io = new IntersectionObserver(([e]) => (visible = !!e?.isIntersecting));
		io.observe(canvas);
		let width = 0;
		const ro = new ResizeObserver(() => {
			// Phones change the height as their address bar hides; only a new width redraws.
			if (canvas.clientWidth === width) return;
			width = canvas.clientWidth;
			clearTimeout(restart);
			restart = window.setTimeout(run, 120);
		});
		ro.observe(canvas);
		return () => {
			cancelAnimationFrame(raf);
			clearTimeout(restart);
			io.disconnect();
			ro.disconnect();
		};
	}, [calm]);

	return <canvas ref={ref} className={`river ${calm ? 'river-calm' : ''}`} aria-hidden="true" />;
}
