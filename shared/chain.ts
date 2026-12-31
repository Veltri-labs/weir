import { Transaction } from '@mysten/sui/transactions';
import { normalizeStructTag, normalizeSuiAddress } from '@mysten/sui/utils';
import { DEEP_UNIT, SUI_UNIT, type Unit } from './amounts.js';
import { CONFIG_ID, EXPLORER, PKG, TRADE_PKG } from './deployment.js';
import type { KeyKind } from './keys.js';

// Chain constants and the transactions a user signs in their own wallet. Shared by the pages
// (which build and sign) and the server (which checks what was signed). Every address here is
// written down with how it was verified in move/suitg/README.md.

export const NETWORK = 'testnet' as const;
export const WALLET_CHAIN = 'sui:testnet' as const;
export const GRPC_URL = 'https://fullnode.testnet.sui.io:443';
export const GRAPHQL_URL = 'https://graphql.testnet.sui.io/graphql';
export { CONFIG_ID, EXPLORER, PKG, TRADE_PKG };
export const BOT_ADDRESS = '0x687860b8e287b6ddb175a9ebbd557c48ad2a3a7fee028f31f05c570f2e663049';
/** Keys made for the bot, by their own address. Which of them can sign for BOT_ADDRESS is on the chain. */
export const BOT_KEYS: Record<string, KeyKind> = {
	[BOT_ADDRESS]: 'classical',
	'0xd3868a811d37b61a714464234e3ecbb51e0a72272769cedc0ad8ba8d9f648ad0': 'mldsa65',
};
export const DEEPBOOK_PKG = '0x4b1c2a827983d8fa73f6dc366cfab23636ae52e81e499d8724b71408fe6a00a4';
export const APP_TYPE = normalizeStructTag(`${PKG}::trade::App`);

export type Token = Unit & { type: string };
export const SUI: Token = { ...SUI_UNIT, type: normalizeStructTag('0x2::sui::SUI') };
export const DEEP: Token = {
	...DEEP_UNIT,
	type: normalizeStructTag('0x36dbef866a1d62bf7328989a10fb2f07d769f4ee587c0de4a0a256e57e0a58a8::deep::DEEP'),
};
// DeepBook DEEP/SUI: base DEEP, quote SUI. The only market the contract lists.
export const DEEP_SUI_POOL = '0x48c95963e9eac37a316b7ae04a0deb761bcdcc2b67912374d6036e7f0e9bae9f';

// Pyth prices every trade is checked against on chain (Pyth Core Compatible, which replaced
// Pyth's original Sui contract on 2026-08-26). Feed IDs are the same on every chain; each price
// object is the one Pyth's state keeps for that feed on testnet.
export const PYTH_STATE_ID = '0x3c48fe392912de6c18087a2b3f5fdbfbfdb4598e180947feff1f12f8e9ea073e';
export const SUI_USD_FEED = '0x23d7315113f5b1d3ba7a83604c44b94d79f4fd69af77f804fc7f920a6dc65744';
export const DEEP_USD_FEED = '0x29bdd5248234e33bd93d3b81100b5fa32eaa5997843847e2c2cb16d7c6d9f7ff';
export const PRICE_OBJECTS: Record<string, string> = {
	[SUI_USD_FEED]: '0x867877562b5d8ac262d93b02062e04b428a2f9bfbb2f05b8af52e04cd98bd241',
	[DEEP_USD_FEED]: '0x27882b43c2cc62bbd8fb5f4ebc20be004b14454b2c98755033f5446d35474339',
};

export const DAY_MS = 86_400_000;
export const MAX_DAYS = 90;
// The sell side of a limit: how much DEEP the bot may sell back to SUI for you. Selling only
// ever pays SUI to your own address, so this is set high rather than asked for.
export const DEEP_SELL_CAP = 1_000_000_000n * 10n ** BigInt(DEEP.decimals);

export const txUrl = (digest: string) => `${EXPLORER}/tx/${digest}`;
export const sameAddress = (a: string, b: string) => normalizeSuiAddress(a) === normalizeSuiAddress(b);
export const sameType = (a: string, b: string) => normalizeStructTag(a) === normalizeStructTag(b);

// === Amounts: integer base units end to end, formatted only for display ===

export { fmt, formatUnits, toUnits } from './amounts.js';

/** Same rounding as the contract's trade::fee_for. */
export const feeFor = (amount: bigint, feeBps: bigint) => (amount * feeBps) / 10_000n;

// === Transactions the user signs ===

export type ExistingLimit = { allowanceId: string; capId: string; coinType: string };

function proposeAndAccept(tx: Transaction, coinType: string, cap: bigint, expiresAtMs: number) {
	const balanceType = `0x2::balance::Balance<${coinType}>`;
	const noRateLimit = tx.moveCall({ target: '0x1::option::none', typeArguments: ['0x2::allowance::RateLimit'] });
	const proposal = tx.moveCall({
		target: '0x2::allowance::propose_for_app',
		typeArguments: [balanceType, APP_TYPE],
		arguments: [
			tx.pure.string('Weir'),
			tx.pure.address(BOT_ADDRESS),
			tx.pure.option('u256', cap),
			tx.pure.option('u64', null),
			tx.pure.option('u64', BigInt(expiresAtMs)),
			noRateLimit,
		],
	});
	tx.moveCall({
		target: `${PKG}::trade::accept`,
		typeArguments: [coinType],
		arguments: [tx.object(CONFIG_ID), proposal, tx.object.clock()],
	});
}

