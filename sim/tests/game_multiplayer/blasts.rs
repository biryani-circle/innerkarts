//! Explosions, Lob-Grenukes, the Airstrike, and where throws land.

use std::f64::consts::PI;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::game::lab::Charge;
use innerkarts_sim::game::{Cause, Event};
use innerkarts_sim::kart::Kart;
use innerkarts_sim::net::net;
use innerkarts_sim::rules::{Blast, ProjKind, Weapon, rules};
use innerkarts_sim::team::Team;
use innerkarts_sim::weapons::{
    Flight, advance_projectile, charge_power, charge_time, hits_terrain, lob_launch, volley_power,
};

use super::support::table::in_each_arena;
use super::{Duel, places};

/// `PROJ[kind]`'s blast.
fn blast_of(kind: ProjKind) -> &'static Blast {
    &rules().weapons.projectile(kind).blast
}

/// `v, v + step, ...` for as long as it stays below `end`, adding up as a JavaScript
/// `for (let d = v; d < end; d += step)` does.
fn steps(from: f64, end: f64, step: f64) -> Vec<f64> {
    let mut all = Vec::new();
    let mut d = from;
    while d < end {
        all.push(d);
        d += step;
    }
    all
}

#[test]
fn splash_falls_off_and_cannot_pass_through_a_divider() {
    let arena = Arena::showdown();
    let mut d = Duel::new(arena);
    let (red, blue) = (d.red, d.blue);
    d.nudge(blue, |k| (k.x, k.y, k.z) = (92.0, 0.0, 5.5));
    // Reaches across the divider if nothing stops it
    let wide = Blast {
        blast: 14.0,
        ..blast_of(ProjKind::Heavy).clone()
    };
    let now = d.now();
    d.table.lab().explode_with(
        [92.0, 1.0, -4.0],
        red.id,
        Team::Red,
        &wide,
        Cause::Heavy,
        None,
        now,
    );
    assert_eq!(d.hp(blue), 100.0);
    d.nuke([92.0, 1.0, 14.0], red);
    let hp = d.hp(blue);
    assert!(hp > 20.0 && hp < 50.0, "{hp}");
    assert!(d.kart(blue).vz < 0.0);
}

#[test]
fn a_lob_grenuke_lies_silent_for_3_seconds_and_ticks_for_2_5_or_goes_off_once_an_enemy_comes_up_to_it()
 {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let k = d.kart(blue);
        d.spawn_proj(red, ProjKind::Sticky, [k.x + 5.0, k.y + 1.0, k.z], [0.0; 3]);
        while !d.shots()[0].stuck {
            d.tick(1);
        }
        let landed = d.now();
        while !d.shots().is_empty() {
            assert_eq!(d.hp(blue), 100.0);
            d.tick(1);
        }
        let lay = d.now() - landed;
        assert!((lay - 5500.0).abs() < 40.0, "{lay}");
        assert!(d.alive(blue) && d.hp(blue) < 100.0);

        d.table.lab().set_hp(blue.id, 100.0);
        let k = d.kart(blue);
        d.spawn_proj(red, ProjKind::Sticky, [k.x + 9.0, k.y + 1.0, k.z], [0.0; 3]);
        while !d.shots()[0].stuck {
            d.tick(1);
        }
        d.wait(270.0);
        assert_eq!(d.hp(blue), 100.0, "nobody near yet");
        let bomb = d.shots()[0].flight.x;
        d.nudge(red, |k| k.x = bomb + 1.0); // its own team does not set it off
        d.wait(100.0);
        assert_eq!(d.shots().len(), 1);
        let bomb = d.shots()[0].flight.x;
        d.nudge(blue, |k| k.x = bomb - 1.5);
        d.wait(70.0);
        assert!(!d.alive(blue), "lethal on top of it");
    });
}

