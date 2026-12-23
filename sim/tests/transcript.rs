//! Whole matches, played once on the JavaScript server and again here, message for
//! message.
//!
//! `tools/export/golden/transcript.mjs` plays four kinds of game on `server/game.js` in
//! each arena and writes down everything that went into it and everything it sent: a match
//! of two against two from the first join to the start of the next match, two super users
//! working through every weapon, a lobby of people coming, going and sending nonsense, and
//! one driver alone who fetches the flag.
//! This test sends [`Game`] the same text at the same ticks, from the same seed, and holds
//! every frame it sends against the recording. The format is described there.
//!
//! Text, whole numbers and the shape of every message must be identical. Other numbers
//! may differ by [`CLOSE`]: a sine or a cosine is not the same to the last bit in V8 and
//! here (see `innerkarts_sim::js`), and a kart's position carries that along. The largest
//! difference met is printed (`cargo test --test transcript -- --nocapture`).

use std::collections::{BTreeMap, VecDeque};
use std::path::PathBuf;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::game::{ConnId, Game, GameConfig};
use innerkarts_sim::js;
use innerkarts_sim::net::net;
use innerkarts_sim::rng::Rng;
use serde::Deserialize;
use serde_json::{Value, json};

/// How far apart two numbers may be.
const CLOSE: f64 = 1e-6;
/// The clock of a recording starts here.
const START: f64 = 1e9;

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
}

impl Options {
    fn config(self) -> GameConfig {
        GameConfig {
            team_size: self.team_size,
            cap_limit: self.cap_limit,
            match_seconds: self.match_seconds,
            bots: false,
            countdown_seconds: self.countdown_seconds,
            overtime_seconds: self.overtime_seconds,
            flag_return_seconds: self.flag_return_seconds,
            always_run: self.always_run,
            items: self.items.unwrap_or_default(),
            // The recorder writes this in place of the fingerprint of shared/.
            build: "golden".to_owned(),
            ..GameConfig::default()
        }
    }
}

/// The largest difference between a number here and in the recording, and where.
#[derive(Debug, Default)]
struct Worst {
    gap: f64,
    at: String,
}

/// Holds a value sent by the port against the recorded one. `path` says where in the
/// message they are.
fn agree(got: &Value, want: &Value, path: &str, worst: &mut Worst) -> Result<(), String> {
    match (got, want) {
        (Value::Number(a), Value::Number(b)) => {
            let (a, b) = (
                a.as_f64().unwrap_or(f64::NAN),
                b.as_f64().unwrap_or(f64::NAN),
            );
            let gap = (a - b).abs();
            if gap > worst.gap {
                *worst = Worst {
                    gap,
                    at: format!("{path}: {a} here, {b} in JavaScript"),
                };
            }
            if gap <= CLOSE {
                Ok(())
            } else {
                Err(format!("{path}: {a} here, {b} in JavaScript"))
            }
        }
        (Value::Array(a), Value::Array(b)) => {
            if a.len() != b.len() {
                return Err(format!(
                    "{path}: {} items here, {} in JavaScript\n  here       {got}\n  JavaScript {want}",
                    a.len(),
                    b.len()
                ));
            }
            a.iter()
                .zip(b)
                .enumerate()
                .try_for_each(|(i, (a, b))| agree(a, b, &format!("{path}[{i}]"), worst))
        }
        (Value::Object(a), Value::Object(b)) => {
            for (key, b) in b {
                match a.get(key) {
                    Some(a) => agree(a, b, &format!("{path}.{key}"), worst)?,
                    // `freezeKart` leaves a `drift` on a JavaScript kart that nothing
                    // reads. A kart here has no such field.
                    None if key == "drift" => {}
                    None => {
                        return Err(format!(
                            "{path}.{key}: missing here\n  here       {got}\n  JavaScript {want}"
                        ));
                    }
                }
            }
            match a.keys().find(|key| !b.contains_key(*key)) {
                Some(key) => Err(format!("{path}.{key}: not in JavaScript's message")),
                None => Ok(()),
            }
        }
        _ if got == want => Ok(()),
        _ => Err(format!("{path}: {got} here, {want} in JavaScript")),
    }
}

/// Everything in a snapshot that is a whole number, as one line: `digestText` of
/// `tools/export/golden/transcript.mjs`. Change both or neither.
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

struct Replay {
    label: String,
    game: Game,
    now: f64,
    ticks: u64,
    /// What the game has sent and no row has accounted for yet, in the order it was sent.
    sent: VecDeque<(u64, Value)>,
    /// The snapshot each socket got last.
    snapshots: BTreeMap<u64, Value>,
    worst: Worst,
    /// How much was compared: messages, snapshots, snapshots in full.
    compared: [usize; 3],
}

impl Replay {
    fn collect(&mut self) {
        for (conn, frame) in self.game.drain_outbox() {
            let frame = serde_json::from_str(&frame).unwrap_or_else(|error| {
                panic!("{}: sent what is not JSON ({error}): {frame}", self.label)
            });
            self.sent.push_back((conn.0, frame));
        }
    }

    fn fail(&self, row: usize, what: &str) -> ! {
        panic!(
            "{} row {row}, tick {} ({:.2} s): {what}",
            self.label,
            self.ticks,
            self.ticks as f64 * net().step
        )
    }

