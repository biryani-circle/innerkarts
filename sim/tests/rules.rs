//! The small rules of `shared/ctf.js`, `garage.js` and `setup.js` against their ports in
//! `innerkarts_sim::{ctf, garage, setup}`.
//!
//! Most of them judge what a browser sent, and the recording is a list of things a browser
//! should not send: wrong types, missing and misspelt fields, pictures one character too
//! long, names dressed in every kind of white space. A look and a setup are compared as
//! the text `JSON.stringify` makes of them, so the order of their keys counts too.

mod support;

use innerkarts_sim::ctf::{is_live, is_scoring};
use innerkarts_sim::garage::{clean_look, preset_look};
use innerkarts_sim::rules::Phase;
use innerkarts_sim::setup::{clean_setup, is_super_name_json};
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
fn the_login_name_is_recognised_alike() {
    Golden::load("rules").replay("isSuperName", |(name,): (Value,)| is_super_name_json(&name));
}

#[test]
fn every_recorded_case_is_replayed() {
    let replayed = [
        "cleanLook",
        "cleanSetup",
        "isLive",
        "isScoring",
        "isSuperName",
        "presetLook",
    ];
    assert_eq!(Golden::load("rules").cases(), replayed);
}