#[test]
fn a_lob_grenuke_sticks_to_the_wall_it_hits_and_still_works_as_a_mine_there() {
    let arena = Arena::showdown();
    let surfaces = &arena.surfaces;
    let mut d = Duel::new(arena);
    let (red, blue) = (d.red, d.blue);
    d.nudge(blue, |k| k.x = 0.0);
    let x = 85.0 * 2.72 - 4.0;
    let floor = surfaces.ground_at(x, 0.0, 12.0);
    d.put(red, Kart::new(x - 6.0, floor, 0.0, PI / 2.0));
    d.spawn_proj(
        red,
        ProjKind::Sticky,
        [x, floor + 2.5, 0.0],
        [40.0, 0.0, 0.0],
    );
    for _ in 0..net().ticks_in(1300.0) {
        if d.shots()[0].stuck {
            break;
        }
        d.tick(1);
    }
    let bomb = d.shots()[0];
    let (y, at) = (bomb.flight.y, d.now());
    assert!(
        bomb.stuck
            && y - floor > 1.2
            && y - floor < 2.6
            && surfaces.solid_at(bomb.flight.x + 0.6, y, bomb.flight.z),
        "{bomb:?}"
    );
    d.wait(1000.0);
    assert_eq!(d.shots()[0].flight.y, y, "it does not slide down");
    d.put(
        blue,
        Kart::new(bomb.flight.x - 2.2, floor, bomb.flight.z, 0.0),
    );
    d.table.lab().set_shot_height(0, floor + 1.9);
    d.wait(70.0);
    assert!(!d.alive(blue), "it kills whoever comes up to the wall");

    // High up, out of reach of a passing kart, it goes off by its timer
    let mut side = 100.0;
    while !surfaces.solid_at(side, 5.0, 12.0) {
        side += 0.2;
    }
    d.put(red, Kart::new(side - 6.0, 0.0, 12.0, PI / 2.0));
    // At the side of the flag platform
    d.spawn_proj(
        red,
        ProjKind::Sticky,
        [side - 3.0, 5.0, 12.0],
        [40.0, 0.0, 0.0],
    );
    while !d.shots()[0].stuck {
        d.tick(1);
    }
    let high = d.now();
    let bomb = d.shots()[0].flight;
    assert!(
        bomb.y > 3.0 && surfaces.solid_at(bomb.x + 0.6, bomb.y, 12.0),
        "{bomb:?}"
    );
    while !d.shots().is_empty() {
        d.tick(1);
    }
    assert!((d.now() - high - 5500.0).abs() < 40.0 && high > at);
}

#[test]
fn a_nuke_fades_smoothly_reaches_twice_as_high_as_wide_and_climbs_the_wall_of_the_flag_platform() {
    let mut d = Duel::new(Arena::showdown());
    let (red, blue) = (d.red, d.blue);
    // What a Nuke at `at` costs a fresh kart at `to`. The JavaScript also clears who hurt
    // blue last, which only decides who a wreck is credited to.
    let mut hurt = |at: [f64; 3], to: [f64; 3]| {
        d.heal(blue);
        d.put(blue, Kart::new(to[0], to[1], to[2], PI / 2.0));
        d.nuke(at, red);
        100.0 - d.hp(blue)
    };
    let mut side = |gap: f64| hurt([40.0, 40.6, 1.3 + gap], [40.0, 40.0, 0.0]);
    let all: Vec<f64> = steps(0.0, 13.0, 0.25).into_iter().map(&mut side).collect();
    assert!(side(2.95) == 100.0 && side(3.05) < 100.0 && side(12.95) >= 10.0 && side(13.1) == 0.0);
    assert!(all.iter().all(|v| v.fract() == 0.0), "{all:?}");
    let even = all.windows(2).all(|w| w[1] <= w[0] && w[0] - w[1] <= 4.0);
    let mut different = all.clone();
    different.dedup();
    assert!(even && different.len() > 30, "{all:?}");
    for gap in [4.0, 6.0, 9.0] {
        let above = hurt([40.0, 40.6 + gap * 2.0, 0.0], [40.0, 40.0, 0.0]);
        assert_eq!(
            above,
            hurt([40.0, 40.6, 1.3 + gap], [40.0, 40.0, 0.0]),
            "height counts half"
        );
    }
    // Hit the platform's wall at x = 126 from the ground, with a kart on top
    let mut top = |x: f64| hurt([125.7, 1.0, 0.0], [x, 8.16, 0.0]);
    let (near, far) = (top(129.0), top(133.0));
    assert!(
        (40.0..100.0).contains(&near) && far >= 10.0 && far < near,
        "{near} {far}"
    );
    assert_eq!(top(145.0), 0.0);
    // The deck's side wall has a rail that hangs out over it
    let mut behind = |z: f64| hurt([200.0, 1.0, 49.1], [200.0, 9.384, z]);
    let (close, back) = (behind(46.0), behind(43.0));
    assert!(
        (40.0..100.0).contains(&close) && back >= 20.0 && back < close,
        "{close} {back}"
    );
    // Rails and dividers still give cover on the same level
    assert_eq!(hurt([95.0, 1.0, 7.0], [95.0, 0.0, -6.0]), 0.0);
    assert_eq!(
        hurt([0.0, 1.0, 0.0], [0.0, 8.16, 0.0]),
        0.0,
        "a floor overhead still protects"
    );
}

