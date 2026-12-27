//! Whole matches, written down message for message and played again.
//!
//! A recording (`tests/golden/transcript-<name>-<arena>.json`) holds everything that went
//! into a game and everything the game sent: a match of two against two from the first
//! join to the start of the next match, two super users working through every weapon, a
//! lobby of people coming, going and sending nonsense, one driver alone who fetches the
//! flag, the quick match of four bots a side, a private room whose bots make way for
//! people who come and go, and a game with the Randomizer on. This test sends [`Game`]
//! the same text at the same ticks, from the same seed, and holds every frame it sends
//! against the recording: every message, every event, the whole numbers of every snapshot
//! and one snapshot in 512 in full. Nothing may differ, not a number's last bit and not
//! the order of two messages. The rows of a recording are described at the top of
//! `transcript/record.rs`.
//!
//! # Where the recordings come from
//!
//! From this game. They were first made on the JavaScript server this one replaced, and
//! held the port to it; since the rules moved on (`shared/`), they are recorded from the
//! Rust game itself and guard it against changing by accident. The game computes its
//! sines in software (`innerkarts_sim::js`), so the same match is the same on every
//! machine, and a recording that stops agreeing has found a change in the game.
//!
//! If the change is meant, record again and read the diff:
//!
//! ```text
//! BLESS=1 cargo test -j 3 -p innerkarts-sim --test transcript -- --nocapture
//! ```
//!
//! (`npm run bless` does that for every recording the Rust tests write.) With `BLESS`
//! set, each test first plays its scenario (`transcript/scenarios.rs`) from its seed and
//! writes the files, and then replays them as always. The people in a scenario are played
//! by bots' brains that answer over a socket (`transcript/record.rs`), so they find their
//! way in whatever the game has become; only their messages are written down, and a
//! replay needs no brain. Each test also asks that what its scenario is there to show did
//! happen (`Scenario::must`): a recording of karts stuck in a corner guards nothing.

#[path = "support/json.rs"]
mod json;
#[path = "transcript/record.rs"]
mod record;
#[path = "transcript/scenarios.rs"]
mod scenarios;

use std::collections::{BTreeMap, VecDeque};
use std::path::PathBuf;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::game::{ConnId, Game, GameConfig};
use innerkarts_sim::js;
use innerkarts_sim::net::net;
use innerkarts_sim::rng::Rng;
use innerkarts_sim::setup::Level;
use innerkarts_sim::team::PerTeam;
use scenarios::Scenario;
use serde::Deserialize;
use serde_json::{Value, json};

/// The clock of a recording starts here.
const START: f64 = 1_700_000_000_000.0; // `MANUAL_EPOCH_MS` of server/src/clock.rs

/// When the tick after this one is: in whole milliseconds, as the server's clocks count.
fn next_tick(now: f64) -> f64 {
    let ticks = ((now - START) / net().tick_ms).round() + 1.0;
    START + (ticks * net().tick_ms).round()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Recording {
    suite: String,
    arena: String,
    script: Vec<Vec<Value>>,
}

/// `new Game(options)`, as a recording's first row gives the options.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Options {
    team_size: u32,
    cap_limit: u32,
    match_seconds: f64,
    countdown_seconds: f64,
    overtime_seconds: f64,
    flag_return_seconds: f64,
    always_run: bool,
    items: Option<Vec<innerkarts_sim::rules::Weapon>>,
    /// The recordings without bots leave these three out.
    #[serde(default)]
    bots: bool,
    #[serde(default)]
    bot_count: Option<u32>,
    #[serde(default)]
    bot_level: PerTeam<Level>,
    /// The Randomizer.
    #[serde(default)]
    random: bool,
}

impl Options {
    fn config(self) -> GameConfig {
        GameConfig {
            team_size: self.team_size,
            cap_limit: self.cap_limit,
            match_seconds: self.match_seconds,
            bots: self.bots,
            bot_count: self.bot_count,
            bot_level: self.bot_level,
            random: self.random,
            countdown_seconds: self.countdown_seconds,
            overtime_seconds: self.overtime_seconds,
            flag_return_seconds: self.flag_return_seconds,
            always_run: self.always_run,
            items: self.items.unwrap_or_default(),
            // In place of the fingerprint of shared/, which is not the match.
            build: "golden".to_owned(),
            ..GameConfig::default()
        }
    }
}

