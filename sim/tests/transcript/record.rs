//! Writes a recording: a game on a clock of its own, and a record of everything that goes
//! into it and comes out. `BLESS=1` runs this (see the top of `tests/transcript.rs`).
//!
//! # The rows of a recording
//!
//! A recording is a list of rows, one line each, in the order things happened:
//!
//! ```text
//! ["game", options, seed]    Game::new with these options, its dice seeded with this
//! ["connect", c]             socket c opens
//! ["send", c, text]          socket c sends this text
//! ["drive", c, q, s, n, throttle, steer]   socket c sends {"t":"input", ...} with these
//! ["close", c]               socket c closes
//! ["congest", c, yes]        socket c has, or no longer has, too much waiting to be written
//! ["reset"]                  Game::reset_match, as a room does that has emptied
//! ["tick", n]                n ticks, the clock moving on by a tick's length before each
//! ["got", c, frame]          socket c was sent this because of the row above. c is a list
//!                            when several sockets were sent the same, one after another
//! ["snaps", d, e, others]    then every socket was sent a snapshot: see below
//! ["whole", c, frame]        and this is the one socket c got, in full
//! ["quiet", n, k, d]         n times over: k ticks, then snapshots without events. d is a
//!                            checksum over the n checksums that "snaps" rows would carry
//! ```
//!
//! The clock starts at 1e9 milliseconds and only ticks move it. Rows of what was sent
//! follow the row that caused it, in the order it was sent. Written out in full, the
//! snapshots alone would fill megabytes, so the snapshots of one tick make one "snaps"
//! row: `d` is a checksum over each socket's number and the checksum of everything in its
//! snapshot that is a whole number (`digest_text`, and `tools/export/digest.mjs` for the
//! Node test), `e` is the snapshot's events in full, left out when there are none, and
//! `others` holds the events of any socket that got a different list because it had
//! missed some. Positions are checked by the events, which carry plenty, and by one
//! snapshot in [`FULL_EVERY`] per socket that is written out whole. Only a game with bots
//! has "quiet" rows.
//!
//! The file is laid out as `tools/export/json.mjs` lays out every export, and the keys of
//! each message are in the order the game wrote them: the Node test holds the server to
//! that order.

use std::collections::BTreeMap;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::bots::{Act, Bots, Style};
use innerkarts_sim::ctf::is_live;
use innerkarts_sim::game::{ConnId, Game};
use innerkarts_sim::js;
use innerkarts_sim::net::net;
use innerkarts_sim::rng::Rng;
use innerkarts_sim::rules::{Family, Weapon, rules};
use innerkarts_sim::setup::Level;
use innerkarts_sim::team::{PerTeam, Team};
use serde_json::Value;

use crate::json::Json;
use crate::{FNV, Options, START, arr, digest_text, hash, next_tick, obj};

/// One whole snapshot in this many, per socket: every eight seconds.
const FULL_EVERY: u64 = 512;
/// How near a kart with spikes out has to be for its driver's browser to report a ram.
const RAM_REACH: f64 = 4.5;

/// A row of a recording. The [module](self) says what each means.
#[derive(Clone, Debug, PartialEq)]
enum Row {
    Game(Json, u32),
    Connect(u64),
    Send(u64, String),
    Drive(u64, [f64; 5]),
    Close(u64),
    Congest(u64, bool),
    Reset,
    Tick(u64),
    Got(Vec<u64>, Json),
    Snaps(u32, Option<Json>, Option<Json>),
    Whole(u64, Json),
    Quiet(u64, u64, u32),
}

impl Row {
    fn json(&self) -> Json {
        match self {
            Row::Game(options, seed) => arr!["game", options.clone(), *seed],
            Row::Connect(c) => arr!["connect", *c],
            Row::Send(c, text) => arr!["send", *c, text.as_str()],
            Row::Drive(c, [q, s, n, throttle, steer]) => {
                arr!["drive", *c, *q, *s, *n, *throttle, *steer]
            }
            Row::Close(c) => arr!["close", *c],
            Row::Congest(c, yes) => arr!["congest", *c, *yes],
            Row::Reset => arr!["reset"],
            Row::Tick(n) => arr!["tick", *n],
            Row::Got(to, frame) => {
                let to = match to.as_slice() {
                    [one] => Json::from(*one),
                    many => Json::Arr(many.iter().map(|c| Json::from(*c)).collect()),
                };
                arr!["got", to, frame.clone()]
            }
            Row::Snaps(digest, events, others) => {
                let mut row = vec![Json::str("snaps"), Json::from(*digest)];
                row.extend(events.clone());
                row.extend(others.clone());
                Json::Arr(row)
            }
            Row::Whole(c, frame) => arr!["whole", *c, frame.clone()],
            Row::Quiet(n, k, digest) => arr!["quiet", *n, *k, *digest],
        }
    }

