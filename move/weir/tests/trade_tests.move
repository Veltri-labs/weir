#[test_only, allow(deprecated_usage)]
module weir::trade_tests;

use std::unit_test::assert_eq;

use sui::allowance::{Self, Allowance};
use sui::balance::{Self, Balance};
use sui::clock::{Self, Clock};
use sui::test_scenario::{Self as ts, Scenario};

use weir::trade::{Self, AdminCap, App, Config, PauseCap};

public struct TEST has store {}

public struct OTHER_APP {}

const ADMIN: address = @0xAD;
const BOT: address = @0xB07;
const BOT2: address = @0xB08;
const FUNDER: address = @0xF;
const STRANGER: address = @0xBAD;
const FUNDS: u64 = 1_000_000;
const DAY_MS: u64 = 86_400_000;
const NOW_MS: u64 = 1_000_000_000;

// === Harness ===

/// Publishes, points the config at BOT, turns it live and funds FUNDER.
fun start(): (Scenario, Clock) {
    let mut scenario = ts::begin(ADMIN);
    trade::init_for_testing(scenario.ctx());
    balance::create_for_testing<TEST>(FUNDS).send_funds(FUNDER);
    let mut clock = clock::create_for_testing(scenario.ctx());
    clock.set_for_testing(NOW_MS);

    scenario.next_tx(ADMIN);
    let mut config = scenario.take_shared<Config>();
    let cap = scenario.take_from_sender<AdminCap>();
    config.open_for_testing(BOT);
    ts::return_shared(config);
    scenario.return_to_sender(cap);
    (scenario, clock)
}

fun finish(scenario: Scenario, clock: Clock) {
    clock.destroy_for_testing();
    scenario.end();
}

/// FUNDER proposes a limit for `App` and accepts it, as the limit page does.
fun set_limit(
    scenario: &mut Scenario,
    clock: &Clock,
    spender: address,
    cap: Option<u256>,
    expires_at_ms: Option<u64>,
) {
    scenario.next_tx(FUNDER);
    let config = scenario.take_shared<Config>();
    let proposal = allowance::propose_for_app<Balance<TEST>, App>(
        b"Weir chat 00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff".to_string(),
        spender,
        cap,
        option::none(),
        expires_at_ms,
        option::some(allowance::periodic_rate_limit(DAY_MS, 1_000_000)),
        scenario.ctx(),
    );
    trade::accept(&config, proposal, clock, scenario.ctx());
    ts::return_shared(config);
}

fun standard_limit(scenario: &mut Scenario, clock: &Clock) {
    set_limit(scenario, clock, BOT, option::some(1000), option::some(NOW_MS + 7 * DAY_MS));
}

/// Spends `amount` from the shared limit as `sender`, through the module's own permit.
fun spend_as(scenario: &mut Scenario, clock: &Clock, sender: address, amount: u64): u64 {
    scenario.next_tx(sender);
    let config = scenario.take_shared<Config>();
    let mut alw = scenario.take_shared<Allowance<Balance<TEST>>>();
    let id = object::id(&alw);
    let got = config.spend_for_testing(
        &mut alw,
        allowance::new_withdrawal_for_testing(
            id,
            ts::withdraw_balance_from_address<TEST>(FUNDER, amount),
        ),
        clock,
        scenario.ctx(),
    );
    let value = got.value();
    got.destroy_for_testing();
    ts::return_shared(alw);
    ts::return_shared(config);
    value
}

fun pause(scenario: &mut Scenario) {
    scenario.next_tx(ADMIN);
    let mut config = scenario.take_shared<Config>();
    let cap = scenario.take_from_sender<PauseCap>();
    config.pause(&cap);
    ts::return_shared(config);
    scenario.return_to_sender(cap);
}

/// What an enclave restart does: a new bot, and a stranger moving the limit to it.
fun restart(scenario: &mut Scenario, follow: bool) {
    scenario.next_tx(STRANGER);
    let mut config = scenario.take_shared<Config>();
    config.open_for_testing(BOT2);
    let mut alw = scenario.take_shared<Allowance<Balance<TEST>>>();
    if (follow) config.follow_bot(&mut alw);
    ts::return_shared(alw);
    ts::return_shared(config);
}

macro fun admin($scenario: &mut Scenario, $f: |&mut Config, &AdminCap|) {
    let scenario = $scenario;
    scenario.next_tx(ADMIN);
    let mut config = scenario.take_shared<Config>();
    let cap = scenario.take_from_sender<AdminCap>();
    $f(&mut config, &cap);
    ts::return_shared(config);
    scenario.return_to_sender(cap);
}

// === Limits ===

#[test]
fun test_accept_then_bot_spends_within_cap() {
    let (mut scenario, clock) = start();
    standard_limit(&mut scenario, &clock);
    assert_eq!(spend_as(&mut scenario, &clock, BOT, 400), 400);
    assert_eq!(spend_as(&mut scenario, &clock, BOT, 600), 600);

    scenario.next_tx(FUNDER);
    assert!(scenario.has_most_recent_for_sender<allowance::AllowanceCap<Balance<TEST>>>());
    finish(scenario, clock);
}

