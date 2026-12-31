/// Trading from Telegram under app-bound Sui allowances, by a bot that runs in a sealed enclave.
///
/// A user signs one transaction that proposes an allowance bound to `App` and passes it to
/// `accept`. From then on only the bot can use it, only through `buy` and `sell`: each spends from
/// the allowance, swaps on a listed DeepBook pool and sends the output straight back to the user's
/// address balance. The spend permit never leaves this module.
///
/// Nobody chooses the bot. `register_bot` takes the enclave's own hardware proof (an AWS Nitro
/// attestation): the bot is whatever address was made inside a machine running the approved code.
/// A restarted enclave has a new key; `follow_bot` points limits at it, and only ever at it.
///
/// Every trade must also clear a price floor (see `floor`).
///
/// ### Key Features:
///
/// - Limits have a lifetime cap, an end no more than 90 days out, and name the chat they are for.
/// - Only the proven bot trades, whatever a limit's spender still says.
/// - New enclave code, new markets and contract upgrades wait `delay_ms` in public first.
/// - Fee in SUI, capped at 1%, sent to the treasury; amounts are measured on chain.
/// - Pausing is immediate and has its own cap.
///
/// ### State Machine:
///
/// Setup → Live ⇄ Paused (nothing returns to Setup)
module weir::trade;

use std::string::String;
use std::type_name::{Self, TypeName};

use sui::allowance::{Self, Allowance, AllowanceProposal, AllowanceWithdrawal};
use sui::balance::Balance;
use sui::clock::Clock;
use sui::coin;
use sui::coin_registry::Currency;
use sui::event::emit;
use sui::nitro_attestation::NitroAttestationDocument;
use sui::package::{UpgradeCap, UpgradeReceipt, UpgradeTicket};
use sui::sui::SUI;
use sui::vec_map::{Self, VecMap};

use deepbook::pool::Pool;
use pyth::price_info::PriceInfoObject;
use token::deep::DEEP;

use weir::floor;

// === Structs ===

/// The app every allowance is bound to. Only this module can make its permits.
public struct App() has drop;

public struct Config has key {
    id: UID,
    version: u64,
    status: Status,
    /// The proven enclave's address. None until one registers, and after new code is approved.
    bot: Option<address>,
    /// When the bot's proof was made. A later one replaces it; an older one can't come back.
    proved_at_ms: u64,
    code: Option<Code>,
    treasury: address,
    fee_bps: u64,
    max_price_age_secs: u64,
    max_conf_bps: u64,
    markets: VecMap<ID, Market>,
    /// How long a change to code, markets or this package waits in public. Fixed after Setup.
    delay_ms: u64,
    next_change: u64,
    pending: VecMap<u64, Pending>,
    /// Held here, so an upgrade can only go through `authorize_upgrade`.
    upgrade_cap: Option<UpgradeCap>,
}

/// The approved enclave: the hashes of its image, kernel and application (PCR0, PCR1, PCR2).
public struct Code has copy, drop, store {
    pcr0: vector<u8>,
    pcr1: vector<u8>,
    pcr2: vector<u8>,
}

public struct Pending has copy, drop, store {
    change: Change,
    ready_at_ms: u64,
}

/// A pool the bot may trade on, keyed by pool ID, and the prices its trades are checked against.
public struct Market has copy, drop, store {
    base: TypeName,
    base_decimals: u8,
    base_feed: vector<u8>,
    sui_feed: vector<u8>,
    max_slippage_bps: u64,
}

public struct AdminCap has key, store {
    id: UID,
}

/// Can stop trading and nothing else.
public struct PauseCap has key, store {
    id: UID,
}

// === Enums ===

public enum Status has copy, drop, store {
    Setup,
    Live,
    Paused,
}

public enum Change has copy, drop, store {
    Code(Code),
    List(ID, Market),
    Upgrade(vector<u8>),
}

// === Events ===

public struct LimitSetEvent has copy, drop {
    funder: address,
    coin: TypeName,
    lifetime_cap: u256,
    expires_at_ms: u64,
    name: String,
}

public struct BotRegisteredEvent has copy, drop {
    bot: address,
    proved_at_ms: u64,
    pcr0: vector<u8>,
}

