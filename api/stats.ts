import type { VercelRequest } from '@vercel/node';
import { fail, route, sameSecret } from '../server/http.js';
import { readStats } from '../server/stats.js';

// The team's numbers. With no password set, nobody gets in.

export default route({
	GET: async (req: VercelRequest) => {
		if (!sameSecret(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1], process.env.STATS_PASSWORD?.trim())) {
			// Slows down guessing.
			await new Promise((r) => setTimeout(r, 500));
			return fail(401, 'That is not the password.');
		}
		return readStats();
	},
});
