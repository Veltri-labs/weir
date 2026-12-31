import type { VercelRequest } from '@vercel/node';
import { holding, limitsOf, readConfig } from '../server/chain.js';
import { chatTag } from '../server/chat.js';
import { codeProblem, msLeft, readCode } from '../server/code.js';
import { liveStore } from '../server/deps.js';
import { fail, route } from '../server/http.js';
import { DEEP, SUI } from '../shared/chain.js';

// What the limit and cancel pages need: the wallet this chat linked, its limits and balances.
// Amounts are strings of integer base units.

export default route({
	GET: async (req: VercelRequest) => {
		const check = readCode(req.query.code);
		if (!check.ok) return fail(410, codeProblem(check.why));
		const address = await liveStore().addressOf(check.chatId);
		if (!address) return fail(404, 'Link your wallet first: send /link to the bot.');
		const [config, limits, sui, deep, salt] = await Promise.all([readConfig(), limitsOf(address), holding(address, SUI.type), holding(address, DEEP.type), liveStore().saltOf(check.chatId)]);
		const s = (h: typeof sui) => ({ total: String(h.total), trading: String(h.trading), coins: String(h.coins) });
		return {
			address,
			msLeft: msLeft(check.issuedAt),
			live: config.live,
			bot: config.bot,
			chatTag: chatTag(check.chatId, salt),
			feeBps: String(config.feeBps),
			limits: limits.map((l) => ({ ...l, cap: String(l.cap), spent: String(l.spent) })),
			sui: s(sui),
			deep: s(deep),
		};
	},
});