/// A change was queued. Users have until `ready_at_ms` to end their limits if they don't like it.
public struct ChangeQueuedEvent has copy, drop {
    number: u64,
    kind: String,
    ready_at_ms: u64,
}

public struct ChangeAppliedEvent has copy, drop {
    number: u64,
    kind: String,
}

public struct ChangeDroppedEvent has copy, drop {
    number: u64,
}

public struct BoughtEvent has copy, drop {
    funder: address,
    allowance_id: ID,
    pool_id: ID,
    base: TypeName,
    sui_spent: u64,
    fee: u64,
    sui_refunded: u64,
    base_received: u64,
    floor: u64,
}

public struct SoldEvent has copy, drop {
    funder: address,
    allowance_id: ID,
    pool_id: ID,
    base: TypeName,
    base_spent: u64,
    base_refunded: u64,
    sui_gross: u64,
    fee: u64,
    sui_received: u64,
    floor: u64,
}

public struct ConfigChangedEvent has copy, drop {
    live: bool,
    bot: Option<address>,
    treasury: address,
    fee_bps: u64,
    max_price_age_secs: u64,
    max_conf_bps: u64,
    pools: vector<ID>,
    max_slippages_bps: vector<u64>,
}

// === Constants ===

const VERSION: u64 = 1;
const BPS: u64 = 10_000;
const MAX_FEE_BPS: u64 = 100;
const DEFAULT_FEE_BPS: u64 = 50;
const MAX_LIMIT_MS: u64 = 90 * 86_400_000;
const SUI_DECIMALS: u8 = 9;
const FEED_LENGTH: u64 = 32;
/// The most slippage a market may allow. Mainnet markets should sit near 1%; the cap exists
/// because a testnet pool can be far from the real price.
const MAX_SLIPPAGE_BPS: u64 = 5_000;
const DEFAULT_PRICE_AGE_SECS: u64 = 60;
const MAX_PRICE_AGE_SECS: u64 = 300;
const DEFAULT_CONF_BPS: u64 = 100;
const MAX_CONF_BPS: u64 = 500;
const DEFAULT_DELAY_MS: u64 = 7 * 86_400_000;
const MIN_DELAY_MS: u64 = 60_000;
const MAX_DELAY_MS: u64 = 30 * 86_400_000;
/// A change not made within this long of being ready has to be queued, and waited for, again.
const CHANGE_WINDOW_MS: u64 = 14 * 86_400_000;
const MAX_PENDING: u64 = 16;
/// How old a proof may be, and how far its clock may run ahead of the chain's.
const MAX_PROOF_AGE_MS: u64 = 300_000;
const MAX_PROOF_LEAD_MS: u64 = 60_000;
const PCR_LENGTH: u64 = 48;
const ADDRESS_LENGTH: u64 = 32;
/// A limit's name is this, then 64 characters of hex: the SHA-256 of the chat ID and a salt.
const NAME_PREFIX: vector<u8> = b"Weir chat ";
const NAME_LENGTH: u64 = 74;

// === Errors ===
// State errors (10-19)
#[error(code = 10)]
const EPaused: vector<u8> = b"Trading is paused";
#[error(code = 11)]
const EWrongVersion: vector<u8> = b"Config belongs to a different package version";
#[error(code = 12)]
const ENothingToMigrate: vector<u8> = b"Config is already at this version";
#[error(code = 13)]
const ENotSetup: vector<u8> = b"Only possible before trading first opens";
#[error(code = 14)]
const ESetupUnfinished: vector<u8> = b"Trading opens only with approved code, a market and locked upgrades";
#[error(code = 15)]
const ENoBot: vector<u8> = b"No enclave has proved itself yet";
#[error(code = 16)]
const EStillSetup: vector<u8> = b"Trading has not opened yet";

// Validation errors (20-29)
#[error(code = 20)]
const EWrongSpender: vector<u8> = b"The limit's spender is not the bot";
#[error(code = 21)]
const ENoLifetimeCap: vector<u8> = b"A limit needs a total cap";
#[error(code = 22)]
const ENoExpiry: vector<u8> = b"A limit needs an end date";
#[error(code = 23)]
const EAlreadyExpired: vector<u8> = b"The limit's end date has passed";
#[error(code = 24)]
const ETooLong: vector<u8> = b"A limit can last at most 90 days";
#[error(code = 25)]
const EBadFeed: vector<u8> = b"A Pyth feed ID is 32 bytes";
#[error(code = 26)]
const EBadCode: vector<u8> = b"Enclave measurements are 48 bytes each and not all zero";
#[error(code = 27)]
const EBadProof: vector<u8> = b"The proof does not carry a bot address";
#[error(code = 28)]
const EBadName: vector<u8> = b"The limit does not name a chat";
#[error(code = 29)]
const EBadDelay: vector<u8> = b"The wait must be 1 minute to 30 days";