#[test]
fn cannonballs_deal_100_76_and_44_in_three_rings_a_lob_grenuke_fades_like_a_smaller_nuke_never_a_fraction()
 {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        // What a blast costs a kart whose side is `gap` away. The JavaScript passes the
        // kind as what did it, 'shell' for a cannonball, which no blast is ever caused by
        // in a match. Only the throw depends on it, not the damage.
        let mut hurt = |kind: ProjKind, gap: f64| {
            let mut lab = d.table.lab();
            lab.set_alive(blue.id, true);
            lab.set_hp(blue.id, 100.0);
            d.nudge(blue, |k| {
                (k.x, k.y, k.z, k.yaw) = (40.0, 40.0, 0.0, PI / 2.0);
                (k.vx, k.vy, k.vz) = (0.0, 0.0, 0.0);
            });
            let at = [40.0, 40.6, 1.3 + gap];
            d.explode(at, red, Charge::Shot(kind), Cause::of_shot(kind));
            100.0 - d.hp(blue)
        };
        let (shell, sticky, heavy) = (
            blast_of(ProjKind::Shell),
            blast_of(ProjKind::Sticky),
            blast_of(ProjKind::Heavy),
        );
        let rings = shell.rings.as_ref().expect("a cannonball has rings");
        let (core, mid, edge) = (rings[0][0], rings[1][0], rings[2][0]);
        let around = [
            core - 0.05,
            core + 0.05,
            mid - 0.05,
            mid + 0.05,
            edge - 0.05,
            edge + 0.05,
        ];
        assert_eq!(
            around.map(|gap| hurt(ProjKind::Shell, gap)),
            [100.0, 76.0, 76.0, 44.0, 44.0, 0.0]
        );
        assert!(sticky.blast > shell.blast);
        assert!((sticky.blast / heavy.blast - 0.69).abs() < 0.001);
        assert_eq!(hurt(ProjKind::Sticky, 2.0), 100.0);
        for gap in steps(2.2, 4.9, 0.2) {
            let (bomb, nuke) = (
                hurt(ProjKind::Sticky, gap),
                hurt(ProjKind::Heavy, gap / 0.69),
            );
            assert!((bomb - nuke).abs() <= 2.0, "like the Nuke above 50: {gap}");
        }
        for gap in steps(5.8, 8.8, 0.3) {
            let (bomb, nuke) = (
                hurt(ProjKind::Sticky, gap),
                hurt(ProjKind::Heavy, gap / 0.69),
            );
            assert!(bomb < nuke - 2.0, "steeper below 50: {gap}");
        }
        assert_eq!(hurt(ProjKind::Sticky, 9.1), 0.0);
        for gap in steps(0.0, 6.0, 0.13) {
            assert_eq!(hurt(ProjKind::Rocket, gap).fract(), 0.0);
        }
    });
}

/// Where a throw from this kart comes down if nothing but the arena is in its way: the
/// last point of the browser's `lobPath(k, power)`, which the aim is drawn from.
fn lands_at(arena: &Arena, k: &Kart, power: f64) -> [f64; 3] {
    let gravity = rules().weapons.lob_gravity;
    let mut s = lob_launch(k, power).flight;
    let mut last = [s.x, s.y, s.z];
    for _ in 0..1000 {
        if s.y <= -20.0 {
            break;
        }
        last = [s.x, s.y, s.z];
        let y = s.y;
        advance_projectile(&mut s, gravity, 1.0 / 240.0);
        if hits_terrain(arena, &s, y) {
            break;
        }
    }
    last
}

/// Where the flare of an Airstrike thrown from this kart is aimed: the browser's
/// `strikeSpot(k, power)`.
fn strike_spot(k: &Kart, power: f64) -> [f64; 3] {
    let lob = lob_launch(k, power);
    let s = lob.flight;
    [s.x + s.vx * lob.time, k.y, s.z + s.vz * lob.time]
}

fn place_of(s: &Flight) -> [f64; 3] {
    [s.x, s.y, s.z]
}

