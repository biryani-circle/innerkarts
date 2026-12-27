//! Each weapon against a kart, and running karts over.

use std::f64::consts::PI;

use innerkarts_sim::kart::Kart;
use innerkarts_sim::net::net;
use innerkarts_sim::physics::MAX_SPEED;
use innerkarts_sim::rules::{ProjKind, Weapon, rules};
use innerkarts_sim::weapons::{lob_range, volley_power};
use serde_json::json;

use super::Duel;
use super::support::table::in_each_arena;

#[test]
fn invincibility_blocks_damage_and_knockback_for_five_seconds_then_a_direct_nuke_kills() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let x = d.kart(blue).x;
        d.use_weapon(blue, Weapon::Shield);
        d.use_weapon(red, Weapon::Heavy);
        d.wait(600.0);
        assert_eq!(d.hp(blue), 100.0);
        assert_eq!(d.kart(blue).x, x);
        d.wait(4500.0);
        d.use_weapon(red, Weapon::Heavy);
        d.wait(500.0);
        assert_eq!(d.hp(blue), 0.0);
        assert!(!d.alive(blue));
        assert_eq!(d.snap_kart(blue), d.kart(blue));
    });
}

#[test]
fn machine_gun_tracks_behind_respects_range_and_cover_and_deals_95_24_damage_per_hundred_rounds_in_whole_points()
 {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        d.nudge(red, |k| k.yaw *= -1.0);
        d.use_weapon(red, Weapon::Minigun);
        d.wait(500.0);
        let fired = f64::from(175 - d.driver(red).ammo);
        assert_eq!(100.0 - d.hp(blue), (fired * 0.9524).floor());
        assert!(d.hp(blue) < 100.0);
        let hp = d.hp(blue);
        d.nudge(blue, |k| k.x += 30.0);
        let left = d.driver(red).ammo;
        d.wait(330.0);
        assert_eq!(d.hp(blue), hp);
        assert!(
            d.driver(red).ammo < left,
            "rounds are used up with nobody to hit"
        );
        if arena.name == "showdown" {
            d.nudge(red, |k| (k.x, k.y, k.z) = (92.0, 0.0, -7.0));
            d.nudge(blue, |k| (k.x, k.y, k.z) = (92.0, 0.0, 7.0));
            d.wait(500.0);
            assert_eq!(d.hp(blue), hp, "divider stops shots");
        }
    });
}

/// `kind + ' direct hits to defeat a full-health kart = ' + hits`.
fn direct_hits_defeat_a_full_health_kart(kind: ProjKind, hits: u32) {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let spec = rules().weapons.projectile(kind);
        for i in 0..hits {
            assert!(d.alive(blue));
            let k = d.kart(blue);
            d.spawn_proj(
                red,
                kind,
                [k.x - spec.r - 0.1, k.y + 1.0, k.z],
                [25.0, 0.0, 0.0],
            );
            d.update_projectiles(1.0 / 30.0);
            let left = 100.0 - spec.blast.dmg * f64::from(i + 1);
            assert_eq!(d.hp(blue), left.max(0.0));
        }
        assert!(!d.alive(blue));
    });
}

#[test]
fn rocket_direct_hits_to_defeat_a_full_health_kart_1() {
    direct_hits_defeat_a_full_health_kart(ProjKind::Rocket, 1);
}

#[test]
fn shell_direct_hits_to_defeat_a_full_health_kart_1() {
    direct_hits_defeat_a_full_health_kart(ProjKind::Shell, 1);
}

#[test]
fn bullet_direct_hits_to_defeat_a_full_health_kart_8() {
    direct_hits_defeat_a_full_health_kart(ProjKind::Bullet, 8);
}

#[test]
fn heavy_direct_hits_to_defeat_a_full_health_kart_1() {
    direct_hits_defeat_a_full_health_kart(ProjKind::Heavy, 1);
}

#[test]
fn sticky_direct_hits_to_defeat_a_full_health_kart_1() {
    direct_hits_defeat_a_full_health_kart(ProjKind::Sticky, 1);
}

#[test]
fn a_tapped_cannon_wrecks_a_stationary_kart_in_front() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        d.use_weapon(red, Weapon::Cannon);
        d.wait(167.0);
        d.release(red);
        d.wait(1430.0);
        assert!(!d.alive(blue));
        assert_eq!(d.driver(red).kills, 1);
    });
}

