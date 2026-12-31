// Where the live contract is. Kept apart from chain.ts so the home page can link to it without
// loading the Sui SDK.

export const EXPLORER = 'https://suiscan.xyz/testnet';

// Tests point at the stand-in contract (docs/ENCLAVE.md). The pages have no process.env, and the
// enclave image is built with these two fixed as undefined, so neither can be pointed elsewhere.
const test = typeof process === 'undefined' ? undefined : { pkg: process.env.WEIR_TEST_PKG, config: process.env.WEIR_TEST_CONFIG };

// move/weir, published 2026-12-30 in 3R1kdAcfGWx4rkJvciYR32LJCV1ZyvXtsVbwc95cxrha (ids read from that transaction).
export const PKG = test?.pkg ?? '0x28c7544474db165d6774c8d767b767eee1e3008b19cb5450598b2191a6cae2db';
export const CONFIG_ID = test?.config ?? '0xfee19f084e718aecebbfdc52216f84769976cdebcebc464a39b87f6d37f705f5';
