# Weir in an enclave (testnet)

Status, 2026-12-30: **running on real Nitro hardware in tests, with its proof accepted by Sui testnet.
Not live.** The live bot still runs on Vercel with the older contract.

## The promise

> Weir's trading key is made inside a sealed machine. Nobody can take it out, us included, and the
> contract accepts it only with proof that the machine runs the code we published.

Hiding the key is half of it. The other half is that nobody outside can tell the enclave what to
sign. So the whole trading path runs inside, not only the key.

## What runs where

| Inside the enclave | Outside, not trusted |
| --- | --- |
| The trading key (ML-DSA-65, new on every start) | The Amazon server around it: passes encrypted traffic |
| The connection to Telegram | The website: shows pages, asks the wallet to sign |
| Reading orders, checking who sent them, building buttons | The database: a cache and trade history |
| Reading limits, quoting, signing and sending trades | The gas account: pays network fees only |

Outside can stop the bot. It cannot make the bot trade.

## Five rules

### 1. The key is born inside and proved on chain
On start the enclave makes an ML-DSA-65 key and asks the Nitro hardware for an attestation. The
document has room for 1,024 bytes of our data and an ML-DSA-65 public key is 1,952, so it carries the
key's 32-byte Sui address in `user_data`.

`register_bot(config, document, clock)` takes no admin cap. It checks PCR0, PCR1 and PCR2 against the
approved code, checks the document is under 5 minutes old, and sets `config.bot` to that address.
Debug enclaves report zero PCRs, so all-zero values are never approved.

### 2. Limits follow the approved bot
Sui requires the sender of a trade to be the limit's spender (`ENotSpender` in `0x2::allowance`). So a
new key means each limit must point at it. `follow_bot(config, allowance)` does that for anyone who
calls it, and can only ever point at `config.bot`. The enclave does it for every live limit when it
starts, and again before a trade if one was missed. The user signs nothing. It can't be in the same
transaction as the trade: Sui checks who may spend a limit before it runs anything (tried 2026-12-30).

`buy` and `sell` also check that the sender is `config.bot`, so a replaced enclave stops at once.
Because `register_bot` is open to anyone with a proof, the code itself refuses to run for any Telegram
bot but @WeirTradeBot; otherwise someone could run our public code and push the real bot out.

This replaces the admin's `rotate_spender` and `set_bot`, which are removed.

### 3. Orders come straight from Telegram
The enclave asks Telegram for messages itself (`getUpdates`), over TLS that ends inside. There is no
webhook left for our server to forge.

Someone with the bot token still can't invent a user's message, but could send a user a button that
carries their own data. So every button carries a short tag made with a key that lives only in the
enclave, tied to the chat, an expiry and one use. Untagged taps do nothing.

### 4. The user's signature names their chat
Whoever edits the database can attach a wallet to another chat. So the limit names the chat: its name,
which the user signs, is `Weir chat ` and the SHA-256 of the chat ID and a random 32-byte salt. Before
a trade the enclave reads the name from the chain and compares it with the chat the order came from.
The salt keeps chat IDs from being guessed from public data. Losing the database costs history and a
new limit, not money.

### 5. An order trades once
Every trade starts from a button. A trade button works once, for ten minutes, and its seal is made with
a key that lives only in the enclave's memory. After a restart the old buttons are dead, so nothing can
be replayed. Telegram messages are confirmed before they are acted on: a crash can lose a tap, never
repeat one.

## What the owner may still do

This decides whether the promise is true. Today the owner key can do all of these at once:

| Power | Why it matters | After |
| --- | --- | --- |
| Upgrade the contract | New code could spend every live limit | 3 approvers, 7-day public wait |
| Approve new enclave code | New code could sign anything | 3 approvers, 7-day public wait |
| `list_market` | A worthless coin listed against a real price feed passes the price floor | 3 approvers, 7-day public wait |
| `set_bot`, `rotate_spender` | Replaces the bot directly | Removed |
| Treasury, fee (at most 1%), price rules (capped) | Bounded | 3 approvers, no wait |
| Pause | Only stops trading | One approver, at once |

The wait is in the contract. "3 approvers" means any 2 of 3 separate people or devices must sign: a Sui
multisig address that will hold the admin cap, not set up yet. Every waiting change emits an event,
and the bot tells every user with a live limit, so they can cancel before it takes effect.

## If something is broken into

