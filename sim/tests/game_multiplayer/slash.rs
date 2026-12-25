//! The Sonic Slash.

use std::f64::consts::PI;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::game::Event;
use innerkarts_sim::js;
use innerkarts_sim::kart::Kart;
use innerkarts_sim::rules::{ProjKind, Weapon, rules};
use innerkarts_sim::surfaces::Pose;
use innerkarts_sim::team::Team;
use innerkarts_sim::weapons::{slash_hits, slash_path};

use super::Duel;
use super::support::table::{Seat, in_each_arena};

/// Where a foe stands for a slash: ahead of red and to its side, and if it is not simply
/// facing the way red does, its heading and its height.
struct Stand {
    ahead: f64,
    side: f64,
    yaw: f64,
    up: f64,
}

/// A foe facing the way red does, on the ground.
fn at(ahead: f64, side: f64) -> Stand {
    Stand {
        ahead,
        side,
        yaw: PI / 2.0,
        up: 0.0,
    }
}

#[test]
fn a_sonic_slash_jumps_four_karts_ahead_and_kills_everyone_on_its_narrow_line() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let extra = [0, 1, 2].map(|_| d.join("x", "blue"));
        let foes = [blue, extra[0], extra[1], extra[2]];
        for foe in foes {
            d.table.lab().set_team(foe.id, Team::Blue);
        }
        let Kart { x, z, .. } = d.kart(red);
        // Red back at the start, the foes fresh where `spots` says, and those it does not
        // mention far behind
        let place = |d: &mut Duel, spots: &[Stand]| {
            d.put(red, Kart::new(x, 0.0, z, PI / 2.0));
            d.table.lab().clear_trail(red.id);
            for (i, foe) in foes.iter().enumerate() {
                d.heal(*foe);
                let mut lab = d.table.lab();
                lab.clear_trail(foe.id);
                lab.cancel_actions(foe.id); // `action: null`, and whatever else it was at
                let away = at(-30.0 - i as f64 * 5.0, 0.0);
                let s = spots.get(i).unwrap_or(&away);
                lab.put(foe.id, Kart::new(x + s.ahead, s.up, z + s.side, s.yaw));
            }
        };
        let alive =
            |d: &mut Duel, who: &[Seat]| who.iter().map(|f| d.alive(*f)).collect::<Vec<_>>();

        // Two in the line die, one just beside it and one past the end do not
        place(
            &mut d,
            &[at(6.0, 0.0), at(12.0, 1.34), at(9.0, -1.4), at(24.0, 0.0)],
        );
        d.nudge(red, |k| (k.speed, k.vx) = (20.0, 20.0));
        d.use_weapon(red, Weapon::Slash);
        let k = d.kart(red);
        assert!(
            (k.x - x - 4.0 * 4.42).abs() < 1e-6 && (k.z - z).abs() < 1e-6,
            "{}",
            k.x - x
        );
        assert_eq!(k.vx, 20.0, "it keeps its speed");
        assert_eq!(alive(&mut d, &foes), [false, false, true, true]);
        assert_eq!(d.hp(foes[2]), 100.0);
        assert_eq!(d.driver(red).kills, 2);
        assert_eq!(d.driver(red).weapon, None);
        let slashed = d.table.lab().events().iter().find_map(|e| match e {
            Event::Slash { player, path } => Some((*player, path.clone())),
            _ => None,
        });
        let (who, path) = slashed.expect("the slash was announced");
        // The browsers are sent the path rounded
        let ends = [path[0][0], path[path.len() - 1][0]].map(js::round2);
        assert_eq!((who, ends), (red.id, [x, js::round2(x + 17.68)]));

        // Someone crossing sideways is a longer target. Height and protection save a kart.
        let sideways = Stand {
            yaw: 0.0,
            ..at(8.0, 2.0)
        };
        let above = Stand {
            yaw: 0.0,
            up: 4.0,
            ..at(10.0, 0.0)
        };
        place(&mut d, &[sideways, above, at(13.0, 0.0)]);
        let soon = d.now() + 1000.0;
        d.table.lab().set_shield_until(foes[2].id, soon);
        d.use_weapon(red, Weapon::Slash);
        assert_eq!(alive(&mut d, &foes[..3]), [false, true, true]);

        // Teammates are never cut
        place(&mut d, &[at(8.0, 0.0)]);
        d.table.lab().set_team(blue.id, Team::Red);
        d.use_weapon(red, Weapon::Slash);
        assert_eq!(d.hp(blue), 100.0);
        d.wait(100.0);
    });
}

