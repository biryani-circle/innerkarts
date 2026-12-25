//! Whole matches: `innerkarts_sim::bots` plays again what the bots of the Node server
//! (`server/bots.js`) did in a recorded match, call by call, in both arenas.
//!
//! The recording (`tools/export/retired/brains.mjs`) is a log of every call the game made
//! into its bots: each brain that was created, each respawn, each team plan and each
//! think, with what the match looked like at that moment and what came of the call. Here
//! a [`Stage`] stands in for the game. It shows the bots the recorded match, and a
//! [`Bots`] is asked the same things in the same order with the same dice. Brains carry
//! what they know from think to think, so one wrong decision shows in everything after it.
//!
//! The Node server is no longer in this tree: the recorder takes its last version out of
//! git and plays it on the `shared/` of this tree (`npm run reference`). That server ticks
//! 30 times a second and its bots think on every tick, where the Rust game ticks 128 times
//! and lets them think on every fourth. A brain is told the time and how much of it has
//! passed, so the match is replayed at the rate it was played at, which the recording
//! names. `tools/export/retired/README.md` says what to do when the bots here are meant
//! to part from that server's.
//!
//! Held to the JavaScript **exactly**: every random number drawn (how many, and so which),
//! every job and lane, every purpose down to the numbers in it, whom a bot chases, and
//! every press, release and reset. Held **within [`CLOSE`]**: the throttle and the wheel,
//! which come through sines and arc tangents and are written with six decimals.
//!
//! To see what a replay covered:
//!
//! ```text
//! cargo test -j 3 -p innerkarts-sim --test bots_brain -- --nocapture
//! ```
//!
//! To hold the bots to a longer match than the ones checked in, record one with
//! `node tools/export/retired/bots-match.mjs` and name the file in `BOTS_MATCH`.

mod bots_stage;
mod support;

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use bots_stage::{Changes, KartRow, Stage};
use innerkarts_sim::arena::Arena;
use innerkarts_sim::bots::{Act, Bots, Nav, World};
use innerkarts_sim::rng::Rng;
use innerkarts_sim::setup::Level;
use innerkarts_sim::team::{PerTeam, Team};
use serde::Deserialize;
use serde_json::Value;
use support::Golden;

/// How far the throttle and the wheel may be from the recording, which rounds them to a
/// millionth.
const CLOSE: f64 = 2e-6;
/// The most random numbers one call draws: a patrol point takes 25 and a hunter one for
/// each enemy.
const MOST_DRAWS: u32 = 200;

/// What a row of the log is a call of.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum What {
    Start,
    Enlist,
    Reset,
    Plan,
    Think,
}

/// `[what, who, tick, draws, world, karts, dt]`
type Call = (
    What,
    u32,
    u32,
    u64,
    Option<Changes>,
    Vec<KartRow>,
    Option<f64>,
);
/// `[t0, seed, red level, blue level, tick in milliseconds]`
type Started = (f64, u32, Level, Level, f64);
/// `[style, lane, nerve]`
type Enlisted = (String, Option<String>, f64);
/// `[draws after, [[bot, job, lane], ...]]`
type Planned = (u64, Vec<(u32, String, Option<String>)>);
/// `[draws after, throttle, steer, act, job, goalKey, chaseId]`
type Thought = (u64, f64, f64, Option<String>, String, String, u32);

fn read<T: serde::de::DeserializeOwned>(want: &Value) -> T {
    serde_json::from_value(want.clone()).unwrap_or_else(|error| panic!("answer {want}: {error}"))
}

/// What a replay went through, for the summary.
#[derive(Debug, Default)]
struct Covered {
    thinks: u32,
    plans: u32,
    resets: u32,
    draws: u64,
    acts: BTreeMap<String, u32>,
    jobs: BTreeMap<String, u32>,
    purposes: BTreeMap<String, u32>,
    widest: f64,
    /// The time the thinks took, all together.
    thinking: Duration,
}

/// A recorded match being played again.
struct Replay<'a> {
    arena: &'a Arena,
    nav: &'static Nav,
    stage: Stage,
    bots: Bots,
    rng: Rng,
    /// The random numbers drawn so far, by the bots or by the game around them.
    drawn: u64,
    t0: f64,
    /// The length of a tick of the server that was recorded, which is not this one's.
    tick_ms: f64,
    /// The last tick each team has planned on.
    planned: PerTeam<u32>,
    covered: Covered,
    /// What came out different, for the report.
    different: Vec<String>,
}

