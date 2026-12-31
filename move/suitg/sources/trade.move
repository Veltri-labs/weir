/// Trading from Telegram under app-bound Sui allowances.
///
/// A user signs one transaction that proposes an allowance bound to `App` and passes it to
/// `accept`. From then on the bot (the allowance's spender) can move that user's funds only
/// through `buy` and `sell`: each spends from the allowance, swaps on a listed DeepBook pool and
/// sends the output straight back to the user's address balance. The spend permit never leaves
/// this module, so the bot key cannot withdraw funds directly.
///
/// Every trade must also clear a price floor (see `floor`): what the user gets back has to be
/// worth at least the Pyth value of what they spent, less the market's slippage. Whoever holds
/// the bot key can make a trade at most that much worse than the oracle price, and only inside
/// the limit the user signed.
///
/// ### Key Features:
///
/// - Limits must have a lifetime cap and an expiry no more than 90 days out.
/// - Only listed markets can be traded: a DeepBook pool, its two Pyth feeds and its slippage.
/// - Prices must be younger than `max_price_age_secs` and tighter than `max_conf_bps`.
/// - Fee in SUI, capped at 1%, sent to the treasury; amounts are measured on chain.
/// - The bot may charge a trade less than the set fee (`buy_with_fee`, `sell_with_fee`), never more.
/// - Admin can pause, and can rotate an allowance's spender only to the configured bot.
///
/// ### State Machine:
///
/// Paused ⇄ Live (starts Paused)
module suitg::trade;

use std::type_name::{Self, TypeName};

use sui::allowance::{Self, Allowance, AllowanceProposal, AllowanceWithdrawal};
use sui::balance::Balance;
use sui::clock::Clock;
use sui::coin;
use sui::coin_registry::Currency;
use sui::event::emit;
use sui::sui::SUI;
use sui::vec_map::{Self, VecMap};

use deepbook::pool::Pool;
use pyth::price_info::PriceInfoObject;
use token::deep::DEEP;

use suitg::floor;

// === Structs ===

/// The app every allowance is bound to. Only this module can make its permits.
public struct App() has drop;

