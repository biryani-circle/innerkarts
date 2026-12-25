//! Every shot a driver sees leave their kart must also exist on the server and on other
//! screens: a port of the server's part of `tests/firing.test.js`.
//!
//! Left out, because it needs the browser's classes:
//! * "the screen clock follows the quickest updates and keeps more in hand when they are
//!   uneven" tests `ServerClock` (`public/js/clock.js`) alone.
//! * Of "the server says so when it refuses a shot, and the screen takes it back" and
//!   "others see a shot leave the muzzle, even one that hit before the first update", the
//!   lines that hand what the server sent to the browser's `Shots` (`public/js/shots.js`)
//!   and look at what it draws. What the server sent is checked here.
//!
//! Changed: "rapid debug shots all exist on the server at any ping" drives the server with
//! the browser's `Prediction`, of which the test needs only the numbering of drive
//! commands. [`Commands`] does that numbering here, the way `Prediction` does it.

mod support;

use std::collections::BTreeSet;
use std::f64::consts::PI;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::game::lab::Driver;
use innerkarts_sim::game::{ConnId, Event};
use innerkarts_sim::kart::Kart;
use innerkarts_sim::net::net;
use innerkarts_sim::rules::{ProjKind, Weapon};
use serde_json::{Value, json};
use support::table::{Seat, Table, in_each_arena};

/// A 60 Hz screen (`FRAME_MS`).
const FRAME_MS: f64 = 1000.0 / 60.0;

/// Two drivers thirty metres apart on open ground, red a super user: `game(t)`.
struct Range {
    table: Table,
    red: Seat,
    blue: Seat,
}

impl Range {
    fn new(arena: &'static Arena) -> Range {
        let mut table = Table::plain(arena);
        let (red, blue) = (table.join("red"), table.join("blue"));
        let (x, z) = match arena.name.as_str() {
            "showdown" => (75.0, 28.0),
            _ => (62.0, 0.0),
        };
        let mut lab = table.lab();
        lab.set_shield_until(red.id, 0.0);
        lab.set_shield_until(blue.id, 0.0);
        lab.put(red.id, Kart::new(x, 0.0, z, PI / 2.0));
        lab.put(blue.id, Kart::new(x + 30.0, 0.0, z, 0.0));
        lab.clear_boxes();
        lab.set_super_user(red.id, true);
        Range { table, red, blue }
    }

    fn give(&mut self, weapon: Weapon) {
        let now = self.table.now;
        self.table.lab().give_weapon(self.red.id, weapon, now);
    }

    /// A message from red.
    fn send(&mut self, message: Value) {
        self.table.send(self.red.conn, message);
    }

    /// A `fire` from red for the pickup it holds, with these fields.
    fn fire(&mut self, mut message: Value) {
        message["t"] = json!("fire");
        message["w"] = json!(self.red().pickup_id);
        self.send(message);
    }

    /// One drive command from red that asks for nothing, numbered `s`.
    fn input(&mut self, s: u32) {
        let life = self.red().spawn_seq;
        self.send(json!({ "t": "input", "q": life, "s": s, "throttle": 0, "steer": 0 }));
    }

    fn red(&mut self) -> Driver {
        self.table.lab().driver(self.red.id)
    }

    /// Every `nofire` red was sent.
    fn refusals(&self) -> Vec<&Value> {
        self.table.got(self.red.conn, "nofire")
    }

    /// The rows of red's shots in the snapshots blue was sent, oldest first.
    fn shots_blue_saw(&self) -> Vec<&Value> {
        let snapshots = self.table.got(self.blue.conn, "s");
        let rows = snapshots.iter().filter_map(|m| m["r"].as_array()).flatten();
        rows.filter(|row| row[10] == self.red.id).collect()
    }

    /// The rows of red's shots in the newest snapshot blue was sent.
    fn shots_blue_sees(&self) -> Vec<&Value> {
        let rows = self.table.last_snapshot(self.blue.conn)["r"].as_array();
        let rows = rows.into_iter().flatten();
        rows.filter(|row| row[10] == self.red.id).collect()
    }
}

/// The fire sequence number in a shot's tag (`tag >> 6`).
fn press_of(tag: &Value) -> u64 {
    tag.as_u64().expect("a tag") >> 6
}