#[test, expected_failure(abort_code = sui::allowance::EExceedsLifetimeCap)]
fun test_spend_past_cap_aborts() {
    let (mut scenario, clock) = start();
    standard_limit(&mut scenario, &clock);
    spend_as(&mut scenario, &clock, BOT, 600);
    spend_as(&mut scenario, &clock, BOT, 401);
    abort 0
}

#[test, expected_failure(abort_code = trade::ENotBot)]
fun test_stranger_cannot_spend() {
    let (mut scenario, clock) = start();
    standard_limit(&mut scenario, &clock);
    spend_as(&mut scenario, &clock, STRANGER, 1);
    abort 0
}

#[test, expected_failure(abort_code = sui::allowance::EExpired)]
fun test_spend_after_expiry_aborts() {
    let (mut scenario, mut clock) = start();
    standard_limit(&mut scenario, &clock);
    clock.set_for_testing(NOW_MS + 7 * DAY_MS);
    spend_as(&mut scenario, &clock, BOT, 1);
    abort 0
}

#[test, expected_failure(abort_code = trade::EWrongSpender)]
fun test_accept_rejects_other_spender() {
    let (mut scenario, clock) = start();
    set_limit(&mut scenario, &clock, STRANGER, option::some(1000), option::some(NOW_MS + DAY_MS));
    abort 0
}

#[test, expected_failure(abort_code = trade::ENoLifetimeCap)]
fun test_accept_rejects_no_cap() {
    let (mut scenario, clock) = start();
    set_limit(&mut scenario, &clock, BOT, option::none(), option::some(NOW_MS + DAY_MS));
    abort 0
}

#[test, expected_failure(abort_code = trade::ENoExpiry)]
fun test_accept_rejects_no_expiry() {
    let (mut scenario, clock) = start();
    set_limit(&mut scenario, &clock, BOT, option::some(1000), option::none());
    abort 0
}

#[test, expected_failure(abort_code = trade::EAlreadyExpired)]
fun test_accept_rejects_past_expiry() {
    let (mut scenario, clock) = start();
    set_limit(&mut scenario, &clock, BOT, option::some(1000), option::some(NOW_MS));
    abort 0
}

#[test]
fun test_accept_allows_exactly_90_days() {
    let (mut scenario, clock) = start();
    set_limit(&mut scenario, &clock, BOT, option::some(1000), option::some(NOW_MS + 90 * DAY_MS));
    finish(scenario, clock);
}

#[test, expected_failure(abort_code = trade::ETooLong)]
fun test_accept_rejects_90_days_and_1_ms() {
    let (mut scenario, clock) = start();
    set_limit(
        &mut scenario,
        &clock,
        BOT,
        option::some(1000),
        option::some(NOW_MS + 90 * DAY_MS + 1),
    );
    abort 0
}

// === Pause ===

#[test, expected_failure(abort_code = trade::EPaused)]
fun test_accept_while_paused_aborts() {
    let (mut scenario, clock) = start();
    pause(&mut scenario);
    standard_limit(&mut scenario, &clock);
    abort 0
}

#[test, expected_failure(abort_code = trade::EPaused)]
fun test_spend_while_paused_aborts() {
    let (mut scenario, clock) = start();
    standard_limit(&mut scenario, &clock);
    pause(&mut scenario);
    spend_as(&mut scenario, &clock, BOT, 1);
    abort 0
}

// === App binding ===

#[test, expected_failure(abort_code = sui::allowance::EWrongApp)]
fun test_cannot_spend_a_limit_given_to_another_app() {
    let (mut scenario, clock) = start();
    scenario.next_tx(FUNDER);
    let proposal = allowance::propose_for_app<Balance<TEST>, OTHER_APP>(
        b"other".to_string(),
        BOT,
        option::some(1000),
        option::none(),
        option::some(NOW_MS + DAY_MS),
        option::none(),
        scenario.ctx(),
    );
    allowance::issue(proposal, allowance::settings_permit(internal::permit<OTHER_APP>()), scenario.ctx());
    spend_as(&mut scenario, &clock, BOT, 1);
    abort 0
}

// === Restarts ===

#[test]
fun test_a_limit_follows_the_new_bot_and_keeps_its_spending() {
    let (mut scenario, clock) = start();
    standard_limit(&mut scenario, &clock);
    spend_as(&mut scenario, &clock, BOT, 400);
    restart(&mut scenario, true);
    assert_eq!(spend_as(&mut scenario, &clock, BOT2, 600), 600);
    finish(scenario, clock);
}

#[test, expected_failure(abort_code = sui::allowance::EExceedsLifetimeCap)]
fun test_following_does_not_reset_the_cap() {
    let (mut scenario, clock) = start();
    standard_limit(&mut scenario, &clock);
    spend_as(&mut scenario, &clock, BOT, 400);
    restart(&mut scenario, true);
    spend_as(&mut scenario, &clock, BOT2, 601);
    abort 0
}