    /// It is something the game sent.
    fn sent(&self) -> bool {
        matches!(self, Row::Got(..) | Row::Snaps(..) | Row::Whole(..))
    }
}

/// What happened in a recording, to judge whether it is worth keeping.
#[derive(Clone, Debug, Default)]
pub struct Tally {
    /// How many of each message and each event were sent. Events are counted once, as the
    /// first socket of a tick was told them, under their kind and what they say of it.
    pub counts: BTreeMap<String, u32>,
    /// How far every kart drove, all together, and the fastest any of them went.
    pub driven: f64,
    pub fastest: f64,
    /// Numbers of a kart that were not finite.
    pub not_finite: u32,
    /// The thinks of the game's own bots, by job and by purpose.
    pub jobs: BTreeMap<String, u32>,
    pub purposes: BTreeMap<String, u32>,
    /// How the match stood at the end.
    pub ended: String,
    pub seconds: f64,
}

impl Tally {
    /// How many of a message or an event were sent.
    pub fn count(&self, key: &str) -> u32 {
        self.counts.get(key).copied().unwrap_or(0)
    }
}

/// One game on a clock of its own, and a record of everything that goes in and comes out.
pub struct Stage {
    pub game: Game,
    pub arena: &'static Arena,
    pub now: f64,
    /// Whatever is not the game rolls these: the brains that stand in for people.
    pub dice: Rng,
    rows: Vec<Row>,
    /// Snapshots sent to each socket so far.
    seen: BTreeMap<u64, u64>,
    /// Where each kart was a tick ago.
    places: BTreeMap<u32, [f64; 3]>,
    bots: bool,
    pub tally: Tally,
}

impl Stage {
    /// `new Game(options)` from a seed. The options are written down as they are given.
    pub fn new(arena: &'static Arena, options: Json, seed: u32) -> Stage {
        let read: Options = serde_json::from_str(&options.compact()).expect("the game's options");
        let bots = read.bots;
        let mut stage = Stage {
            game: Game::new(read.config(), arena, Rng::from_seed(seed), START),
            arena,
            now: START,
            dice: Rng::from_seed(seed ^ 0x5eed),
            rows: vec![Row::Game(options, seed)],
            seen: BTreeMap::new(),
            places: BTreeMap::new(),
            bots,
            tally: Tally::default(),
        };
        stage.flush();
        stage
    }

    pub fn connect(&mut self, c: u64) {
        self.rows.push(Row::Connect(c));
        self.game.connect(ConnId(c));
        self.flush();
    }

    pub fn send(&mut self, c: u64, message: &Json) {
        self.say(c, &message.compact());
    }

    /// Sends text as it is, JSON or not.
    pub fn say(&mut self, c: u64, text: &str) {
        self.rows.push(Row::Send(c, text.to_owned()));
        self.game.receive(ConnId(c), text, self.now);
        self.flush();
    }

    /// An `input` message, written down by its numbers alone: there are thousands.
    pub fn drive(&mut self, c: u64, [q, s, n, throttle, steer]: [f64; 5]) {
        self.rows.push(Row::Drive(c, [q, s, n, throttle, steer]));
        let text = obj! { "t" => "input", "q" => q, "s" => s, "n" => n, "throttle" => throttle, "steer" => steer };
        self.game.receive(ConnId(c), &text.compact(), self.now);
        self.flush();
    }

    pub fn close(&mut self, c: u64) {
        self.rows.push(Row::Close(c));
        self.game.disconnect(ConnId(c), self.now);
        self.flush();
    }

    pub fn congest(&mut self, c: u64, yes: bool) {
        self.rows.push(Row::Congest(c, yes));
        self.game.set_congested(ConnId(c), yes);
    }

    pub fn reset(&mut self) {
        self.rows.push(Row::Reset);
        self.game.reset_match(self.now);
        self.flush();
    }