public struct Config has key {
    id: UID,
    version: u64,
    status: Status,
    bot: address,
    treasury: address,
    fee_bps: u64,
    max_price_age_secs: u64,
    max_conf_bps: u64,
    markets: VecMap<ID, Market>,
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

// === Enums ===

public enum Status has copy, drop, store {
    Paused,
    Live,
}

// === Events ===

public struct LimitSetEvent has copy, drop {
    funder: address,
    coin: TypeName,
    lifetime_cap: u256,
    expires_at_ms: u64,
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
    bot: address,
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

// === Errors ===
// State errors (10-19)
#[error(code = 10)]
const EPaused: vector<u8> = b"Trading is paused";
#[error(code = 11)]
const EWrongVersion: vector<u8> = b"Config belongs to a different package version";
#[error(code = 12)]
const ENothingToMigrate: vector<u8> = b"Config is already at this version";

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

// === Init ===

fun init(ctx: &mut TxContext) {
    transfer::share_object(Config {
        id: object::new(ctx),
        version: VERSION,
        status: Status::Paused,
        bot: ctx.sender(),
        treasury: ctx.sender(),
        fee_bps: DEFAULT_FEE_BPS,
        max_price_age_secs: DEFAULT_PRICE_AGE_SECS,
        max_conf_bps: DEFAULT_CONF_BPS,
        markets: vec_map::empty(),
    });
    transfer::public_transfer(AdminCap { id: object::new(ctx) }, ctx.sender());
}

// === Public Functions ===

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
    assert!(settings.spender().contains(&config.bot), EWrongSpender);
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
    config.buy_with_fee(
        allowance,
        withdrawal,
        pool,
        base_price,
        sui_price,
        min_base_out,
        config.fee_bps,
        clock,
        ctx,
    );
}

/// `buy` at a lower fee. `fee_bps` above the set fee charges the set fee.
public fun buy_with_fee<Base>(
    config: &Config,
    allowance: &mut Allowance<Balance<SUI>>,
    withdrawal: AllowanceWithdrawal<Balance<SUI>>,
    pool: &mut Pool<Base, SUI>,
    base_price: &PriceInfoObject,
    sui_price: &PriceInfoObject,
    min_base_out: u64,
    fee_bps: u64,
    clock: &Clock,
    ctx: &mut TxContext,
) {
    config.assert_live();
    let pool_id = pool.id();
    let market = config.market(pool_id);
    let base_usd = config.price(base_price, &market.base_feed, clock);
    let sui_usd = config.price(sui_price, &market.sui_feed, clock);
    let funder = allowance.settings().funder();
    let allowance_id = object::id(allowance);

    let mut sui_in = spend(allowance, withdrawal, clock, ctx);
    let sui_spent = sui_in.value();
    let fee = config.take_fee(&mut sui_in, fee_bps);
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
    config.sell_with_fee(
        allowance,
        withdrawal,
        pool,
        base_price,
        sui_price,
        min_sui_out,
        config.fee_bps,
        clock,
        ctx,
    );
}

/// `sell` at a lower fee. `fee_bps` above the set fee charges the set fee.
public fun sell_with_fee<Base>(
    config: &Config,
    allowance: &mut Allowance<Balance<Base>>,
    withdrawal: AllowanceWithdrawal<Balance<Base>>,
    pool: &mut Pool<Base, SUI>,
    base_price: &PriceInfoObject,
    sui_price: &PriceInfoObject,
    min_sui_out: u64,
    fee_bps: u64,
    clock: &Clock,
    ctx: &mut TxContext,
) {
    config.assert_live();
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
    let fee = config.take_fee(&mut sui_bal, fee_bps);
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

public fun set_live(self: &mut Config, _: &AdminCap, live: bool) {
    self.assert_version();
    self.status = if (live) Status::Live else Status::Paused;
    self.emit_changed();
}

public fun set_bot(self: &mut Config, _: &AdminCap, bot: address) {
    self.assert_version();
    self.bot = bot;
    self.emit_changed();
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

/// Lists `pool` as a market, or replaces its listing. `Base`'s decimals are read from its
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
) {
    self.assert_version();
    assert!(base_feed.length() == FEED_LENGTH && sui_feed.length() == FEED_LENGTH, EBadFeed);
    assert!(max_slippage_bps <= MAX_SLIPPAGE_BPS, ESlippageTooHigh);
    let pool_id = pool.id();
    if (self.markets.contains(&pool_id)) { self.markets.remove(&pool_id); };
    self.markets.insert(
        pool_id,
        Market {
            base: type_name::with_defining_ids<Base>(),
            base_decimals: currency.decimals(),
            base_feed,
            sui_feed,
            max_slippage_bps,
        },
    );
    self.emit_changed();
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

/// Points an allowance at the configured bot, e.g. after the bot key is replaced.
public fun rotate_spender<T>(self: &Config, _: &AdminCap, allowance: &mut Allowance<T>) {
    self.assert_version();
    allowance::rotate_spender(allowance, allowance::settings_permit(internal::permit<App>()), self.bot);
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
        Status::Paused => false,
    }
}

public fun bot(self: &Config): address { self.bot }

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

fun take_fee<C>(self: &Config, from: &mut Balance<C>, fee_bps: u64): u64 {
    let fee = fee_for(from.value(), fee_bps.min(self.fee_bps));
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
    self.assert_live();
    spend(allowance, withdrawal, clock, ctx)
}

#[test_only]
public fun take_fee_for_testing<C>(self: &Config, from: &mut Balance<C>): u64 {
    self.take_fee(from, self.fee_bps)
}

#[test_only]
public fun bought_fee(event: &BoughtEvent): u64 { event.fee }

#[test_only]
public fun sold_fee(event: &SoldEvent): u64 { event.fee }
