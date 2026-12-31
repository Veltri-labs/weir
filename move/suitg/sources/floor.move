/// The price floor every trade has to clear.
///
/// A trade that spends a user's limit must give back at least what Pyth says the coins spent
/// are worth, less the market's slippage. The swap itself can fill wherever the order book
/// takes it; when the result is below the floor the whole transaction aborts and nothing is
/// spent. Whoever holds the bot key can therefore make a trade at most the slippage worse than
/// the oracle price, instead of taking whatever the order book can be pushed to.
///
/// ### Key Features:
///
/// - Prices come from Pyth `PriceInfoObject`s, checked for feed, age, sign and confidence.
/// - Conversions use both coins' decimals and both prices' exponents, in u256, rounding down.
/// - No state: the caller says which feeds, how old, how uncertain and how much slippage.
module suitg::floor;

use sui::clock::Clock;

use pyth::i64::I64;
use pyth::price::Price;
use pyth::price_identifier;
use pyth::price_info::{Self, PriceInfoObject};
use pyth::pyth;

// === Constants ===

const BPS: u64 = 10_000;
/// The largest power of ten a conversion may apply. Real feeds and coins need far less.
const MAX_SCALE: u64 = 36;

// === Errors ===
// Validation errors (20-29)
#[error(code = 20)]
const EWrongFeed: vector<u8> = b"This price object is for a different feed";
#[error(code = 21)]
const ENotPositive: vector<u8> = b"The oracle price is zero or negative";
#[error(code = 22)]
const EUncertain: vector<u8> = b"The oracle price is too uncertain to trade on";
#[error(code = 23)]
const EScaleTooLarge: vector<u8> = b"Price exponents and coin decimals are out of range";
#[error(code = 24)]
const EBadSlippage: vector<u8> = b"Slippage must be below 100%";

// === Public Functions ===

/// The price in `info`, if it is for `feed`, younger than `max_age_secs` (Pyth's own check),
/// above zero, and its confidence interval is at most `max_conf_bps` of the price.
public(package) fun read(
    info: &PriceInfoObject,
    feed: &vector<u8>,
    max_age_secs: u64,
    max_conf_bps: u64,
    clock: &Clock,
): Price {
    let identifier = price_info::get_price_identifier(
        &price_info::get_price_info_from_price_info_object(info),
    );
    assert!(price_identifier::get_bytes(&identifier) == *feed, EWrongFeed);
    let price = pyth::get_price_no_older_than(info, clock, max_age_secs);
    let value = positive(&price.get_price());
    assert!(
        (price.get_conf() as u128) * (BPS as u128) <= (value as u128) * (max_conf_bps as u128),
        EUncertain,
    );
    price
}

/// What `amount_in` of one coin is worth in another at oracle prices, in the other coin's
/// smallest unit, rounded down. Both prices are in the same unit (US dollars per whole coin).
/// Saturates at `u64::MAX`, which no trade can reach, so an absurd floor fails the trade.
public fun fair_out(
    amount_in: u64,
    price_in: &Price,
    decimals_in: u8,
    price_out: &Price,
    decimals_out: u8,
): u64 {
    // out = amount_in * p_in * 10^(e_in - decimals_in) / (p_out * 10^(e_out - decimals_out))
    let (in_up, in_down) = exponent(&price_in.get_expo());
    let (out_up, out_down) = exponent(&price_out.get_expo());
    let up = in_up + out_down + (decimals_out as u64);
    let down = in_down + out_up + (decimals_in as u64);
    let mut numerator = (amount_in as u256) * (positive(&price_in.get_price()) as u256);
    let mut denominator = positive(&price_out.get_price()) as u256;
    if (up >= down) {
        assert!(up - down <= MAX_SCALE, EScaleTooLarge);
        numerator = numerator * std::u256::pow(10, (up - down) as u8);
    } else {
        assert!(down - up <= MAX_SCALE, EScaleTooLarge);
        denominator = denominator * std::u256::pow(10, (down - up) as u8);
    };
    let out = numerator / denominator;
    if (out > (std::u64::max_value!() as u256)) std::u64::max_value!() else out as u64
}

/// `amount` less `slippage_bps`, rounded down.
public fun less_slippage(amount: u64, slippage_bps: u64): u64 {
    assert!(slippage_bps < BPS, EBadSlippage);
    ((amount as u128) * ((BPS - slippage_bps) as u128) / (BPS as u128)) as u64
}

// === Private Functions ===

/// The magnitude of a price that must be above zero.
fun positive(value: &I64): u64 {
    assert!(!value.get_is_negative(), ENotPositive);
    let magnitude = value.get_magnitude_if_positive();
    assert!(magnitude > 0, ENotPositive);
    magnitude
}

/// A Pyth exponent as (powers of ten up, powers of ten down); one of them is zero.
fun exponent(value: &I64): (u64, u64) {
    if (value.get_is_negative()) (0, value.get_magnitude_if_negative())
    else (value.get_magnitude_if_positive(), 0)
}
