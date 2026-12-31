# suitg: trading under app-bound allowances

The user signs one transaction: `0x2::allowance::propose_for_app<Balance<C>, App>` then
`trade::accept`. After that the bot (the spender) can move the user's funds only through
`trade::buy` and `trade::sell`, which swap on a listed DeepBook pool and send the output back to
the user's address balance. The spend permit never leaves the module.

## The price floor

Every buy and sell also has to clear a floor the module computes itself (`floor.move`): what the
user gets back must be worth at least the Pyth price of what they spent, less the market's
slippage. The trade passes in the two Pyth price objects; the module checks each is for the
market's feed, younger than `max_price_age_secs` (default 60) and with a confidence interval
under `max_conf_bps` of the price (default 1%). The coin's decimals come from its `Currency`
when the market is listed, never typed in.

Why: the bot chooses `min_out`. Without the floor, whoever holds the bot key can buy out a pool's
fair offers, post their own at ten times the price, and trade the user into them in the same
transaction. The drill in `tests/market_tests.move` does exactly that. On the contract without
the floor (v1 below) the same steps leave the user 49 coins, worth 0.98 SUI, for a 10 SUI limit,
and the attacker collects 9.8 SUI. With the floor both the buy and the sell versions abort with
`EBelowFloor`.

What is left: each trade can still be up to the market's slippage worse than Pyth, plus however
far the price moved within the allowed age. Across a limit that is at most about that fraction
of the cap. A market's slippage is capped at 50% by the module.

### Pyth on Sui testnet

| What | ID | How it was verified |
| --- | --- | --- |
| Pyth package (Core Compatible) | `0xd1ac23e1582080e2e5d43dbad1cf463ea2337cdbbb1a9ca669e470cefb74d8fd` | `published-at` in pyth-crosschain tag `sui-pro-compatible-contract-testnet` (6c78a4d8); the price objects below are of this package's `PriceInfoObject` type; listed for Sui testnet at docs.pyth.network/pro/contract-addresses |
| Pyth state | `0x3c48fe392912de6c18087a2b3f5fdbfbfdb4598e180947feff1f12f8e9ea073e` | Pyth docs (Sui page and contract addresses); `SuiPythClient` 4.0.0 resolves the package above from it |
| SUI/USD feed | `0x23d7315113f5b1d3ba7a83604c44b94d79f4fd69af77f804fc7f920a6dc65744` | Hermes `/v2/price_feeds`: `Crypto.SUI/USD` |
| DEEP/USD feed | `0x29bdd5248234e33bd93d3b81100b5fa32eaa5997843847e2c2cb16d7c6d9f7ff` | Hermes `/v2/price_feeds`: `Crypto.DEEP/USD` |
| SUI/USD price object | `0x867877562b5d8ac262d93b02062e04b428a2f9bfbb2f05b8af52e04cd98bd241` | `SuiPythClient.getPriceFeedObjectId`; shared, holds the SUI/USD identifier |
| DEEP/USD price object | `0x27882b43c2cc62bbd8fb5f4ebc20be004b14454b2c98755033f5446d35474339` | same, DEEP/USD |
| DEEP `Currency` | `0xbf1b77e244f649c736a44898585cc8ac939fbb0bbdf1d8d2a183978cc312e613` | `getCoinMetadata` for DEEP returns it; type `0x2::coin_registry::Currency<…::deep::DEEP>`, 6 decimals |

Measured 2026-12-21: another testnet project pushes both prices every 15 to 30 seconds (one
four-feed update cost 0.0022 SUI in gas), so the bot can trade without pushing its own. Pyth's
update fee on testnet is 0. Hermes, Pyth's price service, now needs an API key for updates.

**The testnet DEEP/SUI pool is not near the real price.** At the time of writing its offers sit
at 0.0265 SUI per DEEP while Pyth puts DEEP at 0.0169 SUI, so a buy gets about 36% less than
Pyth's value and a sell about 45% more. With a mainnet-like 2% slippage every testnet buy would
abort, so the testnet market is listed at the 50% cap. It still stops the drill above, which
takes about 90%. A mainnet market should sit near 1–2%.

## Testnet (published 2026-12-22, with the price floor)