/// Holds a value the game sent against the recorded one. `path` says where in the message
/// they are.
fn agree(got: &Value, want: &Value, path: &str) -> Result<(), String> {
    match (got, want) {
        (Value::Number(a), Value::Number(b)) => {
            let (a, b) = (
                a.as_f64().unwrap_or(f64::NAN),
                b.as_f64().unwrap_or(f64::NAN),
            );
            if a == b {
                Ok(())
            } else {
                Err(format!("{path}: {a} now, {b} recorded"))
            }
        }
        (Value::Array(a), Value::Array(b)) => {
            if a.len() != b.len() {
                return Err(format!(
                    "{path}: {} items now, {} recorded\n  now      {got}\n  recorded {want}",
                    a.len(),
                    b.len()
                ));
            }
            a.iter()
                .zip(b)
                .enumerate()
                .try_for_each(|(i, (a, b))| agree(a, b, &format!("{path}[{i}]")))
        }
        (Value::Object(a), Value::Object(b)) => {
            for (key, b) in b {
                match a.get(key) {
                    Some(a) => agree(a, b, &format!("{path}.{key}"))?,
                    None => {
                        return Err(format!(
                            "{path}.{key}: missing now\n  now      {got}\n  recorded {want}"
                        ));
                    }
                }
            }
            match a.keys().find(|key| !b.contains_key(*key)) {
                Some(key) => Err(format!("{path}.{key}: not in the recorded message")),
                None => Ok(()),
            }
        }
        _ if got == want => Ok(()),
        _ => Err(format!("{path}: {got} now, {want} recorded")),
    }
}

/// Everything in a snapshot that is a whole number, as one line: `digestText` of
/// `tools/export/digest.mjs`. Change both or neither.
fn digest_text(m: &Value) -> String {
    fn show(v: &Value) -> String {
        match v {
            Value::Number(n) => js::to_string(n.as_f64().unwrap_or(f64::NAN)),
            Value::String(text) => text.clone(),
            Value::Bool(yes) => u8::from(*yes).to_string(),
            _ => String::new(),
        }
    }
    let mut parts: Vec<String> = Vec::new();
    let mut push = |v: &Value| parts.push(show(v));
    let rows = |key: &str| m[key].as_array().cloned().unwrap_or_default();
    let bar = json!("|");
    let end = json!(";");

    push(&m["ph"]);
    let nobody = json!("-");
    push(if m["w"].is_null() { &nobody } else { &m["w"] });
    for v in [&m["tl"], &m["sc"][0], &m["sc"][1], &bar] {
        push(v);
    }
    for p in rows("p") {
        for i in [0, 5, 6, 7, 8, 9, 10] {
            push(&p[i]);
        }
        push(&end);
    }
    push(&bar);
    for f in rows("f") {
        for i in [0, 4, 5] {
            push(&f[i]);
        }
        push(&end);
    }
    push(&bar);
    push(&m["b"]);
    push(&bar);
    for r in rows("r") {
        for i in [0, 1, 8, 9, 10, 11, 12] {
            push(&r[i]);
        }
        push(&json!(r.as_array().is_some_and(|r| r.len() > 13)));
        push(&end);
    }
    push(&bar);
    for t in rows("m") {
        for i in [0, 4, 5, 6] {
            push(&t[i]);
        }
        push(&end);
    }
    push(&bar);
    for g in rows("g") {
        for i in [0, 4] {
            push(&g[i]);
        }
        push(&end);
    }
    push(&bar);
    push(&json!(rows("e").len()));
    let own = &m["self"];
    if !own.is_null() {
        let kart = &own["kart"];
        for v in [
            &bar,
            &own["q"],
            &own["ack"],
            &own["gives"],
            &own["owed"],
            &kart["grounded"],
            &kart["hops"],
        ] {
            push(v);
        }
    }
    parts.join(",")
}

/// FNV-1a, as the recorder hashes.
fn hash(seed: u32, text: &str) -> u32 {
    text.bytes().fold(seed, |hash, byte| {
        (hash ^ u32::from(byte)).wrapping_mul(16_777_619)
    })
}

const FNV: u32 = 2_166_136_261;

/// Where a replay stopped agreeing with its recording.
#[derive(Debug)]
struct Parted {
    row: usize,
    ticks: u64,
    what: String,
}

struct Replay {
    game: Game,
    now: f64,
    ticks: u64,
    /// What the game has sent and no row has accounted for yet, in the order it was sent.
    sent: VecDeque<(u64, Value)>,
    /// The snapshot each socket got last.
    snapshots: BTreeMap<u64, Value>,
    /// How much was compared: messages, snapshots, snapshots in full.
    compared: [usize; 3],
    /// The kinds of message and of event that were compared, as a [`record::Tally`]
    /// counts them.
    seen: BTreeMap<String, u32>,
}