/// `w + ' contact kills and credits the attacker'`.
fn contact_kills_and_credits_the_attacker(weapon: Weapon) {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        // A mine falls behind the kart. A star and spikes meet whoever is in front.
        let ahead = if weapon == Weapon::Mine { -2.8 } else { 2.8 };
        let x = d.kart(red).x + ahead;
        d.nudge(blue, |k| k.x = x);
        d.use_weapon(red, weapon);
        d.wait(830.0);
        assert!(!d.alive(blue));
        assert_eq!(d.driver(red).kills, 1);
    });
}

#[test]
fn shield_contact_kills_and_credits_the_attacker() {
    contact_kills_and_credits_the_attacker(Weapon::Shield);
}

#[test]
fn orbit_contact_kills_and_credits_the_attacker() {
    contact_kills_and_credits_the_attacker(Weapon::Orbit);
}

#[test]
fn mine_contact_kills_and_credits_the_attacker() {
    contact_kills_and_credits_the_attacker(Weapon::Mine);
}

#[test]
fn a_lob_sentry_deploys_where_it_lands_guards_against_enemies_only_respects_cover_and_expires() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        d.use_weapon(red, Weapon::Sentry);
        d.wait(70.0);
        d.release(red);
        d.wait(2000.0);
        assert_eq!(d.driver(red).weapon, None);
        let sentries = d.table.lab().turrets();
        assert_eq!(sentries.len(), 1);
        let sentry = sentries[0];
        assert_eq!(d.hp(red), 100.0);
        assert!(d.hp(blue) < 100.0, "the enemy is in range");
        d.wait(3000.0);
        assert!(!d.alive(blue));
        assert_eq!(d.driver(red).kills, 1);
        d.reset(red);
        d.wait(670.0);
        assert!(
            d.table.lab().turrets().contains(&sentry),
            "outlives its owner"
        );
        d.wait(6000.0);
        assert!(d.table.lab().turrets().is_empty());
    });
}

#[test]
fn a_fake_loot_box_ignores_its_own_team_and_wrecks_an_enemy_who_tries_to_collect_it() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        d.use_weapon(red, Weapon::Decoy);
        assert_eq!(d.driver(red).weapon, None);
        let traps = d.table.lab().traps();
        assert!(traps[0].decoy);
        let [x, y, z] = traps[0].at;
        d.nudge(red, |k| (k.x, k.y, k.z) = (x, y, z));
        d.wait(830.0);
        assert!(d.alive(red));
        assert_eq!(d.table.lab().traps().len(), 1);
        d.nudge(red, |k| k.x += 12.0);
        d.nudge(blue, |k| (k.x, k.y, k.z) = (x + 2.6, y, z));
        d.tick(1);
        assert!(!d.alive(blue));
        assert_eq!(d.driver(blue).weapon, None);
        assert_eq!(d.driver(red).kills, 1);
        assert!(d.table.lab().traps().is_empty());
    });
}

#[test]
fn the_balls_of_a_cannon_volley_land_apart_from_the_outside_in_the_first_at_the_aimed_range_even_after_a_kill()
 {
    for power in [0.0, 0.2, 0.5, 1.0] {
        let at = [3.0, 2.0, 1.0, 0.0].map(|i| lob_range(volley_power(power, i)));
        for i in 1..4 {
            assert!(at[i] - at[i - 1] > 2.5, "{at:?}");
        }
        assert!(at[0] >= 14.927 - 1e-9 && at[3] <= 94.941 + 1e-9);
        // The aim starts further out than other lobs' and ends at the same maximum.
        if power == 0.0 {
            assert!((at[0] - 14.927).abs() < 1e-9);
        }
        if power >= 0.2 {
            assert!((at[3] - (14.927 + (94.941 - 14.927) * power)).abs() < 1e-9);
        }
    }
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let x = d.kart(red).x + 11.0;
        d.nudge(blue, |k| k.x = x);
        d.use_weapon(red, Weapon::Cannon);
        d.release(red);
        d.wait(2000.0);
        assert!(!d.alive(blue));
        // Where the cannonballs themselves went off, as the browsers were told. A wreck
        // that goes off names no shot. The JavaScript test listens in on `explode`.
        let booms: Vec<f64> = d
            .heard(red, "explode")
            .iter()
            .filter(|e| e["w"] == "cannon" && e.get("i").is_some())
            .map(|e| (e["x"].as_f64().expect("a place"), e["y"].as_f64()))
            .collect::<Vec<_>>()
            .into_iter()
            .map(|(x, y)| if y < Some(1.0) { x } else { -x })
            .collect();
        assert_eq!(booms.len(), 4);
        // Below zero here: the ball that went off on the kart itself, in the air.
        let landed: Vec<f64> = booms.iter().copied().filter(|x| *x > 0.0).collect();
        let far = booms.iter().map(|x| x.abs()).fold(f64::MIN, f64::max);
        let near = booms.iter().map(|x| x.abs()).fold(f64::MAX, f64::min);
        assert!(far - near > 5.0, "{booms:?}");
        // The JavaScript test also holds the ball that hits the kart to this order. On
        // its 30 ticks that ball and the one before it go off in the same tick, the
        // older first. Here the hit is seen to come 20 ms before the landing.
        assert!(landed.len() >= 3, "{booms:?}");
        for i in 1..landed.len() {
            assert!(
                landed[i] < landed[i - 1],
                "outer balls land first: {booms:?}"
            );
        }
    });
}

