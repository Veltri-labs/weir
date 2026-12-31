#[test_only, allow(implicit_const_copy, deprecated_usage)]
module suitg::floor_tests;

use std::unit_test::{assert_eq, destroy};

use sui::clock::{Self, Clock};

use pyth::i64;
use pyth::price::{Self, Price};
use pyth::price_feed;
use pyth::price_identifier;
use pyth::price_info::{Self, PriceInfoObject};

use suitg::floor;

const SUI_FEED: vector<u8> = x"23d7315113f5b1d3ba7a83604c44b94d79f4fd69af77f804fc7f920a6dc65744";
const DEEP_FEED: vector<u8> = x"29bdd5248234e33bd93d3b81100b5fa32eaa5997843847e2c2cb16d7c6d9f7ff";
const NOW_SECS: u64 = 1_000_000;

// === Harness ===

/// A Pyth-style price: `value * 10^-expo_down` dollars, published at `at_secs`.
fun usd(value: u64, conf: u64, expo_down: u64, at_secs: u64): Price {
    price::new(i64::new(value, false), conf, i64::new(expo_down, true), at_secs)
}

/// $0.50, the shape Pyth publishes SUI/USD in.
fun sui_usd(): Price { usd(50_000_000, 0, 8, NOW_SECS) }

/// $0.01.
fun coin_usd(): Price { usd(1_000_000, 0, 8, NOW_SECS) }

fun price_object(feed: vector<u8>, p: Price, ctx: &mut TxContext): PriceInfoObject {
    price_info::new_price_info_object_for_test(
        price_info::new_price_info(
            p.get_timestamp(),
            p.get_timestamp(),
            price_feed::new(price_identifier::from_byte_vec(feed), p, p),
        ),
        ctx,
    )
}

fun clock_at(secs: u64, ctx: &mut TxContext): Clock {
    let mut clock = clock::create_for_testing(ctx);
    clock.set_for_testing(secs * 1000);
    clock
}

// === Conversion ===

#[test]
fun test_one_sui_is_fifty_of_a_coin_worth_two_cents_of_sui() {
    // SUI $0.50 with 9 decimals, the coin $0.01 with 6 decimals.
    assert_eq!(floor::fair_out(1_000_000_000, &sui_usd(), 9, &coin_usd(), 6), 50_000_000);
}

#[test]
fun test_and_back() {
    assert_eq!(floor::fair_out(50_000_000, &coin_usd(), 6, &sui_usd(), 9), 1_000_000_000);
}

#[test]
fun test_exponents_can_differ() {
    // $0.5000 at exponent -4 is the same price as 50_000_000 at -8.
    let sui = usd(5_000, 0, 4, NOW_SECS);
    assert_eq!(floor::fair_out(1_000_000_000, &sui, 9, &coin_usd(), 6), 50_000_000);
}

#[test]
fun test_a_positive_exponent() {
    // $50 written as 5 * 10^1, for a coin with 2 decimals: 1 SUI buys 0.01 of it.
    let big = price::new(i64::new(5, false), 0, i64::new(1, false), NOW_SECS);
    assert_eq!(floor::fair_out(1_000_000_000, &sui_usd(), 9, &big, 2), 1);
}

#[test]
fun test_rounds_down() {
    // 1 MIST is worth 0.05 of the coin's smallest unit.
    assert_eq!(floor::fair_out(1, &sui_usd(), 9, &coin_usd(), 6), 0);
    assert_eq!(floor::fair_out(19, &sui_usd(), 9, &coin_usd(), 6), 0);
    assert_eq!(floor::fair_out(20, &sui_usd(), 9, &coin_usd(), 6), 1);
}

#[test]
fun test_saturates_instead_of_wrapping() {
    let dear = usd(1_000_000_000_000, 0, 0, NOW_SECS);
    assert_eq!(
        floor::fair_out(std::u64::max_value!(), &dear, 0, &sui_usd(), 9),
        std::u64::max_value!(),
    );
}

#[test]
fun test_zero_in_is_zero_out() {
    assert_eq!(floor::fair_out(0, &sui_usd(), 9, &coin_usd(), 6), 0);
}

