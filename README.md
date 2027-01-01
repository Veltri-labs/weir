![Weir. Trade from Telegram. Keep your key.](docs/images/banner.jpg)

# Weir

*Say it "weer".*

**A Telegram trading bot on Sui that never holds your key.**

[Website](https://weirtrade.xyz) · [Try it: @WeirTradeBot](https://t.me/WeirTradeBot) · [Pitch deck](https://deck.weirtrade.xyz)

> Testnet only. No real money. Not reviewed by an outside security team yet.

## For judges: five minutes

1. **Watch the demo** (3:24): https://youtu.be/cSRfDQHKxpM
2. **Try the bot:** [@WeirTradeBot](https://t.me/WeirTradeBot). You need a Sui wallet such as Slush, set to testnet.
   For test SUI, use the [Sui faucet](https://faucet.sui.io), or send `/claim` with our launch code for 10.
3. **See two real trades on testnet**, the same 0.3 SUI buy from one of our test wallets:
   [normal fee, 0.0015 SUI](https://suiscan.xyz/testnet/tx/6XRy3z3bay7wxF11iYgtRCqqimtfcSW39wCAPz3PGTT4) and
   [Lofi fee, 0.00075 SUI](https://suiscan.xyz/testnet/tx/GXxUXg6JLifE6t92YnX8pdVkxXtgAoBYDVKXL6PLtikh).
   In both, the DEEP went to the buyer's wallet and Weir's address paid the gas.
4. **Read the contract behind the live bot:**
   [`trade.move`](https://github.com/Veltri-labs/weir/blob/live/move/suitg/sources/trade.move), and
   [the tests where we attack it](https://github.com/Veltri-labs/weir/blob/live/move/suitg/tests/market_tests.move#L352).

The running bot is on the [`live`](https://github.com/Veltri-labs/weir/tree/live) branch. This branch, `main`, is
the sealed machine version we are moving to. It is tested but not live yet.

## The problem

Most Telegram trading bots hold their users' keys. Break into the bot and you can empty every wallet:
in October 2026 the Bloom hack took about $953K from 48 wallets in 94 seconds.

## What Weir does

You link your own wallet and sign one spending limit: how much, and until when. Then you just tap.
The bot can only trade inside that limit, and everything it buys goes straight to your wallet.

![Three steps: link your wallet, sign a limit, trade from the chat](docs/images/limit-then-tap.png)

![What happens when you tap Buy: the bot asks, the contract checks, the coins land in your wallet](docs/images/how-a-trade-works.png)

On every trade the contract checks that:

1. the approved bot sent it
2. it is inside your limit, which Sui itself enforces
3. the price is fair, against Pyth
4. the result goes to you and nobody else

If any check fails, nothing moves. You can end your limit from your own wallet at any time.

Setting a limit and sending coins happen on a page you sign in your own wallet. The bot can't do either:

<img src="docs/images/wallet-pages.png" alt="The limit page and the send page, on testnet" width="600">

## Lofi holders pay half

![Everyone pays 0.5% and some gas; Lofi holders pay 0.25% and no gas](docs/images/lofi-perk.png)

Link a wallet that holds 1,000 LOFI or a Mystic Yeti on Sui **mainnet**, and on testnet you get:

- half the trading fee
- no gas to pay, also when you set a limit, cancel or send

Weir only reads mainnet. Yetis are looked for inside kiosks too, where nearly all of them are. The
contract lets the bot lower a fee and never raise it. Send `/lofi` to the bot to check your wallet.

This is live in the bot, and its code is on the [`live`](https://github.com/Veltri-labs/weir/tree/live) branch:
[who holds what](https://github.com/Veltri-labs/weir/blob/live/server/lofi.ts),
[free gas](https://github.com/Veltri-labs/weir/blob/live/server/gas.ts),
[the contract](https://github.com/Veltri-labs/weir/blob/live/move/suitg/sources/trade.move). It is not in the enclave version yet.

## What it uses on Sui

| | For |
| --- | --- |
| Native allowances (`0x2::allowance`) | A limit you sign once, bound to our contract |
| DeepBook | The trades |
| Pyth | The price floor |
| Nitro attestation, the Nautilus way | Proof of which code holds the bot's key |
| ML-DSA-65 signatures | A post-quantum key for the bot |

## What is live, and what isn't

| | State |
| --- | --- |
| @WeirTradeBot: link, limit, buy, sell, send, cancel, dashboard, Lofi perk (DEEP/SUI) | **Live on testnet**, from the [`live`](https://github.com/Veltri-labs/weir/tree/live) branch. Its key sits on our server |
| The enclave: the bot's key is made inside a sealed machine and can't be taken out | **Tested, not live.** It ran on real Nitro hardware, Sui testnet accepted its proof, and a person bought through it |

![The bot's key is made inside a sealed machine and never leaves it](docs/images/sealed-machine.png)

This branch is the enclave version, the one we are moving to.

## Tested

- 98 Move tests, 69 unit tests, and 55 checks of the whole bot on Sui testnet
- We attacked our own contract with the bot's key: without the price floor the attacker takes 9.8 of 10
  SUI, with it both the buy and the sell attack fail (`move/suitg/tests/market_tests.move`)

  ![Without the price check 9.8 SUI is lost, with it nothing](docs/images/attack-drill.png)

- Many people tapping Buy in the same second, on Sui's free server: 50 of 50 trades confirmed, half
  within 6.4 seconds; 105 of 200, the rest held back by that server's request limit. Nobody traded twice

## Where things are

| | |
| --- | --- |
| `move/weir` | The contract, enclave version. `move/suitg` is the first version of the live one; the `live` branch has the current one |
| `enclave/` | What runs in the sealed machine, and how to build it and check its fingerprint |
| `server/` | The bot: chat, trades, reading the chain |
| `src/`, `api/` | The website and the pages where you sign |
| `docs/` | [Architecture](docs/ARCHITECTURE.md) · [Enclave](docs/ENCLAVE.md) · [Post-quantum keys](docs/POST-QUANTUM.md) · [Chat design](docs/UX.md) |

```
pnpm install
pnpm test                     # unit tests
pnpm build                    # the website
cd move/weir && sui move test # the contract
```

## Why "Weir"

A weir is a low wall built across a river to control how the water flows. It doesn't own the
river.

Sui is water: the chain takes its name from 水, read *sui* in Japanese. The word for a weir,
in both Chinese and Japanese, is 堰.

That character ends the name of one of the oldest waterworks still running, Dujiangyan
(都江堰) in Sichuan, begun around 256 BC. Its builders divided the river instead of damming it.
Part of the water goes down a channel to the fields. When too much comes in, it spills over a
low wall, the Flying Sand Weir (飞沙堰), and back to the river.

This project does the same with money:

| At Dujiangyan | Here |
|---|---|
| The river | Your wallet. It stays yours. |
| The channel to the fields | What the bot may trade with |
| The weir | The limit you sign, enforced by the chain and not by our server |
| Water that spills back | Anything over the limit, which never leaves your wallet |

Most trading bots are dams: they take the whole river and ask you to trust the wall. We build
the weir.

Sources: [Dujiangyan](https://en.wikipedia.org/wiki/Dujiangyan),
[weir](https://en.wikipedia.org/wiki/Weir), [堰](https://en.wiktionary.org/wiki/堰),
[Sui's name](https://iq.wiki/wiki/sui).