#[test]
fn snowballs_reach_a_kart_well_beyond_their_old_range() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        d.nudge(red, |k| (k.x, k.y, k.z, k.yaw) = (0.0, 40.0, 0.0, PI / 2.0));
        d.nudge(blue, |k| (k.x, k.y, k.z) = (60.0, 40.0, 0.0));
        d.give_at(red, Weapon::Frost, d.now() - 300.0);
        d.press(red);
        for _ in 0..45 {
            d.update_projectiles(1.0 / 30.0);
        }
        assert!(d.driver(blue).frozen_until > d.now());
    });
}

#[test]
fn stars_pass_through_a_fake_loot_box_and_snowballs_knock_spiky_off() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        d.use_weapon(red, Weapon::Decoy);
        d.wait(270.0);
        d.use_weapon(blue, Weapon::Shield);
        let [x, y, z] = d.table.lab().traps()[0].at;
        d.nudge(blue, |k| (k.x, k.y, k.z) = (x, y, z));
        d.nudge(red, |k| k.x += 15.0);
        d.tick(1);
        assert!(d.alive(blue));
        assert_eq!(d.table.lab().traps().len(), 1);
        let mut lab = d.table.lab();
        lab.set_shield_until(blue.id, 0.0);
        lab.spend(blue.id);
        lab.clear_traps();
        d.use_weapon(blue, Weapon::Orbit);
        assert_eq!(d.kart(blue).orbit_t, 5.0);
        d.freeze(blue, 3000.0);
        assert_eq!(d.driver(blue).acting, None);
        assert_eq!(d.kart(blue).orbit_t, 0.0);
    });
}

/// `w + ': running an enemy over kills at once and costs no speed'`.
fn running_an_enemy_over_kills_at_once_and_costs_no_speed(weapon: Weapon) {
    in_each_arena(|arena| {
        for lag in [false, true] {
            let mut d = Duel::new(arena);
            let (red, blue) = (d.red, d.blue);
            let me = d.kart(red);
            d.put(blue, Kart::new(me.x + 14.0, 0.0, me.z, 0.0));
            d.use_weapon(red, weapon);
            d.nudge(red, |k| (k.speed, k.vx) = (MAX_SPEED, MAX_SPEED));
            if !lag {
                for s in 1..=net().ticks_in(830.0) {
                    d.input(red, s);
                    d.tick(1);
                }
                assert!(!d.alive(blue));
                assert_eq!(d.driver(red).kills, 1);
            } else {
                // On the driver's screen they touched. Here the enemy has already moved
                // out of the way.
                d.wait(70.0);
                let me = d.kart(red);
                let now = d.now();
                d.put(blue, Kart::new(me.x + 3.0, 0.0, me.z + 1.0, 0.0));
                let mut lab = d.table.lab();
                lab.clear_trail(blue.id);
                for _ in 0..3 {
                    lab.push_trail(blue.id, now, [me.x + 3.0, 0.0, me.z + 1.0], 0.0);
                }
                d.put(blue, Kart::new(me.x, 0.0, me.z + 7.0, 0.0));
                d.send(red, json!({ "t": "ram", "v": blue.id }));
                assert!(!d.alive(blue));
            }
            let vx = d.kart(red).vx;
            assert!(vx > MAX_SPEED * 0.9, "no bounce: {vx}");
        }
    });
}