/// The server's part of "anywhere on the map, all four lobs land where they were aimed and
/// the arrow lies on their path". The arrow itself is the browser's.
#[test]
fn anywhere_on_the_map_all_four_lobs_land_where_they_were_aimed() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let now = d.now();
        let (mut tilted, mut climbs, mut thrown) = (0, 0, 0);
        let lobs = [
            Weapon::Cannon,
            Weapon::Sticky,
            Weapon::Sentry,
            Weapon::Airstrike,
        ];
        for place in places(arena, 60) {
            for w in lobs {
                for held in [0.25, 0.6, 1.0] {
                    let mut lab = d.table.lab();
                    lab.set_alive(red.id, true);
                    lab.set_hp(red.id, 100.0);
                    lab.put(red.id, place.clone());
                    lab.set_alive(blue.id, false);
                    lab.set_respawn_at(blue.id, f64::INFINITY);
                    lab.clear_field();
                    lab.take_events();
                    lab.give_weapon(red.id, w, now);
                    lab.set_lag(red.id, 0.0);
                    let held_s = held * charge_time(w);
                    let power = charge_power(held_s, w);
                    let first = if w == Weapon::Cannon {
                        volley_power(power, 0.0)
                    } else {
                        power
                    };
                    let end = if w == Weapon::Airstrike {
                        strike_spot(&place, power)
                    } else {
                        lands_at(arena, &place, first)
                    };
                    lab.press(red.id, 0.0, false, now);
                    lab.throw_lob(red.id, held_s, now);
                    if w == Weapon::Cannon {
                        lab.update_actions(now);
                    }
                    let shot = lab.shots()[0].flight;
                    thrown += 1;
                    if place.pitch.abs() + place.roll.abs() > 0.05 {
                        tilted += 1;
                    }
                    if end[1] > place.y + 3.0 {
                        climbs += 1;
                    }
                    // Nose against a wall: the shot starts further back than it is aimed
                    let muzzle = place_of(&lob_launch(&place, first).flight);
                    let off = (0..3).map(|a| (place_of(&shot)[a] - muzzle[a]).powi(2));
                    if off.sum::<f64>().sqrt() > 0.01 {
                        continue;
                    }
                    // Fly the real thing
                    let at = if w == Weapon::Airstrike {
                        for _ in 0..60 {
                            if lab.barrages() > 0 {
                                break;
                            }
                            lab.update_projectiles(1.0 / 30.0, now);
                        }
                        let called = lab.events().iter().find_map(|e| match e {
                            Event::Strike { at, .. } => Some(*at),
                            _ => None,
                        });
                        called.expect("an Airstrike always comes down")
                    } else {
                        // Where it was before the step that ended its flight, or where
                        // it stuck. Past the first half second, wherever it ended.
                        let mut at = place_of(&shot);
                        let mut live = true;
                        for i in 0..1030 {
                            if !live {
                                break;
                            }
                            let before = place_of(&lab.shots()[0].flight);
                            let gone = lab.step_shot(0, 1.0 / 240.0, now);
                            let after = lab.shots()[0];
                            live = !gone && !after.stuck;
                            let early = i < 130;
                            at = if live || after.stuck || !early {
                                place_of(&after.flight)
                            } else {
                                before
                            };
                        }
                        if at[1] < -5.0 || end[1] < -5.0 {
                            continue; // off the island
                        }
                        at
                    };
                    let miss = (at[0] - end[0]).hypot(at[2] - end[2]);
                    assert!(
                        miss < 1.5,
                        "{w:?} at {held}: aimed {end:.1?}, landed {:.1}, {:.1}",
                        at[0],
                        at[2]
                    );
                }
            }
        }
        assert!(
            tilted > 20 && thrown == 720,
            "{tilted} of {thrown} from a tilt"
        );
        if arena.name == "showdown" {
            assert!(climbs > 20, "{climbs} onto higher ground");
        }
    });
}

