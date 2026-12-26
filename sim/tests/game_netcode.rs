//! The rhythm of the server: one step per tick and per command, and an update every other
//! tick. A port of `tests/netcode.test.js`.
//!
//! Left out:
//! * "the rates fit together" makes no `Game`: it reads `shared/net.js`, which `rules.rs`
//!   holds to the JavaScript.
//! * "the browser sends one message per frame and replays one step per command" is a test
//!   of the browser's `Prediction` (`public/js/prediction.js`).
//! * "bots think 32 times a second, not all at once, and hold the wheel in between" is in
//!   `game_bots.rs`.
//! * Of "a count that makes no sense is one command, and a huge one cannot flood the
//!   queue", the counts `NaN` and `Infinity`. The JavaScript test hands `onMessage` an
//!   object. Here a message is text, as it is on the wire, and JSON cannot write either.

mod support;

use std::f64::consts::PI;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::game::Event;
use innerkarts_sim::game::lab::Driver;
use innerkarts_sim::kart::Kart;
use innerkarts_sim::net::net;
use innerkarts_sim::physics::{Input, step_kart};
use innerkarts_sim::rules::rules;
use serde_json::{Value, json};
use support::table::{Seat, Table, in_each_arena};

const AHEAD: Input = Input {
    throttle: 1.0,
    steer: 0.0,
};

/// One driver on open ground: `alone(t)`.
struct Alone {
    table: Table,
    red: Seat,
}

impl Alone {
    fn new(arena: &'static Arena) -> Alone {
        let mut table = Table::plain(arena);
        let red = table.join("red");
        let (x, z) = match arena.name.as_str() {
            "showdown" => (80.0, 28.0),
            _ => (66.0, 0.0),
        };
        table.lab().put(red.id, Kart::new(x, 0.0, z, PI / 2.0));
        table.lab().clear_boxes();
        Alone { table, red }
    }

    fn tick(&mut self, n: u32) {
        self.table.tick(n);
    }

    /// Full throttle straight ahead: one command, numbered `s`.
    fn input(&mut self, s: f64) {
        self.input_with(s, json!({}));
    }

    /// `n` commands, the last numbered `s`.
    fn inputs(&mut self, s: f64, n: impl Into<Value>) {
        self.input_with(s, json!({ "n": n.into() }));
    }

    /// An `input` for this life of the kart, with these fields on top (`input(s, n, extra)`).
    fn input_with(&mut self, s: f64, extra: Value) {
        let life = self.driver().spawn_seq;
        let mut message = json!({ "t": "input", "q": life, "s": s, "throttle": 1, "steer": 0 });
        for (key, value) in extra.as_object().into_iter().flatten() {
            message[key] = value.clone();
        }
        self.table.send(self.red.conn, message);
    }

    fn driver(&mut self) -> Driver {
        self.table.lab().driver(self.red.id)
    }

    fn kart(&mut self) -> Kart {
        self.table.lab().kart(self.red.id).clone()
    }

    /// The numbers of the commands waiting (`red.controls.map((c) => c.s)`).
    fn waiting(&mut self) -> Vec<f64> {
        let commands = self.table.lab().queued_commands(self.red.id);
        commands.iter().map(|(s, _)| *s).collect()
    }

    fn snapshots(&self) -> Vec<&Value> {
        self.table.got(self.red.conn, "s")
    }
}

#[test]
fn every_tick_moves_a_kart_by_one_step_and_one_command_is_used_up_for_it() {
    in_each_arena(|arena| {
        let mut t = Alone::new(arena);
        let mut mirror = t.kart();
        for s in 1..=20 {
            t.input(f64::from(s));
            t.tick(1);
            step_kart(arena, &mut mirror, AHEAD, net().step, None);
            assert_eq!(t.driver().ack, f64::from(s));
            assert_eq!(t.kart(), mirror);
        }
        let expected = rules().physics.acceleration * 20.0 * net().step;
        assert!((t.kart().speed - expected).abs() < 1e-9);
    });
}

#[test]
fn one_message_carries_the_commands_of_a_whole_frame() {
    in_each_arena(|arena| {
        let mut t = Alone::new(arena);
        let mut mirror = t.kart();
        t.inputs(3.0, 3);
        assert_eq!(t.waiting(), [1.0, 2.0, 3.0]);
        t.tick(3);
        for _ in 0..3 {
            step_kart(arena, &mut mirror, AHEAD, net().step, None);
        }
        assert_eq!(t.driver().ack, 3.0);
        assert_eq!(t.driver().owed, 0);
        assert_eq!(t.kart(), mirror);
        t.inputs(5.0, 4); // two of these four came before
        assert_eq!(t.waiting(), [4.0, 5.0]);
        t.inputs(5.0, 2); // nothing new
        t.input(6.0); // no count means one
        assert_eq!(t.waiting(), [4.0, 5.0, 6.0]);
        t.inputs(9.0, 2); // a gap is not filled in
        assert_eq!(t.waiting(), [4.0, 5.0, 6.0, 8.0, 9.0]);
        t.tick(5);
        assert_eq!(t.driver().ack, 9.0);
    });
}

