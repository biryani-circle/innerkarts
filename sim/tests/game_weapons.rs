//! One pickup, one action: a port of `tests/weapons.test.js`.
//!
//! Left out, because they make no `Game` and only read `shared/weapons.js`, which
//! `weapons.rs` and `rules.rs` hold to the JavaScript: "every pickup has a family the
//! server handles", "a full Lob-Grenuke throw goes 5% less far than the other lobs" and
//! "the Airstrike aim moves out 10% slower to the same maximum".
//!
//! The JavaScript wraps `game.spawnProj` to note the kind of everything that is fired. Here
//! the bench looks at what is in flight after every message and every tick instead, and
//! keeps each shot it has seen by its id.

mod support;

use std::collections::BTreeMap;
use std::f64::consts::PI;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::game::lab::{Driver, ShotView};
use innerkarts_sim::game::{Cause, GameConfig};
use innerkarts_sim::kart::Kart;
use innerkarts_sim::net::net;
use innerkarts_sim::rules::{ProjKind, Weapon, rules};
use innerkarts_sim::weapons::{
    advance_projectile, ball_launch, charge_power, hits_terrain, lob_gravity, lob_launch, lob_range,
};
use serde_json::json;
use support::table::{Seat, Table, in_each_arena};

/// One driver in a clear lane on the blue side, facing the middle: `setup()`.
struct Bench {
    table: Table,
    p: Seat,
    /// The last fire sequence number sent.
    seq: u32,
    /// The kind of every shot seen in flight, by its id (`spawned`).
    seen: BTreeMap<u32, ProjKind>,
}

impl Bench {
    fn new(arena: &'static Arena) -> Bench {
        let config = GameConfig {
            bots: false,
            always_run: true,
            match_seconds: 9999.0,
            cap_limit: 99,
            ..GameConfig::default()
        };
        let mut table = Table::new(arena, config);
        let p = table.join_with(json!({ "t": "join", "name": "Tester", "team": "blue" }));
        table.lab().set_shield_until(p.id, 0.0);
        let mut lab = table.lab();
        let kart = lab.kart_mut(p.id);
        (kart.x, kart.y, kart.yaw) = (90.0, 0.0, -PI / 2.0);
        kart.z = if arena.name == "showdown" { 30.0 } else { 0.0 };
        (kart.vx, kart.vz) = (0.0, 0.0);
        Bench {
            table,
            p,
            seq: 0,
            seen: BTreeMap::new(),
        }
    }

    fn driver(&mut self) -> Driver {
        self.table.lab().driver(self.p.id)
    }

    fn shots(&mut self) -> Vec<ShotView> {
        self.table.lab().shots()
    }

    /// The kinds of everything fired so far, in the order it left (`spawned`).
    fn spawned(&self) -> Vec<ProjKind> {
        self.seen.values().copied().collect()
    }

    fn look(&mut self) {
        for shot in self.table.lab().shots() {
            self.seen.insert(shot.id, shot.kind);
        }
    }

    /// The button goes down, for the pickup held now.
    fn press(&mut self) {
        self.fire(json!({ "d": 1 }));
    }

    /// The button comes up.
    fn release(&mut self) {
        self.fire(json!({ "d": 0 }));
    }

    /// The button comes up, only to stop the aiming.
    fn cancel(&mut self) {
        self.fire(json!({ "d": 0, "c": 1 }));
    }

    /// A `fire` with the next sequence number and the pickup held, and these fields.
    fn fire(&mut self, mut message: serde_json::Value) {
        self.seq += 1;
        message["t"] = json!("fire");
        message["s"] = json!(self.seq);
        message["w"] = json!(self.driver().pickup_id);
        self.send(message);
    }

    fn send(&mut self, message: serde_json::Value) {
        self.table.send(self.p.conn, message);
        self.look();
    }

    /// Ticks until `ms` have gone by (`run`).
    fn run(&mut self, ms: f64) {
        for _ in 0..(ms / net().tick_ms).ceil() as u32 {
            self.table.tick(1);
            self.look();
        }
    }

    /// Hands the driver a weapon. The clock moves on by 300 ms without a tick.
    fn give(&mut self, weapon: Weapon) {
        let now = self.table.now;
        self.table.lab().give_weapon(self.p.id, weapon, now);
        self.table.now += 300.0;
    }
}