    pub fn tick(&mut self) {
        self.now = next_tick(self.now);
        match self.rows.last_mut() {
            Some(Row::Tick(n)) => *n += 1,
            _ => self.rows.push(Row::Tick(1)),
        }
        self.game.tick(self.now);
        self.flush();
        self.look();
    }

    /// `seconds` of ticks, with `each` before every one.
    pub fn seconds(&mut self, seconds: f64, mut each: impl FnMut(&mut Stage, u64)) {
        let ticks = js::round(seconds * f64::from(net().tick_hz)) as u64;
        for i in 0..ticks {
            each(self, i);
            self.tick();
        }
    }

    /// `seconds` of ticks and nothing else.
    pub fn wait(&mut self, seconds: f64) {
        self.seconds(seconds, |_, _| {});
    }

    /// The driver on a socket, if it has one.
    pub fn driver_of(&mut self, c: u64) -> Option<u32> {
        self.game.lab().driver_of(ConnId(c))
    }

    pub fn phase(&mut self) -> innerkarts_sim::rules::Phase {
        self.game.lab().phase()
    }

    /// Adds to the tally what the karts and the bots did in the tick that has just been.
    fn look(&mut self) {
        let lab = self.game.lab();
        let tally = &mut self.tally;
        let mut places = BTreeMap::new();
        for id in lab.drivers() {
            let (kart, driver) = (lab.kart(id), lab.driver(id));
            let numbers = [kart.x, kart.y, kart.z, kart.yaw, kart.vx, kart.vy, kart.vz];
            tally.not_finite += numbers.iter().filter(|v| !v.is_finite()).count() as u32;
            let at = [kart.x, kart.y, kart.z];
            // A kart that was wrecked and put back on its spawn has not driven there.
            if let (true, Some(was)) = (driver.alive, self.places.get(&id)) {
                let step = js::hypot3(at[0] - was[0], at[1] - was[1], at[2] - was[2]);
                if step < 3.0 {
                    tally.driven += step;
                    tally.fastest = tally.fastest.max(step * f64::from(net().tick_hz));
                }
            }
            places.insert(id, at);
            let thinks = (lab.ticks() + u64::from(id)) % u64::from(net().bot_think_every) == 0;
            if let (true, true, Some(brain)) = (thinks, driver.alive, lab.brain(id)) {
                *tally.jobs.entry(brain.job().name().to_owned()).or_default() += 1;
                let purpose = brain.purpose().to_string();
                let kind: String = (purpose.chars())
                    .take_while(char::is_ascii_alphabetic)
                    .collect();
                *tally.purposes.entry(kind).or_default() += 1;
            }
        }
        self.places = places;
    }