#[test]
fn picking_the_next_weapon_does_not_take_the_shot_that_is_still_waiting() {
    in_each_arena(|arena| {
        let mut t = Range::new(arena);
        t.give(Weapon::Rocket);
        t.table.update(1);
        for s in 1..=3 {
            t.input(s);
        }
        t.fire(json!({ "d": 1, "s": 1, "i": 3 }));
        t.send(json!({ "t": "give", "w": "heavy", "i": 3 }));
        t.table.wait_updates(130.0);
        let seen = t.shots_blue_saw();
        assert!(
            seen.iter().any(|row| press_of(&row[11]) == 1),
            "the other player saw it"
        );
        assert_eq!(t.red().weapon, Some(Weapon::Heavy));
        assert_eq!(t.red().gives, 1);
    });
}

#[test]
fn all_cannonballs_leave_before_the_next_weapon_arrives() {
    in_each_arena(|arena| {
        let mut t = Range::new(arena);
        t.give(Weapon::Cannon);
        t.fire(json!({ "d": 1, "s": 1 }));
        t.table.wait_updates(200.0);
        t.fire(json!({ "d": 0, "s": 2 }));
        t.send(json!({ "t": "give", "w": "rocket" }));
        t.table.wait_updates(1330.0);
        let seen = t.shots_blue_saw();
        let balls: BTreeSet<u64> = seen.iter().filter_map(|row| row[0].as_u64()).collect();
        assert_eq!(balls.len(), 4);
        assert_eq!(t.red().weapon, Some(Weapon::Rocket));
    });
}

#[test]
fn the_server_says_so_when_it_refuses_a_shot() {
    in_each_arena(|arena| {
        let mut t = Range::new(arena);
        t.give(Weapon::Rocket);
        let pickup = t.red().pickup_id;
        t.send(json!({ "t": "fire", "d": 1, "s": 7, "w": pickup - 1 }));
        let last = t.table.inbox(t.red.conn).last().expect("an answer");
        assert_eq!(last["t"], "nofire");
        assert_eq!(last["s"], 7);
        t.fire(json!({ "d": 1, "s": 8 }));
        assert_eq!(t.refusals().len(), 1, "accepted shots are not refused");
    });
}

#[test]
fn aiming_that_ice_ended_is_refused_at_release_a_normal_throw_is_not() {
    in_each_arena(|arena| {
        let mut t = Range::new(arena);
        t.give(Weapon::Cannon);
        t.fire(json!({ "d": 1, "s": 1 }));
        let now = t.table.now;
        t.table.lab().freeze(t.red.id, 300.0, now);
        t.table.pump();
        t.fire(json!({ "d": 0, "s": 2 }));
        assert_eq!(t.refusals().last().expect("a refusal")["s"], 1);
        t.table.wait_updates(400.0);
        t.fire(json!({ "d": 1, "s": 3 }));
        t.table.wait_updates(130.0);
        t.fire(json!({ "d": 0, "s": 4 }));
        t.table.wait_updates(1000.0);
        assert_eq!(t.refusals().len(), 1);
    });
}

#[test]
fn others_see_a_shot_leave_the_muzzle_even_one_that_hit_before_the_first_update() {
    in_each_arena(|arena| {
        let mut t = Range::new(arena);
        t.table.wait_updates(670.0);
        t.give(Weapon::Rocket);
        let seen_at = t.table.now - 200.0;
        t.fire(json!({ "d": 1, "s": 1, "v": seen_at }));
        t.table.update(1);
        let red_x = t.table.lab().kart(t.red.id).x;
        let row = t.shots_blue_sees()[0].clone();
        let (x, muzzle_x) = (row[2].as_f64(), row[13][0].as_f64());
        let (x, muzzle_x) = (x.expect("a place"), muzzle_x.expect("a muzzle"));
        assert!(
            muzzle_x < red_x + 5.0 && x > muzzle_x + 3.0,
            "already far from the kart, but the muzzle is sent too"
        );
        t.table.update(1);
        let again = t.shots_blue_sees();
        let again = again.iter().find(|r| r[0] == row[0]).expect("still flying");
        assert_eq!(again.get(13), None, "only the first time");

        let red = t.table.lab().kart(t.red.id).clone();
        t.table
            .lab()
            .put(t.blue.id, Kart::new(red.x + 9.0, 0.0, red.z, 0.0));
        t.table.lab().clear_trail(t.blue.id);
        t.table.wait_updates(400.0);
        t.give(Weapon::Rocket);
        let seen_at = t.table.now - 250.0;
        t.fire(json!({ "d": 1, "s": 2, "v": seen_at }));
        t.table.update(1);
        let events = t.table.last_snapshot(t.blue.conn)["e"].as_array();
        let mut events = events.into_iter().flatten();
        let hit = events.find(|e| {
            let impact = e["k"] == "explode" || e["k"] == "spark";
            impact && e["o"] == t.red.id && e["a"].is_array()
        });
        let hit = hit.expect("a hit that says where it came from");
        assert_eq!(hit["ki"], ProjKind::Rocket as u8);
    });
}