#[test]
fn a_count_that_makes_no_sense_is_one_command_and_a_huge_one_cannot_flood_the_queue() {
    in_each_arena(|arena| {
        let mut t = Alone::new(arena);
        let (queue, batch) = (net().input_queue, net().batch_max);
        let mut s = 0.0;
        for n in [json!(0), json!(-4), json!(1.5), json!("3"), Value::Null] {
            s += 1.0;
            t.inputs(s, n.clone());
            assert_eq!(t.driver().queued, 1, "{n}");
            t.tick(1);
        }
        s += 1e6;
        t.inputs(s, 1e6);
        let waiting = t.waiting();
        assert_eq!(waiting.len(), queue as usize);
        assert_eq!(waiting.last(), Some(&s));
        assert_eq!(
            waiting[0],
            s - f64::from(queue) + 1.0,
            "the newest are kept"
        );
        s += f64::from(batch);
        t.input_with(s, json!({ "n": batch, "throttle": 9, "steer": -9 }));
        let (_, newest) = *t
            .table
            .lab()
            .queued_commands(t.red.id)
            .last()
            .expect("a command");
        assert_eq!((newest.throttle, newest.steer), (1.0, -1.0));
        let speed = t.kart().speed;
        t.tick(queue);
        let gained = rules().physics.acceleration * f64::from(queue) * net().step;
        assert!(
            (t.kart().speed - speed - gained).abs() < 1e-9,
            "a backlog buys no extra driving"
        );
    });
}

#[test]
fn late_commands_are_covered_by_repeating_the_last_one_for_a_quarter_of_a_second_at_most() {
    in_each_arena(|arena| {
        let mut t = Alone::new(arena);
        let owed_max = net().owed_max;
        t.input(1.0);
        t.tick(2);
        assert_eq!(t.snapshots().last().expect("an update")["self"]["owed"], 1);
        t.tick(net().ticks_in(200.0));
        assert_eq!(t.driver().owed, net().ticks_in(200.0) + 1);
        // It has had its foot down for all of that time.
        let driven = rules().physics.acceleration * 0.2;
        assert!(t.kart().speed > driven, "still driving");
        // A trickle of commands keeps the kart going, but the debt stops growing
        for s in 2..6 {
            t.input(f64::from(s));
            t.tick(net().ticks_in(200.0));
        }
        assert_eq!(t.driver().owed, owed_max);
        // The late ones are skipped when they come, all but the newest
        let late = owed_max.min(net().input_queue - 1);
        t.inputs(40.0, late);
        t.tick(1);
        let driver = t.driver();
        assert_eq!(
            (driver.ack, driver.owed, driver.queued),
            (40.0, owed_max - (late - 1), 0)
        );
        t.tick(net().ticks_in(400.0));
        assert_eq!(t.driver().owed, 0, "given up");
        t.tick(net().ticks_in(4000.0));
        assert_eq!(t.kart().speed, 0.0, "and rolled to a stop");
    });
}

#[test]
fn browsers_get_an_update_after_every_tick_with_all_that_happened_since_the_last() {
    in_each_arena(|arena| {
        let mut t = Alone::new(arena);
        let every = net().snapshot_every;
        t.tick(every * 10);
        assert_eq!(t.snapshots().len(), 10);
        let times: Vec<f64> = t
            .snapshots()
            .iter()
            .filter_map(|m| m["st"].as_f64())
            .collect();
        assert_eq!(times.len(), 10);
        for pair in times.windows(2) {
            assert!((pair[1] - pair[0] - net().snapshot_ms).abs() < 0.02);
        }
        let seen = t.snapshots().len();
        for index in 0..every as usize {
            t.table.lab().push_event(Event::Emote { player: 1, index });
            t.tick(1);
        }
        assert_eq!(t.snapshots().len(), seen + 1);
        let newest = t.snapshots().last().expect("an update")["e"].clone();
        let indices: Vec<u64> = newest
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|e| e["index"].as_u64())
            .collect();
        assert_eq!(
            indices,
            (0..u64::from(every)).collect::<Vec<_>>(),
            "nothing is lost in the tick without an update"
        );
        t.tick(every);
        assert_eq!(t.snapshots().last().expect("an update")["e"], json!([]));
    });
}
