#[test_only, allow(implicit_const_copy, deprecated_usage)]
module suitg::market_tests;

use std::unit_test::{assert_eq, destroy};

use sui::allowance::{Self, Allowance};
use sui::balance::{Self, Balance};
use sui::clock::{Self, Clock};
use sui::coin;
use sui::event;
use sui::coin_registry;
use sui::sui::SUI;
use sui::test_scenario::{Self as ts, Scenario};
use sui::test_utils;

use deepbook::balance_manager;
use deepbook::constants;
use deepbook::pool::{Self, Pool};
use deepbook::registry::{Self, Registry};
use token::deep::DEEP;

use pyth::i64;
use pyth::price::{Self, Price};
use pyth::price_feed;
use pyth::price_identifier;
use pyth::price_info::{Self, PriceInfoObject};

use suitg::trade::{Self, AdminCap, App, Config};

/// The coin traded against SUI: 6 decimals, priced at $0.01 while SUI is $0.50.
public struct MARKET_TESTS has drop {}

const ADMIN: address = @0xAD;
const BOT: address = @0xB07;
const FUNDER: address = @0xF;
const MAKER: address = @0x3A;
const NOW_MS: u64 = 1_000_000_000;
const NOW_SECS: u64 = 1_000_000;
const SUI_1: u64 = 1_000_000_000;
const COIN_1: u64 = 1_000_000;
/// 0.02 SUI per coin, in DeepBook's price units (quote units per base unit, times 10^9).
const FAIR: u64 = 20_000_000_000;
const SLIPPAGE_BPS: u64 = 200;
const COIN_FEED: vector<u8> = x"29bdd5248234e33bd93d3b81100b5fa32eaa5997843847e2c2cb16d7c6d9f7ff";
const SUI_FEED: vector<u8> = x"23d7315113f5b1d3ba7a83604c44b94d79f4fd69af77f804fc7f920a6dc65744";

// === Harness ===

/// A config pointed at BOT and live; a whitelisted (fee-free) DeepBook pool of the coin against
/// SUI, listed as a market with 2% slippage; FUNDER holding 10 SUI and 1,000 of the coin with a
/// 10 SUI buy limit and a 1,000-coin sell limit; MAKER quoting 1,000 each way around 0.02 SUI.
fun setup(ask: u64, bid: u64): (Scenario, Clock, ID) {
    let mut s = ts::begin(ADMIN);
    trade::init_for_testing(s.ctx());
    let mut clock = clock::create_for_testing(s.ctx());
    clock.set_for_testing(NOW_MS);
    let registry_id = registry::test_registry(s.ctx());
    balance::create_for_testing<SUI>(10 * SUI_1).send_funds(FUNDER);
    balance::create_for_testing<MARKET_TESTS>(1_000 * COIN_1).send_funds(FUNDER);

    s.next_tx(ADMIN);
    let mut registry = s.take_shared_by_id<Registry>(registry_id);
    let deepbook_cap = registry::get_admin_cap_for_testing(s.ctx());
    let pool_id = pool::create_pool_admin<MARKET_TESTS, SUI>(
        &mut registry,
        1_000_000,
        COIN_1,
        10 * COIN_1,
        true,
        false,
        &deepbook_cap,
        s.ctx(),
    );
    ts::return_shared(registry);
    destroy(deepbook_cap);
    admin_do!(&mut s, |config, cap| {
        config.set_bot(cap, BOT);
        config.set_live(cap, true);
    });

    list(&mut s, pool_id, SUI_FEED, SLIPPAGE_BPS);

    s.next_tx(MAKER);
    let mut pool = s.take_shared_by_id<Pool<MARKET_TESTS, SUI>>(pool_id);
    let mut bm = balance_manager::new(s.ctx());
    bm.deposit(coin::mint_for_testing<MARKET_TESTS>(1_000 * COIN_1, s.ctx()), s.ctx());
    bm.deposit(coin::mint_for_testing<SUI>(100 * SUI_1, s.ctx()), s.ctx());
    let proof = bm.generate_proof_as_owner(s.ctx());
    place(&mut pool, &mut bm, &proof, ask, 1_000 * COIN_1, false, &clock, s.ctx());
    place(&mut pool, &mut bm, &proof, bid, 1_000 * COIN_1, true, &clock, s.ctx());
    transfer::public_transfer(bm, MAKER);
    ts::return_shared(pool);

    s.next_tx(FUNDER);
    let config = s.take_shared<Config>();
    limit<SUI>(&config, 10 * SUI_1, &clock, s.ctx());
    limit<MARKET_TESTS>(&config, 1_000 * COIN_1, &clock, s.ctx());
    ts::return_shared(config);
    (s, clock, pool_id)
}

