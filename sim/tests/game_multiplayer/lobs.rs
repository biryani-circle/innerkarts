//! What landed in `tests/multiplayer.test.js` with the proximity Lob-Grenuke, the bouncing
//! Lob Sentry and the Airstrike's warning: where a thrown thing ends up, and who it gets.
//!
//! Each test is the JavaScript test of the same name. Their clock is 30 ticks a second.
//! Here every count of ticks is the same time at 128.

use std::f64::consts::PI;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::game::Event;
use innerkarts_sim::kart::Kart;
use innerkarts_sim::net::net;
use innerkarts_sim::rules::{ProjKind, Weapon, rules};
use innerkarts_sim::solid::KART_RADIUS;
use innerkarts_sim::surfaces::body_dist2;

use super::support::table::in_each_arena;
use super::{Duel, places};

const EAST: f64 = PI / 2.0;

/// How far the side of a kart is from a point on the ground
/// (`Math.max(0, Math.sqrt(bodyDist2(kart, { x, z })) - KART_RADIUS)`).
fn gap_to(k: &Kart, x: f64, z: f64) -> f64 {
    (body_dist2(k.into(), x, z).sqrt() - KART_RADIUS).max(0.0)
}

/// `Object.assign(blue, { alive: true, hp: 100, shieldUntil: 0, kart })`.
fn stand(d: &mut Duel, kart: Kart) {
    let blue = d.blue;
    d.heal(blue);
    d.put(blue, kart);
}

/// A Lob-Grenuke of red's that lies at `at` and has no fuse:
/// `game.projectiles = []`, `spawnProj(red, 'sticky', ...)` and
/// `Object.assign(game.projectiles[0], { stuck: true, fuseAt: Infinity, vx: 0, vy: 0, vz: 0 })`.
fn lay_bomb(d: &mut Duel, at: [f64; 3]) {
    let red = d.red;
    d.table.lab().clear_shots();
    d.spawn_proj(red, ProjKind::Sticky, at, [0.0; 3]);
    d.table.lab().lay_shot(0);
}

/// The JavaScript steps each ball 1/30 s at a time, at most 150 times. The server here
/// steps them 1/128 s at a time, so the test does both, for the same five seconds.
#[test]
fn a_lob_sentry_never_ends_up_inside_a_wall_or_hanging_on_one_and_settles_on_low_ledges() {
    in_each_arena(|arena| {
        for (dt, most) in [(1.0 / 30.0, 150), (net().step, net().ticks_in(5000.0))] {
            let mut d = Duel::new(arena);
            let (red, blue) = (d.red, d.blue);
            let now = d.now();
            let mut lab = d.table.lab();
            lab.set_alive(blue.id, false);
            lab.set_respawn_at(blue.id, f64::INFINITY);
            let (mut bounced, mut placed) = (0, 0);
            for place in places(arena, 400) {
                for held in [0.1, 0.35, 0.6] {
                    lab.set_alive(red.id, true);
                    lab.set_hp(red.id, 100.0);
                    lab.set_lag(red.id, 0.0);
                    lab.put(red.id, place.clone());
                    lab.clear_field();
                    lab.take_events();
                    lab.give_weapon(red.id, Weapon::Sentry, now);
                    lab.throw_lob(red.id, held, now);
                    let mut done = false;
                    for _ in 0..most {
                        if done {
                            break;
                        }
                        done = lab.step_shot(0, dt, now);
                    }
                    assert!(done, "it comes to rest");
                    if lab.shots()[0].bounced {
                        bounced += 1;
                    }
                    let Some(s) = lab.turrets().first().map(|s| s.at) else {
                        continue; // over the edge
                    };
                    placed += 1;
                    let up = s[1] - arena.surfaces.ground_at(s[0], s[2], s[1]);
                    assert!(up > 1.2 && up < 2.7, "hovers {up} above the ground");
                    for a in 0..8 {
                        let turn = f64::from(a) * PI / 4.0;
                        let (x, z) = (s[0] + turn.cos(), s[2] + turn.sin());
                        assert!(!arena.surfaces.solid_at(x, s[1], z), "in a wall at {s:?}");
                    }
                }
            }
            assert!(
                placed > 100 && bounced > 10,
                "{placed} placed, {bounced} bounced"
            );
        }
    });
}

