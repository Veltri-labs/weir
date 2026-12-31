// Tells the server what the wallet just signed, so the bot can say it in the chat.

/** Not found yet, not visible yet, or a server problem. The rest are clear answers. */
const worthAskingAgain = (status: number) => status === 404 || status === 409 || status >= 500;

/**
 * Asks a few times: Sui's servers can be some seconds behind each other. Reporting again is safe,
 * because it only ever says what the chain shows. Returns the bot's name.
 */
export async function report(code: string, digest: string, action: 'set' | 'end' | 'send', wait = (ms: number) => new Promise<unknown>((r) => setTimeout(r, ms))): Promise<string | null> {
	for (let i = 0; ; i++) {
		// keepalive: the report still arrives when someone goes back to Telegram right after signing.
		const r = await fetch('/api/limit', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, digest, action }) }).catch(() => null);
		const j = r ? ((await r.json().catch(() => ({}))) as { bot?: string; error?: string }) : { error: 'No answer from Weir. Check your connection.' };
		if (r?.ok) return j.bot ?? null;
		if (i >= 4 || (r && !worthAskingAgain(r.status))) throw new Error(j.error ?? `Request failed (${r?.status})`);
		await wait(2000);
	}
}