fun finish(s: Scenario, clock: Clock) {
    clock.destroy_for_testing();
    s.end();
}

macro fun admin_do($s: &mut Scenario, $f: |&mut Config, &AdminCap|) {
    let s = $s;
    s.next_tx(ADMIN);
    let mut config = s.take_shared<Config>();
    let cap = s.take_from_sender<AdminCap>();
    $f(&mut config, &cap);
    ts::return_shared(config);
    s.return_to_sender(cap);
}

/// Lists the pool, reading the coin's decimals from a `Currency` made the way a real coin is.
fun list(s: &mut Scenario, pool_id: ID, sui_feed: vector<u8>, slippage_bps: u64) {
    s.next_tx(ADMIN);
    let mut config = s.take_shared<Config>();
    let cap = s.take_from_sender<AdminCap>();
    let pool = s.take_shared_by_id<Pool<MARKET_TESTS, SUI>>(pool_id);
    let (init, treasury) = coin_registry::new_currency_with_otw(
        test_utils::create_one_time_witness<MARKET_TESTS>(),
        6,
        b"TEST".to_string(),
        b"Test coin".to_string(),
        b"".to_string(),
        b"".to_string(),
        s.ctx(),
    );
    let currency = coin_registry::unwrap_for_testing(init);
    config.list_market(&cap, &pool, &currency, COIN_FEED, sui_feed, slippage_bps);
    destroy(currency);
    destroy(treasury);
    ts::return_shared(pool);
    ts::return_shared(config);
    s.return_to_sender(cap);
}

fun limit<C>(config: &Config, cap: u64, clock: &Clock, ctx: &mut TxContext) {
    let proposal = allowance::propose_for_app<Balance<C>, App>(
        b"Weir".to_string(),
        BOT,
        option::some(cap as u256),
        option::none(),
        option::some(NOW_MS + 86_400_000),
        option::none(),
        ctx,
    );
    trade::accept(config, proposal, clock, ctx);
}

fun place(
    pool: &mut Pool<MARKET_TESTS, SUI>,
    bm: &mut deepbook::balance_manager::BalanceManager,
    proof: &deepbook::balance_manager::TradeProof,
    price: u64,
    quantity: u64,
    is_bid: bool,
    clock: &Clock,
    ctx: &TxContext,
) {
    pool.place_limit_order(
        bm,
        proof,
        0,
        constants::no_restriction(),
        constants::self_matching_allowed(),
        price,
        quantity,
        is_bid,
        true,
        constants::max_u64(),
        clock,
        ctx,
    );
}

/// `value * 10^-8` dollars, published `age_secs` ago, with confidence `conf`.
fun usd(value: u64, conf: u64, age_secs: u64): Price {
    price::new(i64::new(value, false), conf, i64::new(8, true), NOW_SECS - age_secs)
}

fun oracle(feed: vector<u8>, p: Price, ctx: &mut TxContext): PriceInfoObject {
    price_info::new_price_info_object_for_test(
        price_info::new_price_info(
            p.get_timestamp(),
            p.get_timestamp(),
            price_feed::new(price_identifier::from_byte_vec(feed), p, p),
        ),
        ctx,
    )
}

/// The coin at $0.01 and SUI at $0.50, both fresh.
fun fair_prices(ctx: &mut TxContext): (PriceInfoObject, PriceInfoObject) {
    (oracle(COIN_FEED, usd(1_000_000, 0, 0), ctx), oracle(SUI_FEED, usd(50_000_000, 0, 0), ctx))
}

/// The bot buys with `amount` of the funder's SUI limit, at the given oracle prices.
fun buy_with(
    s: &mut Scenario,
    clock: &Clock,
    pool_id: ID,
    amount: u64,
    min_out: u64,
    coin_price: PriceInfoObject,
    sui_price: PriceInfoObject,
) {
    s.next_tx(BOT);
    let config = s.take_shared<Config>();
    let mut alw = s.take_shared<Allowance<Balance<SUI>>>();
    let mut pool = s.take_shared_by_id<Pool<MARKET_TESTS, SUI>>(pool_id);
    let w = allowance::new_withdrawal_for_testing(
        object::id(&alw),
        ts::withdraw_balance_from_address<SUI>(FUNDER, amount),
    );
    trade::buy(&config, &mut alw, w, &mut pool, &coin_price, &sui_price, min_out, clock, s.ctx());
    destroy(coin_price);
    destroy(sui_price);
    ts::return_shared(pool);
    ts::return_shared(alw);
    ts::return_shared(config);
}