#[test]
fn a_kart_driving_past_a_lob_grenuke_makes_it_beep_and_it_goes_off_0_15_seconds_later() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let Kart { x, z, .. } = d.kart(red);
        d.put(red, Kart::new(x - 6.0, 0.0, z, 0.0));
        d.table.lab().set_hp(blue.id, 100.0);
        d.put(blue, Kart::new(x + 14.0 - 9.0, 0.0, z + 5.0, EAST));
        lay_bomb(&mut d, [x + 14.0, 0.5, z]);
        let lob = d.table.lab().copy_shots();
        let id = d.shots()[0].id;
        let (mut beeps, mut since) = (0.0, 0.0);
        for _ in 0..net().ticks_in(40.0 / 30.0 * 1000.0) {
            if d.shots().is_empty() {
                break;
            }
            let at = d.kart(blue).x + 24.0 * net().step;
            let driving = Kart {
                speed: 24.0,
                vx: 24.0,
                ..Kart::new(at, 0.0, z + 5.0, EAST)
            };
            d.put(blue, driving);
            d.tick(1);
            if since == 0.0 && gap_to(&d.kart(blue), x + 14.0, z) < rules().weapons.trip {
                since = d.now();
            }
            if beeps == 0.0 && d.shots().first().is_some_and(|s| s.trip_at.is_some()) {
                beeps = d.now();
            }
        }
        assert_eq!(d.shots().len(), 0);
        let after = d.now() - since;
        assert!((150.0..240.0).contains(&after), "{after}");
        assert!(beeps == since, "it beeps as soon as the kart is there");
        assert!(d.alive(blue) && d.hp(blue) < 100.0, "{}", d.hp(blue));
        // Everyone hears about it once
        let mut lab = d.table.lab();
        lab.paste_shots(&lob);
        lab.untrip_shot(0);
        lab.set_alive(blue.id, true);
        lab.set_hp(blue.id, 100.0);
        lab.put(blue.id, Kart::new(x + 14.0, 0.0, z + 4.4, EAST));
        lab.take_events();
        let now = d.now();
        for _ in 0..3 {
            d.table.lab().update_projectiles(1.0 / 30.0, now);
        }
        let mut lab = d.table.lab();
        let trips: Vec<u32> = (lab.events().iter())
            .filter_map(|e| match e {
                Event::Trip { shot } => Some(*shot),
                _ => None,
            })
            .collect();
        assert_eq!(trips, [id]);
        lab.take_events();
    });
}

/// Showdown only, as in the JavaScript: the wall of the platform at x = 100, z = 12.
#[test]
fn a_lob_grenuke_high_on_a_wall_kills_whoever_is_right_below_or_above_it() {
    let arena = Arena::showdown();
    let mut d = Duel::new(arena);
    let (red, blue) = (d.red, d.blue);
    let mut side = 100.0;
    while !arena.surfaces.solid_at(side, 5.0, 12.0) {
        side += 0.2;
    }
    d.put(red, Kart::new(side - 12.0, 0.0, 12.0, 0.0));
    d.nudge(blue, |k| k.x = 0.0);
    d.spawn_proj(
        red,
        ProjKind::Sticky,
        [side - 3.0, 5.0, 12.0],
        [40.0, 0.0, 0.0],
    );
    while !d.shots()[0].stuck {
        d.tick(1);
    }
    assert!(d.shots()[0].flight.y > 3.0);
    d.wait(10.0 / 30.0 * 1000.0);
    assert_eq!(d.shots().len(), 1);
    let bomb = d.table.lab().copy_shots();
    let ground = |x: f64| arena.surfaces.ground_at(x, 12.0, 12.0);
    let over = |d: &mut Duel, x: f64, y: f64| {
        stand(d, Kart::new(x, ground(x), 12.0, 0.0));
        let mut lab = d.table.lab();
        lab.paste_shots(&bomb);
        lab.set_shot_height(0, y);
        d.tick(1);
        d.alive(blue)
    };
    assert!(!over(&mut d, side - 2.0, 4.0), "below");
    assert!(
        over(&mut d, side - 2.0, 5.2),
        "too high above it for the inner sphere"
    );
    assert!(d.shots()[0].trip_at.is_some(), "but inside the outer one");
    assert!(ground(side + 2.0) > 8.0);
    assert!(!over(&mut d, side + 2.0, 6.5), "on the platform above");
    assert!(over(&mut d, side + 9.0, 6.5), "far from the edge");
}

#[test]
fn a_lob_grenuke_goes_off_exactly_where_it_kills_from_every_side_and_height() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let Kart { x, z, .. } = d.kart(red);
        let lethal = rules().weapons.lethal;
        let (mut set, mut quiet) = (0, 0);
        for yaw in [0.0, 0.8, PI / 2.0] {
            for up in [0.4, 2.2, 3.5, 5.0_f64] {
                // Added up as the JavaScript adds it, so the same gaps are skipped.
                let mut gap = 1.0;
                while gap < 8.0 {
                    let here = gap;
                    gap += 0.15;
                    stand(&mut d, Kart::new(x + 14.0 + here, 0.0, z, yaw));
                    d.put(red, Kart::new(x - 6.0, 0.0, z, 0.0));
                    lay_bomb(&mut d, [x + 14.0, up, z]);
                    let beside = gap_to(&d.kart(blue), x + 14.0, z);
                    let far = beside.hypot((up - 2.2).max(0.0));
                    if (far - lethal).abs() < 0.03 {
                        continue;
                    }
                    d.tick(1);
                    let hit = far < lethal;
                    let case = format!("{yaw} {up} {here}");
                    assert_eq!(d.shots().len(), usize::from(!hit), "{case}");
                    let left = if d.alive(blue) { d.hp(blue) } else { 0.0 };
                    assert_eq!(left, if hit { 0.0 } else { 100.0 }, "{case}");
                    if hit {
                        set += 1;
                    } else {
                        quiet += 1;
                    }
                }
            }
        }
        assert!(set > 50 && quiet > 50, "{set} {quiet}");
    });
}

