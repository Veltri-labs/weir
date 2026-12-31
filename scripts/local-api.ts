import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';

// Serves the api/ routes the way Vercel calls them (req.body, req.query, res.status().json()),
// and optionally the built site, so tests and local previews run the real handlers.

type Handler = (req: any, res: any) => Promise<unknown>;

export async function loadRoutes(names: string[]): Promise<Record<string, Handler>> {
	const routes: Record<string, Handler> = {};
	for (const name of names) routes[name] = (await import(`../api/${name}.ts`)).default;
	return routes;
}

export async function readBody(req: IncomingMessage): Promise<Buffer> {
	const chunks: Buffer[] = [];
	for await (const c of req) chunks.push(c as Buffer);
	return Buffer.concat(chunks);
}

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' };

export function apiServer(routes: Record<string, Handler>, site?: string): Server {
	return createServer(async (req: IncomingMessage, res: ServerResponse) => {
		const u = new URL(req.url!, 'http://x');
		if (u.pathname.startsWith('/api/')) {
			const handler = routes[u.pathname.slice(5)];
			if (!handler) return void res.writeHead(404).end();
			const raw = (await readBody(req)).toString();
			const vreq = Object.assign(req, { body: raw ? JSON.parse(raw) : undefined, query: Object.fromEntries(u.searchParams) });
			const vres = Object.assign(res, {
				status(code: number) {
					res.statusCode = code;
					return vres;
				},
				json(obj: unknown) {
					res.setHeader('content-type', 'application/json');
					res.end(JSON.stringify(obj));
					return vres;
				},
			});
			return void (await handler(vreq, vres));
		}
		if (!site) return void res.writeHead(404).end();
		if (u.pathname === '/dashboard' || u.pathname === '/stats') return void res.setHeader('content-type', 'text/html').end(await readFile(join(site, `${u.pathname.slice(1)}.html`)));
		// Single-page app: unknown paths get index.html, like the Vercel rewrite.
		const file = normalize(join(site, u.pathname)).startsWith(site) ? join(site, u.pathname) : join(site, 'index.html');
		const body = await readFile(extname(file) ? file : join(site, 'index.html')).catch(() => readFile(join(site, 'index.html')));
		res.setHeader('content-type', TYPES[extname(file)] ?? 'text/html');
		res.end(body);
	});
}

export const listen = (s: Server, port = 0) => new Promise<number>((r) => s.listen(port, '127.0.0.1', () => r((s.address() as AddressInfo).port)));
