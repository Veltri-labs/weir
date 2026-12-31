import * as chainCalls from './chain.js';
import { allowedKeys, seenOnChain } from './keys.js';
import type { Deps } from './bot.js';
import { makeCode, makeViewCode } from './code.js';
import { publicUrl } from './http.js';
import { shared } from './share.js';
import { postgresStore, type Store } from './store.js';
import { telegram } from './tg.js';

// The same for every chat, so a rush shares them. Nobody is less safe for it: the contract checks its
// own settings, the price's age and the least the user gets again, in the trade itself.
export const liveChain = {
	...chainCalls,
	allowedKeys,
	seenOnChain,
	readConfig: shared(chainCalls.readConfig, 2_000),
	tradePrices: shared(chainCalls.tradePrices, 2_000),
	quoteBuy: shared(chainCalls.quoteBuy, 1_000, (spend, fee) => `${spend}:${fee}`),
	quoteSell: shared(chainCalls.quoteSell, 1_000, (spend, fee) => `${spend}:${fee}`),
};

// The real Telegram, Neon and testnet, as one set of dependencies for the API routes.
let store: Store | null = null;
export const liveStore = () => (store ??= postgresStore());
export const liveDeps = (): Deps => ({ store: liveStore(), tg: telegram, chain: liveChain, site: publicUrl(), code: makeCode, viewCode: makeViewCode });