// Constraint errors (30-39)
#[error(code = 30)]
const EPoolNotAllowed: vector<u8> = b"This pool is not a listed market";
#[error(code = 31)]
const ETooLittleOut: vector<u8> = b"The trade would return less than the minimum";
#[error(code = 32)]
const EFeeTooHigh: vector<u8> = b"Fee is above 1%";
#[error(code = 33)]
const EBelowFloor: vector<u8> = b"The trade would return less than the oracle price allows";
#[error(code = 34)]
const ESlippageTooHigh: vector<u8> = b"A market's slippage can be at most 50%";
#[error(code = 35)]
const EBadPriceRules: vector<u8> = b"Price age must be 1 to 300 seconds, confidence 1 to 500 bps";
#[error(code = 36)]
const EWrongCode: vector<u8> = b"The enclave is not running the approved code";
#[error(code = 37)]
const EProofTooOld: vector<u8> = b"The proof is too old, from the future, or older than the last one";
#[error(code = 38)]
const ENotBot: vector<u8> = b"Only the proven bot can trade";
#[error(code = 39)]
const ETooEarly: vector<u8> = b"This change is still waiting";
#[error(code = 40)]
const ETooLate: vector<u8> = b"This change waited too long and has to be queued again";
#[error(code = 41)]
const ETooManyPending: vector<u8> = b"Too many changes are waiting";
// Reference errors (50-59)
#[error(code = 50)]
const ENoChange: vector<u8> = b"No such change is waiting";
#[error(code = 51)]
const EWrongUpgradeCap: vector<u8> = b"This is not the package's own upgrade cap";
#[error(code = 52)]
const EWrongKind: vector<u8> = b"This change is made with the other function";

// === Init ===

fun init(ctx: &mut TxContext) {
    transfer::share_object(Config {
        id: object::new(ctx),
        version: VERSION,
        status: Status::Setup,
        bot: option::none(),
        proved_at_ms: 0,
        code: option::none(),
        treasury: ctx.sender(),
        fee_bps: DEFAULT_FEE_BPS,
        max_price_age_secs: DEFAULT_PRICE_AGE_SECS,
        max_conf_bps: DEFAULT_CONF_BPS,
        markets: vec_map::empty(),
        delay_ms: DEFAULT_DELAY_MS,
        next_change: 0,
        pending: vec_map::empty(),
        upgrade_cap: option::none(),
    });
    transfer::public_transfer(AdminCap { id: object::new(ctx) }, ctx.sender());
    transfer::public_transfer(PauseCap { id: object::new(ctx) }, ctx.sender());
}

// === Public Functions ===

/// Makes the enclave that produced `document` the bot. Anyone may call this: the document is signed
/// by the hardware and says which code runs inside and which address that code made for itself.
/// Get one from `0x2::nitro_attestation::load_nitro_attestation` in the same transaction.
public fun register_bot(self: &mut Config, document: NitroAttestationDocument, clock: &Clock) {
    let mut code = Code { pcr0: vector[], pcr1: vector[], pcr2: vector[] };
    document.pcrs().do_ref!(|entry| {
        if (entry.index() == 0) code.pcr0 = *entry.value()
        else if (entry.index() == 1) code.pcr1 = *entry.value()
        else if (entry.index() == 2) code.pcr2 = *entry.value();
    });
    self.register(code, (*document.user_data()).destroy_or!(vector[]), *document.timestamp(), clock);
}

/// Points a limit at the current bot after an enclave restart. Anyone may call this: the bot is the
/// only address it can choose, and nothing else about the limit changes.
public fun follow_bot<T>(self: &Config, allowance: &mut Allowance<T>) {
    self.assert_version();
    assert!(self.bot.is_some(), ENoBot);
    allowance.rotate_spender(allowance::settings_permit(internal::permit<App>()), *self.bot.borrow());
}