#[test, expected_failure(abort_code = trade::ENotBot)]
fun test_the_old_bot_stops_even_before_limits_move() {
    let (mut scenario, clock) = start();
    standard_limit(&mut scenario, &clock);
    restart(&mut scenario, false);
    spend_as(&mut scenario, &clock, BOT, 1);
    abort 0
}

#[test, expected_failure(abort_code = sui::allowance::ENotSpender)]
fun test_the_new_bot_needs_the_limit_to_follow_it() {
    let (mut scenario, clock) = start();
    standard_limit(&mut scenario, &clock);
    restart(&mut scenario, false);
    spend_as(&mut scenario, &clock, BOT2, 1);
    abort 0
}

#[test, expected_failure(abort_code = sui::allowance::EWrongApp)]
fun test_cannot_repoint_a_limit_given_to_another_app() {
    let (mut scenario, _clock) = start();
    scenario.next_tx(FUNDER);
    let proposal = allowance::propose_for_app<Balance<TEST>, OTHER_APP>(
        b"other".to_string(),
        STRANGER,
        option::some(1000),
        option::none(),
        option::some(NOW_MS + DAY_MS),
        option::none(),
        scenario.ctx(),
    );
    allowance::issue(proposal, allowance::settings_permit(internal::permit<OTHER_APP>()), scenario.ctx());
    restart(&mut scenario, true);
    abort 0
}

// === Chat names ===

fun limit_named(name: vector<u8>) {
    let (mut scenario, clock) = start();
    scenario.next_tx(FUNDER);
    let config = scenario.take_shared<Config>();
    let proposal = allowance::propose_for_app<Balance<TEST>, App>(
        name.to_string(),
        BOT,
        option::some(1000),
        option::none(),
        option::some(NOW_MS + DAY_MS),
        option::none(),
        scenario.ctx(),
    );
    trade::accept(&config, proposal, &clock, scenario.ctx());
    abort 0
}

#[test, expected_failure(abort_code = trade::EBadName)]
fun test_accept_rejects_no_chat() { limit_named(b"Weir") }

#[test, expected_failure(abort_code = trade::EBadName)]
fun test_accept_rejects_another_prefix() {
    limit_named(b"Wier chat 00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff")
}

#[test, expected_failure(abort_code = trade::EBadName)]
fun test_accept_rejects_upper_case_hex() {
    limit_named(b"Weir chat 00112233445566778899AABBccddeeff00112233445566778899aabbccddeeff")
}

#[test, expected_failure(abort_code = trade::EBadName)]
fun test_accept_rejects_one_character_too_many() {
    limit_named(b"Weir chat 00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff0")
}

// === Fees ===

#[test]
fun test_fee_math() {
    assert_eq!(trade::fee_for(400, 50), 2);
    assert_eq!(trade::fee_for(199, 50), 0);
    assert_eq!(trade::fee_for(10_000, 100), 100);
    assert_eq!(trade::fee_for(std::u64::max_value!(), 100), std::u64::max_value!() / 100);
}

#[test]
fun test_take_fee_sends_the_fee_to_the_treasury() {
    let (mut scenario, clock) = start();
    scenario.next_tx(ADMIN);
    let config = scenario.take_shared<Config>();
    let mut bal = balance::create_for_testing<TEST>(10_000);
    assert_eq!(config.take_fee_for_testing(&mut bal), 50);
    assert_eq!(bal.value(), 9_950);
    bal.destroy_for_testing();
    ts::return_shared(config);
    finish(scenario, clock);
}

#[test]
fun test_fee_at_max_is_allowed() {
    let (mut scenario, clock) = start();
    admin!(&mut scenario, |config, cap| config.set_fee(cap, 100));
    scenario.next_tx(ADMIN);
    let config = scenario.take_shared<Config>();
    assert_eq!(config.fee_bps(), 100);
    ts::return_shared(config);
    finish(scenario, clock);
}

#[test, expected_failure(abort_code = trade::EFeeTooHigh)]
fun test_fee_above_max_aborts() {
    let (mut scenario, _clock) = start();
    admin!(&mut scenario, |config, cap| config.set_fee(cap, 101));
    abort 0
}

#[test]
fun test_starts_in_setup_with_no_bot() {
    let mut scenario = ts::begin(ADMIN);
    trade::init_for_testing(scenario.ctx());
    scenario.next_tx(ADMIN);
    let config = scenario.take_shared<Config>();
    assert!(!config.is_live());
    assert!(config.is_setup());
    assert!(config.bot().is_none());
    assert!(config.code().is_none());
    assert_eq!(config.delay_ms(), 7 * DAY_MS);
    assert_eq!(config.fee_bps(), 50);
    ts::return_shared(config);
    scenario.end();
}
