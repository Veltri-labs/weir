import { SuiGraphQLClient } from '@mysten/sui/graphql';
import type { VercelRequest } from '@vercel/node';
import { codeProblem, makeCode, msLeft, readCode } from '../server/code.js';
import { liveDeps, liveStore } from '../server/deps.js';
import { keyReport, signerFor } from '../server/keys.js';
import { body, fail, publicUrl, route } from '../server/http.js';
import { faucetUrl, fmt, needsSui, SUI } from '../shared/chain.js';
import { holding } from '../server/chain.js';
import { GIFT_MIST } from '../server/gift.js';
import { botUsername, sendMessage } from '../server/tg.js';
import { STATUS_LABEL } from '../shared/keys.js';
import { isAddress, limitPath, linkMessage, slushBrowseUrl } from '../shared/link.js';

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
		await liveStore().reached(check.chatId, 'page');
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
		await store.reached(check.chatId, 'linked');
		// Only for the status line, so a problem here never stops the link.
		const keys = await store.rememberKeys({ [signer.key]: signer.kind }).then(() => keyReport(address, liveDeps(), true)).catch(() => null);
		const next = `${publicUrl()}${limitPath(makeCode(check.chatId))}`;
		// Most new people arrive with nothing to trade. If the chain can't be read, the limit page says it.
		const empty = await holding(address, SUI.type).then(needsSui, () => false);
		// The first people get theirs from Weir's pool, in one tap.
		const gift = await store.giftOpen(check.chatId, address).catch(() => false);
		await sendMessage(
			check.chatId,
			['Linked. Tap your address to copy it:', address, '', 'Next, set a spending limit: how much SUI Weir may use, and until when. Nothing moves until you sign it.', ...(keys ? ['', `Wallet key: ${STATUS_LABEL[keys.status]}.${keys.status === 'upgrade' ? ' It is optional: /secure tells you more.' : ''}`] : []), ...(gift ? ['', `You are one of the first people here, so ${fmt(GIFT_MIST, SUI)} of test SUI is yours. Claim it first.`] : empty ? ['', 'Your wallet has no test SUI yet, so get some first. It is free.'] : [])].join('\n'),
			[...(gift ? [[{ text: `Claim ${fmt(GIFT_MIST, SUI)} (test)`, callback_data: 'm:claim', style: 'success' as const }]] : empty ? [[{ text: 'Get free test SUI', url: faucetUrl(address), style: 'primary' as const }]] : []), [{ text: 'Set my limit in Slush', url: slushBrowseUrl(next) }], [{ text: 'Open in my browser instead', url: next }]],
		);
		return { ok: true, bot: await botUsername().catch(() => null) };
	},
});
