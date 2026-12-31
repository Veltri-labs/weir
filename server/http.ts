import { timingSafeEqual } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';

export class HttpError extends Error {
	constructor(public status: number, message: string) {
		super(message);
	}
}

export const fail = (status: number, message: string): never => {
	throw new HttpError(status, message);
};

type Handler = (req: VercelRequest, res: VercelResponse) => Promise<unknown>;

// Known errors keep their status and message; anything else is a 500 with a generic message
// and the detail in the function log.
export function route(handlers: Partial<Record<'GET' | 'POST', Handler>>) {
	return async (req: VercelRequest, res: VercelResponse) => {
		res.setHeader('Cache-Control', 'no-store');
		const h = handlers[req.method as 'GET' | 'POST'];
		if (!h) return res.status(405).json({ error: 'Method not allowed' });
		try {
			const out = await h(req, res);
			if (!res.headersSent) res.status(200).json(out ?? { ok: true });
		} catch (e) {
			if (e instanceof HttpError) return res.status(e.status).json({ error: e.message });
			console.error(e);
			return res.status(500).json({ error: 'Server error. Try again.' });
		}
	};
}

export function body(req: VercelRequest): Record<string, unknown> {
	const b = req.body;
	if (b && typeof b === 'object') return b as Record<string, unknown>;
	if (typeof b === 'string' && b) {
		try {
			return JSON.parse(b);
		} catch {
			fail(400, 'Body must be JSON');
		}
	}
	return {};
}

export function sameSecret(a: unknown, b: string | undefined): boolean {
	if (typeof a !== 'string' || !b) return false;
	const x = Buffer.from(a);
	const y = Buffer.from(b);
	return x.length === y.length && timingSafeEqual(x, y);
}

// The site's own https origin. Fail closed: link buttons must never point somewhere else.
export function publicUrl(): string {
	const u = process.env.PUBLIC_URL?.trim().replace(/\/+$/, '');
	if (!u || !/^https:\/\/[a-z0-9.-]+$/i.test(u)) throw new Error('PUBLIC_URL must be an https origin');
	return u;
}
