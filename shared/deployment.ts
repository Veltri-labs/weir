// Where the live contract is. Kept apart from chain.ts so the home page can link to it without
// loading the Sui SDK.

export const EXPLORER = 'https://suiscan.xyz/testnet';

// suitg with the Pyth price floor, published 2026-12-22 (tx 3SDPjLz2W54vMJg5zrPKjQcSrNbAR5S4YxbJ84ic3qhY).
// Listed and live in tx FqqZtpDbHUG1KxmgGWqek3BSF1LExkvdWELZDn3KY7Zv. See move/suitg/README.md.
export const PKG = '0x7810451cc48762cfb497b8cbc65f170ff421f4b5c9c0ed5c59dc848c496ddc54';
// Version 2 of the same contract, which trades call: adds buy_with_fee and sell_with_fee (upgrade tx
// BYbneTXusRGKmmpJ2xNs83TTx5krq7684YWfAu6U44iW, 2026-12-31). Types and events keep PKG, where they were first published.
export const TRADE_PKG = '0xd753a8f5f04aab35e3eda45c8342c0995dea71abfe6e75e426d4419302dd5be9';
export const CONFIG_ID = '0x4e565ffa8e4c020f12cbe14bb60ad1acda16af6378613cdab1afe7cda480e451';

/** The giveaway pool: test SUI for the first people to try Weir. Derived from its own key by `pnpm pool-key`, 2026-12-31. */
export const POOL_ADDRESS = '0x03a2c842d8b65d6d1a52bc0e95856e005bfd8dbb2d402695dd573a12167dcc6b';
