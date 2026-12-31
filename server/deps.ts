import * as chainCalls from './chain.js';
import { allowedKeys, seenOnChain } from './keys.js';
import type { Deps } from './bot.js';
import { makeCode, makeViewCode } from './code.js';
import { publicUrl } from './http.js';
import { sendGift, signGift } from './gift.js';
import { lofiOf } from './lofi.js';
import { postgresStore, type Store } from './store.js';
import { telegram } from './tg.js';

const chain = { ...chainCalls, allowedKeys, seenOnChain, lofiOf, signGift, sendGift };

// The real Telegram, Neon and testnet, as one set of dependencies for the API routes.
let store: Store | null = null;
export const liveStore = () => (store ??= postgresStore());
export const liveDeps = (): Deps => ({ store: liveStore(), tg: telegram, chain, site: publicUrl(), code: makeCode, viewCode: makeViewCode });