impl Replay<'_> {
    fn now(&self, tick: u32) -> f64 {
        self.t0 + f64::from(tick) * self.tick_ms
    }

    fn lane_name(&self, id: u32) -> Option<String> {
        let lane = self.bots.brain(id).and_then(|brain| brain.lane())?;
        Some(self.nav.lanes()[lane].clone())
    }

    /// Lets the game draw what it drew between two calls into the bots.
    fn catch_up(&mut self, draws: u64, label: &str) {
        if self.drawn > draws {
            let ahead = self.drawn - draws;
            self.different.push(format!(
                "{label}: the bots have drawn {ahead} more random numbers than in JavaScript"
            ));
            // Start over from the right place, so what follows can still be compared.
            self.drawn = draws;
            return;
        }
        while self.drawn < draws {
            self.rng.random();
            self.drawn += 1;
        }
    }

    /// Makes a call and counts the random numbers it drew.
    fn drawing<T>(&mut self, call: impl FnOnce(&mut Self) -> T) -> T {
        let mut before = self.rng.clone();
        let out = call(self);
        let mut drew = 0;
        while before != self.rng {
            before.random();
            drew += 1;
            assert!(
                drew <= MOST_DRAWS,
                "a call drew more than {MOST_DRAWS} numbers"
            );
        }
        self.drawn += u64::from(drew);
        out
    }

    /// The plans the JavaScript left out of the log because nothing came of them. Nothing
    /// may come of them here either.
    fn plan_quietly(&mut self, team: Team, until: u32) {
        while self.planned[team] < until {
            self.planned[team] += 1;
            let (tick, before) = (self.planned[team], self.rng.clone());
            let now = self.now(tick);
            self.bots.plan(&self.stage, team, now, &mut self.rng);
            if before != self.rng {
                self.different.push(format!(
                    "tick {tick}: {team:?} planned and JavaScript did not"
                ));
                self.rng = before;
            }
        }
    }

    fn check<T: PartialEq + std::fmt::Debug>(&mut self, label: &str, what: &str, got: T, want: T) {
        if got != want {
            self.different.push(format!(
                "{label}: {what}\n    JavaScript {want:?}\n    Rust       {got:?}"
            ));
        }
    }

    fn enlist(&mut self, id: u32, label: &str, want: &Value) {
        let (style, lane, nerve): Enlisted = read(want);
        let team = self.stage.team_of(id);
        let got = self.drawing(|replay| replay.bots.enlist(id, team, &mut replay.rng));
        self.check(label, "style", got.name().to_owned(), style);
        self.check(label, "lane", self.lane_name(id), lane);
        let got = self.bots.brain(id).map(|brain| brain.nerve());
        self.check(label, "nerve", got, Some(nerve));
    }

    fn reset(&mut self, id: u32, label: &str, want: &Value) {
        let (lane,): (Option<String>,) = read(want);
        self.drawing(|replay| replay.bots.respawn(id, &mut replay.rng));
        self.check(label, "lane", self.lane_name(id), lane);
        self.covered.resets += 1;
    }

    fn plan(&mut self, team: Team, tick: u32, label: &str, want: &Value) {
        let (draws, jobs): Planned = read(want);
        self.planned[team] = tick;
        let now = self.now(tick);
        self.drawing(|replay| replay.bots.plan(&replay.stage, team, now, &mut replay.rng));
        self.check(label, "random numbers drawn", self.drawn, draws);
        let got: Vec<_> = (jobs.iter())
            .map(|(id, _, _)| {
                let job = self.bots.brain(*id).map(|brain| brain.job().name());
                (
                    *id,
                    job.unwrap_or("no brain").to_owned(),
                    self.lane_name(*id),
                )
            })
            .collect();
        self.check(label, "jobs", got, jobs);
        self.covered.plans += 1;
    }

    fn think(&mut self, id: u32, tick: u32, dt: f64, label: &str, want: &Value) {
        let (draws, throttle, steer, act, job, purpose, chase): Thought = read(want);
        let now = self.now(tick);
        let held = self.stage.driver(id).and_then(|me| me.weapon);
        let began = Instant::now();
        let thought = self.drawing(|replay| {
            replay
                .bots
                .think(&replay.stage, id, dt, now, &mut replay.rng)
        });
        self.covered.thinking += began.elapsed();
        let brain = self.bots.brain(id).expect("a bot that thinks has a brain");
        let got_act = thought.act.map(|act| match act {
            Act::Press => "press",
            Act::Release => "release",
            Act::GiveUp => "giveup",
        });
        let got = (
            self.drawn,
            got_act.map(str::to_owned),
            brain.job().name().to_owned(),
            brain.purpose().to_string(),
            brain.chase().unwrap_or(0),
        );
        let off = (thought.input.throttle - throttle)
            .abs()
            .max((thought.input.steer - steer).abs());
        // A difference that is not a number is a difference.
        let close = off <= CLOSE;
        if close {
            self.covered.widest = self.covered.widest.max(off);
        } else {
            let input = thought.input;
            self.different.push(format!(
                "{label}: the controls\n    JavaScript throttle {throttle} steer {steer}\n    Rust       throttle {} steer {}",
                input.throttle, input.steer
            ));
        }
        let covered = &mut self.covered;
        covered.thinks += 1;
        *covered.jobs.entry(job.clone()).or_default() += 1;
        let kind: String = purpose
            .chars()
            .take_while(char::is_ascii_alphabetic)
            .collect();
        *covered.purposes.entry(kind).or_default() += 1;
        if let Some(act) = &act {
            // A press is counted under the weapon it fires.
            let with = held.filter(|_| act == "press");
            let name = with.map_or(act.clone(), |weapon| format!("{weapon:?}").to_lowercase());
            *covered.acts.entry(name).or_default() += 1;
        }
        self.check(
            label,
            "draws, act, job, purpose, chase",
            got,
            (draws, act, job, purpose, chase),
        );
    }
}