/// Turns the user's proposal into a live allowance bound to `App`.
/// Call in the same transaction as `0x2::allowance::propose_for_app<Balance<C>, App>`.
public fun accept<C>(
    config: &Config,
    proposal: AllowanceProposal<Balance<C>>,
    clock: &Clock,
    ctx: &mut TxContext,
) {
    config.assert_live();
    let settings = proposal.settings();
    assert!(config.bot.is_some(), ENoBot);
    assert!(settings.spender() == config.bot, EWrongSpender);
    let name = *settings.name();
    assert!(is_chat_name(&name), EBadName);
    assert!(settings.lifetime_cap().is_some(), ENoLifetimeCap);
    assert!(settings.expiration_timestamp_ms().is_some(), ENoExpiry);
    let funder = settings.funder();
    let lifetime_cap = settings.lifetime_cap().destroy_some();
    let expires_at_ms = settings.expiration_timestamp_ms().destroy_some();
    let now = clock.timestamp_ms();
    assert!(expires_at_ms > now, EAlreadyExpired);
    assert!(expires_at_ms - now <= MAX_LIMIT_MS, ETooLong);
    allowance::issue(proposal, allowance::settings_permit(internal::permit<App>()), ctx);
    emit(LimitSetEvent {
        funder,
        coin: type_name::with_defining_ids<C>(),
        lifetime_cap,
        expires_at_ms,
        name,
    });
}

/// Spends SUI from the limit, buys `Base` on a listed `Pool<Base, SUI>` and sends it to the
/// funder. Unfilled SUI goes back to the funder too. Aborts unless the `Base` received is worth
/// at least the SUI swapped at the oracle prices, less the market's slippage.
public fun buy<Base>(
    config: &Config,
    allowance: &mut Allowance<Balance<SUI>>,
    withdrawal: AllowanceWithdrawal<Balance<SUI>>,
    pool: &mut Pool<Base, SUI>,
    base_price: &PriceInfoObject,
    sui_price: &PriceInfoObject,
    min_base_out: u64,
    clock: &Clock,
    ctx: &mut TxContext,
) {
    config.assert_bot(ctx);
    let pool_id = pool.id();
    let market = config.market(pool_id);
    let base_usd = config.price(base_price, &market.base_feed, clock);
    let sui_usd = config.price(sui_price, &market.sui_feed, clock);
    let funder = allowance.settings().funder();
    let allowance_id = object::id(allowance);

    let mut sui_in = spend(allowance, withdrawal, clock, ctx);
    let sui_spent = sui_in.value();
    let fee = config.take_fee(&mut sui_in);
    let sui_offered = sui_in.value();

    let (base_out, sui_left, deep_left) = pool.swap_exact_quote_for_base(
        coin::from_balance(sui_in, ctx),
        coin::zero<DEEP>(ctx),
        min_base_out,
        clock,
        ctx,
    );
    deep_left.destroy_zero();
    let base_received = base_out.value();
    assert!(base_received > 0 && base_received >= min_base_out, ETooLittleOut);
    let sui_refunded = sui_left.value();
    let floor = floor::less_slippage(
        floor::fair_out(
            sui_offered - sui_refunded,
            &sui_usd,
            SUI_DECIMALS,
            &base_usd,
            market.base_decimals,
        ),
        market.max_slippage_bps,
    );
    assert!(base_received >= floor, EBelowFloor);

    base_out.send_funds(funder);
    if (sui_refunded > 0) sui_left.send_funds(funder) else sui_left.destroy_zero();

    emit(BoughtEvent {
        funder,
        allowance_id,
        pool_id,
        base: type_name::with_defining_ids<Base>(),
        sui_spent,
        fee,
        sui_refunded,
        base_received,
        floor,
    });
}