fun sell_with(
    s: &mut Scenario,
    clock: &Clock,
    pool_id: ID,
    amount: u64,
    min_out: u64,
    coin_price: PriceInfoObject,
    sui_price: PriceInfoObject,
) {
    s.next_tx(BOT);
    let config = s.take_shared<Config>();
    let mut alw = s.take_shared<Allowance<Balance<MARKET_TESTS>>>();
    let mut pool = s.take_shared_by_id<Pool<MARKET_TESTS, SUI>>(pool_id);
    let w = allowance::new_withdrawal_for_testing(
        object::id(&alw),
        ts::withdraw_balance_from_address<MARKET_TESTS>(FUNDER, amount),
    );
    trade::sell(&config, &mut alw, w, &mut pool, &coin_price, &sui_price, min_out, clock, s.ctx());
    destroy(coin_price);
    destroy(sui_price);
    ts::return_shared(pool);
    ts::return_shared(alw);
    ts::return_shared(config);
}

fun fair_buy(s: &mut Scenario, clock: &Clock, pool_id: ID, amount: u64) {
    let (coin_price, sui_price) = fair_prices(s.ctx());
    buy_with(s, clock, pool_id, amount, 0, coin_price, sui_price);
}

// === Honest trades ===

#[test]
fun test_buy_at_the_market_price() {
    let (mut s, clock, pool_id) = setup(FAIR, FAIR * 99 / 100);
    fair_buy(&mut s, &clock, pool_id, 10 * SUI_1);
    s.next_tx(ADMIN);
    // 9.95 SUI after the 0.5% fee buys 497 whole coins (1-coin lots); 0.01 SUI comes back.
    assert_eq!(ts::settled_balance<MARKET_TESTS>(FUNDER), 1_497 * COIN_1);
    assert_eq!(ts::settled_balance<SUI>(FUNDER), SUI_1 / 100);
    finish(s, clock);
}

#[test]
fun test_sell_at_the_market_price() {
    let (mut s, clock, pool_id) = setup(FAIR, FAIR * 99 / 100);
    let (coin_price, sui_price) = fair_prices(s.ctx());
    sell_with(&mut s, &clock, pool_id, 500 * COIN_1, 0, coin_price, sui_price);
    s.next_tx(ADMIN);
    // 500 coins at 0.0198 is 9.9 SUI; 0.5% fee leaves 9.8505.
    assert_eq!(ts::settled_balance<SUI>(FUNDER), 10 * SUI_1 + 9_850_500_000);
    assert_eq!(ts::settled_balance<MARKET_TESTS>(FUNDER), 500 * COIN_1);
    finish(s, clock);
}

#[test]
fun test_buy_with_the_book_inside_the_slippage() {
    // Asks 1.9% above the oracle price, under the market's 2%.
    let (mut s, clock, pool_id) = setup(FAIR * 1_019 / 1_000, FAIR * 99 / 100);
    fair_buy(&mut s, &clock, pool_id, 10 * SUI_1);
    finish(s, clock);
}

// === A lower fee, never a higher one ===

/// Buys with 10 SUI, then sells 500 coins, both asking for `fee_bps`. Returns what the treasury got.
fun fees_at(fee_bps: u64): (u64, u64) {
    let (mut s, clock, pool_id) = setup(FAIR, FAIR * 99 / 100);
    s.next_tx(BOT);
    let config = s.take_shared<Config>();
    let mut pool = s.take_shared_by_id<Pool<MARKET_TESTS, SUI>>(pool_id);
    let (coin_price, sui_price) = fair_prices(s.ctx());

    let mut alw = s.take_shared<Allowance<Balance<SUI>>>();
    let w = allowance::new_withdrawal_for_testing(
        object::id(&alw),
        ts::withdraw_balance_from_address<SUI>(FUNDER, 10 * SUI_1),
    );
    trade::buy_with_fee(&config, &mut alw, w, &mut pool, &coin_price, &sui_price, 0, fee_bps, &clock, s.ctx());
    ts::return_shared(alw);
    let bought = event::events_by_type<trade::BoughtEvent>();

    let mut alw = s.take_shared<Allowance<Balance<MARKET_TESTS>>>();
    let w = allowance::new_withdrawal_for_testing(
        object::id(&alw),
        ts::withdraw_balance_from_address<MARKET_TESTS>(FUNDER, 500 * COIN_1),
    );
    trade::sell_with_fee(&config, &mut alw, w, &mut pool, &coin_price, &sui_price, 0, fee_bps, &clock, s.ctx());
    ts::return_shared(alw);
    let sold = event::events_by_type<trade::SoldEvent>();

    destroy(coin_price);
    destroy(sui_price);
    ts::return_shared(pool);
    ts::return_shared(config);
    finish(s, clock);
    (bought[0].bought_fee(), sold[0].sold_fee())
}