/// `shared/weapons.js` alone: measured on Showdown.
#[test]
fn a_sonic_slash_cuts_up_and_down_a_slope_off_its_edges_and_never_through_the_floor() {
    let arena = Arena::showdown();
    let ground = |x: f64, z: f64| arena.surfaces.ground_at(x, z, 20.0);
    let on_ground = |x: f64, z: f64, yaw: f64| Kart::new(x, ground(x, z), z, yaw);
    let hits = |me: &Kart, other: &Kart| {
        slash_hits(arena, &slash_path(arena, me), Pose::from(other), other.y)
    };
    let (x, z) = (19.0 * 2.72, 9.0 * 2.72); // the ramp climbs toward the middle
    assert!(ground(x - 8.0, z) - ground(x + 8.0, z) > 3.0);
    for (from, to) in [(8.0, -8.0), (-8.0, 8.0), (3.0, -7.0), (-5.0, 6.0)] {
        let yaw = PI / 2.0 * js::sign(to - from);
        let me = on_ground(x + from, z, yaw);
        for turn in [0.0, 1.0, 2.0] {
            assert!(hits(&me, &on_ground(x + to, z, turn)), "{from} to {to}");
        }
        assert!(
            !hits(&me, &on_ground(x + to, z + 1.8, yaw)),
            "still only on the line"
        );
        // In the air over the slope, looking down it
        let jumping = Kart {
            y: me.y + 2.5,
            grounded: false,
            ..me.clone()
        };
        assert!(hits(&jumping, &on_ground(x + to, z, 0.0)), "from a jump");
        // The JavaScript goes on to slash the kart and measure how it lies on the ground
        // with `groundLift`, which only the browser has.
    }
    // Up on the flag platform and right below it: the floor is in the way
    let up = on_ground(160.0, 0.0, PI / 2.0);
    assert!(!hits(&up, &Kart::new(170.0, 0.0, 0.0, 0.0)));
}

#[test]
fn nothing_hits_a_kart_in_the_middle_of_a_sonic_slash_and_everything_does_once_it_is_back() {
    #[derive(Clone, Copy, Debug)]
    enum Threat {
        Blast,
        Bullet,
        Ice,
        Mine,
        Ram,
    }
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let Kart { x, z, .. } = d.kart(red);
        let end = x + rules().weapons.slash.range;
        let slash = |d: &mut Duel| {
            d.heal(red);
            d.table.lab().set_frozen_until(red.id, 0.0);
            d.put(red, Kart::new(x, 0.0, z, PI / 2.0));
            d.put(blue, Kart::new(x - 8.0, 0.0, z + 12.0, 0.0));
            d.table.lab().clear_field();
            d.use_weapon(red, Weapon::Slash);
        };
        let threaten = |d: &mut Duel, threat: Threat| match threat {
            Threat::Blast => d.nuke([end, 0.6, z], blue),
            Threat::Bullet => d.spawn_proj(
                blue,
                ProjKind::Bullet,
                [end - 1.0, 0.6, z],
                [90.0, 0.0, 0.0],
            ),
            Threat::Ice => d.freeze(red, 3000.0),
            Threat::Mine => {
                let now = d.now();
                d.table.lab().plant_mine(blue.id, [end, 0.0, z], now);
            }
            Threat::Ram => {
                // Back on its wheels with nothing running: the blade may have cut it.
                let mut lab = d.table.lab();
                lab.set_alive(blue.id, true);
                lab.set_hp(blue.id, 100.0);
                lab.cancel_actions(blue.id);
                d.nudge(blue, |k| (k.x, k.z) = (end + 1.0, z));
                d.give_at(blue, Weapon::Orbit, d.now() - 300.0);
                d.press(blue);
            }
        };
        let threats = [
            Threat::Blast,
            Threat::Bullet,
            Threat::Ice,
            Threat::Mine,
            Threat::Ram,
        ];
        for threat in threats {
            slash(&mut d);
            threaten(&mut d, threat);
            d.wait(70.0);
            let p = d.driver(red);
            assert!(
                p.alive && p.hp == 100.0 && p.frozen_until <= d.now(),
                "{threat:?} while away"
            );
            assert!(d.kart(red).grounded, "{threat:?} does not throw it");
            // The blade beats spikes a moment longer.
            let back = |p: &innerkarts_sim::game::lab::Driver| match threat {
                Threat::Ram => p.blade_until,
                _ => p.away_until,
            };
            while d.now() < back(&d.driver(red)) {
                d.tick(1);
            }
            d.nudge(red, |k| (k.x, k.z, k.vx, k.vz) = (end, z, 0.0, 0.0));
            threaten(&mut d, threat);
            d.wait(70.0);
            let p = d.driver(red);
            assert!(
                !p.alive || p.hp < 100.0 || p.frozen_until > d.now(),
                "{threat:?} once it is back"
            );
            d.table.lab().cancel_actions(blue.id);
        }
    });
}

/// `shared/weapons.js` alone.
#[test]
fn a_sonic_slash_follows_the_ground_stops_at_walls_and_never_ends_inside_one() {
    in_each_arena(|arena| {
        let range = rules().weapons.slash.range;
        let surfaces = &arena.surfaces;
        let (mut far, mut short) = (0, 0);
        for s in arena.spawns.red.iter().chain(&arena.spawns.blue) {
            for i in 0..72 {
                let k = Kart::new(s.x, s.y, s.z, f64::from(i) * PI / 36.0);
                let path = slash_path(arena, &k).points;
                for (j, &[x, y, z]) in path.iter().enumerate() {
                    assert!(j == 0 || !surfaces.blocked(x, z, y, Some(k.yaw)));
                    assert!(y >= surfaces.ground_at(x, z, y) - 1e-9);
                    if j > 0 {
                        assert!(y - path[j - 1][1] <= 0.7 + 1e-9);
                    }
                }
                let last = path[path.len() - 1];
                let reach = (last[0] - s.x).hypot(last[2] - s.z);
                assert!(reach < range + 1e-6);
                if reach > range - 0.1 {
                    far += 1;
                } else {
                    short += 1;
                }
            }
        }
        assert!(
            far > 0 && short > 0,
            "{far} full, {short} stopped by a wall"
        );
    });
}