function revoke(tx: Transaction, limit: ExistingLimit) {
	tx.moveCall({
		target: '0x2::allowance::revoke',
		typeArguments: [`0x2::balance::Balance<${limit.coinType}>`],
		arguments: [tx.object(limit.capId), tx.object(limit.allowanceId)],
	});
}

/** One coin made of all of these. */
function merged(tx: Transaction, ids: string[]) {
	const [first, ...rest] = ids.map((id) => tx.object(id));
	if (!first) throw new Error('No coins to use');
	if (rest.length) tx.mergeCoins(first, rest);
	return first;
}

export type LimitPlan = {
	sender: string;
	/** SUI moved from the wallet's coins into its trading (address) balance. 0 for none. */
	depositMist: bigint;
	/** Coins to move it from when someone else pays the gas. Left out, it comes from the gas coin. */
	depositCoins?: string[];
	/** Total SUI the bot may spend on buys. */
	capMist: bigint;
	expiresAtMs: number;
	/** Limits to revoke first, so the new one replaces them. */
	replace: ExistingLimit[];
};

/**
 * One signature: optionally move SUI into the trading balance, replace any old limits, then set
 * a SUI buy limit and a DEEP sell limit, both bound to the app and ending on the same day.
 */
export function limitTransaction(plan: LimitPlan): Transaction {
	if (plan.capMist <= 0n) throw new Error('The limit must be more than 0');
	if (plan.depositMist < 0n) throw new Error('Bad deposit');
	const tx = new Transaction();
	tx.setSender(plan.sender);
	plan.replace.forEach((l) => revoke(tx, l));
	if (plan.depositMist > 0n) {
		const [coin] = tx.splitCoins(plan.depositCoins ? merged(tx, plan.depositCoins) : tx.gas, [plan.depositMist]);
		tx.moveCall({ target: '0x2::coin::send_funds', typeArguments: [SUI.type], arguments: [coin, tx.pure.address(plan.sender)] });
	}
	proposeAndAccept(tx, SUI.type, plan.capMist, plan.expiresAtMs);
	proposeAndAccept(tx, DEEP.type, DEEP_SELL_CAP, plan.expiresAtMs);
	return tx;
}

export type CancelPlan = {
	sender: string;
	limits: ExistingLimit[];
	/** Trading-balance amounts to move back into ordinary coins in the wallet. */
	withdraw: { coinType: string; amount: bigint }[];
};

/** SUI kept in the trading balance when moving it back, so the cancel itself can pay gas. */
export const GAS_RESERVE_MIST = 10_000_000n;

/** Nothing to trade with, and no gas to sign a limit. */
export const needsSui = (sui: { trading: bigint; coins: bigint }) => sui.trading === 0n && sui.coins <= GAS_RESERVE_MIST;
/** Sui's own faucet, with the address filled in (it reads both from the link, checked 2026-12-29). */
export const faucetUrl = (address: string) => `https://faucet.sui.io/?network=testnet&address=${address}`;

/** What to move back to coins on cancel: all DEEP, and SUI less a little for gas if needed. */
export function withdrawAll(sui: { trading: bigint; coins: bigint }, deep: { trading: bigint }): CancelPlan['withdraw'] {
	const suiBack = sui.coins >= GAS_RESERVE_MIST ? sui.trading : sui.trading > GAS_RESERVE_MIST ? sui.trading - GAS_RESERVE_MIST : 0n;
	return [
		{ coinType: SUI.type, amount: suiBack },
		{ coinType: DEEP.type, amount: deep.trading },
	];
}

/** One signature: end every limit and, if asked, move the trading balance back to coins. */
export function cancelTransaction(plan: CancelPlan): Transaction {
	const tx = new Transaction();
	tx.setSender(plan.sender);
	plan.limits.forEach((l) => revoke(tx, l));
	const coins = plan.withdraw
		.filter((w) => w.amount > 0n)
		.map((w) =>
			tx.moveCall({
				target: '0x2::coin::redeem_funds',
				typeArguments: [w.coinType],
				arguments: [tx.withdrawal({ amount: w.amount, type: w.coinType })],
			}),
		);
	if (coins.length) tx.transferObjects(coins, plan.sender);
	return tx;
}

export type SendPlan = {
	sender: string;
	to: string;
	coinType: string;
	/** Taken from ordinary coins, and from the trading balance. Together, what is sent. */
	fromCoins: bigint;
	fromTrading: bigint;
	/** The coins to use. Null takes SUI from the gas coin, when the sender pays the gas. */
	coinIds: string[] | null;
};

/** One signature: send SUI or DEEP to someone. Only the person's own wallet can do this, never the bot. */
export function sendTransaction(plan: SendPlan): Transaction {
	if (plan.fromCoins < 0n || plan.fromTrading < 0n || plan.fromCoins + plan.fromTrading <= 0n) throw new Error('Bad amount');
	const tx = new Transaction();
	tx.setSender(plan.sender);
	const parts = [];
	if (plan.fromCoins > 0n) parts.push(tx.splitCoins(plan.coinIds ? merged(tx, plan.coinIds) : tx.gas, [plan.fromCoins])[0]!);
	if (plan.fromTrading > 0n) {
		parts.push(tx.moveCall({ target: '0x2::coin::redeem_funds', typeArguments: [plan.coinType], arguments: [tx.withdrawal({ amount: plan.fromTrading, type: plan.coinType })] }));
	}
	const [coin, other] = parts;
	if (other) tx.mergeCoins(coin!, [other]);
	tx.transferObjects([coin!], plan.to);
	return tx;
}
