/// Who can become the bot, and what the owner has to wait for.
#[test_only, allow(deprecated_usage, implicit_const_copy)]
module weir::owner_tests;

use std::unit_test::assert_eq;

use sui::clock::{Self, Clock};
use sui::package;
use sui::test_scenario::{Self as ts, Scenario};

use weir::trade::{Self, AdminCap, Config, PauseCap};

const ADMIN: address = @0xAD;
const STRANGER: address = @0xBAD;
const BOT: address = @0xB07;
const BOT2: address = @0xB08;
const NOW_MS: u64 = 1_000_000_000;
const DAY_MS: u64 = 86_400_000;
const DELAY_MS: u64 = 7 * 86_400_000;

// === Harness ===

fun pcr(byte: u8): vector<u8> { vector::tabulate!(48, |_| byte) }

fun code(byte: u8): vector<vector<u8>> { vector[pcr(byte), pcr(byte + 1), pcr(byte + 2)] }

/// A config still in Setup.
fun start(): (Scenario, Clock) {
    let mut s = ts::begin(ADMIN);
    trade::init_for_testing(s.ctx());
    let mut clock = clock::create_for_testing(s.ctx());
    clock.set_for_testing(NOW_MS);
    (s, clock)
}

/// Code 1 approved in Setup, then live with BOT.
fun opened(): (Scenario, Clock) {
    let (mut s, clock) = start();
    admin!(&mut s, |config, cap| {
        config.approve_code(cap, pcr(1), pcr(2), pcr(3), &clock);
        config.open_for_testing(BOT);
    });
    (s, clock)
}

fun finish(s: Scenario, clock: Clock) {
    clock.destroy_for_testing();
    s.end();
}

macro fun admin($s: &mut Scenario, $f: |&mut Config, &AdminCap|) {
    let s = $s;
    s.next_tx(ADMIN);
    let mut config = s.take_shared<Config>();
    let cap = s.take_from_sender<AdminCap>();
    $f(&mut config, &cap);
    ts::return_shared(config);
    s.return_to_sender(cap);
}

/// A proof handed in by someone with no cap.
fun register(s: &mut Scenario, clock: &Clock, pcrs: vector<vector<u8>>, bot: vector<u8>, at: u64) {
    s.next_tx(STRANGER);
    let mut config = s.take_shared<Config>();
    config.register_for_testing(pcrs, bot, at, clock);
    ts::return_shared(config);
}

fun bot_is(s: &mut Scenario, bot: Option<address>) {
    s.next_tx(STRANGER);
    let config = s.take_shared<Config>();
    assert_eq!(config.bot(), bot);
    ts::return_shared(config);
}

// === Becoming the bot ===

#[test]
fun test_anyone_can_hand_in_a_valid_proof() {
    let (mut s, clock) = opened();
    register(&mut s, &clock, code(1), BOT2.to_bytes(), NOW_MS);
    bot_is(&mut s, option::some(BOT2));
    finish(s, clock);
}

#[test, expected_failure(abort_code = trade::EWrongCode)]
fun test_other_code_is_refused() {
    let (mut s, clock) = opened();
    register(&mut s, &clock, code(9), BOT2.to_bytes(), NOW_MS);
    abort 0
}

#[test, expected_failure(abort_code = trade::EWrongCode)]
fun test_one_changed_measurement_is_refused() {
    let (mut s, clock) = opened();
    register(&mut s, &clock, vector[pcr(1), pcr(2), pcr(4)], BOT2.to_bytes(), NOW_MS);
    abort 0
}

#[test, expected_failure(abort_code = trade::EWrongCode)]
fun test_a_debug_enclave_is_refused() {
    let (mut s, clock) = opened();
    register(&mut s, &clock, vector[pcr(0), pcr(0), pcr(0)], BOT2.to_bytes(), NOW_MS);
    abort 0
}

#[test, expected_failure(abort_code = trade::EWrongCode)]
fun test_nothing_registers_before_code_is_approved() {
    let (mut s, clock) = start();
    register(&mut s, &clock, code(1), BOT2.to_bytes(), NOW_MS);
    abort 0
}

#[test, expected_failure(abort_code = trade::EBadProof)]
fun test_a_proof_without_an_address_is_refused() {
    let (mut s, clock) = opened();
    register(&mut s, &clock, code(1), vector[], NOW_MS);
    abort 0
}

#[test]
fun test_a_proof_at_both_age_limits_is_accepted() {
    let (mut s, clock) = opened();
    register(&mut s, &clock, code(1), BOT2.to_bytes(), NOW_MS - 300_000);
    register(&mut s, &clock, code(1), BOT.to_bytes(), NOW_MS + 60_000);
    bot_is(&mut s, option::some(BOT));
    finish(s, clock);
}