| What | ID | How it was verified |
| --- | --- | --- |
| Package `suitg` | `0x7810451cc48762cfb497b8cbc65f170ff421f4b5c9c0ed5c59dc848c496ddc54` | publish tx `3SDPjLz2W54vMJg5zrPKjQcSrNbAR5S4YxbJ84ic3qhY`; `Published.toml` |
| Package, version 2 | `0xd753a8f5f04aab35e3eda45c8342c0995dea71abfe6e75e426d4419302dd5be9` | upgrade tx `BYbneTXusRGKmmpJ2xNs83TTx5krq7684YWfAu6U44iW` (2026-12-31); `Published.toml`. Trades call this one; types and events keep the first ID |
| `trade::Config` (shared) | `0x4e565ffa8e4c020f12cbe14bb60ad1acda16af6378613cdab1afe7cda480e451` | created by the publish tx |
| `trade::AdminCap` | `0x609cf77d0616de3850f6da51a5c86685ba1332d5a3fcc01e45435dcae2874558` | created by the publish tx, owned by the publisher `0x9a5b…22a3` |
| `UpgradeCap` | `0x05da5c73e7e19d32fc4dea6dd67117195d0f16e8c976cf246b37b97312507d71` | same; also in `Published.toml` |
| Bot (spender) | `0x687860b8e287b6ddb175a9ebbd557c48ad2a3a7fee028f31f05c570f2e663049` | first key (Ed25519) in Keychain `sui-tg-bot-spender-testnet` |
| Bot's ML-DSA-65 key | `0xd3868a811d37b61a714464234e3ecbb51e0a72272769cedc0ad8ba8d9f648ad0` | made by `pnpm bot-key create`, in Keychain `sui-tg-bot-spender-mldsa65-testnet`; added to the bot address's alias list in tx `FSoQcjZKmsmL9jRwvCKNJiBPyXXxXt8xLwvrqKZpC1k9` |
| Market DEEP/SUI | pool `0x48c95963e9eac37a316b7ae04a0deb761bcdcc2b67912374d6036e7f0e9bae9f` | `@mysten/deepbook-v3` 3.4.0 `testnetPools.DEEP_SUI`; order book read from the testnet indexer |
| DeepBook core v21 | `0x4b1c2a827983d8fa73f6dc366cfab23636ae52e81e499d8724b71408fe6a00a4` | deepbookv3 `Published.toml` at 90a64c49 |

Set up in tx `FqqZtpDbHUG1KxmgGWqek3BSF1LExkvdWELZDn3KY7Zv`: `set_bot`, `list_market<DEEP>` (DEEP/USD
and SUI/USD feeds, `Currency<DEEP>` above, slippage 5000 bps for the testnet reason above),
`set_live(true)`. Its `ConfigChangedEvent` shows 6 decimals read, 60 s price age and 1%
confidence. Fee 0.5% (`fee_bps` 50, capped at 1% by the contract), treasury = publisher for now.

Checked on testnet the same day: `pnpm e2e:chain` (a buy got 37 DEEP against a floor of
28.65; a sell got 0.911 SUI before the fee against a floor of 0.316; a buy handed the SUI price
object in place of DEEP's is refused with `EWrongFeed`) and `pnpm e2e:bot` (24 checks).

### v1, paused

The first package, without the floor: `0x7a9f6285e757107c74df53b81eda4919e27e3ba26700fb110b7b0031c917ef61`
(publish tx `7GLA6TAvyHTSMxexckoYxitkGr7szFuv2XBb9HTP8Kr7`, Config
`0xe00afefd6073109ea1b5ee2be136a4078159d317918bf33aff6f56fc0b21e00f`, AdminCap
`0xb92d3c1f8911a9bbf266b2de7641ee153bc5dc082a844365c09f116aab9e1ed6`). Paused with
`set_live(false)` in tx `2vojToxNrjw9gPtzUbe5P75zeiGBP1RMDK6xcHm3d3YZ` once the test user held no
limits on it. A limit signed for v1 names v1's `App` type, so it cannot be spent by the new
package.

## A lower fee for some trades (version 2)

`buy_with_fee` and `sell_with_fee` take the fee the bot asks for or the set fee, whichever is lower.
Lofi holders pay half this way. Whoever holds the bot key can give the fee away, never raise it. The
contract cannot see who holds LOFI, because that is on mainnet: the bot reads it (`server/lofi.ts`).

| Mainnet type | How it was verified |
| --- | --- |
| `0xf22da9a24ad027cccb5f2d496cbe91de953d363513db08a3a734d361c7c17503::LOFI::LOFI` | mainnet coin metadata: LOFI, 9 decimals, supply 1B; DexScreener lists it with lofitheyeti.com |
| `0xb07b09b016d28f989b6adda8069096da0c0a0ff6490f6e0866858c023b061bee::mystic_yeti::MysticYeti` | TradePort's Mystic Yetis page; its on-chain Display names the collection and the Lofi community |
| `0x0cb4bcc0560340eb1a1b929cabe56b33fc6449820ec8c1980d69bb98b649b802::personal_kiosk::PersonalKioskCap` | caps read on mainnet 2026-12-31; `cap.for` is the kiosk |

## Checks

`sui move test`: 65 tests.
- `trade_tests` (20): caps, expiry, the 90-day boundary, wrong spender, another app's limit,
  pause, fee bounds, spender rotation.
- `floor_tests` (19): conversion across decimals and exponents, rounding, saturation, zero and
  negative prices, the exponent bound, slippage, and reading a price object (wrong feed, age at
  the limit, confidence at and past the limit).
- `market_tests` (26): a lower fee is taken and a higher one never is; buys and sells through a real DeepBook pool built in the test, the
  attack drill on both sides, books inside and past the slippage, the bot's own minimum, stale,
  wrong and uncertain prices, listing (decimals from `Currency`, slippage cap, feed length) and
  the price-rule bounds.
