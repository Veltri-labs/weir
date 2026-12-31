import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { Transaction } from '@mysten/sui/transactions';
import { chromium, type Page } from 'playwright-core';
import { NEW_BOT_KEY, fromKeychain } from './keychain.js';
import { apiServer, listen, loadRoutes, readBody } from './local-api.js';

// The wallet pages the way a person uses them: link, set a limit, end it. The built site in a real
// Chrome, the real API routes, the dev database and Sui testnet. The wallet is a stand-in for Slush.
//   pnpm build && pnpm e2e:pages          SHOTS=<folder> keeps pictures
// Needs 0.3 test SUI in the test wallet; what is left comes back at the end.

fromKeychain('BOT_SECRET_KEY', NEW_BOT_KEY);
fromKeychain('TEST_USER_KEY', 'sui-tg-bot-testuser-testnet');
fromKeychain('DATABASE_URL', 'sui-tg-bot-database-url-dev');
Object.assign(process.env, { TELEGRAM_BOT_TOKEN: '1:test', TG_WEBHOOK_SECRET: 'x'.repeat(32), LINK_SECRET: randomBytes(32).toString('hex'), PUBLIC_URL: 'https://bot.example' });

const said: string[] = [];
const telegram = createServer(async (req, res) => {
	const raw = (await readBody(req)).toString();
	if (raw.startsWith('{')) said.push(String(JSON.parse(raw).text ?? ''));
	res.setHeader('content-type', 'application/json').end(JSON.stringify({ ok: true, result: req.url!.endsWith('getMe') ? { username: 'test_bot' } : { message_id: said.length + 1 } }));
});
process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${await listen(telegram)}`;
const site = apiServer(await loadRoutes(['link', 'me', 'limit']), resolve('dist'));
const SITE = `http://127.0.0.1:${await listen(site)}`;

const { client, holding, limitsOf } = await import('../server/chain.js');
const { makeCode } = await import('../server/code.js');
const { SUI, DEEP, cancelTransaction, withdrawAll } = await import('../shared/chain.js');

const run = randomBytes(3).toString('hex');
const bank = Ed25519Keypair.fromSecretKey(process.env.TEST_USER_KEY!);
const old = Ed25519Keypair.fromSecretKey(createHmac('sha256', process.env.TEST_USER_KEY!).update(`e2e-pages:${run}`).digest());
const me = old.toSuiAddress();
const chat = 920_000_000 + Math.floor(Math.random() * 1_000_000);
let passed = 0;
const ok = (cond: unknown, what: string) => {
	if (!cond) throw new Error(`FAILED: ${what}\nlast message: ${said.at(-1)}`);
	console.log(`  ✓ ${what}`);
	passed++;
};
async function send(tx: Transaction, sender: string, signer: Ed25519Keypair) {
	tx.setSender(sender);
	const r = await client().core.signAndExecuteTransaction({ transaction: tx, signer });
	const t = r.Transaction ?? r.FailedTransaction!;
	if (!t.status.success) throw new Error(t.status.error?.message);
	await client().core.waitForTransaction({ digest: t.digest, timeout: 20_000 });
}
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const shot = async (p: Page, name: string) => void (shots && (await p.waitForTimeout(900), await p.screenshot({ path: `${shots}/${name}.png`, fullPage: true })));

console.log(`run ${run}, wallet ${me}`);
{
	const tx = new Transaction();
	tx.transferObjects([tx.splitCoins(tx.gas, [300_000_000n])[0]!], me);
	await send(tx, bank.toSuiAddress(), bank);
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
let signatures = 0;
let refuse = false;
async function person(width = 1280) {
	const ctx = await browser.newContext({ viewport: { width, height: 900 } });
	const page = await ctx.newPage();
	page.on('pageerror', (e) => console.log('  [page]', e.message));
	await page.exposeFunction('walletSigns', async (kind: 'message' | 'tx', data: string) => {
		if (refuse) throw new Error('User rejected the request');
		signatures++;
		if (kind === 'message') return (await old.signPersonalMessage(Uint8Array.from(Buffer.from(data, 'base64')))).signature;
		const tx = Transaction.from(data);
		tx.setSender(me);
		const r = await client().core.signAndExecuteTransaction({ transaction: tx, signer: old });
		return (r.Transaction ?? r.FailedTransaction!).digest;
	});
	// tsx names functions with a helper the page does not have.
	await page.addInitScript({ content: 'globalThis.__name = (f) => f' });
	await page.addInitScript(
		({ address, key }) => {
			const account = { address, publicKey: Uint8Array.from(key), chains: ['sui:testnet'], features: ['sui:signPersonalMessage', 'sui:signAndExecuteTransaction', 'sui:signTransaction'] };
			const w = window as any;
			const other = { ...account, address: `0x${'98'.repeat(32)}` };
			// Like Slush: a site it knows gets the account used last, without a question.
			const given = () => [w.usedLast ? other : account];
			const wallet = {
				version: '1.0.0', name: 'Old Wallet', icon: 'data:image/svg+xml;base64,PHN2Zy8+', chains: ['sui:testnet'], accounts: [],
				features: {
					'standard:connect': { version: '1.0.0', connect: async () => ({ accounts: given() }) },
					'standard:disconnect': { version: '1.0.0', disconnect: async () => void (w.usedLast = false) },
					'standard:events': { version: '1.0.0', on: () => () => {} },
					'sui:signPersonalMessage': { version: '1.1.0', signPersonalMessage: async ({ message }: any) => ({ bytes: '', signature: await w.walletSigns('message', btoa(String.fromCharCode(...message))) }) },
					'sui:signTransaction': { version: '2.0.0', signTransaction: async () => { throw new Error('not used'); } },
					'sui:signAndExecuteTransaction': { version: '2.0.0', signAndExecuteTransaction: async ({ transaction }: any) => ({ digest: await w.walletSigns('tx', await transaction.toJSON()) }) },
				},
			};
			const give = ({ register }: any) => register(wallet);
			window.addEventListener('wallet-standard:app-ready', (e: any) => give(e.detail));
			window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: give }));
		},
		{ address: me, key: [...old.getPublicKey().toRawBytes()] },
	);
	return page;
}
const tap = (p: Page, name: string | RegExp) => p.getByRole('button', { name }).click({ timeout: 12_000 });
const sees = (p: Page, text: string | RegExp, timeout = 30_000) => p.getByText(text).first().waitFor({ timeout });