    /// Writes down what the sockets were sent since the last row, in the order it was sent.
    fn flush(&mut self) {
        let frames: Vec<(u64, String)> = (self.game.drain_outbox())
            .map(|(conn, frame)| (conn.0, frame.to_string()))
            .collect();
        let is_snapshot = |text: &str| text.starts_with(r#"{"t":"s","#);
        let mut i = 0;
        while i < frames.len() {
            let (c, text) = &frames[i];
            if is_snapshot(text) {
                // A snapshot goes to everyone in one go: all of them make one row.
                let mut end = i;
                while end < frames.len() && is_snapshot(&frames[end].1) {
                    end += 1;
                }
                self.snapshots(&frames[i..end]);
                i = end;
                continue;
            }
            let frame = Json::parse(text);
            let kind = frame.get("t").and_then(Json::as_str).unwrap_or("?");
            *self.tally.counts.entry(kind.to_owned()).or_default() += 1;
            // A roster or a look goes to everyone: one row, with all their numbers.
            let follows = i > 0 && !is_snapshot(&frames[i - 1].1);
            match self.rows.last_mut() {
                Some(Row::Got(to, last)) if follows && *last == frame => to.push(*c),
                _ => self.rows.push(Row::Got(vec![*c], frame)),
            }
            i += 1;
        }
    }

    fn snapshots(&mut self, sent: &[(u64, String)]) {
        let frames: Vec<(u64, Json)> = (sent.iter())
            .map(|(c, text)| (*c, Json::parse(text)))
            .collect();
        let events_of = |frame: &Json| frame.get("e").cloned().unwrap_or(Json::Arr(Vec::new()));
        let events = events_of(&frames[0].1);
        *self.tally.counts.entry("s".to_owned()).or_default() += sent.len() as u32;
        for event in events.items() {
            let kind = event.get("k").and_then(Json::as_str).unwrap_or("?");
            let what = ["how", "a", "w"]
                .iter()
                .find_map(|key| event.get(key).and_then(Json::as_str));
            let key = what.map_or(kind.to_owned(), |what| format!("{kind} {what}"));
            *self.tally.counts.entry(key).or_default() += 1;
        }
        let (mut all, mut others) = (FNV, Vec::new());
        for ((c, text), (_, frame)) in sent.iter().zip(&frames) {
            let whole: Value = serde_json::from_str(text).expect("a snapshot is JSON");
            all = hash(all, &format!("{c}:{};", hash(FNV, &digest_text(&whole))));
            // It had some catching up to do.
            if events_of(frame) != events {
                others.push((c.to_string(), events_of(frame)));
            }
        }
        let told = !events.items().is_empty() || !others.is_empty();
        let others = (!others.is_empty()).then_some(Json::Obj(others));
        self.rows
            .push(Row::Snaps(all, told.then_some(events), others));
        for (c, frame) in frames {
            let n = self.seen.entry(c).or_default();
            // Staggered, so that at any moment some socket's whole snapshot is not long ago.
            if (*n + c * 37) % FULL_EVERY == 0 {
                self.rows.push(Row::Whole(c, frame));
            }
            *n += 1;
        }
    }

    /// The recording, and what happened in it.
    pub fn done(mut self, suite: &str) -> (Json, Tally) {
        let lab = self.game.lab();
        let (score, winner) = (lab.score(), lab.winner());
        self.tally.ended = format!(
            "{:?}, red {} blue {}, winner {winner:?}",
            lab.phase(),
            score.red,
            score.blue
        );
        self.tally.seconds = (self.now - START) / 1000.0;
        // A game with bots sends little but snapshots for seconds on end.
        let rows = if self.bots {
            quiet_runs(&self.rows)
        } else {
            self.rows
        };
        let script = Json::Arr(rows.iter().map(Row::json).collect());
        let file =
            obj! { "suite" => suite, "arena" => self.arena.name.as_str(), "script" => script };
        (file, self.tally)
    }
}

/// Runs of ticks that sent nothing but snapshots without events, as one row each.
fn quiet_runs(rows: &[Row]) -> Vec<Row> {
    let quiet = |i: usize| -> Option<(u64, u32)> {
        match (rows.get(i), rows.get(i + 1)) {
            (Some(Row::Tick(k)), Some(Row::Snaps(digest, None, None)))
                if !rows.get(i + 2).is_some_and(Row::sent) =>
            {
                Some((*k, *digest))
            }
            _ => None,
        }
    };
    let (mut out, mut i) = (Vec::new(), 0);
    while i < rows.len() {
        let run = quiet(i).filter(|(k, _)| quiet(i + 2).is_some_and(|(next, _)| next == *k));
        let Some((k, _)) = run else {
            out.push(rows[i].clone());
            i += 1;
            continue;
        };
        let (mut n, mut all) = (0, FNV);
        while let Some((_, digest)) = quiet(i).filter(|(next, _)| *next == k) {
            all = hash(all, &format!("{digest},"));
            i += 2;
            n += 1;
        }
        out.push(Row::Quiet(n, k, all));
    }
    out
}

/// Who a [`Pilot`] is and how they play.
#[derive(Clone, Debug)]
pub struct Who {
    pub name: &'static str,
    pub team: Option<Team>,
    pub level: Level,
    /// What they are out for: a runner goes for the flag, a hunter for the other karts and
    /// a guard stays home.
    pub style: Style,
    /// They log in as the super user, with this password.
    pub login: Option<&'static str>,
    pub look: Option<Json>,
    /// How old the picture on their screen is when they fire, in milliseconds (`v`).
    pub lag: f64,
    /// How far behind they draw the other karts (`b`).
    pub view: Option<f64>,
    /// A super user takes each of these in turn and uses it.
    pub arsenal: Vec<Weapon>,
    /// They take each weapon in each of its mixes (`x` of `give`), as the super user's
    /// menu does with the Randomizer on.
    pub mixes: bool,
}

impl Who {
    pub fn named(name: &'static str, team: Option<Team>) -> Who {
        Who {
            name,
            team,
            level: Level::Hard,
            style: Style::Runner,
            login: None,
            look: None,
            lag: 0.0,
            view: None,
            arsenal: Vec::new(),
            mixes: false,
        }
    }
}

/// Someone at a browser, played by a bot's brain. It sees the game as a bot does and acts
/// on it as a person does: one `input` message for every think, `fire` for the use button
/// and `ram` when its spikes are in somebody.
///
/// Each has a brain and a notebook to itself: what it sees is not for the bots of its
/// team, who in the real game hear nothing from a person. Its dice are the stage's and not
/// the game's. Only the messages are written down, so playing a recording needs no brain.
pub struct Pilot {
    pub c: u64,
    pub id: u32,
    team: Team,
    brain: Bots,
    who: Who,
    /// The life it is driving (`q`), the number of its last command (`s`), its fire
    /// messages so far and the ticks of this life.
    q: Option<u32>,
    s: u64,
    shots: u64,
    ticks: u64,
    /// The super user's round through the weapons: when to take, press and let go, which
    /// weapon is next, and when the button went down.
    give: f64,
    press: f64,
    release: f64,
    weapon: usize,
    pressed: f64,
}

impl Pilot {
    /// Opens socket `c` and joins.
    pub fn join(stage: &mut Stage, c: u64, who: Who) -> Pilot {
        stage.connect(c);
        let mut join = vec![
            ("t".to_owned(), Json::str("join")),
            ("name".to_owned(), Json::str(who.name)),
        ];
        if let Some(team) = who.team {
            join.push(("team".to_owned(), Json::str(team.name())));
        }
        if let Some(look) = &who.look {
            join.push(("look".to_owned(), look.clone()));
        }
        if let Some(password) = who.login {
            let login = obj! { "name" => "superuser", "password" => password };
            join.push(("login".to_owned(), login));
        }
        stage.send(c, &Json::Obj(join));
        let id = stage.driver_of(c).expect("whoever joins gets a kart");
        let team = stage.game.lab().driver(id).team;
        let levels = PerTeam {
            red: who.level,
            blue: who.level,
        };
        let mut brain = Bots::new(stage.arena, levels);
        brain.enlist_of(id, team, Some(&[who.style]), &mut stage.dice);
        Pilot {
            c,
            id,
            team,
            brain,
            who,
            q: None,
            s: 0,
            shots: 0,
            ticks: 0,
            give: START + 700.0,
            press: f64::INFINITY,
            release: f64::INFINITY,
            weapon: 0,
            pressed: START,
        }
    }