#[test, expected_failure(abort_code = trade::EProofTooOld)]
fun test_an_old_proof_is_refused() {
    let (mut s, clock) = opened();
    register(&mut s, &clock, code(1), BOT2.to_bytes(), NOW_MS - 300_001);
    abort 0
}

#[test, expected_failure(abort_code = trade::EProofTooOld)]
fun test_a_proof_from_the_future_is_refused() {
    let (mut s, clock) = opened();
    register(&mut s, &clock, code(1), BOT2.to_bytes(), NOW_MS + 60_001);
    abort 0
}

#[test, expected_failure(abort_code = trade::EProofTooOld)]
fun test_the_same_proof_cannot_be_used_again() {
    let (mut s, clock) = opened();
    register(&mut s, &clock, code(1), BOT2.to_bytes(), NOW_MS);
    register(&mut s, &clock, code(1), BOT2.to_bytes(), NOW_MS);
    abort 0
}

// === Approving code ===

#[test, expected_failure(abort_code = trade::EBadCode)]
fun test_zero_measurements_cannot_be_approved() {
    let (mut s, clock) = start();
    admin!(&mut s, |config, cap| config.approve_code(cap, pcr(1), pcr(0), pcr(3), &clock));
    abort 0
}

#[test, expected_failure(abort_code = trade::EBadCode)]
fun test_short_measurements_cannot_be_approved() {
    let (mut s, clock) = start();
    admin!(&mut s, |config, cap| config.approve_code(cap, pcr(1), pcr(2), vector[1], &clock));
    abort 0
}

#[test]
fun test_new_code_waits_then_removes_the_old_bot() {
    let (mut s, mut clock) = opened();
    admin!(&mut s, |config, cap| {
        config.approve_code(cap, pcr(5), pcr(6), pcr(7), &clock);
        assert_eq!(config.pending(), vector[0]);
        assert_eq!(config.ready_at_ms(0), NOW_MS + DELAY_MS);
        assert_eq!(config.code().destroy_some().pcr0(), pcr(1));
    });
    bot_is(&mut s, option::some(BOT));
    clock.set_for_testing(NOW_MS + DELAY_MS);
    admin!(&mut s, |config, cap| {
        config.apply(cap, 0, &clock);
        assert_eq!(config.code().destroy_some().pcr0(), pcr(5));
        assert_eq!(config.pending(), vector[]);
    });
    bot_is(&mut s, option::none());
    register(&mut s, &clock, code(5), BOT2.to_bytes(), NOW_MS + DELAY_MS);
    bot_is(&mut s, option::some(BOT2));
    finish(s, clock);
}

#[test, expected_failure(abort_code = trade::ETooEarly)]
fun test_new_code_one_ms_early_aborts() {
    let (mut s, mut clock) = opened();
    admin!(&mut s, |config, cap| config.approve_code(cap, pcr(5), pcr(6), pcr(7), &clock));
    clock.set_for_testing(NOW_MS + DELAY_MS - 1);
    admin!(&mut s, |config, cap| config.apply(cap, 0, &clock));
    abort 0
}

#[test]
fun test_a_change_can_be_made_until_its_window_ends() {
    let (mut s, mut clock) = opened();
    admin!(&mut s, |config, cap| config.approve_code(cap, pcr(5), pcr(6), pcr(7), &clock));
    clock.set_for_testing(NOW_MS + DELAY_MS + 14 * DAY_MS);
    admin!(&mut s, |config, cap| config.apply(cap, 0, &clock));
    finish(s, clock);
}

#[test, expected_failure(abort_code = trade::ETooLate)]
fun test_a_change_left_too_long_aborts() {
    let (mut s, mut clock) = opened();
    admin!(&mut s, |config, cap| config.approve_code(cap, pcr(5), pcr(6), pcr(7), &clock));
    clock.set_for_testing(NOW_MS + DELAY_MS + 14 * DAY_MS + 1);
    admin!(&mut s, |config, cap| config.apply(cap, 0, &clock));
    abort 0
}

#[test, expected_failure(abort_code = trade::ENoChange)]
fun test_a_dropped_change_cannot_be_made() {
    let (mut s, mut clock) = opened();
    admin!(&mut s, |config, cap| {
        config.approve_code(cap, pcr(5), pcr(6), pcr(7), &clock);
        config.drop_change(cap, 0);
    });
    clock.set_for_testing(NOW_MS + DELAY_MS);
    admin!(&mut s, |config, cap| config.apply(cap, 0, &clock));
    abort 0
}