#[test]
fn shield_running_an_enemy_over_kills_at_once_and_costs_no_speed() {
    running_an_enemy_over_kills_at_once_and_costs_no_speed(Weapon::Shield);
}

#[test]
fn orbit_running_an_enemy_over_kills_at_once_and_costs_no_speed() {
    running_an_enemy_over_kills_at_once_and_costs_no_speed(Weapon::Orbit);
}

#[test]
fn claiming_a_ram_needs_the_weapon_and_an_enemy_close_by() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let claim = |d: &mut Duel| {
            d.send(red, json!({ "t": "ram", "v": blue.id }));
            !d.alive(blue)
        };
        let x = d.kart(red).x;
        d.nudge(blue, |k| k.x = x + 3.0);
        d.tick(1);
        assert!(!claim(&mut d), "no star, no spikes");
        let x = d.kart(red).x;
        d.nudge(blue, |k| k.x = x + 30.0);
        d.table.lab().clear_trail(blue.id);
        d.use_weapon(red, Weapon::Shield);
        d.wait(70.0);
        assert!(!claim(&mut d), "too far away");
        d.send(red, json!({ "t": "ram", "v": "x" }));
        d.send(red, json!({ "t": "ram" }));
    });
}

/// `w + ': a tap kills from ' + near + ' kart lengths'`, and for the cannon also
/// `' but not the kart right in front'`.
fn a_tap_kills_from_kart_lengths(weapon: Weapon, near: f64) {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        // The least health blue is left with in so many ms, or 0 if it is wrecked
        let mut tap = |gap: f64, ms: f64| {
            d.heal(blue);
            let me = d.kart(red);
            d.put(red, Kart::new(me.x, 0.0, me.z, PI / 2.0));
            d.put(blue, Kart::new(me.x + gap, 0.0, me.z, PI / 2.0));
            d.table.lab().clear_shots();
            d.use_weapon(red, weapon);
            d.release(red);
            let mut low: f64 = 100.0;
            for _ in 0..net().ticks_in(ms) {
                d.tick(1);
                if !d.alive(blue) {
                    return 0.0;
                }
                low = low.min(d.hp(blue));
            }
            low
        };
        assert_eq!(tap(near * 4.42, 6000.0), 0.0);
        if weapon != Weapon::Cannon {
            return;
        }
        assert_eq!(
            tap(4.4, 5000.0),
            100.0,
            "the throw passes over a kart nose to tail"
        );
        assert_eq!(
            tap(1.2 * 4.42, 6000.0),
            100.0,
            "the volley starts further out"
        );
    });
}

#[test]
fn cannon_a_tap_kills_from_2_2_kart_lengths_but_not_the_kart_right_in_front() {
    a_tap_kills_from_kart_lengths(Weapon::Cannon, 2.2);
}

#[test]
fn sticky_a_tap_kills_from_1_5_kart_lengths() {
    a_tap_kills_from_kart_lengths(Weapon::Sticky, 1.5);
}

#[test]
fn every_straight_shot_fired_point_blank_at_a_wall_dies_there() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        // Face the outer wall behind each base from closer than the length of the muzzle.
        let (x, z, yaw) = match arena.name.as_str() {
            "showdown" => (85.0 * 2.72 - 3.6, 0.0, PI / 2.0),
            _ => (102.0 - 2.3, 10.0, PI / 2.0),
        };
        let y = arena.surfaces.ground_at(x, z, 20.0);
        for w in [Weapon::Heavy, Weapon::Rocket, Weapon::Frost, Weapon::Burst] {
            if !d.alive(red) {
                d.spawn(red); // its own Nuke wrecked it
            }
            d.put(red, Kart::new(x, y, z, yaw));
            d.nudge(blue, |k| (k.x, k.y, k.z) = (x + 6.0, y, z));
            d.use_weapon(red, w);
            for _ in 0..net().ticks_in(2330.0) {
                d.tick(1);
                d.put(red, Kart::new(x, y, z, yaw));
                for shot in d.shots() {
                    assert!(shot.flight.x < x + 5.0, "{w:?} went through");
                }
            }
            assert!(d.shots().is_empty(), "{w:?}");
            assert_eq!(d.driver(red).weapon, None);
        }
    });
}