#[test, expected_failure(abort_code = floor::ENotPositive)]
fun test_a_zero_price_aborts() {
    floor::fair_out(1_000, &usd(0, 0, 8, NOW_SECS), 9, &coin_usd(), 6);
}

#[test, expected_failure(abort_code = floor::ENotPositive)]
fun test_a_negative_price_aborts() {
    let negative = price::new(i64::new(5, true), 0, i64::new(8, true), NOW_SECS);
    floor::fair_out(1_000, &sui_usd(), 9, &negative, 6);
}

#[test]
fun test_scale_at_the_bound_is_allowed() {
    // 10^36 up: decimals_out 36, everything else 0.
    let one = usd(1, 0, 0, NOW_SECS);
    floor::fair_out(0, &one, 0, &one, 36);
}

#[test, expected_failure(abort_code = floor::EScaleTooLarge)]
fun test_scale_past_the_bound_aborts() {
    let one = usd(1, 0, 0, NOW_SECS);
    floor::fair_out(0, &one, 0, &one, 37);
}

// === Slippage ===

#[test]
fun test_less_slippage() {
    assert_eq!(floor::less_slippage(10_000, 200), 9_800);
    assert_eq!(floor::less_slippage(10_000, 0), 10_000);
    assert_eq!(floor::less_slippage(1, 9_999), 0);
    assert_eq!(floor::less_slippage(std::u64::max_value!(), 0), std::u64::max_value!());
}

#[test, expected_failure(abort_code = floor::EBadSlippage)]
fun test_slippage_of_100_percent_aborts() {
    floor::less_slippage(10_000, 10_000);
}

// === Reading a price object ===

#[test]
fun test_read_returns_the_price() {
    let ctx = &mut tx_context::dummy();
    let clock = clock_at(NOW_SECS + 59, ctx);
    let info = price_object(SUI_FEED, sui_usd(), ctx);
    let p = floor::read(&info, &SUI_FEED, 60, 100, &clock);
    assert_eq!(p.get_timestamp(), NOW_SECS);
    assert_eq!(p.get_price().get_magnitude_if_positive(), 50_000_000);
    destroy(info);
    destroy(clock);
}

#[test, expected_failure(abort_code = floor::EWrongFeed)]
fun test_read_rejects_another_feed() {
    let ctx = &mut tx_context::dummy();
    let clock = clock_at(NOW_SECS, ctx);
    let info = price_object(DEEP_FEED, coin_usd(), ctx);
    floor::read(&info, &SUI_FEED, 60, 100, &clock);
    abort 0
}

#[test, expected_failure(abort_code = 3, location = pyth::pyth)]
fun test_read_rejects_a_price_as_old_as_the_limit() {
    let ctx = &mut tx_context::dummy();
    let clock = clock_at(NOW_SECS + 60, ctx);
    let info = price_object(SUI_FEED, sui_usd(), ctx);
    floor::read(&info, &SUI_FEED, 60, 100, &clock);
    abort 0
}

#[test]
fun test_read_allows_confidence_at_the_limit() {
    let ctx = &mut tx_context::dummy();
    let clock = clock_at(NOW_SECS, ctx);
    // 1% of $0.50.
    let info = price_object(SUI_FEED, usd(50_000_000, 500_000, 8, NOW_SECS), ctx);
    floor::read(&info, &SUI_FEED, 60, 100, &clock);
    destroy(info);
    destroy(clock);
}

#[test, expected_failure(abort_code = floor::EUncertain)]
fun test_read_rejects_confidence_past_the_limit() {
    let ctx = &mut tx_context::dummy();
    let clock = clock_at(NOW_SECS, ctx);
    let info = price_object(SUI_FEED, usd(50_000_000, 500_001, 8, NOW_SECS), ctx);
    floor::read(&info, &SUI_FEED, 60, 100, &clock);
    abort 0
}

#[test, expected_failure(abort_code = floor::ENotPositive)]
fun test_read_rejects_a_zero_price() {
    let ctx = &mut tx_context::dummy();
    let clock = clock_at(NOW_SECS, ctx);
    let info = price_object(SUI_FEED, usd(0, 0, 8, NOW_SECS), ctx);
    floor::read(&info, &SUI_FEED, 60, 100, &clock);
    abort 0
}