impl Replay {
    fn collect(&mut self) {
        for (conn, frame) in self.game.drain_outbox() {
            let frame = serde_json::from_str(&frame)
                .unwrap_or_else(|error| panic!("sent what is not JSON ({error}): {frame}"));
            self.sent.push_back((conn.0, frame));
        }
    }

    fn tick(&mut self, count: u64) {
        for _ in 0..count {
            self.now = next_tick(self.now);
            self.ticks += 1;
            self.game.tick(self.now);
        }
    }

    fn saw(&mut self, key: String) {
        *self.seen.entry(key).or_default() += 1;
    }

    /// One row of the recording.
    fn row(&mut self, row: &[Value]) -> Result<(), String> {
        let conn = || ConnId(row[1].as_u64().expect("a socket's number"));
        let kind = row[0].as_str().expect("a row starts with its kind");
        let acts = !matches!(kind, "got" | "snaps" | "whole" | "congest");
        if let Some((to, frame)) = self.sent.front().filter(|_| acts) {
            return Err(format!(
                "nothing more was recorded, but socket {to} got {frame}"
            ));
        }
        match kind {
            "connect" => self.game.connect(conn()),
            "close" => self.game.disconnect(conn(), self.now),
            "congest" => self.game.set_congested(conn(), row[2] == json!(true)),
            "reset" => self.game.reset_match(self.now),
            "send" => {
                let text = row[2].as_str().expect("the text sent");
                self.game.receive(conn(), text, self.now);
            }
            "drive" => {
                let text = json!({ "t": "input", "q": row[2], "s": row[3], "n": row[4], "throttle": row[5], "steer": row[6] });
                self.game.receive(conn(), &text.to_string(), self.now);
            }
            "tick" => self.tick(row[1].as_u64().expect("a number of ticks")),
            "quiet" => return self.quiet(row),
            "got" => {
                let to: Vec<u64> = match &row[1] {
                    Value::Array(list) => list.iter().filter_map(Value::as_u64).collect(),
                    one => one.as_u64().into_iter().collect(),
                };
                for want_to in to {
                    let Some((to, frame)) = self.sent.pop_front() else {
                        return Err(format!(
                            "nothing sent now, socket {want_to} is recorded to get {}",
                            row[2]
                        ));
                    };
                    if to != want_to {
                        return Err(format!(
                            "socket {to} got {frame}, recorded is socket {want_to} getting {}",
                            row[2]
                        ));
                    }
                    agree(&frame, &row[2], "").map_err(|what| format!("to socket {to}: {what}"))?;
                    self.compared[0] += 1;
                    self.saw(frame["t"].as_str().unwrap_or("?").to_owned());
                }
            }
            "snaps" => {
                let none = json!([]);
                let events = row.get(2).unwrap_or(&none);
                let (all, texts) = self.snaps(events, row.get(3))?;
                if Some(u64::from(all)) != row[1].as_u64() {
                    return Err(format!(
                        "the whole numbers of {} snapshots differ from the recorded ones. Now they are\n{}\n  (per player: id, hp, flags, weapon, ammo, respawn, pickup)",
                        texts.len(),
                        texts.join("\n")
                    ));
                }
                for event in events.as_array().into_iter().flatten() {
                    let kind = event["k"].as_str().unwrap_or("?");
                    let what = ["how", "a", "w"]
                        .iter()
                        .find_map(|key| event[*key].as_str());
                    self.saw(what.map_or(kind.to_owned(), |what| format!("{kind} {what}")));
                    self.saw(kind.to_owned());
                }
            }
            "whole" => {
                let to = row[1].as_u64().expect("a socket's number");
                let Some(frame) = self.snapshots.get(&to) else {
                    return Err(format!("socket {to} got no snapshot"));
                };
                agree(frame, &row[2], "")
                    .map_err(|what| format!("snapshot to socket {to}: {what}"))?;
                self.compared[2] += 1;
            }
            other => panic!("a row of kind {other:?}"),
        }
        if acts {
            self.collect();
        }
        Ok(())
    }

    /// The snapshots of one tick, taken off what was sent: the checksum over all of them
    /// and what went into it. Their events must be `events`, or what `others` holds for
    /// a socket that had some catching up to do.
    fn snaps(
        &mut self,
        events: &Value,
        others: Option<&Value>,
    ) -> Result<(u32, Vec<String>), String> {
        let mut all = FNV;
        let mut texts = Vec::new();
        self.snapshots.clear();
        while self
            .sent
            .front()
            .is_some_and(|(_, frame)| frame["t"] == "s")
        {
            let Some((to, frame)) = self.sent.pop_front() else {
                break;
            };
            let text = digest_text(&frame);
            all = hash(all, &format!("{to}:{};", hash(FNV, &text)));
            let want = others
                .and_then(|others| others.get(to.to_string()))
                .unwrap_or(events);
            agree(&frame["e"], want, "e").map_err(|what| {
                format!(
                    "events to socket {to}: {what}\n  now      {}\n  recorded {want}",
                    frame["e"]
                )
            })?;
            texts.push(format!("  socket {to}: {text}"));
            self.snapshots.insert(to, frame);
            self.compared[1] += 1;
        }
        Ok((all, texts))
    }

