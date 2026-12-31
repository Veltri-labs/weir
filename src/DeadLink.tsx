import { useEffect } from 'react';
import { Btn } from './Btn';
import { BOT_URL } from './content';

// A wallet page opened from a link that has ended. Trying again can't help, so the way on is a
// new link from the bot.

export type Ask = 'link' | 'limit' | 'cancel' | 'send';

/** The server says the link is over (status 410), or that a wallet must be linked first. */
export class DeadLinkError extends Error {
	constructor(message: string, public ask?: Ask) {
		super(message);
	}
}

export async function answer<T>(r: Response): Promise<T> {
	const j = (await r.json().catch(() => ({}))) as T & { error?: string };
	if (r.status === 410) throw new DeadLinkError(j.error ?? 'This link has ended.');
	if (!r.ok) throw new Error(j.error ?? `Request failed (${r.status})`);
	return j;
}

export const EXPIRED = 'This link has expired. Links last 15 minutes.';

/** Calls `end` when the link runs out while the page sits open. */
export function useRunsOut(msLeft: number | null, end: () => void) {
	useEffect(() => {
		if (msLeft === null) return;
		const t = setTimeout(end, msLeft);
		return () => clearTimeout(t);
	}, [msLeft]);
}

export const DeadLink = ({ message, ask }: { message: string; ask: Ask }) => (
	<div role="alert">
		<p className="err">{message}</p>
		<p className="muted">No money has moved. Tap below, then Start, and the bot sends you a new one.</p>
		<Btn href={`${BOT_URL}?start=${ask}`} label="Get a new link" />
	</div>
);
