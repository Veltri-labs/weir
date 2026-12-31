import type { VercelRequest } from '@vercel/node';
import { holding, limitsOf, readConfig } from '../server/chain.js';
import { codeProblem, msLeft, readCode } from '../server/code.js';
import { liveStore } from '../server/deps.js';
import { lofiOf } from '../server/lofi.js';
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
		const [lofi, config, limits, sui, deep] = await Promise.all([lofiOf(address).catch(() => null), readConfig(), limitsOf(address), holding(address, SUI.type), holding(address, DEEP.type)]);
		const s = (h: typeof sui) => ({ total: String(h.total), trading: String(h.trading), coins: String(h.coins) });
		return {
			address,
			msLeft: msLeft(check.issuedAt),
			live: config.live,
			feeBps: String(config.feeBps),
			/** Weir pays the gas. Also false when mainnet could not be read. */
			freeGas: lofi !== null,
			limits: limits.map((l) => ({ ...l, cap: String(l.cap), spent: String(l.spent) })),
			sui: s(sui),
			deep: s(deep),
		};
	},
});