| Attacker has | Can | Cannot |
| --- | --- | --- |
| Our Amazon server | Stop the bot | Read the key, forge an order, change the code unnoticed |
| The database | Break history, hide trades | Move a wallet to another chat, repeat an order |
| The bot token | Interrupt the bot, send messages as it | Make an order or a working button |
| The website | Trick someone into signing a limit for the wrong chat | Trade outside that limit, or send its funds elsewhere |
| One owner approver | Pause | Upgrade, approve code, list a coin |

The contract's rules stay underneath: proceeds go only to the user's wallet, only inside the signed
limit, never below the price floor. The enclave is a second wall and does not replace the first.

## Rejected

- **Only the key in the enclave.** A broken-into server could ask it to sign anything.
- **One permanent key kept with Seal.** It works, but adds key servers, a two-step load on each start
  and a secret that lives for years. Rule 2 does without it.
- **Adding each new key to the bot address's alias list.** Some lasting key would have to sign that.
- **Upgrading the live package.** `buy`, `sell` and `accept` change shape. On testnet a separate
  package leaves the live bot alone; users set a new limit when they move.

## Setting it up

1. **Build**: `enclave/build.sh` on any arm64 machine with Docker prints the fingerprint (PCR0-2).
2. **Publish** `move/weir`, put its IDs in `shared/deployment.ts`, build again, then run
   `move/weir/setup.sh` with the fingerprint. That approves the code, locks upgrades and opens trading.
3. **Machine**: one `m6g.large` with enclaves enabled, Amazon Linux 2023. Listed at $0.077 an hour in
   N. Virginia and $0.082 in Stockholm (2026-12-30), plus disk, address and traffic. Enclaves cost
   nothing extra. Spot was $0.018, and a restart costs users nothing, but new-style AWS projects block it.
4. **Start**: `enclave/host/setup.sh`. The host hands in four settings (bot token, database, link
   secret, gas key) and carries encrypted traffic to four addresses.
5. **Move over**: turn off the webhook, merge, and tell users to set a new limit.

## Tested

- Contract: 98 Move tests, among them wrong, zero and old measurements and early owner changes.
- `pnpm e2e:bot`, 55 checks on testnet: link, limit, buy, sell, cancel; a forged, altered, replayed and
  borrowed button; a wallet moved to another chat in the database; a stranger's key; a restart with a
  new key and the same limit; an owner change that users hear about and can't be made early. Two parts
  are stand-ins (`scripts/standin.ts`): the hardware proof and Telegram.
- Image: refuses to start outside a Nitro machine. Two builds from scratch gave the same fingerprint
  (2026-12-30, with the builder pinned; before that they differed).
- Real hardware, `m6g.large` in eu-north-1, with a test image for another Telegram bot: before its
  fingerprint was approved the contract refused it (`EWrongCode`); after, it accepted the key the
  enclave made (transaction CPEsczvNXbnENfSAJ24uzwLbJkL2udHLg2Sa6YYN5MWZ). Killed, it came back by itself
  with a new key and was accepted again.

- A person's first trade through the real enclave, 2026-12-30: linked and set a limit from Telegram,
  then bought 37 DEEP for 0.98846 SUI, fee included (9YHmxHK5vQfxvPP6Rk5A5XKWxaRq47ZxYRopjsFTYwBr).
  Signed by the enclave's ML-DSA-65 key; the gas account paid the network fee. The contract is open on
  testnet (8dayyXdSUWzwvB95M5zkd6teaQkRKwe2AvEa6CFbdEkb, 10-minute wait on changes). The test pages are
  at weir-test.vercel.app, a Vercel project of their own.

## Still open

- A sell and a cancel from the real enclave.
- The contract's approved fingerprint is the test image's. The real image needs approving before launch.
- A restart in the middle of a trade.
- `pnpm e2e:pq` is moved to the enclave loop but not rerun.
- An outside review before mainnet.

## Not solved by this

- Users trust Amazon's Nitro hardware and Telegram's delivery of messages.
- Post-quantum: the trading key would be ML-DSA-65, but Amazon signs attestations with ECDSA P-384, so
  the whole setup could not be called post-quantum.
- Mysten's Nautilus template says it is unaudited and a starting point.
- Trades stop while the enclave is down. Funds stay in users' wallets.

## Needs a decision

Who the 3 approvers are.

## Sources

`0x2::allowance` and `0x2::nitro_attestation` in MystenLabs/sui (testnet branch); docs.sui.io Nautilus
Design, Using Nautilus and Seal pages; MystenLabs/nautilus README and `enclave.move`; Telegram Bot API
`getUpdates`; aws-nitro-enclaves-nsm-api attestation document. Read 2026-12-29.
