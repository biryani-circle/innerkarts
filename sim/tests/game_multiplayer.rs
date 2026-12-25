//! `tests/multiplayer.test.js`, for the Rust game: two drivers on one clock, and what the
//! server makes of their commands, their weapons and each other.
//!
//! Every test that exercises `Game` is here under the name the JavaScript gives it, in the
//! files of `game_multiplayer/`:
//!
//! * `driving`: commands, queues, the clock, who is in the match, flags and loot.
//! * `weapons`: each weapon against a kart, and running karts over.
//! * `blasts`: explosions, Lob-Grenukes, the Airstrike and where throws land.
//! * `lobs`: the Lob Sentry's bounce, the Lob-Grenuke's two circles and the Airstrike's zone.
//! * `slash`: the Sonic Slash.
//! * `shared`: the short tests of `shared/*.js` alone whose functions the server has too.
//!
//! Left out, because what they test is the browser's and has no Rust counterpart:
//!
//! * Everything that needs `Prediction` (`public/js/prediction.js`): "the driver sees a
//!   slash at once, and it survives late, early and refused answers", "a kart is drawn
//!   moving evenly on a N Hz screen", and the browser's half of "local prediction replays
//!   only unacknowledged commands...", whose server half is here.
//! * Everything about the guide drawn while aiming (`lobPreview`, `lobPath`, `aimShare`,
//!   `strikeSpot`): "the aim follows the start of the real throw...", "a full lob from the
//!   tip of the flag platform...", "driving over ramps, lips and platforms never swings
//!   the aim", and the arrow's part of "anywhere on the map, all four lobs land where they
//!   were aimed...".
//! * "the game world only calls methods it has", which reads `public/js/world.js`.
//! * `groundLift` in "a Sonic Slash cuts up and down a slope...": the browser's.
//!
//! A JavaScript test reaches into `game` and its players. Here [`Duel`] does that by name,
//! through the game's `Lab`.

mod support;

#[path = "game_multiplayer/blasts.rs"]
mod blasts;
#[path = "game_multiplayer/driving.rs"]
mod driving;
#[path = "game_multiplayer/lobs.rs"]
mod lobs;
#[path = "game_multiplayer/newrules.rs"]
mod newrules;
#[path = "game_multiplayer/shared.rs"]
mod shared;
#[path = "game_multiplayer/slash.rs"]
mod slash;
#[path = "game_multiplayer/weapons.rs"]
mod weapons;

use std::f64::consts::PI;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::game::lab::{Charge, Driver, ShotView};
use innerkarts_sim::game::{Cause, GameConfig};
use innerkarts_sim::kart::Kart;
use innerkarts_sim::net::net;
use innerkarts_sim::physics::{Input, step_kart};
use innerkarts_sim::rules::{ProjKind, Weapon};
use innerkarts_sim::weapons::Flight;
use serde_json::{Value, json};
use support::table::{Seat, Table};

/// How many steps a kart makes in this many seconds (`stepsIn`).
fn steps_in(seconds: f64) -> u32 {
    (seconds / net().step).round() as u32
}

/// Full throttle, straight ahead.
const AHEAD: Input = Input {
    throttle: 1.0,
    steer: 0.0,
};

/// A weapon's name in a message.
fn name_of(weapon: Weapon) -> String {
    let name = format!("{weapon:?}").to_lowercase();
    let read: Weapon = serde_json::from_value(json!(name)).expect("a weapon's name");
    assert_eq!(read, weapon);
    name
}

/// Ground, ramps, edges and platforms all over the map, each kart settled into its tilt
/// there (`places`).
fn places(arena: &Arena, count: usize) -> Vec<Kart> {
    let mut seed: u64 = 11;
    let mut rnd = || {
        seed = seed * 16807 % 2_147_483_647;
        seed as f64 / 2_147_483_647.0
    };
    let mut found = Vec::with_capacity(count);
    while found.len() < count {
        let x = (rnd() - 0.5) * 440.0;
        let z = (rnd() - 0.5) * 180.0;
        // 6.28 and not a full turn to the last digit: it is what the JavaScript multiplies by.
        #[allow(clippy::approx_constant)]
        let yaw = rnd() * 6.28;
        let y = arena.surfaces.ground_at(x, z, 30.0);
        if !(y > -5.0 && y < 12.0) || arena.surfaces.blocked(x, z, y, Some(yaw)) {
            continue;
        }
        let mut k = Kart::new(x, y, z, yaw);
        for _ in 0..steps_in(0.5) {
            step_kart(arena, &mut k, Input::STILL, net().step, None);
        }
        if k.y < -5.0 || !k.grounded {
            continue;
        }
        found.push(k);
    }
    found
}

