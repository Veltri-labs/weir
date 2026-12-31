import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { Keypair } from '@mysten/sui/cryptography';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { Transaction } from '@mysten/sui/transactions';
import { fromKeychain } from './keychain.js';
import { listen, readBody } from './local-api.js';

// What the end-to-end tests use in place of the two things that can't be real on this machine:
//
// - The hardware proof. The stand-in contract on testnet is move/weir with one change:
//   `register_for_testing` is callable, so an address can become the bot without a Nitro proof.
//   Everything else, and every check, is the same code.
// - Telegram: a local server that hands out updates (getUpdates) and records what the bot sends.

export const STANDIN = {
	pkg: '0x3f4c555b4c6d755cf4cbd02828209678c0ad2a383c19040e2966ee4923f05d40',
	config: '0x0bd2176ac1f6e86235e44e81c87f92d896bc8263366c47d987d55c2e6815be7a',
	admin: '0x36d5421960712f0c2b489bad43db2c0aefba44afb8688944e5ae76005598f8f2',
};
Object.assign(process.env, { WEIR_TEST_PKG: STANDIN.pkg, WEIR_TEST_CONFIG: STANDIN.config });
fromKeychain('TEST_USER_KEY', 'sui-tg-bot-testuser-testnet');

/** Test keys made from the test wallet's key and a label, so what they hold can always be brought back. */
export const seedFor = (label: string) => createHmac('sha256', process.env.TEST_USER_KEY!).update(label).digest();
export const testUser = Ed25519Keypair.fromSecretKey(process.env.TEST_USER_KEY!);
/** Pays the bot's network fees in tests. */
export const gasKey = Ed25519Keypair.fromSecretKey(seedFor('gas account'));

const { client } = await import('../server/chain.js');

export async function send(tx: Transaction, signer: Keypair, sender = signer.toSuiAddress()) {
	tx.setSender(sender);
	const r = await client().core.signAndExecuteTransaction({ transaction: tx, signer });
	const t = r.Transaction ?? r.FailedTransaction!;
	if (!t.status.success) throw new Error(`transaction failed: ${t.status.error?.message}`);
	await client().core.waitForTransaction({ digest: t.digest, timeout: 20_000 });
	return t.digest;
}

const MEASURED = ['a1', 'a2', 'a3'].map((b) => [...Buffer.from(b.repeat(48), 'hex')]);

/** Stands in for the Nitro proof (enclave/register.ts). */
export async function registerUnproven(bot: string, gas: Keypair, measured = MEASURED) {
	const tx = new Transaction();
	tx.moveCall({
		target: `${STANDIN.pkg}::trade::register_for_testing`,
		arguments: [
			tx.object(STANDIN.config),
			tx.makeMoveVec({ type: 'vector<u8>', elements: measured.map((m) => tx.pure.vector('u8', m)) }),
			tx.pure.vector('u8', [...Buffer.from(bot.slice(2), 'hex')]),
			tx.pure.u64(Date.now()),
			tx.object.clock(),
		],
	});
	return send(tx, gas);
}

/** Tops the gas account's address balance up from the test wallet. */
export async function fundGas(mist = 150_000_000n) {
	const { balance } = await client().core.getBalance({ owner: gasKey.toSuiAddress() });
	if (BigInt(balance.addressBalance) >= mist / 2n) return;
	const tx = new Transaction();
	tx.moveCall({ target: '0x2::coin::send_funds', typeArguments: ['0x2::sui::SUI'], arguments: [tx.splitCoins(tx.gas, [mist]), tx.pure.address(gasKey.toSuiAddress())] });
	await send(tx, testUser);
}

/** The owner's side, signed by the Sui CLI's own key. */
export const owner = (fn: string, ...args: string[]) => execFileSync('sui', ['client', 'ptb', '--move-call', `${STANDIN.pkg}::trade::${fn}`, `@${STANDIN.config}`, `@${STANDIN.admin}`, ...args], { encoding: 'utf8' });

export type Button = { text: string; url?: string; callback_data?: string; style?: string; copy_text?: { text: string } };
export type Sent = { method: string; chat_id?: number; message_id?: number; text?: string; caption?: string; buttons: Button[]; at: number };

export const FAKE_BOT_ID = 1;

export async function fakeTelegram() {
	const sent: Sent[] = [];
	const shown = new Map<number, Button[]>();
	const updates: { update_id: number }[] = [];
	let nextUpdate = 1;
	let nextMessage = 100;
	const server = createServer(async (req, res) => {
		const method = req.url!.split('/').pop()!;
		const raw = await readBody(req);
		const answer = (result: unknown) => void res.setHeader('content-type', 'application/json').end(JSON.stringify({ ok: true, result }));
		let p: Record<string, any> = {};
		if ((req.headers['content-type'] ?? '').includes('json')) p = JSON.parse(raw.toString() || '{}');
		else {
			// multipart (sendPhoto): pull out the text fields
			for (const m of raw.toString('latin1').matchAll(/name="(chat_id|caption|reply_markup)"\r\n\r\n([\s\S]*?)\r\n--/g)) p[m[1]!] = m[2];
			if (p.reply_markup) p.reply_markup = JSON.parse(Buffer.from(p.reply_markup, 'latin1').toString('utf8'));
			if (p.caption) p.caption = Buffer.from(p.caption, 'latin1').toString('utf8');
		}
		if (method === 'getMe') return answer({ id: FAKE_BOT_ID, is_bot: true });
		if (method === 'deleteWebhook') return answer(true);
		if (method === 'getUpdates') {
			// As Telegram does it: asking with an offset confirms, and forgets, everything before it.
			while (updates[0] && updates[0].update_id < p.offset) updates.shift();
			for (let i = 0; p.timeout && !updates.length && i < 20; i++) await new Promise((r) => setTimeout(r, 25));
			return answer(updates.slice(0, p.limit));
		}
		const message_id = method.startsWith('edit') ? p.message_id : nextMessage++;
		const buttons: Button[] = (p.reply_markup?.inline_keyboard ?? []).flat();
		sent.push({ method, chat_id: Number(p.chat_id), message_id, text: p.text, caption: p.caption, buttons, at: Date.now() });
		if (/^(send|edit)/.test(method)) shown.set(message_id, buttons);
		answer(method === 'answerCallbackQuery' ? true : { message_id });
	});
	const port = await listen(server);
	Object.assign(process.env, { TELEGRAM_API_BASE: `http://127.0.0.1:${port}`, TELEGRAM_BOT_TOKEN: `${FAKE_BOT_ID}:test` });
	return {
		sent,
		shown,
		/** What a person types or taps. Returns its update id. */
		push(u: object) {
			const update_id = nextUpdate++;
			updates.push({ update_id, ...u });
			return update_id;
		},
		newMessageId: () => nextMessage++,
		close: () => server.close(),
	};
}
export type FakeTelegram = Awaited<ReturnType<typeof fakeTelegram>>;
