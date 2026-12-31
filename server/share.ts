/**
 * One answer for everyone who asks at about the same moment. For reads that are the same for every
 * chat (the contract's settings, a price, a quote): in a rush, 200 people cost one read, not 200.
 * Failures are never kept, so the next person asks again.
 */
export function shared<A extends unknown[], T>(read: (...args: A) => Promise<T>, keepMs: number, key: (...args: A) => string = () => '', now: () => number = Date.now) {
	const kept = new Map<string, { at: number; answer: Promise<T> }>();
	return (...args: A): Promise<T> => {
		const t = now();
		for (const [k, v] of kept) if (t - v.at >= keepMs) kept.delete(k);
		const k = key(...args);
		const hit = kept.get(k);
		if (hit) return hit.answer;
		// Timed from when it was asked, so nobody gets an answer asked for longer ago than keepMs.
		const entry = { at: t, answer: read(...args) };
		kept.set(k, entry);
		entry.answer.catch(() => kept.get(k) === entry && kept.delete(k));
		return entry.answer;
	};
}

type Answer = { status: number; headers: { get(name: string): string | null }; body?: { cancel(): Promise<void> } | null };

/**
 * Asks again when the server says "too many requests" (HTTP 429), which means it did nothing with
 * the call. Waits as long as it asks, or a little longer each time, with some chance in it so that
 * everyone doesn't come back together. Any other answer or failure is returned as it is.
 */
export function patient<I extends unknown[], R extends Answer>(ask: (...input: I) => Promise<R>, tries = 6, wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))) {
	return async (...input: I): Promise<R> => {
		for (let n = 1; ; n++) {
			const r = await ask(...input);
			if (r.status !== 429 || n >= tries) return r;
			await r.body?.cancel().catch(() => {});
			const asked = Number(r.headers.get('retry-after')) * 1000;
			const base = asked > 0 ? Math.min(asked, 5_000) : 250 * 2 ** (n - 1);
			await wait(base * (1 + Math.random() / 2));
		}
	};
}
