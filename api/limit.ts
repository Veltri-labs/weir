import type { VercelRequest } from '@vercel/node';
import { isActive, limitEvents, limitsOf, readSignedTx } from '../server/chain.js';
import { codeProblem, readCodeAfterSigning } from '../server/code.js';
import { liveStore } from '../server/deps.js';
import { body, fail, route } from '../server/http.js';
import { SUI, sameAddress, sameType } from '../shared/chain.js';
import { BOT_NAME } from '../shared/link.js';

// The limit and cancel pages post the digest of the transaction the wallet just signed, to learn
// whether it did what they said: it succeeded, was signed by the linked wallet, and set (or ended)
// the limit. The bot is not told from here. It reads the chain itself and writes to the chat.

export default route({
	POST: async (req: VercelRequest) => {
		const b = body(req);
		const check = readCodeAfterSigning(b.code);
		if (!check.ok) return fail(410, codeProblem(check.why));
		const digest = String(b.digest ?? '');
		if (!/^[1-9A-HJ-NP-Za-km-z]{43,44}$/.test(digest)) return fail(400, 'Bad transaction id');
		const action = b.action === 'end' ? 'end' : b.action === 'set' ? 'set' : fail(400, 'Unknown action');
		const address = await liveStore().addressOf(check.chatId);
		if (!address) return fail(404, 'Link your wallet first');

		const tx = await readSignedTx(digest).catch(() => fail(404, 'Could not find that transaction yet. Try again in a moment.'));
		if (!tx.ok) return fail(400, 'That transaction failed on chain');
		if (!sameAddress(tx.sender, address)) return fail(403, 'That transaction was signed by a different wallet than the one linked');

		if (action === 'set') {
			const set = limitEvents(tx).find((e) => sameType(e.coinType, SUI.type) && sameAddress(e.funder, address));
			if (!set) return fail(400, 'That transaction did not set a limit');
		} else {
			const left = (await limitsOf(address)).filter((l) => isActive(l));
			if (left.length) return fail(409, 'A limit is still active');
		}
		await liveStore().useCode(String(b.code));
		return { ok: true, bot: BOT_NAME };
	},
});
