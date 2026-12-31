# Post-quantum keys (testnet)

Sui addresses have a list of keys that may sign for them (`0x2::address_alias`). Weir reads that list
from the chain every time a wallet links. A key that derives to the address is not enough: a wallet
that moved to a new key and removed the old one must refuse the old one.

## The bot's key: same address, new key

| | Alias on the current bot address (chosen) | Fresh ML-DSA-65 address |
| --- | --- | --- |
| Limits already signed | Keep working. Each names the bot's address, which does not change | Stop working until an admin calls `rotate_spender` on every one |
| Contract | No change | `set_bot`, and new limits before and after differ |
| Gas balance | Stays | Has to be moved |
| Old key | Has to be removed from the list, or it can still sign | Can no longer trade once every limit is rotated |

Order: `pnpm bot-key create`, `add`, put the new key in Vercel's `BOT_SECRET_KEY`, deploy, see a live
trade, then `pnpm bot-key retire --live-bot-uses-new-key`. Run `pnpm db:migrate` before the deploy.

## Status of a person's wallet (not shown since 2026-12-31)

The bot and the pages say nothing about wallet keys for now. The rules below are kept in
`shared/keys.ts` with their tests. The upgrade page that was live for an hour is in PR #29.

An address does not say what kind of key is behind it, so a kind is only known once that key has been
seen signing. "Post-quantum secured" needs every key on the wallet's list and every key on the bot's
list to be ML-DSA-65. A key nobody has seen sign is never called safe. Shared (multisig) wallets,
including Slush's hybrid accounts, are not graded.

## Not covered

- The contract's `AdminCap` and `UpgradeCap` are held by an Ed25519 address (`0x9a5b…22a3`). Whoever
  holds that key can replace the bot or upgrade the contract, so it needs the same move.
- zkLogin is not post-quantum on Sui. Telegram, TLS and Sui's validators are outside Weir.