#[test]
fun test_the_bot_can_charge_half_the_fee() {
    let (buy, sell) = fees_at(25);
    // 0.25% of 10 SUI, and of the 9.9 SUI the sale fetched.
    assert_eq!(buy, 25_000_000);
    assert_eq!(sell, 24_750_000);
}

#[test]
fun test_the_bot_can_charge_nothing() {
    let (buy, sell) = fees_at(0);
    assert_eq!(buy, 0);
    assert_eq!(sell, 0);
}

#[test]
fun test_the_bot_cannot_raise_the_fee() {
    let (buy, sell) = fees_at(18_446_744_073_709_551_615);
    // The set 0.5%, whatever it asks for.
    assert_eq!(buy, 50_000_000);
    assert_eq!(sell, 49_500_000);
}

// === The attack: whoever holds the bot key moves the book, then trades the user into it ===

#[test, expected_failure(abort_code = trade::EBelowFloor)]
fun test_drill_buy_into_a_pushed_book_aborts() {
    let (mut s, clock, pool_id) = setup(FAIR, FAIR * 99 / 100);
    s.next_tx(BOT);
    let config = s.take_shared<Config>();
    let mut alw = s.take_shared<Allowance<Balance<SUI>>>();
    let mut pool = s.take_shared_by_id<Pool<MARKET_TESTS, SUI>>(pool_id);
    // 1. Buy out every fair offer.
    let (bought, _sui_left, _deep_left) = pool.swap_exact_quote_for_base(
        coin::mint_for_testing<SUI>(20 * SUI_1, s.ctx()),
        coin::zero<DEEP>(s.ctx()),
        0,
        &clock,
        s.ctx(),
    );
    // 2. Offer 100 coins at ten times the price.
    let mut abm = balance_manager::new(s.ctx());
    abm.deposit(bought, s.ctx());
    let proof = abm.generate_proof_as_owner(s.ctx());
    place(&mut pool, &mut abm, &proof, 10 * FAIR, 100 * COIN_1, false, &clock, s.ctx());
    // 3. Spend the user's whole limit into that offer, accepting any price. On the contract
    // without the floor this leaves the user 49 coins (0.98 SUI of value) for 10 SUI, and the
    // attacker collects 9.8 SUI.
    let (coin_price, sui_price) = fair_prices(s.ctx());
    let w = allowance::new_withdrawal_for_testing(
        object::id(&alw),
        ts::withdraw_balance_from_address<SUI>(FUNDER, 10 * SUI_1),
    );
    trade::buy(&config, &mut alw, w, &mut pool, &coin_price, &sui_price, 0, &clock, s.ctx());
    abort 0
}

#[test, expected_failure(abort_code = trade::EBelowFloor)]
fun test_drill_sell_into_a_pulled_book_aborts() {
    let (mut s, clock, pool_id) = setup(FAIR, FAIR * 99 / 100);
    s.next_tx(BOT);
    let config = s.take_shared<Config>();
    let mut alw = s.take_shared<Allowance<Balance<MARKET_TESTS>>>();
    let mut pool = s.take_shared_by_id<Pool<MARKET_TESTS, SUI>>(pool_id);
    // 1. Sell into every fair bid.
    let (_coin_left, sui_got, _deep_left) = pool.swap_exact_base_for_quote(
        coin::mint_for_testing<MARKET_TESTS>(1_000 * COIN_1, s.ctx()),
        coin::zero<DEEP>(s.ctx()),
        0,
        &clock,
        s.ctx(),
    );
    // 2. Bid for the user's coins at a tenth of the price.
    let mut abm = balance_manager::new(s.ctx());
    abm.deposit(sui_got, s.ctx());
    let proof = abm.generate_proof_as_owner(s.ctx());
    place(&mut pool, &mut abm, &proof, FAIR / 10, 1_000 * COIN_1, true, &clock, s.ctx());
    // 3. Sell 500 of the user's coins into that bid, accepting any price.
    let (coin_price, sui_price) = fair_prices(s.ctx());
    let w = allowance::new_withdrawal_for_testing(
        object::id(&alw),
        ts::withdraw_balance_from_address<MARKET_TESTS>(FUNDER, 500 * COIN_1),
    );
    trade::sell(&config, &mut alw, w, &mut pool, &coin_price, &sui_price, 0, &clock, s.ctx());
    abort 0
}