    /// `["quiet", n, k, d]`: n times over, k ticks and then snapshots in which nothing
    /// happened. `d` is a checksum over the checksums that n "snaps" rows would carry.
    fn quiet(&mut self, row: &[Value]) -> Result<(), String> {
        let [n, k] = [1, 2].map(|i| row[i].as_u64().expect("a count"));
        let (mut all, from) = (FNV, self.ticks);
        for _ in 0..n {
            self.tick(k);
            self.collect();
            let (one, _) = self.snaps(&json!([]), None)?;
            if let Some((to, frame)) = self.sent.front() {
                return Err(format!(
                    "only snapshots are recorded, but socket {to} got {frame}"
                ));
            }
            all = hash(all, &format!("{one},"));
        }
        if Some(u64::from(all)) == row[3].as_u64() {
            return Ok(());
        }
        Err(format!(
            "the whole numbers of some snapshot since tick {from} differ from the recorded ones"
        ))
    }
}

/// Plays a recording until it ends or the game sends something else than was recorded.
fn play(recording: &Recording) -> (Replay, Result<(), Parted>) {
    let first = &recording.script[0];
    assert_eq!(first[0], "game", "a recording starts with its game");
    assert_eq!(first.len(), 3, "a game row is its options and its seed");
    let options: Options = serde_json::from_value(first[1].clone()).expect("the game's options");
    let seed = first[2].as_u64().expect("a seed") as u32;
    let arena = Arena::named(&recording.arena).expect("a listed arena");
    let mut replay = Replay {
        game: Game::new(options.config(), arena, Rng::from_seed(seed), START),
        now: START,
        ticks: 0,
        sent: VecDeque::new(),
        snapshots: BTreeMap::new(),
        compared: [0; 3],
        seen: BTreeMap::new(),
    };
    replay.collect();
    for (index, row) in recording.script.iter().enumerate().skip(1) {
        if let Err(what) = replay.row(row) {
            let parted = Parted {
                row: index,
                ticks: replay.ticks,
                what,
            };
            return (replay, Err(parted));
        }
    }
    assert!(replay.sent.is_empty(), "more was sent than is recorded");
    (replay, Ok(()))
}

fn path_of(name: &str, arena: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/golden")
        .join(format!("transcript-{name}-{arena}.json"))
}

fn load(name: &str, arena: &str) -> Recording {
    let path = path_of(name, arena);
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("{}: {error}. `npm run bless` records it.", path.display()));
    let recording: Recording =
        serde_json::from_str(&text).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    assert_eq!(recording.arena, arena);
    assert_eq!(recording.suite, format!("transcript-{name}"));
    recording
}

fn seconds(ticks: u64) -> f64 {
    ticks as f64 * net().step
}

/// Plays a scenario from its seed and writes the recording down, with a few lines for the
/// terminal about what happened in it.
fn bless(scenario: &Scenario, arena: &'static Arena) {
    let label = format!("{} on {}", scenario.name, arena.name);
    let stage = scenario.play(arena);
    let (file, tally) = stage.done(&format!("transcript-{}", scenario.name));
    let text = json::stringify(&file, 2);
    let path = path_of(scenario.name, &arena.name);
    std::fs::write(&path, &text).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    let list = |counts: &BTreeMap<String, u32>| {
        let entries = counts.iter().map(|(name, count)| format!("{name} {count}"));
        entries.collect::<Vec<_>>().join(", ")
    };
    println!(
        "\nblessed {label}: {:.1} s, {} KB, {} rows. {}",
        tally.seconds,
        text.len() / 1024,
        file.get("script").map_or(0, |rows| rows.items().len()),
        tally.ended,
    );
    println!(
        "  karts drove {:.0} units, {:.1} a second at the fastest, {} numbers not finite",
        tally.driven, tally.fastest, tally.not_finite
    );
    println!("  sent      {}", list(&tally.counts));
    if !tally.jobs.is_empty() {
        println!("  bot jobs  {}", list(&tally.jobs));
        println!("  purposes  {}", list(&tally.purposes));
    }
    assert_eq!(tally.not_finite, 0, "{label}: a kart is nowhere");
    // In the lobby people talk.
    assert!(
        tally.driven > 100.0 || scenario.name == "lobby",
        "{label}: nobody drove"
    );
}

