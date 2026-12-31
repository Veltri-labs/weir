# Architecture

Status: **draft, 2026-12-19, updated 2026-12-21.** What runs today is described as it is; the target is marked as a
target until its gates (bottom of this page) are measured.

## The question

How can one server key trade any token, on any venue, for one person or a whole group, while
each person's worst case is set by rules they signed on chain, and not by our server being
honest or unhacked?

## The rule everything must pass

> Whatever the bot key signs, a user's money can only leave their wallet inside the limit they
> signed (cap, time window, end date), the result can only land in their own wallet, and never
> below a price floor the contract checks itself.

It can be tested. An attacker script holding the bot key tries every path (another recipient,
min-out 0, over the cap, too fast, after the end, a pool it moved in the same transaction), and
each one must fail on chain. This rule comes from what went wrong for other trading bots:

| Bot | When | Loss | Cause |
|---|---|---|---|
| Maestro | Oct 2023 | ~$500K | router contract users had approved to move their tokens |
| Unibot | Oct 2023 | ~$630K | same |
| Banana Gun | Sep 2024 | ~$3M, 11 users | bot held the keys; a flaw let attackers move funds |
| DEXX | Nov 2024 | $21M+ | "non-custodial", but kept keys on its servers |
| Bloom | Oct 2026 | ~$953K, 48 wallets in 94 s | bot-held wallets |
| SuiRekt (Sui) | Nov 2026 | ~320 wallets (unconfirmed) | drained wallets users had linked |

From public reports, collected in December 2026.

## Where the truth lives

- **The chain is the record.** Limits are Sui allowances. Holdings are the user's own address
  balances. Trades are our contract's events. Our server never holds a balance it believes.