// === The floor's edges ===

#[test, expected_failure(abort_code = trade::EBelowFloor)]
fun test_buy_with_the_book_past_the_slippage_aborts() {
    // An honest book 3% above the oracle is still more than the market's 2%.
    let (mut s, clock, pool_id) = setup(FAIR * 103 / 100, FAIR * 99 / 100);
    fair_buy(&mut s, &clock, pool_id, 10 * SUI_1);
    abort 0
}

#[test]
fun test_a_wider_market_takes_the_same_book() {
    let (mut s, clock, pool_id) = setup(FAIR * 103 / 100, FAIR * 99 / 100);
    list(&mut s, pool_id, SUI_FEED, 400);
    fair_buy(&mut s, &clock, pool_id, 10 * SUI_1);
    finish(s, clock);
}

#[test, expected_failure(abort_code = trade::EBelowFloor)]
fun test_sell_with_the_book_past_the_slippage_aborts() {
    let (mut s, clock, pool_id) = setup(FAIR, FAIR * 97 / 100);
    let (coin_price, sui_price) = fair_prices(s.ctx());
    sell_with(&mut s, &clock, pool_id, 500 * COIN_1, 0, coin_price, sui_price);
    abort 0
}

/// DeepBook enforces the bot's minimum itself, before the floor is even checked.
#[test, expected_failure(abort_code = deepbook::pool::EMinimumQuantityOutNotMet)]
fun test_the_bots_own_minimum_still_applies() {
    let (mut s, clock, pool_id) = setup(FAIR, FAIR * 99 / 100);
    let (coin_price, sui_price) = fair_prices(s.ctx());
    buy_with(&mut s, &clock, pool_id, 10 * SUI_1, 498 * COIN_1, coin_price, sui_price);
    abort 0
}

// === Prices ===

#[test]
fun test_a_price_just_under_the_age_limit_is_used() {
    let (mut s, clock, pool_id) = setup(FAIR, FAIR * 99 / 100);
    let coin_price = oracle(COIN_FEED, usd(1_000_000, 0, 59), s.ctx());
    let sui_price = oracle(SUI_FEED, usd(50_000_000, 0, 0), s.ctx());
    buy_with(&mut s, &clock, pool_id, 10 * SUI_1, 0, coin_price, sui_price);
    finish(s, clock);
}

#[test, expected_failure(abort_code = 3, location = pyth::pyth)]
fun test_a_price_at_the_age_limit_aborts() {
    let (mut s, clock, pool_id) = setup(FAIR, FAIR * 99 / 100);
    let coin_price = oracle(COIN_FEED, usd(1_000_000, 0, 60), s.ctx());
    let sui_price = oracle(SUI_FEED, usd(50_000_000, 0, 0), s.ctx());
    buy_with(&mut s, &clock, pool_id, 10 * SUI_1, 0, coin_price, sui_price);
    abort 0
}

#[test, expected_failure(abort_code = suitg::floor::EWrongFeed)]
fun test_the_sui_price_passed_as_the_coins_aborts() {
    let (mut s, clock, pool_id) = setup(FAIR, FAIR * 99 / 100);
    let coin_price = oracle(SUI_FEED, usd(50_000_000, 0, 0), s.ctx());
    let sui_price = oracle(SUI_FEED, usd(50_000_000, 0, 0), s.ctx());
    buy_with(&mut s, &clock, pool_id, 10 * SUI_1, 0, coin_price, sui_price);
    abort 0
}

