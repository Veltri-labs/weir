import { Transaction } from '@mysten/sui/transactions';
import type { VercelRequest } from '@vercel/node';
import { errorText } from '../server/chain.js';
import { codeProblem, readCode, readCodeAfterSigning } from '../server/code.js';
import { liveStore } from '../server/deps.js';
import { CannotBuild, PAID_ALL, PAID_EACH, prepare, readWanted, submit } from '../server/gas.js';
import { body, fail, route } from '../server/http.js';
import { lofiOf } from '../server/lofi.js';
import { sameAddress } from '../shared/chain.js';

// Builds a transaction for the linked wallet to sign, with the gas paid by Weir when the wallet
// holds LOFI or a Yeti, and then sends it. If Weir can't pay, the person pays and is told.

const isBase64 = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && /^[A-Za-z0-9+/]+=*$/.test(v);

export default route({
	POST: async (req: VercelRequest) => {
		const b = body(req);
		if (b.step === 'submit') return send(b);
		const check = readCode(b.code);
		if (!check.ok) return fail(410, codeProblem(check.why));
		const store = liveStore();
		const address = await store.addressOf(check.chatId);
		if (!address) return fail(404, 'Link your wallet first: send /link to the bot.');
		try {
			const wanted = readWanted(b);
			const holder = await lofiOf(address).catch(() => null);
			if (holder) {
				try {
					// Counted after it is built, so a typing mistake costs nobody a free one.
					const p = await prepare(address, wanted, true);
					if (await store.takeFreeGas(address, PAID_EACH, PAID_ALL)) return p;
				} catch (e) {
					if (e instanceof CannotBuild) throw e;
					console.error('Weir could not pay the gas:', e);
				}
			}
			return await prepare(address, wanted, false);
		} catch (e) {
			if (e instanceof CannotBuild) return fail(400, e.message);
			console.error(e);
			return fail(400, errorText(e));
		}
	},
});

async function send(b: Record<string, unknown>) {
	const check = readCodeAfterSigning(b.code);
	if (!check.ok) return fail(410, codeProblem(check.why));
	if (!isBase64(b.bytes, 200_000) || !isBase64(b.signature, 20_000)) return fail(400, 'Bad transaction');
	if (b.gasSignature !== null && !isBase64(b.gasSignature, 20_000)) return fail(400, 'Bad transaction');
	const address = await liveStore().addressOf(check.chatId);
	const { sender } = Transaction.from(b.bytes).getData();
	if (!address || !sender || !sameAddress(sender, address)) return fail(403, 'That transaction is not from the linked wallet');
	const signatures = b.gasSignature === null ? [b.signature] : [b.signature, b.gasSignature];
	const r = await submit(b.bytes, signatures).catch((e) => {
		console.error(e);
		// Turned away at the door, for a signature that doesn't fit or a coin already spent: it never ran.
		if ((e as { code?: string }).code === 'INVALID_ARGUMENT') return fail(400, 'Sui did not accept that signature. Nothing was sent. Try again.');
		// It may have reached the chain before the answer was lost, so give the page something to look up.
		return null;
	});
	if (!r) return { digest: await Transaction.from(b.bytes as string).getDigest(), sent: 'unknown' };
	if (!r.ok) return fail(400, errorText(r.error ?? 'The chain refused it'));
	return { digest: r.digest, sent: 'yes' };
}
