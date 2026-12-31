import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { head } from './src/launch';

// Link previews need a full address. Vercel gives the production domain at build time.
const site = `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL ?? 'sui-tg-bot-five.vercel.app'}`;

const fill = (html: string) => Object.entries({ site_url: site, ...head }).reduce((h, [k, v]) => h.replaceAll(`%${k.toUpperCase()}%`, v), html);

export default defineConfig({
	// Two pages: the site, and the dashboard the bot links to (/dashboard).
	build: { rollupOptions: { input: ['index.html', 'dashboard.html'] } },
	plugins: [react(), { name: 'site-url', transformIndexHtml: { order: 'pre', handler: fill } }],
});
