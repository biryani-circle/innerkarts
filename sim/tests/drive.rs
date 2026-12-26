//! Whole drives: `innerkarts_sim::physics` follows `shared/physics.js` step by step through
//! a few seconds of driving, bumping, falling and sliding, in both arenas.
//!
//! `tests/physics.rs` holds single steps to the JavaScript. Here every step starts from the
//! one before, so a last bit that differs in a sine can grow. How far it grows is the point:
//! the browser predicts its own kart with the JavaScript, and the gap between the two after
//! a while is a correction the player may see. The test fails beyond [`Allowed`] and prints
//! the widest gap of every drive. To read them:
//!
//! ```text
//! cargo test -j 3 -p innerkarts-sim --test drive -- --nocapture
//! ```

mod support;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::kart::Kart;
use innerkarts_sim::net::net;
use innerkarts_sim::physics::{
    Input, collide_all, freeze_kart, knock_kart, on_ramp, punch_kart, ramming, step_kart,
};
use serde::Deserialize;
use support::karts::{Gap, Row};
use support::{Golden, in_each_arena};

/// What happens to a kart before a stretch of a drive.
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
enum First {
    /// A blast throws kart `.0` with this velocity.
    Knock(usize, f64, f64, f64),
    /// Kart `.0` is frozen for `.1` seconds.
    Freeze(usize, f64),
    /// Kart `.0` has frostbite for `.1` seconds.
    Cold(usize, f64),
    /// Kart `.0` is punched toward the heading `.1`, with this spin and this power. How
    /// much of a ramp it stands on is asked of `on_ramp`, as the server does.
    Punch(usize, f64, f64, f64),
}

/// A stretch of a drive: so many steps, what each driver holds as `[throttle, steer]`, and
/// what happens first. See `tools/export/golden/drive.mjs`.
type Stretch = (u32, Vec<[f64; 2]>, Option<First>);

/// How far a drive may part from the JavaScript's.
///
/// Each step may add the last bit of a sine to what the steps before left, so the allowance
/// grows with the steps made: a millionth of a millionth of a unit for each. That is ten
/// thousand times what the recorded drives show, which is 6e-14 at the widest, and after ten
/// seconds it is still about a billionth of a unit where a kart is 2.6 units wide.
///
/// Nudging the last bit of every sine, cosine, arc tangent, exponential and power the
/// JavaScript takes moves these drives by 5e-14 at most. The heading is never computed
/// from them, so the nudges do not feed back.
struct Allowed;

impl Allowed {
    /// The widest gap in any field after `steps` steps.
    fn after(steps: u32) -> f64 {
        1e-12 * (1.0 + f64::from(steps))
    }
}

/// One step of the server: every kart moves, then they are pushed out of each other.
/// Karts take turns being red and blue, as in the recording.
fn step_all(arena: &Arena, karts: &mut [Kart], held: &[[f64; 2]]) {
    let dt = net().step;
    for (kart, &[throttle, steer]) in karts.iter_mut().zip(held) {
        step_kart(arena, kart, Input { throttle, steer }, dt, None);
    }
    let rams: Vec<bool> = karts.iter().map(ramming).collect();
    let bumps = |a: usize, b: usize| a % 2 == b % 2 || !(rams[a] || rams[b]);
    collide_all(arena, &mut karts.iter_mut().collect::<Vec<_>>(), bumps);
}

/// Follows one recorded drive and returns the steps it took and the widest gap on the way.
fn follow(arena: &Arena, golden: &Golden, drive: &str) -> (u32, Gap) {
    let stretches = golden.rows::<Stretch, Vec<Row>>(drive);
    let ((first, _, _), start) = &stretches[0];
    assert_eq!(*first, 0, "{drive}: the first row is the start");
    let mut karts: Vec<Kart> = start.iter().map(|Row(kart)| kart.clone()).collect();

    let (mut steps, mut widest) = (0, Gap::default());
    for ((count, held, first), want) in &stretches[1..] {
        match *first {
            Some(First::Knock(kart, vx, vy, vz)) => knock_kart(&mut karts[kart], vx, vy, vz),
            Some(First::Freeze(kart, seconds)) => freeze_kart(&mut karts[kart], seconds),
            Some(First::Cold(kart, seconds)) => karts[kart].cold_t = seconds,
            Some(First::Punch(kart, yaw, spin, power)) => {
                let ramp = on_ramp(arena, &karts[kart], Some(yaw));
                punch_kart(&mut karts[kart], yaw, spin, power, ramp);
            }
            None => {}
        }
        for _ in 0..*count {
            step_all(arena, &mut karts, held);
        }
        steps += count;
        for (got, Row(want)) in karts.iter().zip(want) {
            let gap = Gap::between(got, want);
            assert!(
                gap.any <= Allowed::after(steps),
                "{drive} on {}: after {steps} steps the karts are {:e} apart\n  JavaScript {want:?}\n  Rust       {got:?}",
                arena.name,
                gap.any,
            );
            assert_eq!(got.grounded, want.grounded, "{drive}: after {steps} steps");
            widest = widest.widest(gap);
        }
    }
    (steps, widest)
}

#[test]
fn drives_stay_with_the_javascript() {
    println!("\nThe widest gap between Rust and JavaScript over each recorded drive:");
    println!(
        "  {:<11}{:<26}{:>5}  {:>10}  {:>10}  {:>10}",
        "arena", "drive", "steps", "position", "heading", "any field"
    );
    in_each_arena("drive", |arena, golden| {
        for drive in golden.cases() {
            let (steps, gap) = follow(arena, golden, drive);
            assert!(steps >= 2 * net().tick_hz, "{drive}: at least two seconds");
            println!(
                "  {:<11}{drive:<26}{steps:>5}  {:>10.1e}  {:>10.1e}  {:>10.1e}",
                arena.name, gap.position, gap.heading, gap.any
            );
        }
    });
}

#[test]
fn the_drives_cover_what_a_match_does() {
    in_each_arena("drive", |arena, golden| {
        let drives = golden.cases();
        for needed in [
            "weave",
            "wall scrape",
            "reverse off a ledge",
            "two karts head on",
            "three karts in a heap",
            "knocked into the air",
            "frozen in a turn",
            "brake and turn",
            "head on into a wall",
            "boosted into a wall",
            "spiky over a slope",
            "frostbite",
            "punched across the floor",
            "punched into a wall",
            "punched along a wall",
            "punched up a slope",
            "punched into another kart",
            "rear ended",
            "side by side",
        ] {
            assert!(
                drives.contains(&needed),
                "{needed} is missing on {}",
                arena.name
            );
        }
        // A pad of each kind is driven over wherever the arena has one.
        for pad in &arena.pads {
            let drive = format!("{:?} pad", pad.kind).to_lowercase();
            assert!(
                drives.contains(&drive.as_str()),
                "{drive} is missing on {}",
                arena.name
            );
        }
    });
}
