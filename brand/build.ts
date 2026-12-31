import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { createServer } from 'vite';
import { ICONS, iconPaths, type IconName } from '../src/brand/icons';
import { colours, iconSvg, inks, MARK_SECONDS, markSvg, wordSvg } from '../src/brand/mark';
import { linkCard } from '../server/card';
import { book } from './book';

// Makes every brand file from the drawings in src/brand: pnpm brand [name…]
//   brand/out/   files to upload by hand (X, BotFather) and the logo as SVG and PNG
//   public/      what the site serves: favicon, home-screen icon, link preview
//   brand/index.html   the page that shows it all
// Needs Google Chrome and ffmpeg on this machine. Names on the command line redraw only those.

const root = resolve(import.meta.dirname, '..');
const out = join(root, 'brand/out');
const only = process.argv.slice(2);
const want = (name: string) => !only.length || only.some((o) => name.includes(o));

type Shot = { frame: string; w: number; h: number; to: string };
const PICTURES: Shot[] = [
	{ frame: 'avatar', w: 640, h: 640, to: 'brand/out/avatar.png' },
	{ frame: 'telegram-description', w: 640, h: 360, to: 'brand/out/telegram-description.png' },
	{ frame: 'x-header', w: 1500, h: 500, to: 'brand/out/x-header.jpg' },
	{ frame: 'post-1-intro', w: 1600, h: 900, to: 'brand/out/post-1-intro.jpg' },
	{ frame: 'post-2-name', w: 1600, h: 900, to: 'brand/out/post-2-name.png' },
	{ frame: 'post-3-logo', w: 1600, h: 900, to: 'brand/out/post-3-logo.png' },
	{ frame: 'post-4-limit', w: 1600, h: 900, to: 'brand/out/post-4-limit.jpg' },
	{ frame: 'og', w: 1200, h: 630, to: 'public/og.jpg' },
	{ frame: 'og-soon', w: 1200, h: 630, to: 'public/og-soon.jpg' },
];
const FILMS = [
	{ frame: 'avatar-moving', size: 640, seconds: 3.4, to: 'brand/out/avatar-moving.mp4' },
	{ frame: 'logo-moving', size: 1080, seconds: MARK_SECONDS + 0.8, to: 'brand/out/logo-moving.mp4' },
];
const FPS = 30;

for (const dir of ['logo', 'emoji']) mkdirSync(join(out, dir), { recursive: true });
const put = (path: string, text: string) => writeFileSync(join(root, path), `${text}\n`);
put('brand/out/logo/weir-word.svg', wordSvg(inks.onRiver));
put('brand/out/logo/weir-word-black.svg', wordSvg(inks.onEnamel));
put('brand/out/logo/weir-mark.svg', markSvg(inks.onRiver));
put('brand/out/logo/weir-mark-black.svg', markSvg(inks.onEnamel));
put('brand/out/logo/weir-icon.svg', iconSvg(colours.gauge, inks.onGauge));
put('public/favicon.svg', iconSvg(colours.gauge, inks.onGauge, 7));
put('brand/index.html', book());
writeFileSync(join(out, 'link-card-example.png'), await linkCard('https://sui-tg-bot-five.vercel.app/'));

const vite = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1' } });
await vite.listen();
const base = vite.resolvedUrls!.local[0]!;
const browser = await chromium.launch({ channel: 'chrome', headless: true });

const problems: string[] = [];
async function page(b: Browser, w: number, h: number, url?: string) {
	const p = await b.newPage({ viewport: { width: w, height: h } });
	p.on('pageerror', (e) => problems.push(`${url}: ${e.message}`));
	if (url) {
		await p.goto(url);
		await p.waitForSelector('body[data-ready]', { timeout: 45_000 });
	}
	return p;
}

/** A square of SVG as a PNG with a see-through or solid ground. */
async function raster(svg: string, size: number, to: string) {
	const p = await page(browser, size, size);
	await p.setContent(`<style>*{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
	await p.screenshot({ path: join(root, to), omitBackground: true });
	await p.close();
}

async function film(f: (typeof FILMS)[number]) {
	const p = await page(browser, f.size, f.size, `${base}brand/frames.html?f=${f.frame}`);
	const dir = join(tmpdir(), `weir-${f.frame}-${process.pid}`);
	mkdirSync(dir, { recursive: true });
	const frames = Math.round(f.seconds * FPS);
	for (let i = 0; i < frames; i++) {
		await p.evaluate((t) => (window as unknown as { at: (t: number) => void }).at(t), i / FPS);
		await p.screenshot({ path: join(dir, `${String(i).padStart(4, '0')}.png`) });
	}
	await p.close();
	execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(dir, '%04d.png'), '-c:v', 'libx264', '-crf', '16', '-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', join(root, f.to)]);
	rmSync(dir, { recursive: true });
}

try {
	const jobs: Promise<unknown>[] = PICTURES.filter((s) => want(s.frame)).map(async (s) => {
		const p = await page(browser, s.w, s.h, `${base}brand/frames.html?f=${s.frame}`);
		await p.screenshot({ path: join(root, s.to), ...(s.to.endsWith('.jpg') ? { type: 'jpeg' as const, quality: 88 } : {}) });
		await p.close();
	});
	jobs.push(...FILMS.filter((f) => want(f.frame)).map(film));
	if (want('icons')) {
		jobs.push(raster(iconSvg(colours.gauge, inks.onGauge), 180, 'public/apple-touch-icon.png'));
		jobs.push(raster(iconSvg(colours.gauge, inks.onGauge), 1080, 'brand/out/logo/weir-icon.png'));
		jobs.push(raster(markSvg(inks.onRiver), 1000, 'brand/out/logo/weir-mark.png'));
		// Telegram custom emoji: exactly 100 × 100. 70 px of icon keeps every cell a whole 14 px.
		for (const name of Object.keys(ICONS) as IconName[]) {
			const svg = `<svg viewBox="0 0 100 100"><rect width="100" height="100" fill="${colours.river}"/><g transform="translate(15 15) scale(1.4)">${iconPaths(name, colours.enamel, colours.gauge)}</g></svg>`;
			jobs.push(raster(svg, 100, `brand/out/emoji/${name}.png`));
		}
	}
	await Promise.all(jobs);
} finally {
	await browser.close();
	await vite.close();
}
if (problems.length) throw new Error(problems.join('\n'));
console.log('Brand files are in brand/out. Open brand/index.html to see them.');