    /// It still has its kart, and the kart is in one piece.
    fn drives(&self, stage: &mut Stage) -> bool {
        stage.driver_of(self.c) == Some(self.id) && stage.game.lab().driver(self.id).alive
    }

    /// The use button: `d` is 1 for down and 0 for up.
    fn fire(&mut self, stage: &mut Stage, down: bool) {
        self.shots += 1;
        let pickup = stage.game.lab().driver(self.id).pickup_id;
        let mut m = obj! { "t" => "fire", "d" => u32::from(down), "s" => self.shots, "w" => pickup, "i" => self.s };
        let Json::Obj(fields) = &mut m else {
            unreachable!()
        };
        if self.who.lag > 0.0 {
            fields.push(("v".to_owned(), Json::Num(stage.now - self.who.lag)));
        }
        if let Some(view) = self.who.view {
            fields.push(("b".to_owned(), Json::Num(view)));
        }
        if down {
            self.pressed = stage.now;
        } else if stage.game.lab().driver(self.id).charging {
            // A browser says how long it held a throw back.
            let held = js::round3((stage.now - self.pressed) / 1000.0);
            fields.push(("h".to_owned(), Json::Num(held)));
        }
        stage.send(self.c, &m);
    }

    /// Before each tick: what this driver's browser would send in the frame.
    pub fn act(&mut self, stage: &mut Stage) {
        if !self.drives(stage) {
            // Wrecked: a press of a button once the wait is over.
            if stage.driver_of(self.c) == Some(self.id)
                && stage.now >= stage.game.lab().driver(self.id).respawn_at
            {
                stage.send(self.c, &obj! { "t" => "respawn" });
            }
            return;
        }
        let now = stage.now;
        let me = stage.game.lab().driver(self.id);
        if self.q != Some(me.spawn_seq) {
            // A new life, as `respawn` tells a browser.
            self.q = Some(me.spawn_seq);
            self.s = 0;
            self.ticks = 0;
            self.brain.respawn(self.id, &mut stage.dice);
        }
        // A brain decides on every fourth tick, and a browser sends the commands of one
        // frame in one message: four steps with the wheel held where the brain left it.
        let every = u64::from(net().bot_think_every);
        self.ticks += 1;
        if (self.ticks - 1) % every == 0 {
            let live = is_live(stage.game.lab().phase());
            let (mut throttle, mut steer) = (0.0, 0.0);
            if live && me.frozen_until <= now {
                let thought = {
                    let lab = stage.game.lab();
                    let world = lab.world();
                    (self.brain).plan(&world, self.team, now, &mut stage.dice);
                    (self.brain).think(&world, self.id, net().bot_step, now, &mut stage.dice)
                };
                (throttle, steer) = (thought.input.throttle, thought.input.steer);
                match thought.act {
                    Some(Act::Press) => self.fire(stage, true),
                    Some(Act::Release) => self.fire(stage, false),
                    // Hopelessly wedged: it drives itself free, as the game's own bots do.
                    Some(Act::GiveUp) => self.brain.work_free(self.id, &mut stage.dice),
                    None => {}
                }
            }
            // It may have got itself wrecked.
            if !self.drives(stage) || self.q != Some(stage.game.lab().driver(self.id).spawn_seq) {
                return;
            }
            self.s += every;
            let q = f64::from(me.spawn_seq);
            let command = [
                q,
                self.s as f64,
                every as f64,
                js::round3(throttle),
                js::round3(steer),
            ];
            stage.drive(self.c, command);
        }
        self.ram(stage);
        if !self.who.arsenal.is_empty() && self.drives(stage) {
            self.cycle(stage);
        }
    }