let failed: unknown;
try {
	const p = await person();
	await p.goto(`${SITE}/link/${makeCode(chat)}`);
	await tap(p, /Connect Old Wallet/);
	await tap(p, /Sign to link/);
	await sees(p, /^Linked 0x/);
	ok(true, 'the old wallet links');

	await p.goto(`${SITE}/limit/${makeCode(chat)}`);
	await p.getByLabel('Other amount in SUI').fill('0.1');
	await p.evaluate(() => void ((window as any).usedLast = true));
	await tap(p, /Connect Old Wallet/);
	await sees(p, `${me.slice(0, 6)}…${me.slice(-4)}`);
	ok(!(await p.evaluate(() => (window as any).usedLast)), 'a wallet that hands over another account is asked again');
	refuse = true;
	await tap(p, /Sign the limit/);
	await sees(p, /Nothing was signed/);
	refuse = false;
	ok(!(await limitsOf(me)).length, 'saying no in the wallet sets nothing');
	await tap(p, /Try again/);
	await tap(p, /Connect Old Wallet/);
	await tap(p, /Sign the limit/);
	await sees(p, 'Limit set');
	ok(said.some((s) => /^Limit set: Weir may spend up to 0\.1 SUI/.test(s)), 'a limit is set and the chat is told');
	await shot(p, 'limit');

	await p.goto(`${SITE}/limit/${makeCode(chat)}`);
	await sees(p, /Current limit: 0\.1 SUI left/);
	await shot(p, 'adjust');
	await p.getByLabel('Other amount in SUI').fill('0.05');
	await tap(p, /Connect Old Wallet/);
	await tap(p, /Sign the new limit/);
	await sees(p, 'Limit changed');
	ok((await limitsOf(me)).filter((l) => l.cap === 50_000_000n).length === 1 && (await limitsOf(me)).length === 2, 'adjusting replaces the old limit');
	await p.goto(`${SITE}/limit/${makeCode(chat)}`);
	await p.getByRole('link', { name: 'Cancel it instead' }).click();
	await sees(p, /2 limits to end/);
	ok(true, 'the limit page leads to the cancel page');

	await p.goto(`${SITE}/cancel/${makeCode(chat)}`);
	await tap(p, /Connect Old Wallet/);
	await tap(p, /End my limit/);
	await sees(p, 'Limit ended');
	ok(said.some((s) => /^Your limit has ended/.test(s)) && !(await limitsOf(me)).length, 'the limit ends and the chat is told');
	await shot(p, 'cancel');
	const gone = await p.request.get(`${SITE}/api/me?code=${makeCode(chat)}`).then((r) => r.json());
	ok(gone.limits.length === 0, 'the pages show no limit any more');
	ok(signatures === 4, 'the wallet signed four times: link, limit, adjust, cancel');
} catch (e) {
	failed = e;
	if (shots) for (const [i, c] of browser.contexts().entries()) await c.pages()[0]?.screenshot({ path: `${shots}/failed-${i}.png`, fullPage: true }).catch(() => {});
} finally {
	// Everything left goes back to the test wallet.
	const key = old;
	const [limits, sui, deep] = await Promise.all([limitsOf(me), holding(me, SUI.type), holding(me, DEEP.type)]);
	if (limits.length || sui.trading > 20_000_000n) await send(cancelTransaction({ sender: me, limits, withdraw: withdrawAll(sui, deep) }), me, key);
	const tx = new Transaction();
	tx.transferObjects([tx.gas], bank.toSuiAddress());
	if ((await holding(me, SUI.type)).coins > 5_000_000n) await send(tx, me, key);
	await browser.close();
	telegram.close();
	site.close();
}
if (failed) console.log(failed);
console.log(failed ? `\nFAILED after ${passed} checks` : `\nAll ${passed} checks passed.`);
process.exit(failed ? 1 : 0);