/// Two human drivers on one match clock: `match(t, items)` of the JavaScript tests. They
/// stand on an empty straight of each map, facing each other, so pickups and walls do not
/// affect what is measured.
struct Duel {
    table: Table,
    red: Seat,
    blue: Seat,
}

impl Duel {
    /// Where red is parked, on the ground: x and z.
    fn straight(arena: &Arena) -> (f64, f64) {
        match arena.name.as_str() {
            "showdown" => (80.0, 28.0),
            _ => (66.0, 0.0),
        }
    }

    fn new(arena: &'static Arena) -> Duel {
        Duel::with_items(arena, Vec::new())
    }

    /// A match whose loot boxes hold only these.
    fn with_items(arena: &'static Arena, items: Vec<Weapon>) -> Duel {
        let config = GameConfig {
            bots: false,
            items,
            ..GameConfig::default()
        };
        let mut table = Table::new(arena, config);
        let (red, blue) = (table.join("red"), table.join("blue"));
        let (x, z) = Duel::straight(arena);
        let mut lab = table.lab();
        lab.set_shield_until(red.id, 0.0);
        lab.set_shield_until(blue.id, 0.0);
        lab.put(red.id, Kart::new(x, 0.0, z, PI / 2.0));
        lab.put(blue.id, Kart::new(x + 18.0, 0.0, z, -PI / 2.0));
        lab.clear_boxes();
        Duel { table, red, blue }
    }

    // ---------- the clock ----------

    fn now(&self) -> f64 {
        self.table.now
    }

    fn tick(&mut self, n: u32) {
        self.table.tick(n);
    }

    /// Whole updates: afterwards the newest snapshot shows the game as it is.
    fn update(&mut self, n: u32) {
        self.table.update(n);
    }

    /// `wait(ms)`: as many whole updates as cover `ms`.
    fn wait(&mut self, ms: f64) {
        self.table.wait_updates(ms);
    }

    // ---------- what a browser sends ----------

    /// `game.addHuman(ws, name, team)`. Its spawn guard is left on.
    fn join(&mut self, name: &str, team: &str) -> Seat {
        self.table
            .join_with(json!({ "t": "join", "name": name, "team": team }))
    }

    /// `game.onMessage(p, message)`.
    fn send(&mut self, seat: Seat, message: Value) {
        self.table.send(seat.conn, message);
    }

    /// One drive command, full throttle and straight ahead.
    fn input(&mut self, seat: Seat, s: u32) {
        self.input_with(seat, s, json!({}));
    }

    /// One drive command with some of its fields changed or added, as `input(p, s, extra)`.
    fn input_with(&mut self, seat: Seat, s: u32, extra: Value) {
        let q = self.driver(seat).spawn_seq;
        let mut message = json!({ "t": "input", "q": q, "s": s, "throttle": 1, "steer": 0 });
        for (key, value) in extra.as_object().expect("fields") {
            message[key] = value.clone();
        }
        self.send(seat, message);
    }

    /// `use(p, w)`: the driver is handed a weapon that has cooled down, and presses.
    fn use_weapon(&mut self, seat: Seat, weapon: Weapon) {
        self.give_at(seat, weapon, self.now() - 300.0);
        let p = self.driver(seat);
        let fire = json!({ "t": "fire", "d": 1, "s": p.last_seq + 1.0, "w": p.pickup_id });
        self.send(seat, fire);
    }

    /// The driver's own part of the newest snapshot (`snap(p)`).
    fn snap(&self, seat: Seat) -> &Value {
        &self.table.last_snapshot(seat.conn)["self"]
    }

    /// The kart in the driver's own part of the newest snapshot (`snap(p).kart`).
    fn snap_kart(&self, seat: Seat) -> Kart {
        serde_json::from_value(self.snap(seat)["kart"].clone()).expect("a kart")
    }

    /// Every event of one kind that the snapshots sent to a driver have told of.
    fn heard(&self, seat: Seat, kind: &str) -> Vec<Value> {
        let snapshots = self.table.got(seat.conn, "s");
        let events = snapshots
            .iter()
            .flat_map(|s| s["e"].as_array().expect("events").iter());
        events.filter(|e| e["k"] == kind).cloned().collect()
    }

