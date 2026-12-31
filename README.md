![Weir. Trade from Telegram. Keep your key.](docs/images/banner.jpg)

# Weir, the live bot

The code running behind [@WeirTradeBot](https://t.me/WeirTradeBot) and [weirtrade.xyz](https://weirtrade.xyz)
on Sui testnet, as of 31 December 2026. No real money. Start with the
[main README](https://github.com/Veltri-labs/weir#readme) for what Weir is and how it stays safe.

The bot's key sits on our server here. The `main` branch is the version where it lives in a sealed machine.

## Lofi holders

![Everyone pays 0.5% and some gas; Lofi holders pay 0.25% and no gas](docs/images/lofi-perk.png)

| | |
| --- | --- |
| `server/lofi.ts` | Reads Sui mainnet: 1,000 LOFI, or a Mystic Yeti in the wallet or its kiosks |
| `server/gas.ts` | Pays the gas for a holder's limit, cancel or send. The person still signs |
| `move/suitg/sources/trade.move` | `buy_with_fee` and `sell_with_fee`: a lower fee is allowed, a higher one never is |
| `src/Limit.tsx` | The pages where you sign |

## Free test SUI to start with

The first 100 people with the code from our launch post get 10 test SUI, sent with `/claim`. It comes from a
pool wallet with its own key, kept apart from the gas that pays for trades.

| | |
| --- | --- |
| `server/gift.ts` | Signs and sends a gift from the pool |
| `server/store.ts` | One gift for each Telegram account and each wallet, and never more than were opened |
| `scripts/gifts.ts` | Opens, counts and closes the gifts |

<img src="docs/images/wallet-pages.png" alt="The limit page and the send page, on testnet" width="600">

```
pnpm install
pnpm test                       # 79 unit tests
cd move/suitg && sui move test  # 65 contract tests
```