/// Plays a recorded match again and returns what it covered. Panics with the first calls
/// that came out different.
fn replay(arena: &Arena, golden: &Golden) -> Covered {
    let log = golden.rows::<Call, Value>("match");
    let ((what, ..), started) = &log[0];
    assert_eq!(*what, What::Start, "the log begins with the start");
    let (t0, seed, red, blue, tick_ms): Started = read(started);
    let mut replay = Replay {
        arena,
        nav: Nav::of(arena),
        stage: Stage::new(arena),
        bots: Bots::new(arena, PerTeam { red, blue }),
        rng: Rng::from_seed(seed),
        drawn: 0,
        t0,
        tick_ms,
        planned: PerTeam { red: 0, blue: 0 },
        covered: Covered::default(),
        different: Vec::new(),
    };
    for (row, ((what, who, tick, draws, world, karts, dt), want)) in log.iter().enumerate().skip(1)
    {
        let label = format!("row {row}, tick {tick}, {what:?} {who}");
        // Red plans before blue and both before anyone thinks, each seeing the match as it
        // was then: before what this row says has changed.
        let (red, blue) = match (what, who) {
            (What::Plan, 0) => (tick - 1, tick - 1),
            (What::Plan, _) => (*tick, tick - 1),
            (What::Think, _) => (*tick, *tick),
            _ => (0, 0),
        };
        replay.plan_quietly(Team::Red, red);
        replay.plan_quietly(Team::Blue, blue);
        if let Some(world) = world {
            replay.stage.apply(world);
        }
        replay.stage.show(karts);
        replay.catch_up(*draws, &label);
        match what {
            What::Start => panic!("{label}: a second start"),
            What::Enlist => replay.enlist(*who, &label, want),
            What::Reset => replay.reset(*who, &label, want),
            What::Plan => replay.plan(Team::ALL[*who as usize], *tick, &label, want),
            What::Think => {
                let dt = dt.expect("a think says how long it is since the last");
                replay.think(*who, *tick, dt, &label, want);
            }
        }
        // What follows a wrong decision is wrong too: the first few say what happened.
        if replay.different.len() >= 6 {
            break;
        }
    }
    assert!(
        replay.different.is_empty(),
        "the bots on {} part from the JavaScript:\n  {}",
        replay.arena.name,
        replay.different.join("\n  "),
    );
    replay.covered.draws = replay.drawn;
    replay.covered
}

fn report(arena: &Arena, covered: &Covered) {
    let list = |counts: &BTreeMap<String, u32>| {
        let entries = counts.iter().map(|(name, count)| format!("{name} {count}"));
        entries.collect::<Vec<_>>().join(", ")
    };
    println!(
        "\n{}: {} thinks, {} plans and {} respawns agree, with {} random numbers drawn",
        arena.name, covered.thinks, covered.plans, covered.resets, covered.draws
    );
    println!(
        "  controls within {:.1e}, {:.1} microseconds a think in this build",
        covered.widest,
        covered.thinking.as_secs_f64() * 1e6 / f64::from(covered.thinks.max(1))
    );
    println!("  acts      {}", list(&covered.acts));
    println!("  jobs      {}", list(&covered.jobs));
    println!("  purposes  {}", list(&covered.purposes));
}

#[test]
fn the_bots_play_the_recorded_matches_again() {
    support::in_each_arena("brains", |arena, golden| {
        let covered = replay(arena, golden);
        report(arena, &covered);
        assert!(covered.thinks > 1000 && covered.plans > 10);
        let fired = covered.acts.keys().any(|act| act != "giveup");
        assert!(fired, "nobody fired");
        assert!(covered.jobs.len() >= 3, "the bots all do the same");
    });
}

/// A longer match, recorded with `node tools/export/retired/bots-match.mjs` into the file `BOTS_MATCH`.
#[test]
fn the_bots_play_a_match_of_your_own_again() {
    let Ok(path) = std::env::var("BOTS_MATCH") else {
        return;
    };
    let text = std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("{path}: {error}"));
    let golden: Golden =
        serde_json::from_str(&text).unwrap_or_else(|error| panic!("{path}: {error}"));
    let arena = golden.arena.as_deref().and_then(Arena::named);
    let arena = arena.unwrap_or_else(|| panic!("{path}: no arena"));
    report(arena, &replay(arena, &golden));
}
