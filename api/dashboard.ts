import type { VercelRequest } from '@vercel/node';
import { readViewCode } from '../server/code.js';
import { dashboardOf } from '../server/dashboard.js';
import { liveDeps } from '../server/deps.js';
import { fail, route } from '../server/http.js';

// The dashboard's numbers, for the chat named in a view code the bot handed out. The answer
// never carries a link or limit code, so a leaked dashboard link can look and nothing more.

export default route({
	GET: async (req: VercelRequest) => {
		const check = readViewCode(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]);
		if (!check.ok) return fail(401, check.why === 'expired' ? 'Dashboard links work for 24 hours, and this one has ended.' : 'This link is not valid.');
		return dashboardOf(check.chatId, liveDeps());
	},
});