/// The path of a throw until it lands: `lobPath` of `shared/weapons.js`, which only the
/// browser calls and the crate therefore leaves out.
fn lob_path(arena: &Arena, k: &Kart, power: f64, weapon: Weapon) -> Vec<[f64; 3]> {
    let mut s = lob_launch(k, power, weapon).flight;
    let mut points = Vec::new();
    for _ in 0..1000 {
        if s.y <= -20.0 {
            break;
        }
        points.push([s.x, s.y, s.z]);
        let y = s.y;
        advance_projectile(&mut s, lob_gravity(weapon), 1.0 / 240.0);
        if hits_terrain(arena, &s, y) {
            break;
        }
    }
    points
}

#[test]
fn one_tap_of_the_burst_gun_fires_nine_volleys_of_three_and_spends_one_pickup() {
    in_each_arena(|arena| {
        let mut t = Bench::new(arena);
        t.give(Weapon::Burst);
        t.press();
        t.release();
        t.run(100.0);
        assert_eq!(
            t.driver().weapon,
            Some(Weapon::Burst),
            "slot stays busy while the sequence runs"
        );
        t.run(2000.0);
        let spawned = t.spawned();
        let bullets = spawned.iter().filter(|k| **k == ProjKind::Bullet);
        assert_eq!(bullets.count(), 27);
        assert_eq!(t.driver().weapon, None);
    });
}

#[test]
fn stale_pickup_ids_and_repeated_sequence_numbers_are_ignored() {
    in_each_arena(|arena| {
        let mut t = Bench::new(arena);
        t.give(Weapon::Heavy);
        let pickup = t.driver().pickup_id;
        t.send(json!({ "t": "fire", "d": 1, "s": 1, "w": pickup - 1 }));
        assert_eq!(t.driver().weapon, Some(Weapon::Heavy));
        t.send(json!({ "t": "fire", "d": 1, "s": 5, "w": pickup }));
        assert_eq!(t.driver().weapon, None);
        t.give(Weapon::Heavy);
        let pickup = t.driver().pickup_id;
        t.send(json!({ "t": "fire", "d": 1, "s": 5, "w": pickup }));
        assert_eq!(
            t.driver().weapon,
            Some(Weapon::Heavy),
            "sequence 5 was already used"
        );
    });
}

#[test]
fn lobs_charge_on_press_throw_on_release_and_a_late_release_cannot_spend_the_next_item() {
    in_each_arena(|arena| {
        let mut t = Bench::new(arena);
        t.give(Weapon::Sticky);
        t.press();
        t.run(500.0);
        assert!(t.driver().charging);
        t.release();
        assert_eq!(t.driver().weapon, None);
        assert_eq!(t.spawned(), [ProjKind::Sticky]);
        t.give(Weapon::Sticky);
        let pickup = t.driver().pickup_id;
        t.send(json!({ "t": "fire", "d": 0, "s": 99, "w": pickup - 1 }));
        assert_eq!(t.driver().weapon, Some(Weapon::Sticky));
    });
}

#[test]
fn holding_at_full_range_waits_for_release_and_death_cancels_aiming() {
    in_each_arena(|arena| {
        let mut t = Bench::new(arena);
        t.give(Weapon::Cannon);
        t.press();
        t.run(rules().weapons.charge_full * 1000.0 + 1200.0);
        assert!(t.driver().charging);
        assert_eq!(t.spawned(), []);
        t.cancel();
        assert!(!t.driver().charging);
        t.give(Weapon::Sticky);
        t.press();
        let now = t.table.now;
        t.table.lab().kill(t.p.id, None, Cause::Reset, now);
        assert!(!t.driver().charging);
    });
}

#[test]
fn tap_fires_four_cannonballs_in_sequence_with_no_jitter_steering_redirects_later_balls() {
    in_each_arena(|arena| {
        let mut t = Bench::new(arena);
        t.give(Weapon::Cannon);
        t.press();
        t.release();
        t.run(190.0);
        let (first, second) = (t.shots()[0].flight, t.shots()[1].flight);
        assert!(first.vz.abs() < 1e-9 && second.vz.abs() < 1e-9);
        assert!(
            second.vx.abs() < first.vx.abs(),
            "each ball lands closer than the last"
        );
        t.table.lab().kart_mut(t.p.id).yaw = 0.0;
        t.run(305.0);
        assert_eq!(t.spawned(), [ProjKind::Shell; 4]);
        let last = t.shots().last().expect("a ball in the air").flight;
        assert!(last.vz > 0.0);
        assert_eq!(t.driver().weapon, None);
        assert!(lob_range(0.0) < 11.0 && lob_range(1.0) > 75.0);
        assert_eq!(charge_power(9.0, Weapon::Cannon), 1.0);
    });
}