#[test]
fn a_slow_connection_skips_old_positions_but_misses_no_event() {
    in_each_arena(|arena| {
        let mut t = Range::new(arena);
        let blue = t.blue.conn;
        t.table.update(1);
        t.table.game.set_congested(blue, true);
        let before = t.table.got(blue, "s").len();
        t.table.lab().push_event(Event::Box {
            player: 1,
            weapon: Weapon::Rocket,
        });
        t.table.update(5);
        assert_eq!(t.table.got(blue, "s").len(), before);
        t.table.game.set_congested(blue, false);
        t.table.update(2);
        let got = &t.table.got(blue, "s")[before..];
        assert_eq!(got.len(), 2);
        let events = got.iter().filter_map(|m| m["e"].as_array()).flatten();
        assert_eq!(events.filter(|e| e["k"] == "box").count(), 1);
    });
}

/// The numbering of drive commands as the browser's `Prediction` does it: one command per
/// step, one message per frame, and extra commands when the server says it ran ahead.
struct Commands {
    /// The life of the kart they are for (`q`).
    life: u64,
    /// The number of the newest command (`sequence`).
    sequence: u64,
    /// Commands made and not sent yet (`unsent`).
    unsent: u64,
}

impl Commands {
    /// One step: `advance`. Returns a message if it filled one.
    fn step(&mut self) -> Option<Value> {
        self.sequence += 1;
        self.unsent += 1;
        (self.unsent == u64::from(net().batch_max))
            .then(|| self.flush())
            .flatten()
    }

    /// The commands made since the last message, as one message: `flush`.
    fn flush(&mut self) -> Option<Value> {
        let n = std::mem::take(&mut self.unsent);
        let (q, s) = (self.life, self.sequence);
        (n > 0).then(|| json!({ "t": "input", "q": q, "s": s, "n": n, "throttle": 0, "steer": 0 }))
    }

    /// The server's word on this kart: `reconcile`, without the kart. Commands the server
    /// made up for late ones are made here too, so the two stay in step.
    fn heard(&mut self, own: &Value) -> Vec<Value> {
        if own["q"] != self.life {
            return Vec::new();
        }
        let ack = own["ack"].as_u64().unwrap_or(0);
        let owed = own["owed"].as_u64().unwrap_or(0);
        let mut messages = Vec::new();
        // `held` is the last command made: there is none before the first step.
        while self.sequence > 0 && self.sequence.saturating_sub(ack) < owed {
            messages.extend(self.step());
        }
        messages.extend(self.flush());
        messages
    }
}

/// Something on its way between the browser and the server.
enum Letter {
    /// What the server sent red.
    Down(Value),
    /// What red's browser sent.
    Up(Value),
}

/// A connection that takes `lag / 2` ms each way and keeps the order (`mail` and `post`).
struct Mail {
    lag: f64,
    posted: u64,
    /// When each letter arrives, and its place in the order of posting.
    letters: Vec<(f64, u64, Letter)>,
    /// How much of red's inbox has been posted.
    read: usize,
}

impl Mail {
    fn post(&mut self, now: f64, letter: Letter) {
        self.letters
            .push((now + self.lag / 2.0, self.posted, letter));
        self.posted += 1;
    }

    /// Posts what the server has sent red since the last call.
    fn collect(&mut self, table: &Table, red: ConnId) {
        let inbox = table.inbox(red);
        for message in &inbox[self.read..] {
            self.post(table.now, Letter::Down(message.clone()));
        }
        self.read = inbox.len();
    }

    /// When the next letter arrives.
    fn next_at(&self) -> f64 {
        let times = self.letters.iter().map(|(at, ..)| *at);
        times.fold(f64::INFINITY, f64::min)
    }