#[test, expected_failure(abort_code = suitg::floor::EUncertain)]
fun test_an_uncertain_price_aborts() {
    let (mut s, clock, pool_id) = setup(FAIR, FAIR * 99 / 100);
    // Confidence of 1.01% against the default 1%.
    let coin_price = oracle(COIN_FEED, usd(1_000_000, 10_100, 0), s.ctx());
    let sui_price = oracle(SUI_FEED, usd(50_000_000, 0, 0), s.ctx());
    buy_with(&mut s, &clock, pool_id, 10 * SUI_1, 0, coin_price, sui_price);
    abort 0
}

#[test, expected_failure(abort_code = 3, location = pyth::pyth)]
fun test_a_tighter_age_rule_applies() {
    let (mut s, clock, pool_id) = setup(FAIR, FAIR * 99 / 100);
    admin_do!(&mut s, |config, cap| config.set_price_rules(cap, 30, 100));
    let coin_price = oracle(COIN_FEED, usd(1_000_000, 0, 30), s.ctx());
    let sui_price = oracle(SUI_FEED, usd(50_000_000, 0, 0), s.ctx());
    buy_with(&mut s, &clock, pool_id, 10 * SUI_1, 0, coin_price, sui_price);
    abort 0
}

// === Listing ===

#[test]
fun test_listing_reads_the_decimals_from_the_currency() {
    let (mut s, clock, pool_id) = setup(FAIR, FAIR * 99 / 100);
    s.next_tx(ADMIN);
    let config = s.take_shared<Config>();
    assert_eq!(config.base_decimals(pool_id), 6);
    assert_eq!(config.max_slippage_bps(pool_id), SLIPPAGE_BPS);
    assert_eq!(config.pools(), vector[pool_id]);
    ts::return_shared(config);
    finish(s, clock);
}

#[test, expected_failure(abort_code = trade::EPoolNotAllowed)]
fun test_a_delisted_pool_cannot_be_traded() {
    let (mut s, clock, pool_id) = setup(FAIR, FAIR * 99 / 100);
    admin_do!(&mut s, |config, cap| config.delist_market(cap, pool_id));
    fair_buy(&mut s, &clock, pool_id, 10 * SUI_1);
    abort 0
}

#[test]
fun test_slippage_at_the_cap_is_allowed() {
    let (mut s, clock, pool_id) = setup(FAIR, FAIR * 99 / 100);
    list(&mut s, pool_id, SUI_FEED, 5_000);
    finish(s, clock);
}

#[test, expected_failure(abort_code = trade::ESlippageTooHigh)]
fun test_slippage_past_the_cap_aborts() {
    let (mut s, _clock, pool_id) = setup(FAIR, FAIR * 99 / 100);
    list(&mut s, pool_id, SUI_FEED, 5_001);
    abort 0
}

#[test, expected_failure(abort_code = trade::EBadFeed)]
fun test_a_short_feed_id_aborts() {
    let (mut s, _clock, pool_id) = setup(FAIR, FAIR * 99 / 100);
    list(&mut s, pool_id, x"23d7", SLIPPAGE_BPS);
    abort 0
}

// === Price rules ===

#[test]
fun test_price_rules_at_their_caps_are_allowed() {
    let (mut s, clock, _) = setup(FAIR, FAIR * 99 / 100);
    admin_do!(&mut s, |config, cap| config.set_price_rules(cap, 300, 500));
    s.next_tx(ADMIN);
    let config = s.take_shared<Config>();
    assert_eq!(config.max_price_age_secs(), 300);
    assert_eq!(config.max_conf_bps(), 500);
    ts::return_shared(config);
    finish(s, clock);
}

#[test, expected_failure(abort_code = trade::EBadPriceRules)]
fun test_a_price_age_past_the_cap_aborts() {
    let (mut s, _clock, _) = setup(FAIR, FAIR * 99 / 100);
    admin_do!(&mut s, |config, cap| config.set_price_rules(cap, 301, 100));
    abort 0
}

#[test, expected_failure(abort_code = trade::EBadPriceRules)]
fun test_a_zero_price_age_aborts() {
    let (mut s, _clock, _) = setup(FAIR, FAIR * 99 / 100);
    admin_do!(&mut s, |config, cap| config.set_price_rules(cap, 0, 100));
    abort 0
}

#[test, expected_failure(abort_code = trade::EBadPriceRules)]
fun test_a_confidence_rule_past_the_cap_aborts() {
    let (mut s, _clock, _) = setup(FAIR, FAIR * 99 / 100);
    admin_do!(&mut s, |config, cap| config.set_price_rules(cap, 60, 501));
    abort 0
}