#[test]
fn shots_hit_the_nose_and_tail_and_are_judged_against_the_kart_the_shooter_saw() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let speed = rules().weapons.projectile(ProjKind::Bullet).speed;
        let speed = speed.expect("bullets have a muzzle speed");
        // A bullet crossing blue's line, `offset` along its body from the middle
        let shoot = |d: &mut Duel, offset: f64| {
            d.nudge(blue, |k| {
                (k.x, k.y, k.z, k.yaw) = (40.0, 40.0, 0.0, PI / 2.0)
            });
            let mut lab = d.table.lab();
            lab.set_hp(blue.id, 100.0);
            lab.clear_shots();
            d.spawn_proj(
                red,
                ProjKind::Bullet,
                [40.0 + offset, 40.6, -8.0],
                [0.0, 0.0, speed],
            );
            for _ in 0..6 {
                d.update_projectiles(1.0 / 30.0);
            }
            d.hp(blue) < 100.0
        };
        d.nudge(red, |k| (k.x, k.y, k.z) = (40.0, 40.0, -12.0));
        d.table.lab().clear_trail(blue.id);
        assert!(
            shoot(&mut d, 2.0) && shoot(&mut d, -2.0),
            "the whole body counts"
        );
        assert!(
            !shoot(&mut d, 3.0) && !shoot(&mut d, -3.0),
            "a clear miss stays a miss"
        );
        // Driving along +x at full speed, seen by a shooter who draws it 66 ms late: 1.6
        // units back.
        let now = d.now();
        let mut lab = d.table.lab();
        lab.set_view(red.id, 66.0);
        lab.clear_trail(blue.id);
        for n in (0..net().ticks_in(130.0)).rev() {
            let ms = f64::from(n) * net().tick_ms;
            let x = 40.0 - MAX_SPEED * ms / 1000.0;
            lab.push_trail(blue.id, now - ms, [x, 40.0, 0.0], PI / 2.0);
        }
        assert!(shoot(&mut d, -3.5), "hits where the shooter saw it");
        d.table.lab().set_bot(red.id, true);
        assert!(!shoot(&mut d, -3.5), "bots aim at the present");
        d.table.lab().set_bot(red.id, false);
    });
}

#[test]
fn a_mine_goes_off_when_the_body_touches_it_not_before() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let mut mine = |dx: f64, dz: f64| {
            let now = d.now();
            let mut lab = d.table.lab();
            lab.set_alive(blue.id, true);
            lab.set_hp(blue.id, 100.0);
            lab.clear_traps();
            lab.plant_mine(red.id, [40.0 + dx, 40.0, dz], now);
            d.nudge(blue, |k| {
                (k.x, k.y, k.z, k.yaw) = (40.0, 40.0, 0.0, PI / 2.0)
            });
            d.update_projectiles(1.0 / 30.0);
            !d.alive(blue)
        };
        assert!(mine(2.5, 0.0) && mine(0.0, 1.7));
        assert!(!mine(2.9, 0.0) && !mine(0.0, 2.0));
    });
}

#[test]
fn a_full_speed_ram_shatters_ice_once_across_different_contact_timings() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let (start, z) = Duel::straight(arena);
        // Commands that take the kart up to full speed and through the ice.
        let drive = net().ticks_in(1830.0);
        for i in 0..40 {
            d.put(red, Kart::new(start, 0.0, z, PI / 2.0));
            let ice = start + 20.0 + f64::from(i) * 0.04;
            d.put(blue, Kart::new(ice, 0.0, z, 0.0));
            let now = d.now();
            let mut lab = d.table.lab();
            lab.set_hp(blue.id, 100.0);
            lab.set_alive(blue.id, true);
            lab.freeze(blue.id, 3000.0, now);
            for j in 1..=drive {
                d.input(red, drive * i + j);
                d.tick(1);
            }
            assert_eq!(d.hp(blue), 0.0, "contact offset {i}");
            assert_eq!(d.driver(blue).frozen_until, 0.0);
            let shattered = d.heard(red, "shatter").len();
            assert_eq!(shattered, i as usize + 1, "contact offset {i}");
        }
    });
}
