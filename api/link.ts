import { SuiGraphQLClient } from '@mysten/sui/graphql';
import type { VercelRequest } from '@vercel/node';
import { codeProblem, msLeft, readCode } from '../server/code.js';
import { liveStore } from '../server/deps.js';
import { signerFor } from '../server/keys.js';
import { body, fail, route } from '../server/http.js';
import { BOT_NAME, isAddress, linkMessage } from '../shared/link.js';

// The link page posts the wallet's signature over linkMessage(code). A valid signature proves
// the person holds a key that wallet allows now (see server/keys.ts); the code says which Telegram chat asked. Each code links once.

// zkLogin signatures (Slush with Google) are checked against the network the wallet was on.
const networks = [
	new SuiGraphQLClient({ url: 'https://graphql.testnet.sui.io/graphql', network: 'testnet' }),
	new SuiGraphQLClient({ url: 'https://graphql.mainnet.sui.io/graphql', network: 'mainnet' }),
];

const USED = 'This link was already used. Each one links a wallet once.';

export default route({
	// Asked as the page opens, so nobody connects and signs with a link that can't work.
	GET: async (req: VercelRequest) => {
		const check = readCode(req.query.code);
		if (!check.ok) return fail(410, codeProblem(check.why));
		if (await liveStore().codeUsed(String(req.query.code))) return fail(410, USED);
		return { msLeft: msLeft(check.issuedAt) };
	},
	POST: async (req: VercelRequest) => {
		const b = body(req);
		const check = readCode(b.code);
		if (!check.ok) return fail(410, codeProblem(check.why));
		const address = String(b.address ?? '').toLowerCase();
		if (!isAddress(address)) return fail(400, 'Connect a wallet first');
		const message = new TextEncoder().encode(linkMessage(String(b.code)));
		const signer = await signerFor(address, message, String(b.signature ?? ''), networks).catch((e) => {
			console.error(e);
			return fail(503, 'Could not check which keys this wallet allows. Nothing was linked. Try again in a moment.');
		});
		if (!signer) return fail(401, 'That signature is not from a key this wallet allows');
		const store = liveStore();
		if (!(await store.useCode(String(b.code)))) return fail(410, USED);
		await store.linkChat(check.chatId, address);
		// The bot sees the new link and writes to the chat itself; this only helps it name the key.
		await store.rememberKeys({ [signer.key]: signer.kind }).catch(() => {});
		return { ok: true, bot: BOT_NAME };
	},
});