    /// A browser that sees its kart run someone over says so, and the server decides.
    fn ram(&mut self, stage: &mut Stage) {
        let now = stage.now;
        let lab = stage.game.lab();
        let me = lab.driver(self.id);
        let spikes = matches!(me.acting, Some(Weapon::Orbit | Weapon::Shield));
        let at = lab.kart(self.id).clone();
        let mut victims = Vec::new();
        for id in lab.drivers() {
            let other = lab.driver(id);
            if !other.alive || other.team == self.team || !(spikes || other.frozen_until > now) {
                continue;
            }
            let kart = lab.kart(id);
            if js::hypot(kart.x - at.x, kart.z - at.z) < RAM_REACH {
                victims.push(id);
            }
        }
        for victim in victims {
            stage.send(self.c, &obj! { "t" => "ram", "v" => victim });
        }
    }

    /// Takes every weapon in turn and uses it, whether or not anyone is there to hit.
    fn cycle(&mut self, stage: &mut Stage) {
        let now = stage.now;
        let me = stage.game.lab().driver(self.id);
        if now >= self.release {
            self.release = f64::INFINITY;
            if me.charging {
                self.fire(stage, false);
            }
        }
        let me = stage.game.lab().driver(self.id);
        if now >= self.press {
            self.press = f64::INFINITY;
            if let (Some(weapon), None, false) = (me.weapon, me.acting, me.charging) {
                self.fire(stage, true);
                if rules().weapons.spec(weapon).family == Family::Lob {
                    self.release = now + 120.0 + 190.0 * (self.weapon % 5) as f64;
                }
            }
        }
        let me = stage.game.lab().driver(self.id);
        let free = me.weapon.is_none() && me.acting.is_none() && !me.charging;
        if now >= self.give && !free && self.press.is_infinite() && self.release.is_infinite() {
            // Its hands are full of what a loot box gave it: that is used up first.
            self.give = now + 1300.0;
            self.press = now + 260.0;
        } else if now >= self.give && free && me.carrying.is_none() {
            let turn = self.weapon;
            self.weapon += 1;
            let weapon = self.who.arsenal[turn % self.who.arsenal.len()];
            let mut m = obj! { "t" => "give", "w" => weapon.name() };
            let Json::Obj(fields) = &mut m else {
                unreachable!()
            };
            if self.who.mixes {
                // Each time round the arsenal, the next mix of every weapon.
                let mixes = innerkarts_sim::mixes::mixes_of(weapon);
                let round = turn / self.who.arsenal.len();
                fields.push(("x".to_owned(), Json::str(&mixes[round % mixes.len()].key)));
            }
            fields.push(("i".to_owned(), Json::from(self.s)));
            stage.send(self.c, &m);
            self.give = now + 1300.0;
            self.press = now + 260.0;
        }
    }
}
