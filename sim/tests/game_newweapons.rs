//! The Molotov's fire, the Power Punch and the super user's enemies: a port of the tests
//! of `tests/newweapons.test.js` that make a `Game`.
//!
//! Each test has the name the JavaScript gives it. Upstream's clock makes 30 ticks a
//! second and this game 128, so every count of ticks is written here as the time it
//! stands for: `tick(12)` is `run(400.0)`.
//!
//! Not here:
//!
//! * What only reads `shared/*.js` stays in `tests/newweapons.test.js`: the reach of a
//!   punch, walls and the glove, where a punched kart flies and how it turns, two karts in
//!   a corner, how a Molotov is thrown, what a crash costs, and the parts of the tests
//!   below that only ask `inFire`, `burnRate`, `onRamp`, `gloveAt` or the weights.
//! * "standing in fire hurts faster and faster until it kills" and "a super user can kick
//!   every bot, and they come back only when asked or when the super user leaves" are in
//!   `game_multiplayer/newrules.rs`, which asserts all that the JavaScript does.
//! * "the debugging login does not exist on Render" reads the environment, which is the
//!   server's to do: `server/src/config.rs` has that test
//!   (`the_debug_tools_are_off_on_render_unless_asked_for`). What the game does with the
//!   answer is here.

mod support;

use std::f64::consts::PI;

use innerkarts_sim::arena::{Arena, kill_y};
use innerkarts_sim::game::lab::Driver;
use innerkarts_sim::game::{Cause, Event, GameConfig};
use innerkarts_sim::kart::Kart;
use innerkarts_sim::net::net;
use innerkarts_sim::physics::{Input, punch_kart, step_kart};
use innerkarts_sim::rules::{Phase, Weapon, rules};
use innerkarts_sim::team::Team;
use innerkarts_sim::weapons::{KART_LENGTH, glove_at};
use serde_json::{Value, json};
use support::table::{Seat, Table, in_each_arena};

const EAST: f64 = PI / 2.0;

/// One of upstream's ticks, in ms.
const TICK30: f64 = 1000.0 / 30.0;

/// Open ground in the middle of each map, where `game(t)` puts both karts: x and z.
fn middle(arena: &Arena) -> (f64, f64) {
    match arena.name.as_str() {
        "showdown" => (75.0, 28.0),
        _ => (62.0, 0.0),
    }
}

/// More open, flat ground, for what needs room on every side.
fn field(arena: &Arena) -> (f64, f64) {
    match arena.name.as_str() {
        "showdown" => (90.0, -44.0),
        _ => middle(arena),
    }
}

/// The ids of the enemies a super user has put on the track.
fn dummies(table: &mut Table) -> Vec<u32> {
    let lab = table.lab();
    let all = lab.drivers().into_iter();
    all.filter(|id| lab.driver(*id).dummy.is_some()).collect()
}

/// How many bots there are that are not such enemies.
fn real_bots(table: &mut Table) -> usize {
    let lab = table.lab();
    let all = lab.drivers().into_iter().map(|id| lab.driver(id));
    all.filter(|p| p.bot && p.dummy.is_none()).count()
}

/// `game(t)`: a match without bots, red and blue on the same spot in the middle, facing
/// east, nothing to pick up and no spawn guard.
struct Pair {
    table: Table,
    red: Seat,
    blue: Seat,
    /// Where they stand.
    x: f64,
    z: f64,
    /// The number of blue's last drive command.
    s: u32,
}

impl Pair {
    fn new(arena: &'static Arena) -> Pair {
        let mut table = Table::plain(arena);
        let (red, blue) = (table.join("red"), table.join("blue"));
        let (x, z) = middle(arena);
        let mut lab = table.lab();
        for seat in [red, blue] {
            lab.set_shield_until(seat.id, 0.0);
            lab.put(seat.id, Kart::new(x, 0.0, z, EAST));
        }
        lab.clear_boxes();
        Pair {
            table,
            red,
            blue,
            x,
            z,
            s: 0,
        }
    }

    // ---------- the clock ----------

    fn now(&self) -> f64 {
        self.table.now
    }

    /// One tick of this game, blue holding the throttle there: the body of `tick`.
    fn step(&mut self, throttle: f64) {
        let p = self.driver(self.blue);
        if p.alive {
            self.s += 1;
            let drive = json!({ "t": "input", "q": p.spawn_seq, "s": self.s, "throttle": throttle, "steer": 0 });
            self.table.send(self.blue.conn, drive);
        }
        self.table.tick(1);
    }

    /// `tick(n, throttle)` for the `ms` that upstream's `n` ticks take, in whole updates:
    /// afterwards every event has been sent and the newest snapshot shows the game as it
    /// is.
    fn drive(&mut self, ms: f64, throttle: f64) {
        let updates = (ms / net().snapshot_ms).round() as u32;
        for _ in 0..updates * net().snapshot_every {
            self.step(throttle);
        }
    }