    /// One row of the recording.
    fn row(&mut self, index: usize, row: &[Value]) {
        let conn = || ConnId(row[1].as_u64().expect("a socket's number"));
        let kind = row[0].as_str().expect("a row starts with its kind");
        let acts = !matches!(kind, "got" | "snaps" | "whole" | "congest");
        if acts && let Some((to, frame)) = self.sent.front() {
            self.fail(
                index,
                &format!("JavaScript sent nothing more, but socket {to} got {frame}"),
            );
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
            "tick" => {
                for _ in 0..row[1].as_u64().expect("a number of ticks") {
                    self.now += net().tick_ms;
                    self.ticks += 1;
                    self.game.tick(self.now);
                }
            }
            "got" => {
                let to: Vec<u64> = match &row[1] {
                    Value::Array(list) => list.iter().filter_map(Value::as_u64).collect(),
                    one => one.as_u64().into_iter().collect(),
                };
                for want_to in to {
                    let Some((to, frame)) = self.sent.pop_front() else {
                        self.fail(
                            index,
                            &format!(
                                "nothing sent here, JavaScript sent socket {want_to} {}",
                                row[2]
                            ),
                        );
                    };
                    if to != want_to {
                        self.fail(
                            index,
                            &format!(
                                "socket {to} got {frame}, in JavaScript socket {want_to} got {}",
                                row[2]
                            ),
                        );
                    }
                    if let Err(what) = agree(&frame, &row[2], "", &mut self.worst) {
                        self.fail(index, &format!("to socket {to}: {what}"));
                    }
                    self.compared[0] += 1;
                }
            }
            "snaps" => self.snaps(index, row),
            "whole" => {
                let to = row[1].as_u64().expect("a socket's number");
                let Some(frame) = self.snapshots.get(&to) else {
                    self.fail(index, &format!("socket {to} got no snapshot"));
                };
                if let Err(what) = agree(frame, &row[2], "", &mut self.worst) {
                    self.fail(index, &format!("snapshot to socket {to}: {what}"));
                }
                self.compared[2] += 1;
            }
            other => panic!("{}: a row of kind {other:?}", self.label),
        }
        if acts {
            self.collect();
        }
    }

    /// The snapshots of one tick: a checksum over all of them, and their events in full.
    fn snaps(&mut self, index: usize, row: &[Value]) {
        let none = json!([]);
        let events = row.get(2).unwrap_or(&none);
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
            let want = row
                .get(3)
                .and_then(|others| others.get(to.to_string()))
                .unwrap_or(events);
            if let Err(what) = agree(&frame["e"], want, "e", &mut self.worst) {
                self.fail(
                    index,
                    &format!(
                        "events to socket {to}: {what}\n  here       {}\n  JavaScript {want}",
                        frame["e"]
                    ),
                );
            }
            texts.push(format!("  socket {to}: {text}"));
            self.snapshots.insert(to, frame);
            self.compared[1] += 1;
        }
        if Some(u64::from(all)) != row[1].as_u64() {
            self.fail(
                index,
                &format!(
                    "the whole numbers of {} snapshots differ from the JavaScript's. Here they are\n{}\n  (per player: id, hp, flags, weapon, ammo, respawn, pickup)",
                    texts.len(),
                    texts.join("\n")
                ),
            );
        }
    }
}

fn replay(name: &str) {
    for arena_name in Arena::NAMES {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests/golden")
            .join(format!("transcript-{name}-{arena_name}.json"));
        let text = std::fs::read_to_string(&path).unwrap_or_else(|error| {
            panic!(
                "{}: {error}. Run `node tools/export-golden.mjs`.",
                path.display()
            )
        });
        let recording: Recording = serde_json::from_str(&text)
            .unwrap_or_else(|error| panic!("{}: {error}", path.display()));
        assert_eq!(recording.arena, arena_name);
        assert_eq!(recording.suite, format!("transcript-{name}"));

        let first = &recording.script[0];
        assert_eq!(first[0], "game", "a recording starts with its game");
        let options: Options =
            serde_json::from_value(first[1].clone()).expect("the game's options");
        let seed = first[2].as_u64().expect("a seed") as u32;
        let arena = Arena::named(arena_name).expect("a listed arena");
        let mut replay = Replay {
            label: format!("{name} on {arena_name}"),
            game: Game::new(options.config(), arena, Rng::from_seed(seed), START),
            now: START,
            ticks: 0,
            sent: VecDeque::new(),
            snapshots: BTreeMap::new(),
            worst: Worst::default(),
            compared: [0; 3],
        };
        for (index, row) in recording.script.iter().enumerate().skip(1) {
            replay.row(index, row);
        }
        assert!(
            replay.sent.is_empty(),
            "{}: more was sent than JavaScript sent",
            replay.label
        );
        let [messages, snapshots, whole] = replay.compared;
        println!(
            "{}: {:.0} s, {messages} messages, {snapshots} snapshots ({whole} in full). Largest difference {:e} ({})",
            replay.label,
            replay.ticks as f64 * net().step,
            replay.worst.gap,
            replay.worst.at,
        );
        assert!(
            messages > 20 && snapshots > 1000 && whole > 5,
            "{}: compared too little",
            replay.label
        );
    }
}

#[test]
fn a_whole_match_plays_as_on_the_javascript_server() {
    replay("match");
}

#[test]
fn every_weapon_does_what_it_does_on_the_javascript_server() {
    replay("arsenal");
}

#[test]
fn a_lone_driver_captures_the_flag_as_on_the_javascript_server() {
    replay("solo");
}

#[test]
fn coming_going_and_nonsense_are_handled_as_on_the_javascript_server() {
    replay("lobby");
}
