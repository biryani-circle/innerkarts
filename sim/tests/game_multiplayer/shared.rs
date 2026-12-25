//! The short tests of `shared/*.js` alone whose functions the server has too. The golden
//! suites hold the same functions to the JavaScript answer for answer. These say what the
//! answers are for.

use std::f64::consts::PI;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::kart::Kart;
use innerkarts_sim::net::net;
use innerkarts_sim::physics::{Input, MAX_SPEED, SPIKY_MULTIPLIER, step_kart};
use innerkarts_sim::rules::{ProjKind, Weapon, rules};
use innerkarts_sim::weapons::{fly_shot, lob_launch, shot_launch};

use super::support::table::in_each_arena;
use super::{AHEAD, steps_in};

#[test]
fn forward_and_reverse_have_matching_acceleration_top_speed_and_coasting_in_either_direction() {
    in_each_arena(|arena| {
        let (x, z) = match arena.name.as_str() {
            "showdown" => (81.0, 28.0),
            _ => (64.0, 0.0),
        };
        for orbit_t in [0.0, 6.0] {
            let mut forward = Kart {
                orbit_t,
                ..Kart::new(x, 0.0, z, PI / 2.0)
            };
            let mut reverse = Kart {
                yaw: -PI / 2.0,
                ..forward.clone()
            };
            let top = MAX_SPEED * if orbit_t > 0.0 { SPIKY_MULTIPLIER } else { 1.0 };
            // Full throttle is reached after 1.42 s. Let go a little later and coast.
            for i in 0..steps_in(1.63) {
                let throttle = if i < steps_in(1.5) { 1.0 } else { 0.0 };
                let ahead = Input {
                    throttle,
                    steer: 0.0,
                };
                let back = Input {
                    throttle: -throttle,
                    steer: 0.0,
                };
                step_kart(arena, &mut forward, ahead, net().step, None);
                step_kart(arena, &mut reverse, back, net().step, None);
                assert_eq!(forward.speed, -reverse.speed);
                assert_eq!(forward.x, reverse.x);
                if i == steps_in(1.47) {
                    assert_eq!(forward.speed, top);
                }
            }
        }
    });
}

/// A kart left alone for a second, so it lies on the ground the way the ground lies.
fn settle(arena: &Arena, x: f64, y: f64, z: f64, yaw: f64) -> Kart {
    let mut k = Kart::new(x, y, z, yaw);
    for _ in 0..steps_in(1.0) {
        step_kart(arena, &mut k, Input::STILL, net().step, None);
    }
    k
}

#[test]
fn straight_shots_never_leave_the_line_of_the_nose_on_ramps_over_edges_or_while_sliding() {
    let arena = Arena::showdown();
    let ground = |x: f64, z: f64, y: f64| arena.surfaces.ground_at(x, z, y);
    let mut karts = Vec::new();
    for yaw in [PI / 2.0, -PI / 2.0, 0.0, 0.7] {
        for x in (30..82).step_by(3).map(f64::from) {
            karts.push(settle(arena, x, ground(x, 24.5, 20.0), 24.5, yaw));
        }
    }
    let mut edge = 0.0;
    while ground(163.0, edge + 0.05, 8.5) > 8.0 {
        edge += 0.05;
    }
    for past in [-0.6, 0.0, 0.5, 0.8] {
        let y = ground(163.0, edge - 1.0, 20.0);
        karts.push(settle(arena, 163.0, y, edge + past, 0.0));
    }
    assert!(karts.iter().any(|k| k.pitch > 0.1) && karts.iter().any(|k| k.pitch < -0.1));
    // The burst gun's bullets, and the three weapons that fire what they are named after
    let kinds = [
        ProjKind::Heavy,
        ProjKind::Rocket,
        ProjKind::Frost,
        ProjKind::Bullet,
    ];
    for k in &mut karts {
        for slide in [0.0, 9.0] {
            for kind in kinds {
                // Sideways
                k.vx = k.yaw.cos() * slide;
                k.vz = -k.yaw.sin() * slide;
                let shots = shot_launch(k, kind);
                let mut s = shots[shots.len() / 2];
                let from = s;
                let nose = [
                    k.yaw.sin() * k.pitch.cos(),
                    -k.pitch.sin(),
                    k.yaw.cos() * k.pitch.cos(),
                ];
                for _ in 0..300 {
                    fly_shot(&mut s, kind, 1.0 / 150.0);
                }
                let moved = [s.x - from.x, s.y - from.y, s.z - from.z];
                let far = moved.iter().map(|v| v * v).sum::<f64>().sqrt();
                for (v, along) in moved.iter().zip(nose) {
                    assert!((v / far - along).abs() < 1e-9, "{kind:?} bends");
                }
            }
        }
    }
}