/// The JavaScript reads the `strike` event out of `game.events` inside `callStrike`.
/// Here it is read where a browser gets it, in the thrower's snapshots.
#[test]
fn an_airstrike_warns_about_its_zone_from_the_moment_it_is_called_in_until_the_last_rocket() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let red = d.red;
        d.give(red, Weapon::Airstrike);
        d.table.lab().set_lag(red.id, 0.0);
        d.press(red);
        let now = d.now();
        let mut lab = d.table.lab();
        lab.throw_lob(red.id, 0.3, now);
        let zone = lab.events().iter().rev().find_map(|e| match *e {
            Event::Zone {
                player,
                team,
                x,
                z,
                until,
            } => Some((player, team, x, z, until)),
            _ => None,
        });
        let (player, team, zx, zz, until) = zone.expect("the zone is told at once");
        assert_eq!(lab.barrages(), 0);
        assert_eq!(player, red.id);
        assert_eq!(team, lab.driver(red.id).team);
        for _ in 0..net().ticks_in(3000.0) {
            if d.table.lab().barrages() > 0 {
                break;
            }
            d.tick(1);
        }
        assert_eq!(d.table.lab().barrages(), 1);
        d.update(1);
        // Green for the red team, red for the blue one
        let zones = d.heard(red, "zone");
        assert_eq!(zones.len(), 1);
        assert_eq!(
            (&zones[0]["p"], &zones[0]["tm"]),
            (&red.id.into(), &0.into())
        );
        let strikes = d.heard(red, "strike");
        assert_eq!(strikes.len(), 1);
        let strike = &strikes[0];
        let num = |v: &serde_json::Value| v.as_f64().expect("a number");
        let off = (zx - num(&strike["x"])).hypot(zz - num(&strike["z"]));
        assert!(off < 1.0, "{zones:?} {strike}");
        let yaw = d.kart(red).yaw;
        assert!(
            (num(&strike["yaw"]) - yaw).cos() > 0.999,
            "tells which way it was thrown"
        );
        // The last rockets can miss the island on Stormspire
        let drops = strike["d"].as_array().expect("drops");
        let last = drops
            .iter()
            .map(|drop| num(&drop[3]))
            .fold(f64::MIN, f64::max);
        let rest = until - last;
        let most = if arena.name == "showdown" {
            80.0
        } else {
            1500.0
        };
        assert!(rest > -80.0 && rest < most, "{rest}");
    });
}

#[test]
fn a_lob_grenuke_that_lands_next_to_a_kart_kills_it_where_the_thrower_sees_it() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let Kart { x: home, z, .. } = d.kart(red);
        let x = home + 14.0;
        let mut lands = |beside: f64, view: f64| {
            d.heal(blue);
            let mut lab = d.table.lab();
            lab.set_view(red.id, view);
            lab.set_lag(red.id, 0.0);
            lab.put(red.id, Kart::new(x - 14.0, 0.0, z, 0.0));
            lab.clear_shots();
            // Blue drives at 24 for two thirds of a second.
            let ticks = net().ticks_in(20.0 / 30.0 * 1000.0);
            for i in 0..ticks {
                let at = x - 12.0 + f64::from(i) * 24.0 * net().step;
                let driving = Kart {
                    vx: 24.0,
                    speed: 24.0,
                    ..Kart::new(at, 0.0, z, EAST)
                };
                d.put(blue, driving);
                d.tick(1);
            }
            let now = d.now();
            let seen = d.table.lab().seen_kart(blue.id, red.id, now);
            assert!(d.kart(blue).x - seen[0] > 2.0);
            let at = [seen[0] - 1.5, 0.3, z + beside];
            d.spawn_proj(red, ProjKind::Sticky, at, [0.0, -30.0, 0.0]);
            // One tick of the JavaScript's. The bomb falls for 10 ms before it lies
            // there, which is within one of its ticks and two of these.
            d.table.wait(1000.0 / 30.0);
            if d.alive(blue) { d.hp(blue) } else { 0.0 }
        };
        assert_eq!(lands(KART_RADIUS + 2.3, 150.0), 0.0);
        assert!(
            lands(KART_RADIUS + 3.4, 150.0) > 0.0,
            "not from outside its core"
        );
    });
}