    // ---------- looking into the game ----------

    fn driver(&mut self, seat: Seat) -> Driver {
        self.table.lab().driver(seat.id)
    }

    fn kart(&mut self, seat: Seat) -> Kart {
        self.table.lab().kart(seat.id).clone()
    }

    fn hp(&mut self, seat: Seat) -> f64 {
        self.driver(seat).hp
    }

    fn alive(&mut self, seat: Seat) -> bool {
        self.driver(seat).alive
    }

    fn shots(&mut self) -> Vec<ShotView> {
        self.table.lab().shots()
    }

    // ---------- reaching into the game ----------

    /// `p.kart = kart`, or `Object.assign(p.kart, newKart(...))`.
    fn put(&mut self, seat: Seat, kart: Kart) {
        self.table.lab().put(seat.id, kart);
    }

    /// Changes some fields of a kart (`Object.assign(p.kart, { ... })`).
    fn nudge(&mut self, seat: Seat, change: impl FnOnce(&mut Kart)) {
        change(self.table.lab().kart_mut(seat.id));
    }

    /// `Object.assign(p, { alive: true, hp: 100, shieldUntil: 0 })`.
    fn heal(&mut self, seat: Seat) {
        let mut lab = self.table.lab();
        lab.set_alive(seat.id, true);
        lab.set_hp(seat.id, 100.0);
        lab.set_shield_until(seat.id, 0.0);
    }

    /// `game.giveWeapon(p, weapon)`.
    fn give(&mut self, seat: Seat, weapon: Weapon) {
        self.give_at(seat, weapon, self.now());
    }

    /// `game.giveWeapon(p, weapon, t)`: usable from `t`.
    fn give_at(&mut self, seat: Seat, weapon: Weapon, t: f64) {
        self.table.lab().give_weapon(seat.id, weapon, t);
    }

    /// `game.press(p)`.
    fn press(&mut self, seat: Seat) {
        let now = self.now();
        self.table.lab().press(seat.id, 0.0, now);
        self.table.pump();
    }

    /// `game.release(p)`.
    fn release(&mut self, seat: Seat) {
        let now = self.now();
        self.table.lab().release(seat.id, false, now);
        self.table.pump();
    }

    /// `game.freeze(p, ms)`.
    fn freeze(&mut self, seat: Seat, ms: f64) {
        let now = self.now();
        self.table.lab().freeze(seat.id, ms, now);
        self.table.pump();
    }

    /// `game.kill(p, null, 'reset')`.
    fn reset(&mut self, seat: Seat) {
        let now = self.now();
        self.table.lab().kill(seat.id, None, Cause::Reset, now);
    }

    /// `game.spawn(p)`.
    fn spawn(&mut self, seat: Seat) {
        let now = self.now();
        self.table.lab().spawn(seat.id, now);
        self.table.pump();
    }

    /// `game.explode(x, y, z, owner.id, owner.team, spec, how)`.
    fn explode(&mut self, at: [f64; 3], owner: Seat, charge: Charge, how: Cause) {
        let now = self.now();
        let team = self.driver(owner).team;
        self.table
            .lab()
            .explode(at, owner.id, team, charge, how, None, now);
        self.table.pump();
    }

    /// A Nuke goes off at `at`: `game.explode(..., PROJ.heavy, 'heavy')`.
    fn nuke(&mut self, at: [f64; 3], owner: Seat) {
        self.explode(at, owner, Charge::Shot(ProjKind::Heavy), Cause::Heavy);
    }

    /// `game.spawnProj(p, kind, x, y, z, vx, vy, vz)`.
    fn spawn_proj(&mut self, seat: Seat, kind: ProjKind, at: [f64; 3], v: [f64; 3]) {
        let now = self.now();
        let flight = Flight {
            x: at[0],
            y: at[1],
            z: at[2],
            vx: v[0],
            vy: v[1],
            vz: v[2],
        };
        self.table
            .lab()
            .spawn_shot(seat.id, kind, flight, 0.0, None, now);
        self.table.pump();
    }

    /// `game.updateProjectiles(dt, now())`.
    fn update_projectiles(&mut self, dt: f64) {
        let now = self.now();
        self.table.lab().update_projectiles(dt, now);
        self.table.pump();
    }
}