/// Spends `Base` from the limit, sells it on a listed `Pool<Base, SUI>` and sends the SUI
/// (after the fee) to the funder. `min_sui_out` is what the funder receives after the fee.
/// Aborts unless the SUI the sale fetched, before the fee, is worth at least the `Base` sold at
/// the oracle prices, less the market's slippage.
public fun sell<Base>(
    config: &Config,
    allowance: &mut Allowance<Balance<Base>>,
    withdrawal: AllowanceWithdrawal<Balance<Base>>,
    pool: &mut Pool<Base, SUI>,
    base_price: &PriceInfoObject,
    sui_price: &PriceInfoObject,
    min_sui_out: u64,
    clock: &Clock,
    ctx: &mut TxContext,
) {
    config.assert_bot(ctx);
    let pool_id = pool.id();
    let market = config.market(pool_id);
    let base_usd = config.price(base_price, &market.base_feed, clock);
    let sui_usd = config.price(sui_price, &market.sui_feed, clock);
    let funder = allowance.settings().funder();
    let allowance_id = object::id(allowance);

    let base_in = spend(allowance, withdrawal, clock, ctx);
    let base_spent = base_in.value();

    let (base_left, sui_out, deep_left) = pool.swap_exact_base_for_quote(
        coin::from_balance(base_in, ctx),
        coin::zero<DEEP>(ctx),
        min_sui_out,
        clock,
        ctx,
    );
    deep_left.destroy_zero();
    let base_refunded = base_left.value();
    let mut sui_bal = sui_out.into_balance();
    let sui_gross = sui_bal.value();
    let floor = floor::less_slippage(
        floor::fair_out(
            base_spent - base_refunded,
            &base_usd,
            market.base_decimals,
            &sui_usd,
            SUI_DECIMALS,
        ),
        market.max_slippage_bps,
    );
    assert!(sui_gross >= floor, EBelowFloor);
    let fee = config.take_fee(&mut sui_bal);
    let sui_received = sui_bal.value();
    assert!(sui_received > 0 && sui_received >= min_sui_out, ETooLittleOut);

    sui_bal.send_funds(funder);
    if (base_refunded > 0) base_left.send_funds(funder) else base_left.destroy_zero();

    emit(SoldEvent {
        funder,
        allowance_id,
        pool_id,
        base: type_name::with_defining_ids<Base>(),
        base_spent,
        base_refunded,
        sui_gross,
        fee,
        sui_received,
        floor,
    });
}

// === Admin Functions ===

public fun set_delay(self: &mut Config, _: &AdminCap, delay_ms: u64) {
    self.assert_setup();
    assert!(delay_ms >= MIN_DELAY_MS && delay_ms <= MAX_DELAY_MS, EBadDelay);
    self.delay_ms = delay_ms;
}

/// Gives this package's upgrade cap to the config for good.
public fun lock_upgrades(self: &mut Config, _: &AdminCap, cap: UpgradeCap) {
    self.assert_setup();
    let package = type_name::with_defining_ids<App>().address_string();
    assert!(cap.package().to_address().to_ascii_string() == package, EWrongUpgradeCap);
    self.upgrade_cap.fill(cap);
}

/// Opens trading for the first time. From here on every change that matters has to wait.
public fun open(self: &mut Config, _: &AdminCap) {
    self.assert_setup();
    assert!(
        self.code.is_some() && !self.markets.is_empty() && self.upgrade_cap.is_some(),
        ESetupUnfinished,
    );
    self.status = Status::Live;
    self.emit_changed();
}

public fun pause(self: &mut Config, _: &PauseCap) {
    self.assert_opened();
    self.status = Status::Paused;
    self.emit_changed();
}

public fun resume(self: &mut Config, _: &AdminCap) {
    self.assert_opened();
    self.status = Status::Live;
    self.emit_changed();
}

/// Approves the enclave code with these measurements: at once in Setup, after the wait later.
public fun approve_code(
    self: &mut Config,
    _: &AdminCap,
    pcr0: vector<u8>,
    pcr1: vector<u8>,
    pcr2: vector<u8>,
    clock: &Clock,
) {
    let code = Code { pcr0, pcr1, pcr2 };
    // A debug enclave, which its host can read, reports zeros.
    assert!(is_measurement(&pcr0) && is_measurement(&pcr1) && is_measurement(&pcr2), EBadCode);
    self.queue(Change::Code(code), clock);
}

public fun propose_upgrade(self: &mut Config, _: &AdminCap, digest: vector<u8>, clock: &Clock) {
    self.assert_opened();
    self.queue(Change::Upgrade(digest), clock);
}