fn replay(name: &str) {
    let scenario = Scenario::named(name);
    for arena in Arena::NAMES {
        let label = format!("{name} on {arena}");
        if std::env::var_os("BLESS").is_some() {
            bless(scenario, Arena::named(arena).expect("a listed arena"));
        }
        let (replay, outcome) = play(&load(name, arena));
        if let Err(Parted { row, ticks, what }) = outcome {
            panic!(
                "{label} row {row}, tick {ticks} ({:.2} s): {what}\n\nThe game no longer plays this recording. If it was meant to change, `npm run bless` records it again: then read the diff.",
                seconds(ticks)
            );
        }
        let [messages, snapshots, whole] = replay.compared;
        println!(
            "{label}: {:.0} s, {messages} messages, {snapshots} snapshots ({whole} in full)",
            seconds(replay.ticks),
        );
        assert!(
            messages > 20 && snapshots > 1000 && whole > 3,
            "{label}: compared too little"
        );
        let missing: Vec<_> = (scenario.must.iter())
            .filter(|key| !replay.seen.contains_key(**key))
            .collect();
        assert!(
            missing.is_empty(),
            "{label}: the recording has no {missing:?}. It no longer shows what it is there to show: pick another seed in tests/transcript/scenarios.rs"
        );
    }
}

#[test]
fn a_whole_match_plays_as_recorded() {
    replay("match");
}

#[test]
fn every_weapon_does_what_it_did() {
    replay("arsenal");
}

#[test]
fn a_lone_driver_captures_the_flag_as_recorded() {
    replay("solo");
}

#[test]
fn coming_going_and_nonsense_are_handled_as_recorded() {
    replay("lobby");
}

#[test]
fn four_bots_a_side_play_the_match_they_played() {
    replay("skirmish");
}

#[test]
fn bots_make_way_for_people_as_recorded() {
    replay("room");
}

#[test]
fn the_randomizer_deals_the_mixes_it_dealt() {
    replay("mixed");
}

#[test]
fn every_scenario_has_its_test() {
    let tested = [
        "match", "arsenal", "solo", "lobby", "skirmish", "room", "mixed",
    ];
    let all: Vec<_> = scenarios::SCENARIOS.iter().map(|s| s.name).collect();
    assert_eq!(all, tested);
}

/// What each scenario would show from other seeds, to pick one after the game has changed
/// and a recording no longer shows what it is there to show:
/// `SCENARIO=match SEEDS=1-20 cargo test -j 3 -p innerkarts-sim --test transcript other_seeds -- --ignored --nocapture`.
/// Nothing is written.
#[test]
#[ignore = "a tool for picking the seeds in tests/transcript/scenarios.rs"]
fn other_seeds() {
    let seeds = std::env::var("SEEDS").unwrap_or_else(|_| "1-12".to_owned());
    let (first, last) = seeds.split_once('-').unwrap_or((&seeds, &seeds));
    let [first, last] = [first, last].map(|seed| seed.parse::<u32>().expect("SEEDS=1-12"));
    let only = std::env::var("SCENARIO").ok();
    for scenario in &scenarios::SCENARIOS {
        if only.as_ref().is_some_and(|only| only != scenario.name) {
            continue;
        }
        for arena in Arena::NAMES.map(|name| Arena::named(name).expect("a listed arena")) {
            println!("\n{} on {}", scenario.name, arena.name);
            for seed in first..=last {
                let stage = scenario.play_from(arena, seed);
                let (file, tally) = stage.done("seeds");
                let starting = |start: &str| -> Vec<(&String, &u32)> {
                    let counts = tally.counts.iter();
                    counts.filter(|(key, _)| key.starts_with(start)).collect()
                };
                let sum = |start: &str| starting(start).iter().map(|(_, n)| **n).sum::<u32>();
                let kills = sum("kill ") - tally.count("kill reset") - tally.count("kill fell");
                let missing: Vec<_> = (scenario.must.iter()).filter(|key| sum(key) == 0).collect();
                println!(
                    "  seed {seed:2}: {:5.1} s, {:4} KB, {}. {} kinds of shot, {} hits, {kills} kills, {} taken, {} captured, drove {:.0}. Missing {missing:?}",
                    tally.seconds,
                    json::stringify(&file, 2).len() / 1024,
                    tally.ended,
                    starting("shoot ").len(),
                    tally.count("hit"),
                    tally.count("flag taken"),
                    tally.count("flag captured"),
                    tally.driven,
                );
            }
        }
    }
}