    /// `tick(n)`: see [`Pair::drive`]. Blue lets the throttle go.
    fn run(&mut self, ms: f64) {
        self.drive(ms, 0.0);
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

    /// The flags of a kart in the newest snapshot its driver got.
    fn flags(&self, seat: Seat) -> u64 {
        let rows = self.table.last_snapshot(seat.conn)["p"].as_array();
        let own = rows.and_then(|rows| rows.iter().find(|row| row[0] == seat.id));
        own.and_then(|row| row[6].as_u64()).expect("its row")
    }

    /// How many karts have been thrown since the last snapshot
    /// (`game.events.filter((e) => e.k === 'slam').length`).
    fn slams(&mut self) -> usize {
        let lab = self.table.lab();
        let slam = |e: &&Event| matches!(e, Event::Slam { .. });
        lab.events().iter().filter(slam).count()
    }

    // ---------- reaching into the game ----------

    fn put(&mut self, seat: Seat, kart: Kart) {
        self.table.lab().put(seat.id, kart);
    }

    /// `drive(dx, speed)`: blue is `dx` east of the middle, driving east.
    fn driving(&mut self, dx: f64, speed: f64) {
        let kart = Kart {
            speed,
            vx: speed,
            ..Kart::new(self.x + dx, 0.0, self.z, EAST)
        };
        self.put(self.blue, kart);
    }

    /// `Object.assign(p, { alive: true, hp, shieldUntil: 0, flight: null, glove: null,
    /// awayUntil: 0, bladeUntil: 0, action: null, trail: [] })`: as before anything
    /// happened to it.
    fn fresh(&mut self, seat: Seat, hp: f64) {
        let mut lab = self.table.lab();
        lab.set_alive(seat.id, true);
        lab.set_hp(seat.id, hp);
        lab.set_shield_until(seat.id, 0.0);
        lab.rest(seat.id);
    }

    /// `Object.assign(blue, { alive: true, hp: 100, burn: null, shieldUntil: 0 })`, back
    /// in the middle.
    fn unburnt(&mut self) {
        let (blue, x, z) = (self.blue, self.x, self.z);
        let mut lab = self.table.lab();
        lab.set_alive(blue.id, true);
        lab.set_hp(blue.id, 100.0);
        lab.set_shield_until(blue.id, 0.0);
        lab.forget_burn(blue.id);
        lab.put(blue.id, Kart::new(x, 0.0, z, EAST));
    }

    /// `fire()`: a fire of red's in the middle.
    fn fire(&mut self) {
        self.fire_at(Team::Red, [self.x, 0.0, self.z], None);
    }

    /// `fire({ team, x, z, size })`.
    fn fire_at(&mut self, team: Team, at: [f64; 3], size: Option<f64>) {
        let until = self.now() + rules().weapons.fire.ms;
        let owner = self.red.id;
        self.table.lab().light_fire(owner, team, at, until, size);
    }

    /// `game.giveWeapon(p, weapon); game.press(p)`.
    fn use_weapon(&mut self, seat: Seat, weapon: Weapon) {
        let now = self.now();
        let mut lab = self.table.lab();
        lab.give_weapon(seat.id, weapon, now);
        lab.press(seat.id, 0.0, now);
        self.table.pump();
    }

    /// `game.punch(p, now())`.
    fn punch(&mut self, seat: Seat) {
        let now = self.now();
        self.table.lab().punch(seat.id, now);
        self.table.pump();
    }

    /// `for (let ms = step; p.glove; ms += step) game.updateGlove(p, now() + ms)`, the
    /// kart turning at `turn` radians a second meanwhile, or stopping at the first kart
    /// thrown if `first` says so. Returns what was thrown since the last snapshot.
    fn swing(&mut self, seat: Seat, step: f64, turn: Option<f64>, first: bool) -> Vec<Event> {
        let now = self.now();
        let mut ms = step;
        while self.table.lab().gloving(seat.id) && !(first && self.slams() > 0) {
            let mut lab = self.table.lab();
            if let Some(turn) = turn {
                lab.kart_mut(seat.id).yaw = turn * ms / 1000.0;
            }
            lab.update_glove(seat.id, now + ms);
            ms += step;
        }
        self.table.pump();
        let slam = |e: &Event| matches!(e, Event::Slam { .. });
        let events = self.table.lab().events().to_vec();
        events.into_iter().filter(slam).collect()
    }
}

#[test]
fn the_new_weapons_are_in_loot_boxes_the_power_punch_twice_as_likely_as_the_other_uncommon_ones() {
    // The weights are held to the JavaScript in `tests/newweapons.test.js`.
    in_each_arena(|arena| {
        let mut table = Table::plain(arena);
        let lab = table.lab();
        for weapon in [Weapon::Molotov, Weapon::Powerpunch] {
            assert!(lab.item_pool().contains(&weapon), "{weapon:?}");
        }
    });
}

#[test]
fn a_thrown_molotov_burns_where_it_breaks_43_percent_longer_than_a_lob_grenuke_lies_there() {
    in_each_arena(|arena| {
        let mut d = Pair::new(arena);
        let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
        let weapons = &rules().weapons;
        let lies = weapons.sticky.quiet_ms + weapons.sticky.fuse_ms;
        assert_eq!(weapons.fire.ms, (lies * 1.43).round());
        d.put(red, Kart::new(x - 10.0, 0.0, z, EAST));
        d.put(blue, Kart::new(x, 0.0, z + 30.0, 0.0));
        let now = d.now();
        d.table.lab().give_weapon(red.id, Weapon::Molotov, now);
        let pickup = d.driver(red).pickup_id;
        d.table.send(
            red.conn,
            json!({ "t": "fire", "d": 1, "s": 1, "w": pickup }),
        );
        d.run(2.0 * TICK30);
        d.table.send(
            red.conn,
            json!({ "t": "fire", "d": 0, "s": 2, "w": pickup }),
        );
        // Within three seconds it has broken.
        for _ in 0..net().ticks_in(3000.0) / net().snapshot_every {
            if !d.table.lab().fires().is_empty() {
                break;
            }
            d.run(net().snapshot_ms);
        }
        let fires = d.table.lab().fires();
        assert_eq!(fires.len(), 1);
        assert!(fires[0].at[0] > x - 10.0);
        d.run(net().snapshot_ms);
        let shown = d.table.last_snapshot(blue.conn)["h"].as_array();
        assert_eq!(shown.map(Vec::len), Some(1));
        let from = d.now() - net().snapshot_ms;
        while !d.table.lab().fires().is_empty() {
            d.step(0.0);
        }
        let burnt = d.now() - from;
        assert!((burnt - weapons.fire.ms).abs() < 70.0, "{burnt}");
    });
}

#[test]
fn leaving_the_fire_saves_you_heading_for_its_middle_does_not() {
    in_each_arena(|arena| {
        let mut d = Pair::new(arena);
        let blue = d.blue;
        d.fire();
        d.driving(0.0, 0.0);
        d.run(300.0);
        d.drive(3000.0, 1.0);
        let hp = d.hp(blue);
        assert!(
            d.alive(blue) && (20.0..100.0).contains(&hp),
            "leaving: {hp}"
        );
        d.driving(-14.0, 24.0);
        d.table.lab().set_hp(blue.id, 100.0);
        d.drive(1500.0, 1.0); // on Stormspire something in the middle slows it
        assert!(!d.alive(blue));
    });
}

#[test]
fn a_kart_that_got_out_burns_on_once_after_a_touch_three_times_at_most_always_6_or_7() {
    in_each_arena(|arena| {
        let mut d = Pair::new(arena);
        let (red, blue) = (d.red, d.blue);
        let burnt = |d: &mut Pair, inside_ms: f64| {
            d.fire();
            d.unburnt();
            d.run(inside_ms);
            d.table.lab().clear_fires();
            let mut hits = Vec::new();
            let mut hp = d.hp(blue);
            for i in 0..net().ticks_in(3000.0) {
                d.step(0.0);
                // The first snapshot after the fire went out.
                if i + 1 == net().snapshot_every {
                    assert_eq!(d.flags(blue) & 256, 256, "seen burning");
                }
                let left = d.hp(blue);
                if left != hp {
                    assert!([6.0, 7.0].contains(&(hp - left)), "{}", hp - left);
                    hits.push(d.now());
                    hp = left;
                }
            }
            hits
        };
        assert_eq!(burnt(&mut d, 2.0 * TICK30).len(), 1);
        assert_eq!(burnt(&mut d, 14.0 * TICK30).len(), 2);
        let long = burnt(&mut d, 40.0 * TICK30);
        assert_eq!(long.len(), 3);
        let pace = (long[2] - long[1]) - (long[1] - long[0]);
        assert!(pace.abs() < 40.0, "a steady pace");
        // It can finish a kart off, and the thrower gets the wreck.
        d.fire();
        d.table.lab().forget_burn(blue.id);
        d.run(2.0 * TICK30);
        d.table.lab().clear_fires();
        d.table.lab().set_hp(blue.id, 5.0);
        d.run(20.0 * TICK30);
        assert!(!d.alive(blue));
        assert_eq!(d.driver(red).kills, 1);
    });
}

#[test]
fn two_fires_burn_twice_as_fast_a_bunch_of_small_ones_like_one_they_spare_friends_and_stop_at_a_jump_or_an_invincible_kart()
 {
    // That a fire stops at a jump and at its edge (`inFire`) is held to the JavaScript in
    // `tests/newweapons.test.js`.
    in_each_arena(|arena| {
        let mut d = Pair::new(arena);
        let (blue, x, z) = (d.blue, d.x, d.z);
        // Seconds until blue is wrecked in these fires: where each is, and its size.
        let kill = |d: &mut Pair, fires: &[(f64, Option<f64>)]| {
            d.table.lab().clear_fires();
            d.unburnt();
            for (at, size) in fires {
                d.fire_at(Team::Red, [*at, 0.0, z], *size);
            }
            let mut n = 0;
            while d.alive(blue) && n < net().ticks_in(200.0 * TICK30) {
                d.step(0.0);
                n += 1;
            }
            f64::from(n) * net().step
        };
        let one = kill(&mut d, &[(x, None)]);
        let two = kill(&mut d, &[(x, None), (x + 1.0, None)]);
        let three = kill(&mut d, &[(x, None), (x + 1.0, None), (x - 1.0, None)]);
        assert!(
            (two - one / 2.0).abs() < 0.1 && (three - one / 3.0).abs() < 0.1,
            "{one} {two} {three}"
        );
        let small = Some(0.5);
        assert_eq!(kill(&mut d, &[(x, small), (x, small), (x, small)]), one);
        d.table.lab().clear_fires();
        d.unburnt();
        d.fire_at(Team::Blue, [x, 0.0, z], None);
        d.run(1000.0);
        assert_eq!(d.hp(blue), 100.0);
        d.table.lab().clear_fires();
        d.fire();
        d.use_weapon(blue, Weapon::Shield);
        d.run(1000.0);
        assert_eq!(d.hp(blue), 100.0);
    });
}

#[test]
fn a_punched_kart_flies_far_takes_no_damage_in_the_open_and_its_own_screen_agrees() {
    in_each_arena(|arena| {
        let mut d = Pair::new(arena);
        let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
        d.put(blue, Kart::new(x + 7.0, 0.0, z, 0.0));
        d.run(100.0);
        d.use_weapon(red, Weapon::Powerpunch);
        assert_eq!(d.driver(red).weapon, None);
        // `updateGlove(red, now() + i * 33)` for up to four of upstream's ticks.
        let now = d.now();
        let mut ms = 0.0;
        while ms < 4.0 * 33.0 && d.kart(blue).slide_t == 0.0 {
            d.table.lab().update_glove(red.id, now + ms);
            ms += net().tick_ms;
        }
        d.table.pump();
        let told = d.table.got(blue.conn, "punch");
        let m = (*told.first().expect("blue was told")).clone();
        assert_eq!(d.table.lab().last_attacker(blue.id), red.id);
        let slam = d.table.lab().events().iter().find_map(|e| match e {
            Event::Slam { victim, .. } => Some(*victim),
            _ => None,
        });
        assert_eq!(slam, Some(blue.id));
        // Blue's browser throws its own copy of the kart by what it was told.
        let thrown = d.kart(blue);
        let mut mine = thrown.clone();
        let (yaw, spin) = (m["yaw"].as_f64(), m["spin"].as_f64());
        punch_kart(
            &mut mine,
            yaw.expect("a heading"),
            spin.expect("a spin"),
            1.0,
            0.0,
        );
        assert_eq!(
            [mine.spin, mine.vx, mine.vy, mine.vz, mine.slide_t],
            [thrown.spin, thrown.vx, thrown.vy, thrown.vz, thrown.slide_t]
        );
        // Two seconds on.
        let mut k = thrown.clone();
        for _ in 0..(2.0 / net().step).round() as u32 {
            step_kart(arena, &mut k, Input::STILL, net().step, None);
        }
        let flown = (k.x - thrown.x).hypot(k.z - thrown.z);
        assert!(k.y < kill_y() || flown > 20.0, "{flown}");
        assert_eq!(d.hp(blue), 100.0);
    });
}

#[test]
fn no_punch_on_friends_or_on_invincible_karts() {
    in_each_arena(|arena| {
        let mut d = Pair::new(arena);
        let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
        let punch = |d: &mut Pair| {
            d.table.lab().take_events();
            d.punch(red);
            d.swing(red, net().tick_ms, None, false).len()
        };
        d.put(blue, Kart::new(x + 7.0, 0.0, z, 0.0));
        d.table.lab().clear_trail(blue.id);
        let now = d.now();
        d.table.lab().set_shield_until(blue.id, now + 1000.0);
        assert_eq!(punch(&mut d), 0);
        d.table.lab().set_shield_until(blue.id, 0.0);
        d.table.lab().set_team(blue.id, Team::Red);
        assert_eq!(punch(&mut d), 0);
        d.table.lab().set_team(blue.id, Team::Blue);
        assert_eq!(punch(&mut d), 1);
    });
}

#[test]
fn e_puts_a_static_enemy_half_a_kart_length_ahead_for_the_super_user_only() {
    in_each_arena(|arena| {
        let mut d = Pair::new(arena);
        let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
        d.put(blue, Kart::new(x - 12.0, 0.0, z, 0.0));
        d.table.send(blue.conn, json!({ "t": "dummy" }));
        d.table.send(red.conn, json!({ "t": "dummy" }));
        assert_eq!(dummies(&mut d.table).len(), 0);
        d.table.lab().set_super_user(red.id, true);
        d.table.send(red.conn, json!({ "t": "dummy" }));
        let first = dummies(&mut d.table)[0];
        assert_eq!(d.table.lab().driver(first).team, Team::Blue);
        // Bumper to bumper, and half a kart length.
        let ahead = d.table.lab().kart(first).x - d.kart(red).x;
        assert!((ahead - KART_LENGTH - 0.5 * KART_LENGTH).abs() < 1e-9);
        d.run(2000.0);
        let k = d.table.lab().kart(first).clone();
        assert!(
            (k.x - x - 1.5 * KART_LENGTH).hypot(k.z - z) < 0.1,
            "stands still"
        );
        let p = d.table.lab().driver(first);
        assert!(p.alive && p.weapon.is_none());
        // Again: the next one lines up behind the first, and nobody disappears.
        d.table
            .send(red.conn, json!({ "t": "dummy", "k": "still" }));
        let both = dummies(&mut d.table);
        assert_eq!(both.len(), 2);
        assert!(d.table.lab().kart(both[1]).x - k.x > KART_LENGTH);
        let now = d.now();
        d.table.lab().remove_player(both[1], now);
        // It can be punched and wrecked, and is then gone for good.
        d.use_weapon(red, Weapon::Powerpunch);
        d.run(4.0 * TICK30);
        assert_eq!(dummies(&mut d.table), [first]);
        assert!(d.table.lab().kart(first).slide_t > 0.0);
        let now = d.now();
        d.table.lab().kill(first, Some(red.id), Cause::Rocket, now);
        assert_eq!(d.driver(red).kills, 1);
        d.run(5000.0);
        assert_eq!(dummies(&mut d.table).len(), 0);
        // Never more than eight, and none left behind by a super user who quits.
        for i in 0..12 {
            d.put(red, Kart::new(x - 8.0, 0.0, z, f64::from(i) * 0.52));
            d.table.send(red.conn, json!({ "t": "dummy" }));
        }
        let count = dummies(&mut d.table).len();
        assert!(count > 2 && count <= 8, "{count}");
        let now = d.now();
        d.table.lab().remove_player(red.id, now);
        assert_eq!(dummies(&mut d.table).len(), 0);
    });
}

#[test]
fn static_enemies_do_not_take_a_bots_seat_or_confuse_the_bots() {
    in_each_arena(|arena| {
        let config = GameConfig {
            team_size: 3,
            ..GameConfig::default()
        };
        let mut table = Table::new(arena, config);
        let p = table.join_with(json!({ "t": "join", "name": "p", "team": "red" }));
        table.lab().set_super_user(p.id, true);
        let before = real_bots(&mut table);
        assert!(before > 0);
        let (x, z) = middle(arena);
        table.lab().put(p.id, Kart::new(x, 0.0, z, EAST));
        table.send(p.conn, json!({ "t": "dummy" }));
        assert_eq!(dummies(&mut table).len(), 1);
        let now = table.now;
        table.lab().balance_bots(now);
        table.wait(10_000.0);
        assert_eq!(real_bots(&mut table), before);
        let now = table.now;
        table.game.reset_match(now);
        assert!(dummies(&mut table).is_empty());
    });
}

#[test]
fn one_enemy_keeps_its_direction_another_keeps_bumping_into_the_super_user_unarmed() {
    in_each_arena(|arena| {
        let mut d = Pair::new(arena);
        let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
        d.table.lab().set_super_user(red.id, true);
        let ground = arena.surfaces.ground_at(x - 40.0, z, 1.0);
        d.put(blue, Kart::new(x - 40.0, ground, z, 0.0));
        let spawn = |d: &mut Pair, kind: Value| {
            d.table.send(red.conn, json!({ "t": "dummy", "k": kind }));
            *dummies(&mut d.table).last().expect("a dummy")
        };
        d.put(red, Kart::new(x - 6.0, 0.0, z, EAST));
        let driver = spawn(&mut d, json!("drive"));
        let from = d.table.lab().kart(driver).x;
        d.run(400.0);
        d.table.lab().kart_mut(driver).yaw += 0.6; // a knock
        d.run(600.0);
        let k = d.table.lab().kart(driver).clone();
        assert!(
            k.x - from > 4.0 && (k.yaw.sin() - 1.0).abs() < 0.02,
            "{} {}",
            k.x - from,
            k.yaw
        );
        let now = d.now();
        d.table.lab().remove_player(driver, now);
        d.put(red, Kart::new(x, 0.0, z, EAST));
        let chaser = spawn(&mut d, json!("chase"));
        d.table.lab().kart_mut(red.id).x -= 12.0; // it has to turn round
        let (mut bumps, mut near) = (0, false);
        for _ in 0..net().ticks_in(15_000.0) {
            d.step(0.0);
            // Later on it may slip off an edge like any other, and is then gone.
            if !d.table.lab().drivers().contains(&chaser) {
                break;
            }
            let (me, it) = (d.kart(red), d.table.lab().kart(chaser).clone());
            let p = d.table.lab().driver(chaser);
            let close = (it.x - me.x).hypot(it.z - me.z) < 5.0;
            if close && !near && p.alive {
                bumps += 1;
            }
            near = close;
            assert_eq!(p.weapon, None, "unarmed");
        }
        assert!(bumps >= 1, "{bumps}");
        assert_eq!(d.hp(red), 100.0);
        // Any other word does nothing.
        let n = d.table.lab().drivers().len();
        for kind in [json!("constructor"), json!("nope"), json!(5)] {
            d.table.send(red.conn, json!({ "t": "dummy", "k": kind }));
        }
        assert_eq!(d.table.lab().drivers().len(), n);
    });
}

#[test]
fn kicking_the_bots_and_spawning_enemies_never_restarts_the_match() {
    in_each_arena(|arena| {
        // Without bots a lone driver is still waiting for an opponent.
        for bots in [true, false] {
            let config = GameConfig {
                team_size: 3,
                countdown_seconds: 3.0,
                bots,
                ..GameConfig::default()
            };
            let mut table = Table::new(arena, config);
            let p = table.join_with(json!({ "t": "join", "name": "p", "team": "red" }));
            table.lab().set_super_user(p.id, true);
            table.wait(4000.0);
            let wanted = if bots { Phase::Playing } else { Phase::Waiting };
            assert_eq!(table.lab().phase(), wanted);
            if bots {
                table.send(p.conn, json!({ "t": "bots" }));
            }
            table.wait(15_000.0); // longer than an empty team is put up with
            let (x, z) = middle(arena);
            table.lab().put(p.id, Kart::new(x, 0.0, z, EAST));
            let spawned = table.lab().driver(p.id).spawn_seq;
            let phase = table.lab().phase();
            table.send(p.conn, json!({ "t": "dummy", "k": "still" }));
            table.wait(15_000.0);
            assert_eq!(table.lab().phase(), phase);
            let again = table.lab().driver(p.id).spawn_seq;
            assert_eq!(again, spawned, "not sent back to base");
            assert_eq!(dummies(&mut table).len(), 1, "bots: {bots}");
            if bots {
                table.send(p.conn, json!({ "t": "bots" }));
                table.wait(2000.0);
                assert_eq!(table.lab().driver(p.id).spawn_seq, spawned);
            }
        }
    });
}

#[test]
fn fire_costs_the_same_per_unit_driven_so_only_the_length_of_the_way_through_counts() {
    let arena = Arena::showdown();
    let mut d = Pair::new(arena);
    let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
    let at = [90.0, -44.0]; // open, flat ground
    let radius = rules().weapons.fire.radius;
    // What blue has left after driving through, `off` beside the middle.
    let pass = |d: &mut Pair, off: f64, yaw: f64| {
        let (sy, cy) = yaw.sin_cos();
        d.table.lab().clear_fires();
        let until = d.now() + 9000.0;
        let fire = [at[0], 0.0, at[1]];
        d.table
            .lab()
            .light_fire(red.id, Team::Red, fire, until, None);
        d.put(red, Kart::new(x, 0.0, z, 0.0));
        let from = [at[0] - sy * 17.0 + cy * off, at[1] - cy * 17.0 - sy * off];
        let kart = Kart {
            speed: 24.0,
            vx: sy * 24.0,
            vz: cy * 24.0,
            ..Kart::new(from[0], 0.0, from[1], yaw)
        };
        d.put(blue, kart);
        let mut lab = d.table.lab();
        lab.set_alive(blue.id, true);
        lab.set_hp(blue.id, 100.0);
        lab.forget_burn(blue.id);
        lab.set_respawn_at(blue.id, f64::INFINITY);
        d.drive(3000.0, 1.0);
        if d.alive(blue) { d.hp(blue) } else { 0.0 }
    };
    for yaw in [0.0, EAST, PI, -EAST] {
        for side in [1.0, -1.0] {
            assert_eq!(pass(&mut d, 0.0, yaw), 0.0, "through the middle");
            assert_eq!(pass(&mut d, radius * 0.5 * side, yaw), 0.0);
            assert_eq!(
                pass(&mut d, radius * 0.75 * side, yaw),
                0.0,
                "three quarters of the way out"
            );
            assert_eq!(
                pass(&mut d, radius * 0.9 * side, yaw),
                14.0,
                "across the very edge"
            );
            // Upstream clips it at 0.96 of the radius and is left with 61: there the kart is
            // inside for 12 of upstream's ticks, 0.4 s, which is two burns in the fire and
            // two after it. A third burn in the fire is due after 0.403 s, so at 128 ticks
            // a second no kart gets two and two: at 0.96 it is inside for 0.406 s and is
            // left with 37, as upstream's is at 0.94. From 0.965 on it is left with 67.
            let clipped = pass(&mut d, radius * 0.97 * side, yaw);
            assert!(clipped >= 55.0, "just clipping it: {clipped}");
        }
    }
}

#[test]
fn only_a_kart_the_fire_landed_on_burns_less_on_its_way_out_and_only_until_it_is_out() {
    // What that is worth (`burnRate`) is held to the JavaScript in
    // `tests/newweapons.test.js`.
    in_each_arena(|arena| {
        let mut d = Pair::new(arena);
        let (blue, x, z) = (d.blue, d.x, d.z);
        let caught = |d: &mut Pair| d.table.lab().fire_caught(0).expect("looked at");
        d.fire();
        d.step(0.0);
        assert!(caught(&mut d).contains(&blue.id));
        d.put(blue, Kart::new(x, 0.0, z + 14.0, 0.0));
        d.step(0.0);
        d.put(blue, Kart::new(x, 0.0, z, EAST));
        d.step(0.0);
        assert!(!caught(&mut d).contains(&blue.id), "it came back by itself");
    });
}

#[test]
fn a_punched_kart_knocks_away_the_enemies_it_slams_into_one_after_another_but_nobody_else() {
    in_each_arena(|arena| {
        let mut d = Pair::new(arena);
        let (red, blue) = (d.red, d.blue);
        let mut join = |name: &str, team: Team| {
            let join = json!({ "t": "join", "name": name, "team": team.name() });
            let seat = d.table.join_with(join);
            // Whatever side it was given to keep the teams even.
            d.table.lab().set_team(seat.id, team);
            seat
        };
        let more = [join("b", Team::Blue), join("b", Team::Blue)];
        let mate = join("r", Team::Red);
        let (x, z) = match arena.name.as_str() {
            "showdown" => (82.0, -44.0),
            _ => middle(arena),
        };
        // Three in a line east of red, the last of them `last`.
        let line = |d: &mut Pair, gap: f64, last: Seat| {
            for seat in [red, blue, more[0], more[1], mate] {
                d.fresh(seat, 1000.0);
                d.table.lab().set_last_attacker(seat.id, 0);
                d.put(seat, Kart::new(x, 0.0, z + 40.0, 0.0));
            }
            d.put(red, Kart::new(x - 8.0, 0.0, z, EAST));
            for (i, seat) in [blue, more[0], last].into_iter().enumerate() {
                d.put(seat, Kart::new(x + gap * i as f64, 0.0, z, EAST));
            }
            d.punch(red);
        };
        // The first of these is hit in passing, below the flying kart.
        for gap in [5.0, 7.0] {
            line(&mut d, gap, more[1]);
            let mut top = [0.0_f64; 3];
            for _ in 0..net().ticks_in(20.0 * TICK30) {
                d.step(0.0);
                for (n, seat) in [blue, more[0], more[1]].into_iter().enumerate() {
                    let k = d.kart(seat);
                    top[n] = top[n].max(k.vx.hypot(k.vz));
                }
            }
            assert!(
                top[0] > 60.0 && top[1] > 30.0 && top[2] > 20.0,
                "{gap}: {top:?}"
            );
            for seat in more {
                assert_eq!(d.table.lab().last_attacker(seat.id), red.id);
            }
            for seat in [blue, more[0], more[1]] {
                assert!(d.hp(seat) < 1000.0, "the crash hurts both");
            }
        }
        // The puncher's own team and an invincible kart are only bumped.
        line(&mut d, 7.0, mate);
        let now = d.now();
        d.table.lab().set_shield_until(more[0].id, now + 5000.0);
        d.run(20.0 * TICK30);
        assert_eq!(d.table.lab().last_attacker(mate.id), 0);
        assert_eq!(d.table.lab().last_attacker(more[0].id), 0);
        assert_eq!(d.kart(more[0]).slide_t, 0.0);
        assert_eq!(d.hp(mate), 1000.0);
    });
}

#[test]
fn bots_throw_the_molotov_and_punch_whoever_is_in_front_of_them() {
    in_each_arena(|arena| {
        let (x, z) = field(arena);
        for (weapon, gap) in [(Weapon::Powerpunch, 8.0), (Weapon::Molotov, 9.0)] {
            let config = GameConfig {
                team_size: 1,
                ..GameConfig::default()
            };
            let mut table = Table::new(arena, config);
            let foe = table.join_with(json!({ "t": "join", "name": "foe", "team": "blue" }));
            table.lab().set_shield_until(foe.id, 0.0);
            let enemy = |table: &mut Table| {
                let lab = table.lab();
                let all = lab.drivers().into_iter().map(|id| lab.driver(id));
                all.filter(|p| p.bot && p.team != Team::Blue)
                    .map(|p| p.id)
                    .next()
            };
            for _ in 0..net().ticks_in(2000.0) {
                if enemy(&mut table).is_some() {
                    break;
                }
                table.tick(1);
            }
            let bot = enemy(&mut table).expect("a bot on the other side");
            let now = table.now;
            let mut lab = table.lab();
            lab.clear_boxes();
            lab.give_weapon(bot, weapon, now);
            for _ in 0..net().ticks_in(3000.0) {
                let mut lab = table.lab();
                if lab.driver(bot).weapon.is_none() {
                    break;
                }
                lab.set_alive(foe.id, true);
                lab.set_hp(foe.id, 100.0);
                lab.set_shield_until(foe.id, 0.0);
                lab.put(foe.id, Kart::new(x, 0.0, z, EAST));
                lab.put(bot, Kart::new(x - gap, 0.0, z, EAST));
                table.tick(1);
            }
            assert_eq!(table.lab().driver(bot).weapon, None, "{weapon:?}");
        }
    });
}

#[test]
fn the_debugging_login_does_not_exist_on_render() {
    // `isSuperUser('super user', 'super user')` with and without the debugging tools,
    // which the server turns off on Render (see the top of this file).
    in_each_arena(|arena| {
        for debug_tools in [true, false] {
            let config = GameConfig {
                bots: false,
                debug_tools,
                ..GameConfig::default()
            };
            let mut table = Table::new(arena, config);
            let login = json!({ "name": "super user", "password": "super user" });
            let p = table.join_with(json!({ "t": "join", "name": "p", "login": login }));
            assert_eq!(table.lab().driver(p.id).super_user, debug_tools);
        }
    });
}

#[test]
fn the_glove_hits_what_it_touches_while_it_turns_with_the_kart_and_nothing_it_has_turned_away_from()
{
    in_each_arena(|arena| {
        let mut d = Pair::new(arena);
        let (red, blue) = (d.red, d.blue);
        let (x, z) = field(arena);
        let punch = &rules().weapons.punch;
        let end = glove_at(punch.out_ms).expect("the glove is out");
        // The server looks at its glove once a tick. Upstream's server did 30 times a
        // second, and a browser draws at any rate.
        let tick = net().tick_ms;
        // The target stands at this angle from where the kart pointed at the press.
        // turn: radians per second.
        let swing = |d: &mut Pair, angle: f64, turn: f64, far: f64, step: f64| {
            d.put(red, Kart::new(x, 0.0, z, 0.0));
            let mut lab = d.table.lab();
            lab.set_alive(blue.id, true);
            lab.set_shield_until(blue.id, 0.0);
            lab.clear_trail(blue.id);
            let (sin, cos) = angle.sin_cos();
            lab.put(blue.id, Kart::new(x + sin * far, 0.0, z + cos * far, 0.0));
            lab.take_events();
            d.punch(red);
            !d.swing(red, step, Some(turn), false).is_empty()
        };
        for side in [1.0, -1.0] {
            for step in [tick, TICK30] {
                let mut swing =
                    |angle: f64, turn: f64| swing(&mut d, angle * side, turn * side, end, step);
                assert!(!swing(0.5, 0.0), "beside the glove");
                assert!(swing(0.5, 3.0), "the glove swings into it");
                assert!(!swing(0.5, -3.0), "the glove swings away");
                assert!(!swing(-0.3, 3.0), "gone before the glove got that far");
            }
            // A browser drawing at another rate comes to the same result, apart from the
            // very edge.
            for angle in [0.0, 0.2, 0.4, 0.6, 1.2] {
                let server = swing(&mut d, angle * side, 3.0 * side, end, tick);
                for step in [1000.0 / 144.0, TICK30] {
                    let other = swing(&mut d, angle * side, 3.0 * side, end, step);
                    assert_eq!(other, server, "{angle} every {step} ms");
                }
            }
        }
        assert!(swing(&mut d, 0.0, 0.0, end, tick));
        let past = end + punch.size + 2.5;
        assert!(!swing(&mut d, 0.0, 0.0, past, tick), "past the tip");
    });
}

#[test]
fn the_lob_sentry_hits_5_percent_softer_than_the_machine_gun_and_reaches_2_6_percent_less_far() {
    in_each_arena(|arena| {
        let mut d = Pair::new(arena);
        let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
        let weapons = &rules().weapons;
        let gun = &weapons.gun;
        let reset = |d: &mut Pair| {
            let mut lab = d.table.lab();
            lab.set_alive(blue.id, true);
            lab.set_hp(blue.id, 100.0);
            lab.set_shield_until(blue.id, 0.0);
        };
        let dealt = |d: &mut Pair, how: Cause| {
            let (mut tally, mut sum) = (0.0, 0.0);
            d.put(blue, Kart::new(x + 8.0, 0.0, z, 0.0));
            let now = d.now();
            for _ in 0..1000 {
                reset(d);
                let mut lab = d.table.lab();
                tally = lab.fire_at(red.id, [x, 1.7, z], tally, 10.0, how, now);
                sum += 100.0 - lab.driver(blue.id).hp;
            }
            sum
        };
        let (rounds, turret) = (dealt(&mut d, Cause::Minigun), dealt(&mut d, Cause::Sentry));
        assert!((rounds - 100.0 * gun.power).abs() <= 1.0, "{rounds}");
        assert!((turret - 95.0 * gun.power).abs() <= 1.0, "{turret}");
        // A gun this far above the kart's chest.
        let hits = |d: &mut Pair, how: Cause, far: f64| {
            reset(d);
            d.put(blue, Kart::new(x, 0.0, z, 0.0));
            let now = d.now();
            let mut lab = d.table.lab();
            lab.fire_at(red.id, [x, 0.9 + far, z], 0.0, 10.0, how, now);
            lab.driver(blue.id).hp < 100.0
        };
        let reaches = [
            (Cause::Minigun, gun.range),
            (Cause::Sentry, gun.range * 0.95 * 1.025),
        ];
        for (how, range) in reaches {
            let (inside, outside) = (
                hits(&mut d, how, range - 0.1),
                hits(&mut d, how, range + 0.1),
            );
            assert_eq!((inside, outside), (true, false), "{how:?}");
        }
        let kill_s = weapons.max_hp / (gun.rate * gun.power / 100.0);
        assert!((kill_s - 2.1).abs() < 0.001, "a kill takes 2.1 seconds");
    });
}

#[test]
fn the_katana_beats_a_spiky_on_the_line_and_one_whose_spikes_it_comes_out_beside_but_not_for_long_and_landing_on_top_kills_both()
 {
    in_each_arena(|arena| {
        let mut d = Pair::new(arena);
        let (red, blue) = (d.red, d.blue);
        // Open, flat ground.
        let (x, z) = match arena.name.as_str() {
            "showdown" => (70.0, -44.0),
            _ => (25.0, 0.0),
        };
        // Blue has spikes `ahead` of red and `side` beside its line when red slashes, or
        // is put right beside red `wait` ms after the slash.
        let duel = |d: &mut Pair, ahead: f64, side: f64, wait: f64| {
            for seat in [red, blue] {
                d.fresh(seat, 100.0);
            }
            d.put(red, Kart::new(x, 0.0, z, EAST));
            let from = if wait > 0.0 { -30.0 } else { ahead };
            d.put(blue, Kart::new(x + from, 0.0, z + side, 0.0));
            d.use_weapon(blue, Weapon::Orbit);
            d.use_weapon(red, Weapon::Slash);
            if wait > 0.0 {
                d.run(wait);
                let me = d.kart(red);
                let mut lab = d.table.lab();
                let k = lab.kart_mut(blue.id);
                (k.x, k.z) = (me.x, me.z + side);
                lab.clear_trail(blue.id);
            }
            d.run(400.0);
            (d.alive(red), d.alive(blue))
        };
        assert_eq!(
            duel(&mut d, 10.0, 0.0, 0.0),
            (true, false),
            "cut on the line"
        );
        assert_eq!(
            duel(&mut d, 17.7, 3.0, 0.0),
            (true, false),
            "comes out inside its spikes"
        );
        assert_eq!(
            duel(&mut d, 14.0, 0.0, 0.0),
            (true, false),
            "passes through it and comes out just past it"
        );
        assert_eq!(
            duel(&mut d, 21.0, 0.0, 0.0),
            (true, false),
            "comes out right in front of it"
        );
        for (ahead, side) in [(17.7, 0.0), (17.7, 1.0), (16.7, 0.0), (18.7, 0.0)] {
            assert_eq!(
                duel(&mut d, ahead, side, 0.0),
                (false, false),
                "comes out on top of it: {ahead}, {side}"
            );
        }
        let kills = (d.driver(red).kills, d.driver(blue).kills);
        duel(&mut d, 17.7, 0.0, 0.0);
        let after = (d.driver(red).kills, d.driver(blue).kills);
        assert_eq!(after, (kills.0 + 1, kills.1 + 1), "each gets the other");
        assert_eq!(
            duel(&mut d, 0.0, 3.0, 16.0 * TICK30),
            (false, true),
            "spikes kill again once the blade is down"
        );
    });
}

#[test]
fn a_punch_into_a_wall_right_behind_wrecks_from_further_away_it_only_hurts() {
    let arena = Arena::named("stormspire").expect("an arena");
    let mut d = Pair::new(arena);
    let (red, blue) = (d.red, d.blue);
    // The high wall at x = 103, punched toward it. room: from the kart's nose to the
    // wall, gap: between the karts, off: how far from square the punch meets the wall,
    // in degrees.
    let hit = |d: &mut Pair, room: f64, gap: f64, off: f64| {
        let (x, z, yaw) = (103.0 - 2.15 - room, 12.0, EAST + off * PI / 180.0);
        d.fresh(blue, 100.0);
        d.put(blue, Kart::new(x, 0.0, z, yaw));
        let back = KART_LENGTH + gap;
        d.table.lab().rest(red.id);
        d.put(
            red,
            Kart::new(x - back * yaw.sin(), 0.0, z - back * yaw.cos(), yaw),
        );
        d.punch(red);
        for _ in 0..net().ticks_in(1000.0) {
            d.step(0.0);
            if !d.alive(blue) {
                return 100.0;
            }
        }
        100.0 - d.hp(blue)
    };
    assert_eq!(hit(&mut d, 0.2, 1.0, 0.0), 100.0);
    assert_eq!(hit(&mut d, 3.0, 1.0, 0.0), 100.0);
    // Upstream's "far" is 26 of room, where its kart loses 25. A punched kart rises 2.64
    // at 128 steps a second and 2.58 at 60, and what is 2.5 up steps onto this 3.2 high
    // wall: here the kart flies over it from 25.4 of room on, at upstream's rate from 28
    // on. Up to 25 both lose the same (73 at 12, 31 at 24, 28 at 25), so "far" is 25.
    let far_room = 25.0;
    let (near, far) = (hit(&mut d, 12.0, 1.0, 0.0), hit(&mut d, far_room, 1.0, 0.0));
    let (reach, close) = (hit(&mut d, 8.0, 12.0, 0.0), hit(&mut d, 8.0, 1.0, 0.0));
    assert!(
        near < 100.0 && near > 50.0 && far < near / 2.0 && far > 0.0,
        "{near} {far}"
    );
    assert!(reach < close, "{reach} {close}");
    for off in [10.0, 20.0, 30.0, 40.0, -20.0, -40.0] {
        assert_eq!(hit(&mut d, 1.0, 1.0, off), 100.0, "angled by {off}");
    }
    let (steep, graze) = (hit(&mut d, 1.0, 1.0, 60.0), hit(&mut d, 1.0, 1.0, 80.0));
    assert!(
        steep > 55.0 && steep < 100.0 && graze < steep / 2.0,
        "{steep} {graze}"
    );
}

#[test]
fn a_punch_on_a_ramp_sends_the_kart_up_high_on_level_ground_and_at_edges_it_does_not() {
    // What counts as a ramp (`onRamp`) and the punch down one are held to the JavaScript
    // in `tests/newweapons.test.js`.
    in_each_arena(|arena| {
        let mut d = Pair::new(arena);
        let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
        let (rx, rz) = match arena.name.as_str() {
            "showdown" => (-64.0, -30.0),
            _ => (-13.0, -1.0),
        };
        let ground = |x: f64, z: f64, y: f64| arena.surfaces.ground_at(x, z, y);
        // How high above where it stood the kart gets in 1.33 s, and for how many seconds
        // it is dragged up along rising ground.
        let top = |d: &mut Pair, x: f64, z: f64, yaw: f64| {
            let y = ground(x, z, 3.0);
            d.fresh(blue, 1000.0);
            d.put(blue, Kart::new(x, y, z, EAST));
            d.put(red, Kart::new(x - 7.0, ground(x - 7.0, z, 3.0), z, EAST));
            let now = d.now();
            d.table
                .lab()
                .send_flying(blue.id, yaw, 0.0, 1.0, red.id, now);
            d.table.pump();
            let (mut most, mut dragged) = (0.0_f64, 0.0);
            for _ in 0..net().ticks_in(40.0 * TICK30) {
                d.step(0.0);
                let k = d.kart(blue);
                let below = ground(k.x, k.z, k.y);
                most = most.max(k.y - y);
                if below > y + 0.5 && k.y - below < 1.5 {
                    dragged += net().step;
                }
            }
            (most, dragged)
        };
        let (ramp, _) = top(&mut d, rx, rz, 0.0);
        let (flat, _) = top(&mut d, x, z, EAST);
        assert!(ramp > 9.0 && flat < 4.0, "{ramp} {flat}");
        // Punched up the ramp, from on it or from the level ground in front of it. Upstream
        // wants the kart on the slope at two of its ticks at least.
        for back in [0.0, 9.0] {
            let (above, dragged) = top(&mut d, rx - back, rz, EAST);
            assert!(
                above > 4.0 && dragged >= 2.0 / 30.0,
                "{back}: {above} {dragged}"
            );
        }
        let told = d.table.got(blue.conn, "punch");
        let ramp = told.first().and_then(|m| m["ramp"].as_f64());
        assert!(ramp.is_some_and(|ramp| ramp > 0.99), "its own screen knows");
    });
}

#[test]
fn punching_a_kart_that_is_still_flying_from_a_punch_counts_up_a_combo() {
    in_each_arena(|arena| {
        let mut d = Pair::new(arena);
        let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
        let other = d
            .table
            .join_with(json!({ "t": "join", "name": "r2", "team": "red" }));
        d.table.lab().set_shield_until(other.id, 0.0);
        d.table.lab().set_team(other.id, Team::Red);
        d.table.lab().set_hp(blue.id, 1e6);
        // The combo that the `slam` of this driver's punch tells of.
        let punch = |d: &mut Pair, by: Seat| {
            let k = d.kart(blue);
            let mut lab = d.table.lab();
            lab.set_alive(by.id, true);
            lab.rest(by.id);
            lab.put(by.id, Kart::new(k.x - 6.0, k.y, k.z, EAST));
            lab.clear_trail(blue.id);
            lab.take_events();
            d.punch(by);
            let slams = d.swing(by, 10.0, None, true);
            match slams.first() {
                Some(Event::Slam { combo, .. }) => *combo,
                _ => panic!("nobody was thrown"),
            }
        };
        d.put(blue, Kart::new(x, 0.0, z, EAST));
        assert_eq!(punch(&mut d, red), None, "the first one is no combo");
        d.run(100.0);
        assert_eq!(punch(&mut d, other), Some(2));
        d.run(100.0);
        assert_eq!(punch(&mut d, red), Some(3));
        d.table.lab().rest(blue.id);
        d.put(blue, Kart::new(x, 0.0, z, EAST));
        assert_eq!(
            punch(&mut d, other),
            None,
            "it starts over once the kart has come to rest"
        );
    });
}