#[test, expected_failure(abort_code = trade::ETooManyPending)]
fun test_a_seventeenth_change_aborts() {
    let (mut s, clock) = opened();
    admin!(&mut s, |config, cap| 17u64.do!(|_| config.propose_upgrade(cap, b"digest", &clock)));
    abort 0
}

// === Upgrades and opening ===

#[test, expected_failure(abort_code = trade::EWrongUpgradeCap)]
fun test_another_packages_upgrade_cap_is_refused() {
    let (mut s, _clock) = start();
    let other = package::test_publish(object::id_from_address(@0x1234), s.ctx());
    admin!(&mut s, |config, cap| {
        config.lock_upgrades(cap, other);
    });
    abort 0
}

#[test]
fun test_this_packages_upgrade_cap_is_locked_in() {
    let (mut s, clock) = start();
    let own = package::test_publish(object::id_from_address(@weir), s.ctx());
    admin!(&mut s, |config, cap| {
        config.lock_upgrades(cap, own);
        assert!(config.has_locked_upgrades());
    });
    finish(s, clock);
}

#[test]
fun test_an_upgrade_waits_then_goes_through() {
    let (mut s, mut clock) = start();
    let digest = pcr(8);
    let own = package::test_publish(object::id_from_address(@0x1234), s.ctx());
    admin!(&mut s, |config, cap| {
        config.lock_any_upgrade_cap_for_testing(own);
        config.open_for_testing(BOT);
        config.propose_upgrade(cap, digest, &clock);
    });
    clock.set_for_testing(NOW_MS + DELAY_MS);
    admin!(&mut s, |config, cap| {
        let ticket = config.authorize_upgrade(cap, 0, &clock);
        assert_eq!(*ticket.digest(), digest);
        config.commit_upgrade(ticket.test_upgrade());
    });
    finish(s, clock);
}

#[test, expected_failure(abort_code = trade::ETooEarly)]
fun test_an_early_upgrade_aborts() {
    let (mut s, clock) = opened();
    admin!(&mut s, |config, cap| {
        config.propose_upgrade(cap, b"digest", &clock);
        let ticket = config.authorize_upgrade(cap, 0, &clock);
        config.commit_upgrade(ticket.test_upgrade());
    });
    abort 0
}

#[test, expected_failure(abort_code = trade::EWrongKind)]
fun test_an_upgrade_cannot_be_made_with_apply() {
    let (mut s, mut clock) = opened();
    admin!(&mut s, |config, cap| config.propose_upgrade(cap, b"digest", &clock));
    clock.set_for_testing(NOW_MS + DELAY_MS);
    admin!(&mut s, |config, cap| config.apply(cap, 0, &clock));
    abort 0
}

#[test, expected_failure(abort_code = trade::ESetupUnfinished)]
fun test_cannot_open_unfinished() {
    let (mut s, clock) = start();
    admin!(&mut s, |config, cap| {
        config.approve_code(cap, pcr(1), pcr(2), pcr(3), &clock);
        config.open(cap);
    });
    abort 0
}

#[test, expected_failure(abort_code = trade::ENotSetup)]
fun test_the_wait_cannot_be_shortened_later() {
    let (mut s, _clock) = opened();
    admin!(&mut s, |config, cap| config.set_delay(cap, 60_000));
    abort 0
}

#[test]
fun test_the_wait_at_both_bounds() {
    let (mut s, clock) = start();
    admin!(&mut s, |config, cap| {
        config.set_delay(cap, 60_000);
        config.set_delay(cap, 30 * DAY_MS);
        assert_eq!(config.delay_ms(), 30 * DAY_MS);
    });
    finish(s, clock);
}

#[test, expected_failure(abort_code = trade::EBadDelay)]
fun test_a_wait_under_a_minute_aborts() {
    let (mut s, _clock) = start();
    admin!(&mut s, |config, cap| config.set_delay(cap, 59_999));
    abort 0
}

#[test]
fun test_pause_is_immediate_and_resume_is_the_owners() {
    let (mut s, clock) = opened();
    s.next_tx(ADMIN);
    let mut config = s.take_shared<Config>();
    let cap = s.take_from_sender<PauseCap>();
    config.pause(&cap);
    assert!(!config.is_live());
    ts::return_shared(config);
    s.return_to_sender(cap);
    admin!(&mut s, |config, cap| {
        config.resume(cap);
        assert!(config.is_live());
    });
    finish(s, clock);
}

#[test, expected_failure(abort_code = trade::EStillSetup)]
fun test_resume_cannot_skip_opening() {
    let (mut s, _clock) = start();
    admin!(&mut s, |config, cap| config.resume(cap));
    abort 0
}
