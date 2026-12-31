import type { VercelRequest } from '@vercel/node';
import { isActive, limitEvents, limitsOf, readSignedTx } from '../server/chain.js';
import { codeProblem, readCodeAfterSigning } from '../server/code.js';
import { showPanel } from '../server/bot.js';
import { liveDeps, liveStore } from '../server/deps.js';
import { body, fail, route } from '../server/http.js';
import { botUsername } from '../server/tg.js';
import { DEEP, SUI, fmt, sameAddress, sameType, txUrl } from '../shared/chain.js';

// The limit, cancel and send pages post the digest of the transaction the wallet just signed. The
// chat is only told what the chain shows: the transaction succeeded, was signed by the linked
// wallet, and set (or ended) the limit. The answer is a fresh panel, so the next step is a tap.

const when = (ms: number) => `${new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC`;

export default route({
	POST: async (req: VercelRequest) => {
		const b = body(req);
		const check = readCodeAfterSigning(b.code);
		if (!check.ok) return fail(410, codeProblem(check.why));
		const digest = String(b.digest ?? '');
		if (!/^[1-9A-HJ-NP-Za-km-z]{43,44}$/.test(digest)) return fail(400, 'Bad transaction id');
		const action = b.action === 'end' ? 'end' : b.action === 'set' ? 'set' : b.action === 'send' ? 'send' : fail(400, 'Unknown action');
		const address = await liveStore().addressOf(check.chatId);
		if (!address) return fail(404, 'Link your wallet first');

		const tx = await readSignedTx(digest).catch(() => fail(404, 'Could not find that transaction yet. Try again in a moment.'));
		if (!tx.ok) return fail(400, 'That transaction failed on chain');
		if (!sameAddress(tx.sender, address)) return fail(403, 'That transaction was signed by a different wallet than the one linked');

		const proof = `Signed in your wallet: ${txUrl(digest)}`;
		if (action === 'set') {
			const set = limitEvents(tx).find((e) => sameType(e.coinType, SUI.type) && sameAddress(e.funder, address));
			if (!set) return fail(400, 'That transaction did not set a limit');
			await liveStore().reached(check.chatId, 'limit');
			await showPanel(check.chatId, liveDeps(), `Limit set: Weir may spend up to ${fmt(set.cap, SUI)} on DEEP until ${when(set.expiresAtMs)}.\n${proof}`);
		} else if (action === 'send') {
			const gone = tx.sent.map((s) => ({ ...s, token: [SUI, DEEP].find((t) => sameType(t.type, s.coinType)) })).find((s) => s.token);
			if (!gone) return fail(400, 'That transaction did not send anything');
			await showPanel(check.chatId, liveDeps(), `Sent ${fmt(gone.amount, gone.token!)} to ${gone.to}\n${proof}`);
		} else {
			const left = (await limitsOf(address)).filter((l) => isActive(l));
			if (left.length) return fail(409, 'A limit is still active');
			await showPanel(check.chatId, liveDeps(), `Your limit has ended. Weir cannot spend anything now.\n${proof}`);
		}
		await liveStore().useCode(String(b.code));
		return { ok: true, bot: await botUsername().catch(() => null) };
	},
});