#[test]
fn a_lob_grenuke_kills_whoever_drives_into_it_and_only_hurts_whoever_gets_away() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let home = d.kart(red).x;
        // Blue's health after driving at `speed` from `gap` beside a bomb, or 0
        let mut run = |gap: f64, speed: f64| {
            d.heal(blue);
            d.table.lab().clear_shots();
            let z = d.kart(red).z;
            d.put(red, Kart::new(home - 6.0, 0.0, z, 0.0));
            let x = home + 14.0;
            d.spawn_proj(red, ProjKind::Sticky, [x, 0.5, z], [0.0; 3]);
            // Out of the way until it lies there
            d.put(blue, Kart::new(home - 14.0, 0.0, z, 0.0));
            while !d.shots()[0].stuck {
                d.tick(1);
            }
            assert_eq!(d.hp(blue), 100.0);
            let mut at = x + gap;
            for _ in 0..net().ticks_in(2000.0) {
                if d.shots().is_empty() {
                    break;
                }
                let driving = Kart {
                    vx: speed,
                    speed,
                    ..Kart::new(at, 0.0, z, PI / 2.0)
                };
                d.put(blue, driving);
                d.tick(1);
                if d.alive(blue) && d.hp(blue) == 100.0 {
                    at += speed * net().step;
                }
            }
            if d.alive(blue) { d.hp(blue) } else { 0.0 }
        };
        assert_eq!(run(-12.0, 24.0), 0.0, "driving into it");
        assert_eq!(run(-8.0, 8.0), 0.0, "creeping into it");
        let away = run(5.1, 24.0);
        assert!((10.0..60.0).contains(&away), "speeding away: {away}");
        assert_eq!(
            run(5.5, 0.0),
            100.0,
            "standing beside it, before the fuse runs out"
        );
        let weapons = &rules().weapons;
        let falloff = blast_of(ProjKind::Sticky).falloff.as_ref();
        assert!(weapons.sticky.near < falloff.expect("a falloff")[0][0]);
    });
}

#[test]
fn an_airstrike_shows_every_landing_spot_in_advance_covers_its_circle_and_needs_three_hits() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let strike = &rules().weapons.strike;
        let flag = 9.0_f64; // outer radius of the ring marked around a flag
        assert!(((strike.radius / flag).powi(2) - 2.0).abs() < 1e-9);
        assert_eq!((100.0 / strike.blast.dmg).ceil(), 3.0);
        let Kart { x, z, .. } = d.kart(red);
        d.nudge(blue, |k| k.x = x + 400.0);
        let mut hits = 0;
        for _ in 0..6 {
            let now = d.now();
            d.table.lab().call_strike(red.id, [x + 10.0, 0.0, z], now);
            let called = d.table.lab().events().iter().rev().find_map(|e| match e {
                Event::Strike { drops, .. } => Some(drops.clone()),
                _ => None,
            });
            let spots = called.expect("the strike was announced");
            assert_eq!(spots.len(), strike.rockets as usize);
            assert!(spots.iter().all(|s| {
                (s[0] - x - 10.0).hypot(s[2] - z) <= strike.radius
                    && s[3] >= now + strike.delay_ms - 1.0
            }));
            let (first, last) = (spots[0][3], spots[spots.len() - 1][3]);
            assert!((last - first - 1500.0).abs() < 2.0);
            d.heal(blue);
            let hp = d.hp(red);
            let mut least = 100.0;
            for _ in 0..net().ticks_in(3000.0) {
                if d.alive(blue) {
                    d.put(blue, Kart::new(x + 10.0, 0.0, z, 0.0)); // parked in the middle
                }
                d.tick(1);
                let left = d.hp(blue);
                if left < least {
                    assert!([63.0, 26.0, 0.0].contains(&left), "{left}");
                    hits += 1;
                    least = left;
                }
                if !d.alive(blue) {
                    d.table.lab().set_respawn_at(blue.id, f64::INFINITY);
                }
            }
            assert_eq!(d.hp(red), hp, "its own team is safe");
            assert_eq!(d.table.lab().barrages(), 0);
            d.table.lab().set_hp(red.id, 100.0);
        }
        assert!(hits >= 9, "staying put is dangerous: {hits}");
    });
}

#[test]
fn a_kart_wrecked_by_a_nuke_takes_a_teammate_beside_it_along() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let mate = d.join("Mate", "blue");
        d.table.lab().set_shield_until(mate.id, 0.0);
        let k = d.kart(blue);
        d.nudge(mate, |m| (m.x, m.y, m.z) = (k.x + 3.5, k.y, k.z));
        let now = d.now();
        d.table.lab().explode(
            [k.x, k.y + 0.6, k.z],
            red.id,
            Team::Red,
            Charge::Shot(ProjKind::Heavy),
            Cause::Heavy,
            Some(blue.id),
            now,
        );
        assert!(!d.alive(blue));
        assert!(!d.alive(mate));
        assert_eq!(d.driver(red).kills, 2);
    });
}