#[test]
fn a_tilted_kart_throws_exactly_like_a_level_one() {
    let k = Kart::new(3.0, 5.0, 7.0, 0.8);
    let flat = lob_launch(&k, 0.5, Weapon::Sentry);
    let tilted = [
        Kart {
            pitch: -0.27,
            ..k.clone()
        },
        Kart {
            pitch: 0.3,
            ..k.clone()
        },
        Kart {
            roll: 0.27,
            ..k.clone()
        },
        Kart {
            pitch: 0.2,
            roll: -0.3,
            dip: 0.4,
            ..k.clone()
        },
    ];
    for tilt in &tilted {
        assert_eq!(lob_launch(tilt, 0.5, Weapon::Sentry), flat);
    }
}

#[test]
fn pickups_come_in_three_tiers_with_invincibility_and_the_airstrike_the_rarest() {
    let weapons = &rules().weapons;
    let sorted = |items: &[Weapon]| {
        let mut names: Vec<String> = items.iter().map(|w| format!("{w:?}")).collect();
        names.sort();
        names
    };
    assert_eq!(
        sorted(&weapons.tiers[0].items),
        ["Burst", "Minigun", "Rocket"]
    );
    assert_eq!(sorted(&weapons.tiers[2].items), ["Airstrike", "Shield"]);
    for w in [Weapon::Sentry, Weapon::Cannon, Weapon::Sticky] {
        assert_eq!(weapons.spec(w).tier, 1);
    }
    let tiered: Vec<Weapon> = weapons.tiers.iter().flat_map(|t| t.items.clone()).collect();
    let all: Vec<Weapon> = weapons.weapons.keys().copied().collect();
    assert_eq!(sorted(&tiered), sorted(&all));
    let total: f64 = weapons.weapons.values().map(|w| w.weight).sum();
    let weight = |w: Weapon| weapons.spec(w).weight;
    assert!(
        weight(Weapon::Shield) / total < 0.04
            && weight(Weapon::Shield) < weight(Weapon::Sentry)
            && weight(Weapon::Rocket) / total > 0.13
    );
}

#[test]
fn a_kart_pinned_against_a_wall_can_still_steer_itself_free_at_the_full_rate() {
    in_each_arena(|arena| {
        let (x, z) = match arena.name.as_str() {
            "showdown" => (85.0 * 2.72 - 3.6, 0.0),
            _ => (102.0 - 2.3, 10.0),
        };
        let mut k = Kart::new(x, arena.surfaces.ground_at(x, z, 20.0), z, PI / 2.0);
        for _ in 0..steps_in(1.0) {
            step_kart(arena, &mut k, AHEAD, net().step, None);
        }
        let yaw = k.yaw;
        let turning = Input {
            throttle: 1.0,
            steer: 1.0,
        };
        for _ in 0..steps_in(0.75) {
            step_kart(arena, &mut k, turning, net().step, None);
        }
        assert!(yaw - k.yaw > 1.3, "{}", yaw - k.yaw);
    });
}