#[test]
fn machine_gun_counter_drains_175_rounds_at_50_per_second() {
    in_each_arena(|arena| {
        let mut t = Bench::new(arena);
        t.give(Weapon::Minigun);
        t.press();
        t.release();
        t.run(1150.0);
        let ammo = t.driver().ammo;
        assert!(ammo.abs_diff(125) <= 2, "ammo {ammo}");
        t.run(2700.0);
        assert_eq!(t.driver().weapon, None);
    });
}

#[test]
fn the_aim_preview_ends_where_the_thrown_bomb_sticks() {
    in_each_arena(|arena| {
        let mut t = Bench::new(arena);
        let k = t.table.lab().kart(t.p.id).clone();
        t.give(Weapon::Sticky);
        t.press();
        t.run(450.0);
        let since = t.table.lab().charge_since(t.p.id).expect("aiming");
        let held = (t.table.now - since) / 1000.0;
        let power = charge_power(held, Weapon::Sticky);
        let preview = lob_path(arena, &k, power, Weapon::Sticky);
        t.release();
        t.run(3000.0);
        let in_flight = t.shots().into_iter().find_map(|shot| {
            let stuck = shot.kind == ProjKind::Sticky && shot.stuck;
            stuck.then_some((shot.flight.x, shot.flight.z))
        });
        let stuck = in_flight.or_else(|| {
            let sent = t.table.got(t.p.conn, "s");
            let mut events = sent.iter().filter_map(|m| m["e"].as_array()).flatten();
            let stick = events.find(|e| e["k"] == "stick")?;
            Some((stick["x"].as_f64()?, stick["z"].as_f64()?))
        });
        let (x, z) = stuck.expect("bomb stuck somewhere");
        let end = preview.last().expect("a path");
        assert!(
            (x - end[0]).hypot(z - end[2]) < 2.5,
            "preview {end:?} vs {x},{z}"
        );
    });
}

#[test]
fn no_lob_leaves_by_itself_at_full_charge() {
    in_each_arena(|arena| {
        for &w in &rules().weapons.lob_list {
            let mut t = Bench::new(arena);
            t.give(w);
            t.press();
            t.run(3000.0);
            let p = t.driver();
            assert!(p.charging && p.weapon == Some(w), "{w:?}");
            t.release();
            t.run(700.0);
            assert_eq!(t.driver().weapon, None, "{w:?}");
        }
    });
}

/// The JavaScript test listens in on `throwLob`. Here the first cannonball tells: it
/// leaves as the throw of that many seconds does.
#[test]
fn a_lob_goes_as_far_as_the_browser_says_it_was_held_unless_that_is_far_from_what_the_server_saw() {
    in_each_arena(|arena| {
        let mut held = Vec::new();
        for h in [json!(0.55), json!(5), json!(null), json!("x")] {
            let mut t = Bench::new(arena);
            t.give(Weapon::Cannon);
            t.press();
            t.run(500.0);
            let k = t.table.lab().kart(t.p.id).clone();
            let mut release = json!({ "d": 0 });
            if !h.is_null() {
                release["h"] = h;
            }
            t.fire(release);
            t.run(net().tick_ms);
            let ball = t.shots()[0].flight;
            // The hold that throws the first ball this fast, to a millisecond.
            let fits = |ms: &u32| {
                let power = charge_power(f64::from(*ms) / 1000.0, Weapon::Cannon);
                (ball_launch(&k, power, 0, Weapon::Cannon).flight.vx - ball.vx).abs()
            };
            let best = (0..=700).min_by(|a, b| fits(a).total_cmp(&fits(b)));
            held.push(f64::from(best.expect("a hold")) / 1000.0);
        }
        assert!((held[0] - 0.55).abs() < 0.0006, "{held:?}");
        for s in &held[1..] {
            assert!((s - 0.5).abs() < 0.05, "{held:?}");
        }
    });
}