    /// Takes the letter that arrives first, the one posted first of several.
    fn take(&mut self) -> Letter {
        let first = |a: &&(f64, u64, Letter), b: &&(f64, u64, Letter)| {
            a.0.total_cmp(&b.0).then(a.1.cmp(&b.1))
        };
        let next = self.letters.iter().min_by(first).map(|(_, n, _)| *n);
        let at = self.letters.iter().position(|(_, n, _)| Some(*n) == next);
        self.letters.remove(at.expect("a letter")).2
    }
}

#[test]
fn rapid_debug_shots_all_exist_on_the_server_at_any_ping() {
    // Measured on Showdown
    let arena = Arena::showdown();
    for (lag, gap) in [(20.0, 150.0), (80.0, 150.0), (80.0, 900.0), (250.0, 400.0)] {
        let mut table = Table::plain(arena);
        let mut mail = Mail {
            lag,
            posted: 0,
            letters: Vec::new(),
            read: 0,
        };
        let red = table.join("red");
        table.lab().set_super_user(red.id, true);
        let watcher = table.watch();
        mail.collect(&table, red.conn);

        // What red's browser knows: its commands, the pickup and weapon it holds, how far
        // its screen is behind, and how many gives the server has dealt with.
        let mut client: Option<Commands> = None;
        let (mut pickup, mut armed, mut behind) = (None, false, 0.0);
        let (mut given, mut got) = (0, 0);
        let (mut seq, mut spent) = (0, None);
        let mut acc = 0.0;

        let end = table.now + 8000.0;
        let (mut tick, mut frame, mut pick) = (table.now, table.now, table.now + 1000.0);
        while table.now < end {
            table.now = mail.next_at().min(tick).min(frame);
            let now = table.now;
            if mail.next_at() == now {
                match mail.take() {
                    Letter::Up(message) => table.send(red.conn, message),
                    Letter::Down(m) if m["t"] == "respawn" => {
                        client = Some(Commands {
                            life: m["seq"].as_u64().expect("a life"),
                            sequence: 0,
                            unsent: 0,
                        });
                    }
                    Letter::Down(m) if m["t"] == "s" => {
                        let rows = m["p"].as_array().into_iter().flatten();
                        let mut rows = rows.filter(|row| row[0] == red.id);
                        let own = rows.next().expect("red's own row");
                        pickup = own[10].as_u64();
                        armed = own[7] != 0;
                        behind = m["st"].as_f64().expect("a time") - now;
                        got = m["self"]["gives"].as_u64().expect("a count");
                        let client = client.as_mut().expect("a respawn first");
                        for message in client.heard(&m["self"]) {
                            mail.post(now, Letter::Up(message));
                        }
                    }
                    Letter::Down(_) => {}
                }
                mail.collect(&table, red.conn);
                continue;
            }
            if tick == now {
                tick += net().tick_ms;
                table.game.tick(now);
                table.pump();
                mail.collect(&table, red.conn);
                continue;
            }
            frame += FRAME_MS;
            let Some(client) = client.as_mut() else {
                continue;
            };
            acc += FRAME_MS;
            while acc >= net().tick_ms {
                if let Some(message) = client.step() {
                    mail.post(now, Letter::Up(message));
                }
                acc -= net().tick_ms;
            }
            if let Some(message) = client.flush() {
                mail.post(now, Letter::Up(message));
            }
            if now < pick || now > end - 1000.0 {
                continue;
            }
            pick = now + gap;
            if armed && pickup != spent && got >= given {
                spent = pickup;
                seq += 1;
                let fire = json!({
                    "t": "fire", "d": 1, "s": seq, "w": pickup,
                    "i": client.sequence, "v": now + behind,
                });
                mail.post(now, Letter::Up(fire));
            }
            given += 1;
            let give = json!({ "t": "give", "w": "rocket", "i": client.sequence });
            mail.post(now, Letter::Up(give));
        }

        // Every press red's screen drew a rocket for, and every press a spectator saw one of
        let drawn: BTreeSet<u64> = (1..=seq).collect();
        let mut seen = BTreeSet::new();
        for m in table.got(watcher, "s") {
            for row in m["r"].as_array().into_iter().flatten() {
                seen.insert(press_of(&row[11]));
            }
            for e in m["e"].as_array().into_iter().flatten() {
                if e["o"].as_u64().is_some_and(|owner| owner != 0) {
                    seen.insert(press_of(&e["n"]));
                }
            }
        }
        assert!(drawn.len() > 5, "{lag} ms");
        assert_eq!(seen, drawn, "{lag} ms");
    }
}
