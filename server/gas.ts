import type { SuiClientTypes } from '@mysten/sui/client';
import { Transaction } from '@mysten/sui/transactions';
import { fromBase64, toBase64 } from '@mysten/sui/utils';
import { botKey, client, holding, limitsOf } from './chain.js';
import { BOT_ADDRESS, DAY_MS, DEEP, GAS_RESERVE_MIST, MAX_DAYS, SUI, cancelTransaction, fmt, limitTransaction, sameAddress, sendTransaction, withdrawAll } from '../shared/chain.js';
import { isAddress } from '../shared/link.js';

// Transactions a person signs in their own wallet while Weir pays the gas. Weir's signature is only
// ever put on a transaction built here from a few checked values, never on bytes a page sent: the
// paying key is the bot's, and what it signs must not be up to anyone else.

export type Wanted =
	| { action: 'set'; capMist: bigint; days: number }
	| { action: 'end'; takeBack: boolean }
	| { action: 'send'; coinType: string; amount: bigint; to: string };

/** Something the person can fix. Shown as it is. */
export class CannotBuild extends Error {}

/** A limit costs about 0.016 SUI. Anything near this is not one of ours. */
const MAX_GAS_MIST = 50_000_000n;
/** Times Weir pays for one wallet, and for everyone, in 24 hours. */
export const PAID_EACH = 20;
export const PAID_ALL = 500;

const units = (v: unknown): bigint | null => (typeof v === 'string' && /^\d{1,19}$/.test(v) && BigInt(v) > 0n ? BigInt(v) : null);

export function readWanted(b: Record<string, unknown>): Wanted {
	if (b.action === 'set') {
		const capMist = units(b.capMist);
		const days = Number(b.days);
		if (!capMist) throw new CannotBuild('Enter an amount of SUI, like 5.');
		if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) throw new CannotBuild(`A limit lasts 1 to ${MAX_DAYS} days.`);
		return { action: 'set', capMist, days };
	}
	if (b.action === 'end') return { action: 'end', takeBack: b.takeBack === true };
	if (b.action === 'send') {
		const amount = units(b.amount);
		const coin = [SUI, DEEP].find((t) => t.symbol === b.coin);
		const to = String(b.to ?? '').trim().toLowerCase();
		if (!coin) throw new CannotBuild('Choose SUI or DEEP.');
		if (!amount) throw new CannotBuild('Enter an amount to send.');
		if (!isAddress(to) || /^0x0+$/.test(to)) throw new CannotBuild('That is not a full Sui address. It starts with 0x and has 64 characters after it.');
		return { action: 'send', coinType: coin.type, amount, to };
	}
	throw new CannotBuild('Unknown action');
}

/** Coins worth at least `need`, biggest first so the fewest are touched. */
async function coinsFor(owner: string, coinType: string, need: bigint): Promise<string[]> {
	if (need <= 0n) return [];
	const all: SuiClientTypes.Coin[] = [];
	let cursor: string | null = null;
	for (let i = 0; i < 5; i++) {
		const page: SuiClientTypes.ListCoinsResponse = await client().core.listCoins({ owner, coinType, cursor, limit: 100 });
		all.push(...page.objects);
		if (!page.hasNextPage) break;
		cursor = page.cursor;
	}
	all.sort((a, b) => (BigInt(b.balance) > BigInt(a.balance) ? 1 : -1));
	const ids: string[] = [];
	let sum = 0n;
	for (const c of all) {
		if (sum >= need) break;
		ids.push(c.objectId);
		sum += BigInt(c.balance);
	}
	if (sum < need || ids.length > 200) throw new CannotBuild('Your coins are split into too many small pieces for this amount. Try a smaller one.');
	return ids;
}

async function plan(address: string, w: Wanted, paid: boolean): Promise<Transaction> {
	const reserve = paid ? 0n : GAS_RESERVE_MIST;
	const spare = (coins: bigint) => (coins > reserve ? coins - reserve : 0n);
	if (w.action === 'send') {
		if (sameAddress(w.to, address)) throw new CannotBuild('That is your own address.');
		const token = w.coinType === SUI.type ? SUI : DEEP;
		const h = await holding(address, w.coinType);
		const coins = token === SUI ? spare(h.coins) : h.coins;
		// Ordinary coins go first, so sending leaves the trading balance alone when it can.
		const fromCoins = w.amount < coins ? w.amount : coins;
		const fromTrading = w.amount - fromCoins;
		if (fromTrading > h.trading) throw new CannotBuild(`You can send up to ${fmt(coins + h.trading, token)}.`);
		const useGasCoin = !paid && token === SUI;
		return sendTransaction({ sender: address, to: w.to, coinType: w.coinType, fromCoins, fromTrading, coinIds: useGasCoin ? null : await coinsFor(address, w.coinType, fromCoins) });
	}
	const [limits, sui, deep] = await Promise.all([limitsOf(address), holding(address, SUI.type), holding(address, DEEP.type)]);
	if (w.action === 'end') {
		if (!limits.length && !w.takeBack) throw new CannotBuild('You have no limit right now.');
		return cancelTransaction({ sender: address, limits, withdraw: w.takeBack ? (paid ? [{ coinType: SUI.type, amount: sui.trading }, { coinType: DEEP.type, amount: deep.trading }] : withdrawAll(sui, deep)) : [] });
	}
	// The same sum the page shows: move in what the limit needs beyond the trading balance.
	const want = w.capMist > sui.trading ? w.capMist - sui.trading : 0n;
	const depositMist = want < spare(sui.coins) ? want : spare(sui.coins);
	return limitTransaction({
		sender: address,
		depositMist,
		depositCoins: paid ? await coinsFor(address, SUI.type, depositMist) : undefined,
		capMist: w.capMist,
		// The chain's clock can be a little behind this one, and 90 days is the contract's most.
		expiresAtMs: Date.now() + w.days * DAY_MS - (w.days === MAX_DAYS ? 10 * 60_000 : 0),
		replace: limits,
	});
}

export type Prepared = { bytes: string; paidBy: 'weir' | 'you'; gasSignature: string | null };

/** Builds what was asked for. Building runs it against the chain first, so Weir never pays for one that would fail. */
export async function prepare(address: string, w: Wanted, paid: boolean): Promise<Prepared> {
	const tx = await plan(address, w, paid);
	if (!paid) return { bytes: toBase64(await tx.build({ client: client() })), paidBy: 'you', gasSignature: null };
	tx.setGasOwner(BOT_ADDRESS);
	// From the bot's address balance: a coin could be in only one transaction at a time.
	tx.setGasPayment([]);
	const bytes = await tx.build({ client: client() });
	const budget = BigInt(tx.getData().gasData.budget ?? Transaction.from(bytes).getData().gasData.budget ?? 0);
	if (budget <= 0n || budget > MAX_GAS_MIST) throw new Error(`Gas of ${budget} is outside what Weir pays`);
	const { signature } = await botKey().signTransaction(bytes);
	return { bytes: toBase64(bytes), paidBy: 'weir', gasSignature: signature };
}

/** Sends what the wallet signed. The chain checks both signatures. */
export async function submit(bytes: string, signatures: string[]): Promise<{ digest: string; ok: boolean; error: string | null }> {
	const r = await client().core.executeTransaction({ transaction: fromBase64(bytes), signatures });
	const t = (r.Transaction ?? r.FailedTransaction)!;
	return { digest: t.digest, ok: r.$kind === 'Transaction' && t.status.success, error: t.status.error?.message ?? null };
}
