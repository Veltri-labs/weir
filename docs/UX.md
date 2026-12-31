# Weir's chat UX

Status: **design locked 2026-12-22.** Phase A is being built on `bot/one-panel`; phase B needs a
contract upgrade. The research behind this page, with a source for every claim, is in
`~/research_notes/Weir UX study 2026/` (leader bots, non-custodial permissions, user pain,
Telegram's bot features). The baseline was measured from the code and on testnet.

## The question

What is the shortest **safe** path from `/start` to a first trade, and what makes the next
fifty trades one tap each, for a bot that never holds the user's key?

## The number that matters: trips to the wallet

Custodial bots have no wallet trip at all: they make a wallet for you and you deposit into it.
That speed is what users praise, and holding the keys is what gets them drained. Every
non-custodial product pays for its safety with trips out of the chat and back. So trips are the
cost to design around. Taps inside Telegram come second.

| From `/start` to the first trade | Weir today | Target | Best precedent |
|---|---|---|---|
| Trips to the wallet | 2 (link, then limit) | **1** | 1: Hyperliquid agent wallets, Base Account `wallet_connect`, TON Connect's embedded request |
| Signatures | 2 (a message, then the limit) | **1** | 1, same products |
| Telegram taps after the limit is set | 3 (`/buy`, amount, Buy) | **1** | 2: BONKbot and GMGN (paste, then buy) |
| Bot messages | about 6, each new | **3** (setup card, panel, receipt) | one panel edited in place: Trojan, BONKbot, GMGN |
| Tap to result | 2.4 s (0.3 s quote + 2.1 s trade) | **under 2 s** | GMGN claims "3s on-chain"; no independent benchmark |

## The rule every screen must pass

> **The chat always has one current panel, and it alone tells you where you stand and what you
> can do.**

This comes from our own user, lost in the first build: "am so lost rn from what i am seeing".
The research agrees. The most-cited complaints are trades with unclear outcomes and numbers
that disagree with each other, both of which come from state spread over many messages.

It can be tested, and the bot end-to-end run checks it after every step:
- exactly one message in the chat has buttons that move money;
- that message shows the wallet, both balances and what the limit has left;
- a money button names the amount and the direction, green for buy and red for sell, and there
  are at most 12 buttons in 4 rows (11 until 2026-12-31, when Cancel limit came onto the panel; 8 until 2026-12-26, when people could first choose up to 3
  sizes of their own on each side);
- a tap on anything but the current panel never trades.

## From whom we take what

| From | We take |
|---|---|
| BONKbot, GMGN, Trojan | One panel edited in place. A buy is one tap; a confirm step is only for what was typed. |
| Banana Gun, Sigma, Trojan | After a buy the panel offers the sell (half, all). |
| Maestro One | Fixed presets, gas paid by the bot. Weir already pays gas from the bot's own balance. |
| Copycat bots on GitHub (Trojan, BONKbot clones) | One status message edited from "sending" to the result; quotes that go stale are refreshed, not traded. |
| Hyperliquid, Base Account, TON Connect embedded requests | Prove the wallet and grant the permission in **one** signature (phase B). |
| TON's demo bot | The bot closes the loop: when the chain confirms the signature, it edits the stale "Open in Slush" card into the result. |
| MetaMask Advanced Permissions (ERC-7715) | The consent card: who spends, which coin, the cap, the end date, "you can end this any time". |
| Base Account | Ask for more limit at the moment a trade needs it, with the amount filled in. |
| Telegram Bot API 9.4 to 10.5 | Green, red and blue buttons, buttons that can be greyed out, one-tap copy of a transaction ID. |

## Where Sui gives us an edge they don't have

1. **The minimum is guaranteed on chain, so one tap is safe.** Other bots made the confirm
   step optional for speed, and their users pay for it in slippage and sandwich attacks.
   Weir's contract refuses any fill below the Pyth price less the market's slippage, and the
   bot's own minimum is 2% within the quote. One tap costs nothing in safety.
2. **The limit transaction is the proof of ownership.** The wallet signs it, so it proves the
   address. With the chat's one-time code inside it, it also says which chat it is for. That
   is one signature instead of two.
3. **No deposit step and no gas step.** The SUI that Weir may spend moves into the user's own
   trading balance in the same signature, and the bot pays every trade's gas.
4. **An exit that never needs Weir.** Funds stay in the user's wallet, and the limit can be
   ended from the wallet. "Can't get out" was the sixth most common complaint about other bots.
5. **Every outcome is knowable.** The digest is saved before sending, so an unclear result is
   always shown as pending with its transaction ID, never as "failed", and never resent.

## What we reject

- **Holding keys or making wallets for users.** It is the product's reason to exist.
- **A confirm step on every trade.** The floor makes it redundant. Typed amounts keep one,
  because a typo is the one risk the floor can't see.
- **Walls of buttons.** Trojan shows 20 or more. The cap is 12.
- **A Mini App or a Web App button.** Telegram's terms put a bot's crypto features under the
  TON-only rule once it has a Mini App, and exempt bots without one (checked again 2026-12-26:
  core.telegram.org/bots/blockchain-guidelines). The dashboard is therefore an ordinary web page,
  opened by a view-only link that lasts 24 hours. A unit test keeps `web_app` buttons out.
- **HTML widgets with live prices** (Bot API 10.4). It is unclear how the TON rule treats them,
  and panels refresh on tap instead.
- **Auto-buy on paste and sniping.** A pasted lookalike coin is the commonest scam, and
  sniping is not where Weir's edge is.
- **Self-deleting messages.** Receipts are records.
- **Several official handles.** BONKbot's six make lookalikes look normal. Weir has one,
  @WeirTradeBot, printed on the site.

## How it maps onto Telegram and Sui

- The panel is a view of the chain: wallet, balances and limit, read when it is drawn. Its
  message id is stored per chat, so only the newest panel can trade.
- **A tap turns the panel into the receipt.** The panel message becomes "Buying…" and then the
  result, and a fresh panel is sent underneath. Each trade adds exactly one message, and the
  trade's existing key (chat, message) means one panel can never trade twice.
- A panel older than 2 minutes refreshes instead of trading, so nobody trades on a stale price.
- The receipt shows what the chain measured: amount in, amount out, fee, the floor the contract
  checked, and that the gas was paid by Weir. Buttons: open on Suiscan, copy the transaction ID.

## Phases

**A. One panel, one-tap trades** (`bot/one-panel`, no contract change).
- the panel replaces the menu, `/balance` and the buy and sell menus;
- one-tap presets with the minimum guaranteed;
- the panel becomes the receipt, with the floor shown and the ID copyable;
- old panels go dead;
- the limit warning sits on the panel at 80% used or 3 days left;
- a pasted coin type opens the panel or says why Weir can't trade it.

**B. One trip** (needs `trade::link`, a compatible upgrade on testnet).
- Link and limit become one page and one signature. The transaction carries a 32-byte tag
  derived from the chat's one-time code; the contract emits it with the sender.
- The server links the chat only when that event's sender is the limit's funder and the tag
  matches. A copied transaction can't link someone else's wallet.

**Later, each measured first.**
- reminders sent before a limit ends, which needs a scheduled job;
- a referral ledger;
- more coins as markets with a Pyth feed are listed.

## Gates

| Gate | How it is measured | Baseline | Target | Phase A, measured 2026-12-22 |
|---|---|---|---|---|
| U1 trips to the first trade | the e2e run counts Slush page visits | 2 | 1 (phase B) | 2 (phase B) |
| U2 signatures | the e2e run counts wallet signatures | 2 | 1 (phase B) | 2 (phase B) |
| U3 taps from limit set to the first trade | `pnpm e2e:bot` counts taps | 3 | 1 | **1** |
| U4 live panels in the chat | `pnpm e2e:bot` checks after every step | (no panel) | always 1 | **1 after all 8 steps** |
| U5 tap to result | `pnpm e2e:bot` times each step | 2.4 s | under 2 s | see below |
| U6 first-week funnel: linked, then limit set, then first trade | counted in the database once real users arrive | not measured | measure before changing growth | not measured |

U5 was measured from a development machine far from Frankfurt, so each database call costs it
0.2–0.6 s that the Frankfurt functions don't pay. Through the whole webhook (`pnpm e2e:bot`): the
tap is answered in 0.3 s, the receipt shows in 2.6 s for a buy and 3.3 s for a sell, and the next
panel about 1 s later. The bot alone, with an in-memory database (two rounds): a panel draws in
0.5–0.8 s, and the receipt shows in 1.7–1.8 s for a buy and 1.7–2.5 s for a sell. About 1.4 s of that
is the chain: building the trade (0.4 s) and executing it (0.7 s), plus the checks. The number
that counts is from Vercel's Frankfurt region, next to the database. Preview deploys carry no bot
settings, so it is read in production from the first phone trade: the webhook's duration in the
Vercel logs.

What made it faster: Node 26's fetch (Vercel's runtime too) spoke HTTP/2 to the full node, and
over it parallel calls ran one after another. Five reads took 1.6 s; over HTTP/1.1 with a pool of
connections, 0.22 s. The server's Sui client now has its own pool. The quote and the Pyth prices
need only the config, so they are read while the limit and balance are checked, and the panel's
quote is read alongside its other reads. The receipt no longer waits for the chain to index the
trade; only the next panel does, so it shows the new balances.