/// Makes a code or market change whose wait is over.
public fun apply(self: &mut Config, _: &AdminCap, number: u64, clock: &Clock) {
    let change = self.take_ready(number, clock);
    assert!(!is_upgrade(&change), EWrongKind);
    self.make(change);
    emit(ChangeAppliedEvent { number, kind: kind(&change) });
}

/// The ticket for an upgrade whose wait is over. Finish with `commit_upgrade`.
public fun authorize_upgrade(
    self: &mut Config,
    _: &AdminCap,
    number: u64,
    clock: &Clock,
): UpgradeTicket {
    let change = self.take_ready(number, clock);
    match (change) {
        Change::Upgrade(digest) => {
            emit(ChangeAppliedEvent { number, kind: kind(&change) });
            let cap = self.upgrade_cap.borrow_mut();
            let policy = cap.policy();
            cap.authorize(policy, digest)
        },
        _ => abort EWrongKind,
    }
}

public fun commit_upgrade(self: &mut Config, receipt: UpgradeReceipt) {
    self.upgrade_cap.borrow_mut().commit(receipt);
}

public fun drop_change(self: &mut Config, _: &AdminCap, number: u64) {
    assert!(self.pending.contains(&number), ENoChange);
    self.pending.remove(&number);
    emit(ChangeDroppedEvent { number });
}

public fun set_treasury(self: &mut Config, _: &AdminCap, treasury: address) {
    self.assert_version();
    self.treasury = treasury;
    self.emit_changed();
}

public fun set_fee(self: &mut Config, _: &AdminCap, fee_bps: u64) {
    self.assert_version();
    assert!(fee_bps <= MAX_FEE_BPS, EFeeTooHigh);
    self.fee_bps = fee_bps;
    self.emit_changed();
}

/// Lists `pool` as a market, or replaces its listing: at once in Setup, after the wait later.
/// `Base`'s decimals are read from its
/// `Currency` rather than typed in: a wrong value would move the floor by a power of ten.
/// Feeds are Pyth price feed IDs for `Base`/USD and SUI/USD, without the 0x.
public fun list_market<Base>(
    self: &mut Config,
    _: &AdminCap,
    pool: &Pool<Base, SUI>,
    currency: &Currency<Base>,
    base_feed: vector<u8>,
    sui_feed: vector<u8>,
    max_slippage_bps: u64,
    clock: &Clock,
) {
    assert!(base_feed.length() == FEED_LENGTH && sui_feed.length() == FEED_LENGTH, EBadFeed);
    assert!(max_slippage_bps <= MAX_SLIPPAGE_BPS, ESlippageTooHigh);
    let market = Market {
        base: type_name::with_defining_ids<Base>(),
        base_decimals: currency.decimals(),
        base_feed,
        sui_feed,
        max_slippage_bps,
    };
    self.queue(Change::List(pool.id(), market), clock);
}

public fun delist_market(self: &mut Config, _: &AdminCap, pool_id: ID) {
    self.assert_version();
    self.markets.remove(&pool_id);
    self.emit_changed();
}

/// How old (seconds) and how uncertain (confidence over price, bps) an oracle price may be.
public fun set_price_rules(
    self: &mut Config,
    _: &AdminCap,
    max_price_age_secs: u64,
    max_conf_bps: u64,
) {
    self.assert_version();
    assert!(max_price_age_secs > 0 && max_price_age_secs <= MAX_PRICE_AGE_SECS, EBadPriceRules);
    assert!(max_conf_bps > 0 && max_conf_bps <= MAX_CONF_BPS, EBadPriceRules);
    self.max_price_age_secs = max_price_age_secs;
    self.max_conf_bps = max_conf_bps;
    self.emit_changed();
}

public fun migrate(self: &mut Config, _: &AdminCap) {
    assert!(self.version < VERSION, ENothingToMigrate);
    self.version = VERSION;
    self.emit_changed();
}

// === View Functions ===

public fun is_live(self: &Config): bool {
    match (&self.status) {
        Status::Live => true,
        _ => false,
    }
}

public fun is_setup(self: &Config): bool {
    match (&self.status) {
        Status::Setup => true,
        _ => false,
    }
}

public fun bot(self: &Config): Option<address> { self.bot }

public fun proved_at_ms(self: &Config): u64 { self.proved_at_ms }

public fun code(self: &Config): Option<Code> { self.code }

public fun pcr0(self: &Code): vector<u8> { self.pcr0 }