- **Our database holds only what the chain can't:** which Telegram chat goes with which wallet
  (proved once by a wallet signature), trade intents (so a double tap can't trade twice), and,
  later, groups and who follows whom. The trades table is a cache and can be rebuilt from events.
- **Telegram messages are views.** Nothing is decided from what a message says.

## The two numbers that drive the design

1. **Risk: the sum of every user's remaining limit.** That is what the bot key can touch.
   Today the contract only checks that output goes to the user and the bot picks `min_out`. A
   stolen key could move a pool's price in the same transaction and buy with `min_out = 0`.
   That way it could turn most of a user's limit into its own profit. "Can only trade at a bad
   price" understates it, and fixing it is the first job of the target design.
2. **Money: gas per trade against the fee.** Measured on testnet, in the transactions from
   `pnpm e2e:chain` on 2026-12-19:

   | Transaction | Compute | Storage paid | Storage refunded | Net |
   |---|---|---|---|---|
   | buy 1 SUI → DEEP (`3Eh9Tcqa…`) | 0.001 | 0.0706 | 0.0673 | **0.0043 SUI** |
   | sell 37 DEEP (`6vV8gcZF…`) | 0.001 | 0.0627 | 0.0594 | **0.0043 SUI** |
   | cancel 2 limits (`4HptiABw…`) | 0.001 | 0.0010 | 0.0123 | −0.0103 SUI (refund) |

   The bot pays gas and earns 0.5%. **It breaks even at about 0.86 SUI per trade**, and gas
   stays under a tenth of the fee only from about 8.6 SUI per trade. Mainnet gas price may
   differ; measure it again there.

## Where it started (December 2026, before the enclave)

```
src/ (pages in Slush)     link · set limit · end limit
api/ (Vercel)             telegram webhook · link · me · limit          thin HTTP adapters
server/bot.ts             commands, words, buttons, AND trade steps     ← mixed
server/chain.ts           read limits, quote, run trade, read results
server/store.ts           Postgres: chats, one-time codes, trades
shared/chain.ts           constants, transaction builders (used by pages and server)
move/suitg trade.move     accept limit · buy · sell (DeepBook DEEP/SUI only) · fee · admin
```

What is already clean: the chain is the only source of truth for money, each layer is tested
on its own (20 Move tests, 12 unit tests, 22 testnet checks), API files are thin, and the
bot takes Telegram, the database and the chain as arguments.

What isn't:

1. **DEEP/SUI is written into every layer:** the pool id, `deepOut`, the event fields, the
   wording. Adding a token today means touching all of them.
2. **`server/bot.ts` does three jobs:** words, Telegram buttons, and the trade steps (re-check,
   quote, sign, record). The trade steps belong in an engine that knows nothing about Telegram.
3. **Price safety is the bot's choice** (`min_out`), see number 1 above. *Fixed 2026-12-22: the
   contract checks a Pyth floor on every trade (package `0x7810…dc54` on testnet).*
4. **Selling needs one allowance per token.** Today the limit signature creates a DEEP one.
5. **A trade with an unclear result is a dead end.** It is marked "unknown" and never retried.
6. **The webhook runs the trade inline.** That works for one person; a group fill needs a queue.

## Target

```
                       ┌──────────────────────────────┐
  Telegram ─ webhook ─▶│ bot (words, buttons)         │──┐
  Slush pages ─ api ──▶│ pages api (link/limit/end)   │  │   surfaces: no money logic
                       └──────────────────────────────┘  │
                                                          ▼
                       ┌──────────────────────────────┐
                       │ engine                       │  intent → quote → plan → sign →
                       │ (the only code that trades)  │  submit → confirm → record
                       └──────┬───────────────┬───────┘
                              ▼               ▼
                       chain (read, route,  store (links, intents,
                       build, sign)         groups)        ← the chain is the record
                              ▼
            ┌───────────────── Move: suitg ──────────────────┐
            │ config   live/paused, bot, treasury, fee        │
            │ markets  allow-list: base, quote, price feed,   │
            │          max slippage, allowed venues           │
            │ trade    only module that can spend a limit:    │
            │          open(limit, amount, market) → coins +  │
            │          Ticket   ·   close(Ticket, coins out,  │
            │          price) → floor check, fee, pay user    │
            │ venues   adapters for tokens with no price feed │
            └─────────────────────────────────────────────────┘
```

Dependencies point inward: surfaces call the engine; the engine calls chain and store;
nothing below knows about Telegram.

### Key decisions

1. **A price floor checked on chain.** *Built 2026-12-21 inside `buy` and `sell` (`floor.move`);
   the `Ticket` and open routing below are still the target.* `close` requires `out ≥ in × oracle price × (1 −
   max slippage)`, using a Pyth price included in the same transaction. The `Ticket` has no
   abilities, so it must be closed in the same transaction (a "hot potato"). This is where
   the comparison with EVM bots breaks in our favour. **Once fair value must come back to the
   user in the same transaction, the route doesn't need to be trusted.** The bot can use any
   venue or aggregator (DeepBook, Cetus, 7K) for priced tokens, and a stolen key gains at most
   the slippage plus the price change within Pyth's allowed age.
2. **Tokens without a price feed** trade only through venue adapters written in Move, where the
   coins never leave our code, with a smaller cap per trade. That gives two tiers: open routing
   when a price feed guards the trade, adapters only when nothing does.
3. **Spending bounds come from the allowance itself:** cap, end date, and **rate limit** (a
   maximum per time window, which we don't use yet). We keep no spend counters of our own. The
   rate limit caps how fast a stolen key could act, giving time to rotate it (`rotate_spender`).
4. **One signature covers selling every listed token:** the limit transaction creates a sell
   allowance for each token on the market list. A token added later asks for one new
   signature. Sell caps can be large because the price floor bounds the harm.
5. **Retries resend the same signed bytes.** Sui runs a given transaction at most once, so
   resending identical bytes can't trade twice. That replaces the "unknown, never retry" dead
   end (gate G3).
6. **Groups trade in one transaction.** A leader's trade becomes one transaction. It withdraws
   from each follower's limit, swaps once at one price, and pays each follower their share in
   Move. Later followers get the same price, and the gas is shared (gate G2). Custodial bots
   can only do this by holding everyone's keys; Sui's allowances plus multi-step transactions
   make it possible without custody.
7. **Markets live on chain** (`markets` allow-list). The server reads them instead of
   hard-coding pools, so adding a token is an admin transaction plus a sell-allowance prompt.

### What we take, and what we refuse

| From | We take | We refuse |
|---|---|---|
| Sui `0x2::allowance` (read at source) | cap, end date, rate limit, app binding, rotate, revoke | writing our own spend limits |
| DeepBook v3 (read at source) | taker swaps with plain coins, dry-run quotes | needing a BalanceManager per user |
| Sui aggregators (7K, Cetus, Aftermath) | best-route search, off chain | trusting the route with an unguarded coin |
| Pyth on Sui (not yet read at source) | pull prices, staleness and confidence checks | — |
| EVM/Solana bots | the chat UX: quote, one tap, result | custody; broad router approvals |
| Copy-trading bots | leaders and followers | one transaction per follower |
| — | — | a shared vault holding users' tokens: holdings stay in the user's own address |

## Gates: measure before locking

| | Question | Status |
|---|---|---|
| G1 | Gas per trade, and the break-even trade size | **measured**: 0.0043 SUI, ~0.86 SUI at 0.5% (testnet) |
| G2 | Gas and the largest group for one group transaction (2, 10, 50 followers) | not measured |
| G3 | Do the same signed bytes, sent twice with address-balance gas, run once? | not measured |
| G4 | Pyth feeds for SUI and DEEP on Sui testnet; cost of the floor check | **measured** 2026-12-21: both feeds live and pushed every 15–30 s by another project; a 4-feed update costs 0.0022 SUI; Hermes updates now need an API key. The testnet DEEP/SUI pool is 36–45% off Pyth, so the testnet market runs at the 50% slippage cap |
| G5 | Attacker drill with the bot key: every path fails on chain | **built for the order-book path** (`move/suitg/tests/market_tests.move`): without the floor the bot key takes 9.8 SUI of a 10 SUI limit in one transaction; with it the buy and sell drills abort. Other recipient, over the cap, after the end: already refused by the allowance. Not yet: too fast (no rate limit set) |
| G6 | Storage cost of a limit signature that creates sell allowances for 10 tokens | not measured |

## Still open

- **Who pays gas.** At 0.86 SUI break-even, small trades lose money. Options: a minimum trade
  size, charging gas on top of the fee, or relying on group fills to share it. This decision
  waits for G1 on mainnet and G2.
- **Mainnet.** Everything above is testnet only.
- **The bot key** of the live test bot lives in Vercel's environment. The enclave version makes its
  own and never lets it out ([ENCLAVE.md](ENCLAVE.md)); it is tested, not live yet.
