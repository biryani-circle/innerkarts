//! The small rules of `shared/ctf.js`, `garage.js`, `setup.js` and `mixes.js` against their
//! ports in `innerkarts_sim::{ctf, garage, setup, mixes}`.
//!
//! Most of them judge what a browser sent, and the recording is a list of things a browser
//! should not send: wrong types, missing and misspelt fields, pictures one character too
//! long, names dressed in every kind of white space. A look and a setup are compared as
//! the text `JSON.stringify` makes of them, so the order of their keys counts too.

mod support;

use innerkarts_sim::ctf::{is_live, is_scoring};
use innerkarts_sim::garage::{clean_look, preset_look};
use innerkarts_sim::mixes::{mix_of, mixes_of, roll_mix};
use innerkarts_sim::rng::Rng;
use innerkarts_sim::rules::{Phase, Weapon};
use innerkarts_sim::setup::{clean_setup, describe_setup, is_super_name_json, pickup_list};
use serde::Serialize;
use serde_json::Value;
use support::Golden;

/// `JSON.stringify(value)`.
fn written(value: &impl Serialize) -> String {
    serde_json::to_string(value).expect("plain data")
}

#[test]
fn a_match_is_live_and_scoring_in_the_same_phases() {
    let golden = Golden::load("rules");
    golden.replay("isLive", |(phase,): (Phase,)| is_live(phase));
    golden.replay("isScoring", |(phase,): (Phase,)| is_scoring(phase));
}

#[test]
fn a_look_is_cleaned_alike() {
    let golden = Golden::load("rules");
    golden.replay("cleanLook", |(input,): (Value,)| {
        written(&clean_look(&input))
    });
    golden.replay("presetLook", |(name,): (String,)| {
        written(&preset_look(&name))
    });
}

#[test]
fn a_setup_is_cleaned_alike() {
    Golden::load("rules").replay("cleanSetup", |(raw,): (Value,)| written(&clean_setup(&raw)));
}

#[test]
fn a_cleaned_setup_is_described_alike() {
    let golden = Golden::load("rules");
    golden.replay("describeSetup", |(raw,): (Value,)| {
        describe_setup(&clean_setup(&raw))
    });
    golden.replay("pickupList", |(raw,): (Value,)| {
        written(&pickup_list(&clean_setup(&raw)))
    });
}

/// The place of a mix among the mixes of its weapon, as the recording names it.
fn place(w: Weapon, mix: &innerkarts_sim::mixes::Mix) -> usize {
    let found = mixes_of(w).iter().position(|m| std::ptr::eq(m, mix));
    found.expect("a mix of this weapon")
}

#[test]
fn mixes_are_found_and_drawn_alike() {
    let golden = Golden::load("rules");
    golden.replay("mixOf", |(w, key): (Weapon, String)| {
        mix_of(w, &key).map(|mix| place(w, mix))
    });
    golden.replay("rollMix", |(w, seed): (Weapon, u32)| {
        let mut rng = Rng::from_seed(seed);
        [0; 3].map(|_| place(w, roll_mix(w, &mut rng)))
    });
}

#[test]
fn the_login_name_is_recognised_alike() {
    Golden::load("rules").replay("isSuperName", |(name,): (Value,)| is_super_name_json(&name));
}

#[test]
fn every_recorded_case_is_replayed() {
    let replayed = [
        "cleanLook",
        "cleanSetup",
        "describeSetup",
        "isLive",
        "isScoring",
        "isSuperName",
        "mixOf",
        "pickupList",
        "presetLook",
        "rollMix",
    ];
    assert_eq!(Golden::load("rules").cases(), replayed);
}