public fun pcr1(self: &Code): vector<u8> { self.pcr1 }

public fun pcr2(self: &Code): vector<u8> { self.pcr2 }

public fun delay_ms(self: &Config): u64 { self.delay_ms }

public fun pending(self: &Config): vector<u64> { self.pending.keys() }

public fun ready_at_ms(self: &Config, number: u64): u64 { self.pending.get(&number).ready_at_ms }

public fun has_locked_upgrades(self: &Config): bool { self.upgrade_cap.is_some() }

public fun treasury(self: &Config): address { self.treasury }

public fun fee_bps(self: &Config): u64 { self.fee_bps }

public fun max_price_age_secs(self: &Config): u64 { self.max_price_age_secs }

public fun max_conf_bps(self: &Config): u64 { self.max_conf_bps }

public fun pools(self: &Config): vector<ID> { self.markets.keys() }

public fun max_slippage_bps(self: &Config, pool_id: ID): u64 {
    self.market(pool_id).max_slippage_bps
}

public fun base_decimals(self: &Config, pool_id: ID): u8 { self.market(pool_id).base_decimals }

public fun fee_for(amount: u64, fee_bps: u64): u64 {
    ((amount as u128) * (fee_bps as u128) / (BPS as u128)) as u64
}

// === Private Functions ===

fun register(self: &mut Config, code: Code, bot: vector<u8>, proved_at_ms: u64, clock: &Clock) {
    self.assert_version();
    assert!(self.code.contains(&code), EWrongCode);
    assert!(bot.length() == ADDRESS_LENGTH, EBadProof);
    let now = clock.timestamp_ms();
    assert!(
        proved_at_ms > self.proved_at_ms
            && proved_at_ms <= now + MAX_PROOF_LEAD_MS
            && proved_at_ms + MAX_PROOF_AGE_MS >= now,
        EProofTooOld,
    );
    let bot = sui::address::from_bytes(bot);
    self.bot = option::some(bot);
    self.proved_at_ms = proved_at_ms;
    emit(BotRegisteredEvent { bot, proved_at_ms, pcr0: code.pcr0 });
}

/// In Setup nobody has a limit yet, so changes are made at once.
fun queue(self: &mut Config, change: Change, clock: &Clock) {
    self.assert_version();
    if (self.is_setup()) return self.make(change);
    assert!(self.pending.length() < MAX_PENDING, ETooManyPending);
    let number = self.next_change;
    let ready_at_ms = clock.timestamp_ms() + self.delay_ms;
    self.next_change = number + 1;
    self.pending.insert(number, Pending { change, ready_at_ms });
    emit(ChangeQueuedEvent { number, kind: kind(&change), ready_at_ms });
}

fun take_ready(self: &mut Config, number: u64, clock: &Clock): Change {
    self.assert_version();
    assert!(self.pending.contains(&number), ENoChange);
    let (_, Pending { change, ready_at_ms }) = self.pending.remove(&number);
    let now = clock.timestamp_ms();
    assert!(now >= ready_at_ms, ETooEarly);
    assert!(now <= ready_at_ms + CHANGE_WINDOW_MS, ETooLate);
    change
}

fun make(self: &mut Config, change: Change) {
    match (change) {
        Change::Code(code) => {
            self.code = option::some(code);
            // The machine running the old code stops being the bot now, not when it is replaced.
            self.bot = option::none();
        },
        Change::List(pool_id, market) => {
            if (self.markets.contains(&pool_id)) { self.markets.remove(&pool_id); };
            self.markets.insert(pool_id, market);
        },
        Change::Upgrade(_) => abort EWrongKind,
    };
    self.emit_changed();
}

fun kind(change: &Change): String {
    match (change) {
        Change::Code(_) => b"code".to_string(),
        Change::List(_, _) => b"market".to_string(),
        Change::Upgrade(_) => b"upgrade".to_string(),
    }
}

fun is_upgrade(change: &Change): bool {
    match (change) {
        Change::Upgrade(_) => true,
        _ => false,
    }
}

fun is_measurement(pcr: &vector<u8>): bool {
    pcr.length() == PCR_LENGTH && pcr.any!(|byte| *byte != 0)
}

