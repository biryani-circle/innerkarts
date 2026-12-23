//! `innerkarts_sim::js` against Node. What the language defines exactly has to come out as
//! the very same number or text. The maths library has to agree within the last bit: the
//! golden file marks those cases `close`, and `innerkarts_sim::js` says why.

mod support;

use innerkarts_sim::js::{self, Num};
use innerkarts_sim::rng::Rng;
use support::Golden;

fn one(golden: &Golden, case: &str, port: fn(f64) -> f64) {
    golden.replay(case, |(x,): (Num,)| Num(port(x.0)));
}

fn two(golden: &Golden, case: &str, port: fn(f64, f64) -> f64) {
    golden.replay(case, |(a, b): (Num, Num)| Num(port(a.0, b.0)));
}

#[test]
fn the_maths_library_agrees_within_the_last_bit() {
    let golden = Golden::load("js");
    one(&golden, "sin", js::sin);
    one(&golden, "cos", js::cos);
    one(&golden, "sin far", js::sin);
    one(&golden, "cos far", js::cos);
    one(&golden, "tan", js::tan);
    one(&golden, "atan", js::atan);
    one(&golden, "exp", js::exp);
    two(&golden, "atan2", js::atan2);
    two(&golden, "pow", js::pow);
}

#[test]
fn a_square_is_a_product() {
    one(&Golden::load("js"), "square", |x| x * x);
}

#[test]
fn hypot_adds_up_as_v8_does() {
    let golden = Golden::load("js");
    two(&golden, "hypot", js::hypot);
    golden.replay("hypot3", |(a, b, c): (Num, Num, Num)| {
        Num(js::hypot3(a.0, b.0, c.0))
    });
}

#[test]
fn rounding_and_ordering_follow_javascript() {
    let golden = Golden::load("js");
    one(&golden, "round", js::round);
    one(&golden, "sign", js::sign);
    one(&golden, "round2", js::round2);
    one(&golden, "round3", js::round3);
    two(&golden, "min", js::min);
    two(&golden, "max", js::max);
}

#[test]
fn numbers_are_written_as_javascript_writes_them() {
    let golden = Golden::load("js");
    golden.replay("toString", |(x,): (Num,)| js::to_string(x.0));
    golden.replay("toJson", |(x,): (Num,)| js::to_json(x.0));
}

#[test]
fn the_generator_follows_simtest_js() {
    Golden::load("js").replay("lcg", |(seed,): (u32,)| {
        let mut rng = Rng::from_seed(seed);
        (0..8).map(|_| Num(rng.random())).collect::<Vec<_>>()
    });
}

#[test]
fn every_recorded_case_is_replayed() {
    let replayed = [
        "atan", "atan2", "cos", "cos far", "exp", "hypot", "hypot3", "lcg", "max", "min", "pow",
        "round", "round2", "round3", "sign", "sin", "sin far", "square", "tan", "toJson",
        "toString",
    ];
    assert_eq!(Golden::load("js").cases(), replayed);
}