fun is_chat_name(name: &String): bool {
    let bytes = name.as_bytes();
    let prefix = NAME_PREFIX;
    let start = prefix.length();
    bytes.length() == NAME_LENGTH
        && vector::tabulate!(start, |i| bytes[i]) == prefix
        && vector::tabulate!(NAME_LENGTH - start, |i| bytes[start + i]).all!(
            |c| (*c >= 48 && *c <= 57) || (*c >= 97 && *c <= 102),
        )
}

fun spend<C>(
    allowance: &mut Allowance<Balance<C>>,
    withdrawal: AllowanceWithdrawal<Balance<C>>,
    clock: &Clock,
    ctx: &TxContext,
): Balance<C> {
    allowance.app_balance_spend(
        allowance::spend_permit(internal::permit<App>()),
        withdrawal,
        clock,
        ctx,
    )
}

fun market(self: &Config, pool_id: ID): Market {
    assert!(self.markets.contains(&pool_id), EPoolNotAllowed);
    *self.markets.get(&pool_id)
}

fun price(
    self: &Config,
    info: &PriceInfoObject,
    feed: &vector<u8>,
    clock: &Clock,
): pyth::price::Price {
    floor::read(info, feed, self.max_price_age_secs, self.max_conf_bps, clock)
}

fun take_fee<C>(self: &Config, from: &mut Balance<C>): u64 {
    let fee = fee_for(from.value(), self.fee_bps);
    if (fee > 0) from.split(fee).send_funds(self.treasury);
    fee
}

fun assert_version(self: &Config) {
    assert!(self.version == VERSION, EWrongVersion);
}

fun assert_live(self: &Config) {
    self.assert_version();
    assert!(self.is_live(), EPaused);
}

fun assert_setup(self: &Config) {
    self.assert_version();
    assert!(self.is_setup(), ENotSetup);
}

fun assert_opened(self: &Config) {
    self.assert_version();
    assert!(!self.is_setup(), EStillSetup);
}

/// A limit's spender alone is not enough: it may still name an enclave that was replaced.
fun assert_bot(self: &Config, ctx: &TxContext) {
    self.assert_live();
    assert!(self.bot.contains(&ctx.sender()), ENotBot);
}

fun emit_changed(self: &Config) {
    let pools = self.markets.keys();
    emit(ConfigChangedEvent {
        live: self.is_live(),
        bot: self.bot,
        treasury: self.treasury,
        fee_bps: self.fee_bps,
        max_price_age_secs: self.max_price_age_secs,
        max_conf_bps: self.max_conf_bps,
        pools,
        max_slippages_bps: pools.map_ref!(|id| self.markets.get(id).max_slippage_bps),
    });
}

// === Test Only ===

#[test_only]
public fun init_for_testing(ctx: &mut TxContext) {
    init(ctx);
}

#[test_only]
public fun spend_for_testing<C>(
    self: &Config,
    allowance: &mut Allowance<Balance<C>>,
    withdrawal: AllowanceWithdrawal<Balance<C>>,
    clock: &Clock,
    ctx: &TxContext,
): Balance<C> {
    self.assert_bot(ctx);
    spend(allowance, withdrawal, clock, ctx)
}

#[test_only]
public fun take_fee_for_testing<C>(self: &Config, from: &mut Balance<C>): u64 {
    self.take_fee(from)
}

#[test_only]
public fun register_for_testing(
    self: &mut Config,
    pcrs: vector<vector<u8>>,
    bot: vector<u8>,
    proved_at_ms: u64,
    clock: &Clock,
) {
    self.register(Code { pcr0: pcrs[0], pcr1: pcrs[1], pcr2: pcrs[2] }, bot, proved_at_ms, clock)
}

/// Opens trading without a real upgrade cap or enclave.
#[test_only]
public fun open_for_testing(self: &mut Config, bot: address) {
    self.bot = option::some(bot);
    self.status = Status::Live;
}

#[test_only]
public fun set_live_for_testing(self: &mut Config) { self.status = Status::Live; }

#[test_only]
public fun set_setup_for_testing(self: &mut Config) { self.status = Status::Setup; }

/// A test package's own address is zero, which `sui::package` reads as "already upgrading".
#[test_only]
public fun lock_any_upgrade_cap_for_testing(self: &mut Config, cap: UpgradeCap) {
    self.upgrade_cap.fill(cap);
}
