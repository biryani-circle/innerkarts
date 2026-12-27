//! The rules that came with the Molotov, the Power Punch, the proximity Lob-Grenuke, the
//! super user's enemies and the Randomizer.
//!
//! These are this port's own checks of the pieces that are easy to get wrong, each held to
//! what `server/game.js` does in seconds. The JavaScript's own tests of these rules
//! (`newweapons.test.js`, `randomizer.test.js`) are ported in `game_newweapons.rs` and
//! `game_randomizer.rs`, which leave out the few that are here with all they assert.

use std::f64::consts::PI;

use innerkarts_sim::game::GameConfig;
use innerkarts_sim::kart::Kart;
use innerkarts_sim::mixes::{Hit, mixes, mixes_of};
use innerkarts_sim::net::net;
use innerkarts_sim::rules::{ProjKind, Weapon, rules};
use innerkarts_sim::setup::Level;
use innerkarts_sim::team::Team;
use innerkarts_sim::weapons::KART_LENGTH;
use serde_json::json;

use super::Duel;
use super::support::table::{Table, in_each_arena};

const EAST: f64 = PI / 2.0;

/// Red far behind and blue standing in the middle of a fire of red's.
fn in_a_fire(d: &mut Duel) -> (f64, f64) {
    let (red, blue) = (d.red, d.blue);
    let Kart { x, z, .. } = d.kart(red);
    d.put(red, Kart::new(x - 30.0, 0.0, z, EAST));
    d.put(blue, Kart::new(x, 0.0, z, EAST));
    let now = d.now();
    d.table.lab().ignite(red.id, [x, 0.0, z], now);
    (x, z)
}

#[test]
fn standing_in_fire_hurts_faster_and_faster_until_it_kills() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        in_a_fire(&mut d);
        let from = d.now();
        let (mut hits, mut hp) = (Vec::new(), 100.0);
        while d.alive(blue) && hits.len() < 20 {
            d.tick(1);
            let left = d.hp(blue);
            if left != hp {
                hits.push(d.now() - from);
                if d.alive(blue) {
                    assert_eq!(hp - left, 20.0);
                }
                hp = left;
            }
        }
        assert_eq!(hits.len(), 5, "{hits:?}");
        assert!(hits[1] - hits[0] > 1.8 * (hits[4] - hits[3]), "{hits:?}");
        assert!(hits[4] > 2350.0 && hits[4] < 2550.0, "{hits:?}");
        assert_eq!(d.driver(red).kills, 1);
        d.tick(net().snapshot_every);
        let wreck = d.heard(blue, "kill");
        assert_eq!(wreck[0]["how"], "molotov");
    });
}

#[test]
fn fires_spare_friends_and_small_ones_burn_as_one() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let (x, z) = in_a_fire(&mut d);
        // Red drives through its own fire and nothing happens to it.
        d.put(red, Kart::new(x, 0.0, z + 1.0, EAST));
        d.wait(1000.0);
        assert_eq!(d.hp(red), 100.0);
        assert!(d.hp(blue) < 100.0);
        // Three of the Randomizer's small fires on one spot burn like one of them.
        let dies_in = |d: &mut Duel, count: usize| {
            d.table.lab().clear_fires();
            d.heal(blue);
            d.table.lab().forget_burn(blue.id);
            d.put(red, Kart::new(x - 30.0, 0.0, z, EAST));
            d.put(blue, Kart::new(x, 0.0, z, EAST));
            let now = d.now();
            for _ in 0..count {
                d.table.lab().unleash(red.id, Hit::Fire, [x, 0.0, z], now);
            }
            let fires = d.table.lab().fires();
            assert!(fires.len() == count && fires.iter().all(|f| f.size == 0.5));
            let mut ticks = 0;
            while d.alive(blue) && ticks < 2000 {
                d.put(blue, Kart::new(x, 0.0, z, EAST));
                d.tick(1);
                ticks += 1;
            }
            ticks
        };
        let one = dies_in(&mut d, 1);
        assert!(one < 2000, "a small fire kills too");
        assert_eq!(dies_in(&mut d, 3), one);
    });
}

#[test]
fn a_punched_kart_flies_far_and_takes_no_damage_in_the_open() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let Kart { x, z, .. } = d.kart(red);
        d.put(blue, Kart::new(x + 7.0, 0.0, z, 0.0));
        d.use_weapon(red, Weapon::Powerpunch);
        assert_eq!(d.driver(red).weapon, None, "spent at once");
        d.wait(133.0);
        let flying = d.kart(blue);
        assert!(flying.slide_t > 0.0 && d.driver(blue).flying);
        let told = d.table.got(blue.conn, "punch");
        assert_eq!(told.len(), 1);
        assert_eq!(told[0]["yaw"].as_f64(), Some(EAST));
        assert_eq!(told[0]["power"], 1);
        assert_eq!(d.table.got(red.conn, "punch").len(), 0);
        let slams = d.heard(blue, "slam");
        assert_eq!(slams.len(), 1);
        assert_eq!(
            (&slams[0]["p"], &slams[0]["v"]),
            (&json!(red.id), &json!(blue.id))
        );
        assert!(slams[0].get("c").is_none(), "no combo yet");
        assert_eq!(d.heard(blue, "punch").len(), 1);
        assert_eq!(d.hp(blue), 100.0, "the punch itself costs nothing");
        d.wait(2000.0);
        if d.alive(blue) {
            assert!(d.kart(blue).x - x > 20.0, "{}", d.kart(blue).x - x);
            assert!(!d.driver(blue).flying, "at rest again");
        }
    });
}

#[test]
fn no_punch_on_friends_or_on_invincible_karts() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let Kart { x, z, .. } = d.kart(red);
        let friend = d.join("Partner", "red");
        d.put(friend, Kart::new(x + 6.0, 0.0, z + 1.0, 0.0));
        d.put(blue, Kart::new(x + 6.0, 0.0, z - 1.5, 0.0));
        let now = d.now();
        d.table.lab().set_shield_until(blue.id, now + 5000.0);
        d.table.lab().set_shield_until(friend.id, 0.0);
        d.table.lab().punch(red.id, now);
        d.wait(400.0);
        assert!(d.heard(red, "slam").is_empty());
        assert_eq!(d.kart(friend).slide_t, 0.0);
        d.table.lab().set_shield_until(blue.id, 0.0);
        let now = d.now();
        d.table.lab().punch(red.id, now);
        d.wait(400.0);
        assert_eq!(d.heard(red, "slam").len(), 1);
    });
}

/// Stormspire has a high wall at x = 103 to punch a kart into. `room` is from the kart's
/// nose to the wall.
#[test]
fn a_punch_into_a_wall_right_behind_wrecks_and_from_further_away_it_only_hurts() {
    let arena = innerkarts_sim::arena::Arena::named("stormspire").expect("an arena");
    let mut d = Duel::new(arena);
    let (red, blue) = (d.red, d.blue);
    let hit = |d: &mut Duel, room: f64| {
        let (x, z) = (103.0 - 2.15 - room, 12.0);
        d.heal(blue);
        d.table.lab().rest(blue.id);
        d.table.lab().rest(red.id);
        d.put(blue, Kart::new(x, 0.0, z, EAST));
        d.put(red, Kart::new(x - (KART_LENGTH + 1.0), 0.0, z, EAST));
        let now = d.now();
        d.table.lab().punch(red.id, now);
        for _ in 0..net().ticks_in(1000.0) {
            d.tick(1);
            if !d.alive(blue) {
                return 100.0;
            }
        }
        100.0 - d.hp(blue)
    };
    assert_eq!(hit(&mut d, 0.2), 100.0);
    assert_eq!(hit(&mut d, 3.0), 100.0);
    let wrecks = d.heard(red, "kill");
    assert!(
        wrecks
            .iter()
            .all(|e| e["how"] == "powerpunch" && e["a"] == red.id)
    );
    // Further away the kart has lost force by the time it gets there.
    let (near, far) = (hit(&mut d, 12.0), hit(&mut d, 20.0));
    assert!(near < 100.0 && near > 50.0, "{near}");
    assert!(far < near && far > 0.0, "{near} {far}");
}

#[test]
fn a_punched_kart_knocks_away_the_enemies_it_slams_into_one_after_another_but_nobody_else() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let more = [d.join("Second", "blue"), d.join("Third", "blue")];
        let mate = d.join("Partner", "red");
        // Whatever sides they were given to keep the teams even.
        let mut lab = d.table.lab();
        lab.set_team(more[0].id, Team::Blue);
        lab.set_team(more[1].id, Team::Blue);
        lab.set_team(mate.id, Team::Red);
        let (x, z) = match arena.name.as_str() {
            "showdown" => (82.0, -44.0),
            _ => (62.0, 0.0),
        };
        // Three in a line east of red, the last of them `last`.
        let line = |d: &mut Duel, gap: f64, last: super::Seat| {
            for seat in [red, blue, more[0], more[1], mate] {
                d.heal(seat);
                d.table.lab().set_hp(seat.id, 1000.0);
                d.table.lab().rest(seat.id);
                d.put(seat, Kart::new(x, 0.0, z + 40.0, 0.0));
            }
            d.put(red, Kart::new(x - 8.0, 0.0, z, EAST));
            for (i, seat) in [blue, more[0], last].into_iter().enumerate() {
                d.put(seat, Kart::new(x + gap * i as f64, 0.0, z, EAST));
            }
            let now = d.now();
            d.table.lab().punch(red.id, now);
        };
        // The first of these is hit in passing, below the flying kart.
        for gap in [5.0, 7.0] {
            line(&mut d, gap, more[1]);
            let mut top = [0.0_f64; 3];
            for _ in 0..net().ticks_in(670.0) {
                d.tick(1);
                for (n, seat) in [blue, more[0], more[1]].into_iter().enumerate() {
                    let k = d.kart(seat);
                    top[n] = top[n].max(k.vx.hypot(k.vz));
                }
            }
            assert!(
                top[0] > 60.0 && top[1] > 30.0 && top[2] > 20.0,
                "{gap}: {top:?}"
            );
            let hp = [blue, more[0], more[1]].map(|seat| d.hp(seat));
            assert!(
                hp.iter().all(|hp| *hp < 1000.0),
                "{gap}: the crash hurts both: {hp:?} {top:?}"
            );
        }
        // The puncher's own team and an invincible kart are only bumped.
        line(&mut d, 7.0, mate);
        let now = d.now();
        d.table.lab().set_shield_until(more[0].id, now + 5000.0);
        d.wait(670.0);
        assert_eq!(d.kart(more[0]).slide_t, 0.0);
        assert!(!d.driver(more[0]).flying && !d.driver(mate).flying);
        assert_eq!(d.hp(mate), 1000.0);
    });
}

#[test]
fn a_kart_driving_past_a_lob_grenuke_makes_it_beep_and_it_goes_off_a_moment_later() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let Kart { x, z, .. } = d.kart(red);
        d.put(blue, Kart::new(x - 40.0, 0.0, z, EAST));
        let now = d.now();
        d.table
            .lab()
            .unleash(red.id, Hit::Lay, [x + 20.0, 0.0, z], now);
        let bomb = d.shots()[0];
        assert!(bomb.stuck && bomb.free && bomb.trip_at.is_none());
        // Past it at full speed, 5 to the side: outside the lethal core, inside the circle.
        let mut at = x + 6.0;
        let mut tripped = None;
        while let Some(bomb) = d.shots().first().copied() {
            let driving = Kart {
                vx: 24.0,
                speed: 24.0,
                ..Kart::new(at, 0.0, z + 5.0, EAST)
            };
            d.put(blue, driving);
            d.tick(1);
            at += 24.0 * net().step;
            if tripped.is_none() && bomb.trip_at.is_some() {
                tripped = Some(d.now());
            }
            assert!(at < x + 60.0, "it never went off");
        }
        let after = d.now() - tripped.expect("it beeped");
        let trip_ms = rules().weapons.sticky.trip_ms;
        assert!(after >= trip_ms - 10.0 && after < trip_ms + 90.0, "{after}");
        assert!(d.alive(blue) && d.hp(blue) < 100.0);
        assert_eq!(d.heard(blue, "trip").len(), 1, "one beep");
    });
}

#[test]
fn a_super_user_puts_enemies_on_the_track_and_they_leave_with_them() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let Kart { x, z, .. } = d.kart(red);
        d.put(blue, Kart::new(x - 12.0, 0.0, z, 0.0));
        let dummies = |d: &mut Duel| -> Vec<u32> {
            let lab = d.table.lab();
            let all = lab.drivers().into_iter();
            all.filter(|id| lab.driver(*id).dummy.is_some()).collect()
        };
        d.send(red, json!({ "t": "dummy" }));
        assert!(dummies(&mut d).is_empty(), "not for everyone");
        d.table.lab().set_super_user(red.id, true);
        d.send(red, json!({ "t": "dummy", "k": "nope" }));
        d.send(red, json!({ "t": "dummy", "k": 5 }));
        assert!(dummies(&mut d).is_empty(), "no such kind");
        d.send(red, json!({ "t": "dummy" }));
        let first = dummies(&mut d)[0];
        let p = d.table.lab().driver(first);
        assert_eq!(
            (p.team.name(), p.name.as_str(), p.bot),
            ("blue", "Dummy", true)
        );
        assert_eq!(p.dummy, Some(red.id));
        let ahead = d.table.lab().kart(first).x - x;
        assert!((ahead - 1.5 * KART_LENGTH).abs() < 1e-9, "bumper to bumper");
        d.wait(2000.0);
        let k = d.table.lab().kart(first).clone();
        assert!(
            (k.x - x - 1.5 * KART_LENGTH).hypot(k.z - z) < 0.1,
            "stands still"
        );
        assert!(p.alive && d.table.lab().driver(first).weapon.is_none());
        // The next one lines up behind the first.
        d.send(red, json!({ "t": "dummy", "k": "still" }));
        let both = dummies(&mut d);
        assert_eq!(both.len(), 2);
        assert!(d.table.lab().kart(both[1]).x - k.x > KART_LENGTH);
        // A wrecked one is gone for good.
        let now = d.now();
        d.table.lab().kill(
            both[1],
            Some(red.id),
            innerkarts_sim::game::Cause::Rocket,
            now,
        );
        assert_eq!(d.driver(red).kills, 1);
        d.wait(5000.0);
        assert_eq!(dummies(&mut d), [first]);
        // Never more than eight, and none left behind by a super user who quits.
        for i in 0..12 {
            d.put(red, Kart::new(x - 8.0, 0.0, z, f64::from(i) * 0.52));
            d.send(red, json!({ "t": "dummy" }));
        }
        let count = dummies(&mut d).len();
        assert!(count > 2 && count <= 8, "{count}");
        d.table.close(red.conn);
        assert!(dummies(&mut d).is_empty());
    });
}

#[test]
fn a_drive_dummy_keeps_its_direction_and_a_chaser_comes_after_its_owner_unarmed() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let Kart { x, z, .. } = d.kart(red);
        d.put(blue, Kart::new(x - 40.0, 0.0, z, 0.0));
        d.table.lab().set_super_user(red.id, true);
        d.put(red, Kart::new(x - 6.0, 0.0, z, EAST));
        d.send(red, json!({ "t": "dummy", "k": "drive" }));
        let driver = *d.table.lab().drivers().last().expect("a dummy");
        let from = d.table.lab().kart(driver).x;
        d.wait(400.0);
        d.table.lab().kart_mut(driver).yaw += 0.6; // a knock
        d.wait(600.0);
        let k = d.table.lab().kart(driver).clone();
        assert!(
            k.x - from > 4.0 && (k.yaw.sin() - 1.0).abs() < 0.02,
            "{k:?}"
        );
        let now = d.now();
        d.table.lab().remove_player(driver, now);

        d.put(red, Kart::new(x, 0.0, z, EAST));
        d.send(red, json!({ "t": "dummy", "k": "chase" }));
        let chaser = *d.table.lab().drivers().last().expect("a dummy");
        assert_eq!(d.table.lab().driver(chaser).name, "Chaser");
        let style = d
            .table
            .lab()
            .brain(chaser)
            .map(|brain| brain.style().label());
        assert_eq!(style, Some("All-rounder"));
        d.nudge(red, |k| k.x -= 12.0); // it has to turn round
        let mut near = false;
        for _ in 0..net().ticks_in(15000.0) {
            d.tick(1);
            let (me, it) = (d.kart(red), d.table.lab().kart(chaser).clone());
            near |= (me.x - it.x).hypot(me.z - it.z) < 5.0;
            let p = d.table.lab().driver(chaser);
            assert!(p.weapon.is_none() && !p.charging);
        }
        assert!(near, "it reached its owner");
        assert_eq!(d.hp(red), 100.0, "and never hurt them");
    });
}

#[test]
fn a_super_user_can_kick_every_bot_and_they_come_back_when_asked_or_when_the_super_user_leaves() {
    in_each_arena(|arena| {
        let config = GameConfig {
            team_size: 3,
            ..GameConfig::default().with_bot_level(Level::Easy)
        };
        let mut table = Table::new(arena, config);
        let (p, q) = (table.join("red"), table.join("blue"));
        let bots = |table: &mut Table| {
            let lab = table.lab();
            let all = lab.drivers().into_iter();
            all.filter(|id| lab.driver(*id).bot).count()
        };
        assert_eq!(bots(&mut table), 4);
        table.send(q.conn, json!({ "t": "bots" }));
        assert_eq!(bots(&mut table), 4, "not for everyone");
        let (x, z) = Duel::straight(arena);
        let mut lab = table.lab();
        lab.set_super_user(p.id, true);
        lab.put(p.id, Kart::new(x, 0.0, z, EAST));
        table.send(p.conn, json!({ "t": "dummy", "k": "chase" }));
        assert_eq!(bots(&mut table), 5);
        table.send(p.conn, json!({ "t": "bots" }));
        assert_eq!(bots(&mut table), 0);
        assert_eq!(
            table.got(p.conn, "bots").last().map(|m| &m["kicked"]),
            Some(&json!(true))
        );
        table.wait(6000.0);
        let now = table.now;
        table.game.reset_match(now);
        table.wait(6000.0);
        assert_eq!(bots(&mut table), 0, "they stay away");
        assert_eq!(table.lab().phase(), innerkarts_sim::rules::Phase::Playing);
        table.lab().put(p.id, Kart::new(x, 0.0, z, EAST));
        table.send(p.conn, json!({ "t": "dummy", "k": "still" }));
        assert_eq!(bots(&mut table), 1);
        table.send(p.conn, json!({ "t": "bots" }));
        assert_eq!(
            bots(&mut table),
            5,
            "the usual four are back, the spawned one stays"
        );
        assert_eq!(
            table.got(p.conn, "bots").last().map(|m| &m["kicked"]),
            Some(&json!(false))
        );
        table.send(p.conn, json!({ "t": "bots" }));
        assert_eq!(bots(&mut table), 0);
        table.close(p.conn);
        assert_eq!(bots(&mut table), 5, "and a bot takes the super user's seat");
    });
}

#[test]
fn only_a_randomizer_game_mixes_its_weapons_and_only_their_owner_is_told() {
    in_each_arena(|arena| {
        for random in [false, true] {
            let config = GameConfig {
                bots: false,
                random,
                ..GameConfig::default()
            };
            let mut table = Table::new(arena, config);
            let (red, blue) = (table.join("red"), table.join("blue"));
            // Nobody holds anything from the box they were put down on.
            let mut lab = table.lab();
            lab.clear_boxes();
            lab.spend(red.id);
            lab.spend(blue.id);
            let welcome = table.got(red.conn, "welcome")[0].clone();
            assert_eq!(welcome["random"], random);
            assert_eq!(welcome["capLimit"], 10);
            let now = table.now;
            table.lab().give_loot(red.id, Weapon::Orbit, now);
            table.update(1);
            let mix = table.lab().driver(red.id).mix;
            let own = &table.last_snapshot(red.conn)["self"];
            let seen = table.last_snapshot(blue.conn);
            let row = seen["p"].as_array().expect("karts")[0]
                .as_array()
                .expect("a row");
            assert!(
                seen["self"].get("mix").is_none(),
                "nobody else is told: {seen}"
            );
            assert!(seen["tl"].is_null(), "no time limit");
            assert_eq!(seen["h"], json!([]));
            if random {
                let key = mix.expect("a mix");
                assert_eq!(own["mix"], key);
                let place = mixes_of(Weapon::Orbit).iter().position(|m| m.key == key);
                assert_eq!(row.len(), 14);
                assert_eq!(row[12], 0, "no ball has gone off");
                assert_eq!(row[13].as_u64(), place.map(|place| place as u64 + 1));
            } else {
                assert!(mix.is_none() && own.get("mix").is_none());
                assert_eq!(row.len(), 12);
            }
        }
    });
}

/// Red 12 behind blue, both facing east, on open ground.
fn mixing(arena: &'static innerkarts_sim::arena::Arena) -> Duel {
    let mut d = Duel::new(arena);
    let (x, z) = match arena.name.as_str() {
        "showdown" => (60.0, 48.0),
        _ => (44.0, -48.0),
    };
    let y = arena.surfaces.ground_at(x, z, 20.0);
    d.put(d.red, Kart::new(x - 12.0, y, z, EAST));
    d.put(d.blue, Kart::new(x, y, z, EAST));
    d
}

#[test]
fn a_triple_slash_cuts_three_times_then_it_is_gone() {
    in_each_arena(|arena| {
        let mut d = mixing(arena);
        let (red, blue) = (d.red, d.blue);
        let now = d.now();
        d.table
            .lab()
            .give_mixed(red.id, Weapon::Slash, "triple", now - 300.0);
        assert_eq!(d.driver(red).ammo, 3);
        let press = |d: &mut Duel| {
            let p = d.driver(red);
            let fire = json!({ "t": "fire", "d": 1, "s": p.last_seq + 1.0, "w": p.pickup_id });
            d.send(red, fire);
            d.wait(400.0);
            let p = d.driver(red);
            (p.weapon, p.mix, p.ammo)
        };
        assert_eq!(press(&mut d), (Some(Weapon::Slash), Some("triple"), 2));
        assert!(!d.alive(blue), "the first one cut it");
        assert_eq!(press(&mut d), (Some(Weapon::Slash), Some("triple"), 1));
        assert_eq!(press(&mut d), (None, None, 0));
    });
}

#[test]
fn the_airstrike_cannon_bombs_a_line_and_the_grenuke_cannon_throws_real_lob_grenukes() {
    in_each_arena(|arena| {
        let mut d = mixing(arena);
        let red = d.red;
        let blue = d.blue;
        d.nudge(blue, |k| k.z += 60.0);
        let x = d.kart(red).x;
        let now = d.now();
        d.table
            .lab()
            .give_mixed(red.id, Weapon::Cannon, "strike", now);
        d.press(red);
        let now = d.now();
        d.table.lab().throw_lob(red.id, 0.4, now);
        assert!(d.shots().is_empty(), "nothing is thrown");
        assert_eq!(d.table.lab().barrages(), 4);
        d.tick(net().snapshot_every);
        let strikes = d.heard(red, "strike");
        let at: Vec<f64> = strikes.iter().filter_map(|e| e["x"].as_f64()).collect();
        assert!(
            at.len() == 4 && at[0] > x && at.windows(2).all(|w| w[1] > w[0]),
            "{at:?}"
        );
        assert!(
            strikes
                .iter()
                .all(|e| e["r"] == mixes().small_strike.radius && e["tm"] == 0)
        );

        let now = d.now();
        d.table.lab().give_mixed(red.id, Weapon::Cannon, "lay", now);
        d.press(red);
        let now = d.now();
        d.table.lab().throw_lob(red.id, 0.4, now);
        d.wait(600.0);
        let shots = d.shots();
        assert_eq!(shots.len(), 4);
        assert!(
            shots
                .iter()
                .all(|s| s.kind == ProjKind::Sticky && s.fx.is_none())
        );
    });
}

#[test]
fn a_frost_molotov_gives_frostbite_at_once_then_freezes_whoever_stays_until_it_is_gone() {
    in_each_arena(|arena| {
        let mut d = mixing(arena);
        let (red, blue) = (d.red, d.blue);
        let k = d.kart(blue);
        let now = d.now();
        d.table
            .lab()
            .unleash(red.id, Hit::Ice, [k.x, k.y, k.z], now);
        let pool = d.table.lab().fires()[0];
        assert!(pool.ice && pool.until == now + mixes().ice_pool.ms);
        d.wait(100.0);
        assert!(d.kart(blue).cold_t > 0.0 && d.driver(blue).frozen_until <= d.now());
        let rows = d.table.last_snapshot(red.conn)["p"]
            .as_array()
            .expect("karts");
        let own = rows.iter().find(|row| row[0] == blue.id).expect("its row");
        assert_eq!(own[6].as_u64().map(|fl| fl & 512), Some(512), "seen cold");
        d.wait(670.0);
        assert!((d.driver(blue).frozen_until - pool.until).abs() < 50.0);
        assert_eq!(d.hp(blue), 100.0);
        assert_eq!(d.heard(red, "cold").len(), 1);
        let freeze = d.heard(red, "freeze");
        assert!(
            freeze[0]["d"].as_f64().is_some_and(|ms| ms > 3000.0),
            "{freeze:?}"
        );
        d.wait(mixes().ice_pool.ms);
        assert!(d.driver(blue).frozen_until <= d.now() && d.kart(blue).cold_t > 0.0);
        assert!(d.table.lab().fires().is_empty());
        assert_eq!(d.kart(red).cold_t, 0.0);
    });
}

#[test]
fn nothing_hits_a_driver_whose_slash_only_waits_for_the_drive_commands_before_it() {
    in_each_arena(|arena| {
        let mut d = mixing(arena);
        let (red, blue) = (d.red, d.blue);
        d.nudge(blue, |k| k.z += 40.0);
        let now = d.now();
        d.table
            .lab()
            .give_weapon(red.id, Weapon::Slash, now - 300.0);
        // Nine commands are on their way, and the press says it comes after them.
        d.input_with(red, 9, json!({ "n": 9 }));
        let pickup = d.driver(red).pickup_id;
        d.send(
            red,
            json!({ "t": "fire", "d": 1, "s": 1, "w": pickup, "i": 9 }),
        );
        assert_eq!(d.driver(red).weapon, Some(Weapon::Slash), "it waits");
        let now = d.now();
        d.table.lab().damage(
            red.id,
            100.0,
            blue.id,
            innerkarts_sim::game::Cause::Rocket,
            now,
        );
        assert_eq!(d.hp(red), 100.0, "already gone");
        d.wait(530.0);
        assert_eq!(d.driver(red).weapon, None);
        let now = d.now();
        d.table.lab().damage(
            red.id,
            100.0,
            blue.id,
            innerkarts_sim::game::Cause::Rocket,
            now,
        );
        assert!(!d.alive(red));
    });
}

#[test]
fn thirty_bots_all_get_a_name_and_their_own_place_to_start() {
    in_each_arena(|arena| {
        let config = GameConfig {
            bot_count: Some(30),
            ..GameConfig::default().with_bot_level(Level::Easy)
        };
        let mut table = Table::new(arena, config);
        table.join("red");
        let lab = table.lab();
        let all: Vec<_> = lab.drivers().into_iter().map(|id| lab.driver(id)).collect();
        let bots: Vec<_> = all.iter().filter(|p| p.bot).collect();
        assert_eq!(bots.len(), 30);
        // Of all 31, the human among them.
        let red = all.iter().filter(|p| p.team == Team::Red).count();
        assert!(red == 15 || red == 16, "{red}");
        let mut names: Vec<&str> = all.iter().map(|p| p.name.as_str()).collect();
        names.sort_unstable();
        names.dedup();
        assert!(names.len() == 31 && names.iter().all(|name| !name.starts_with("Bot")));
        let karts: Vec<Kart> = all.iter().map(|p| lab.kart(p.id).clone()).collect();
        for (i, k) in karts.iter().enumerate() {
            let ground = arena.surfaces.ground_at(k.x, k.z, k.y + 1.0);
            assert!(!arena.surfaces.blocked(k.x, k.z, k.y, Some(k.yaw)) && ground == k.y);
            for other in &karts[..i] {
                let apart = (k.x - other.x).hypot(k.z - other.z);
                assert!(apart > 2.6, "{apart}");
            }
        }
    });
}

#[test]
fn a_thousand_bots_can_play() {
    in_each_arena(|arena| {
        let config = GameConfig {
            bot_count: Some(1000),
            random: true,
            trained_bots: true,
            always_run: true,
            ..GameConfig::default()
        };
        let mut table = Table::seeded(arena, config, 5);
        table.wait(8_000.0);
        let lab = table.lab();
        assert_eq!(lab.drivers().len(), 1000);
        let mut alive = 0;
        for id in lab.drivers() {
            let (p, k) = (lab.driver(id), lab.kart(id));
            assert!(
                [k.x, k.y, k.z, k.yaw, k.vx, k.vy, k.vz]
                    .iter()
                    .all(|v| v.is_finite())
            );
            alive += u32::from(p.alive);
        }
        assert!(alive > 300, "{alive}");
    });
}

#[test]
fn thirty_bots_play_the_randomizer_without_trouble() {
    in_each_arena(|arena| {
        let config = GameConfig {
            bot_count: Some(30),
            random: true,
            always_run: true,
            ..GameConfig::default()
        };
        let mut table = Table::seeded(arena, config, 5);
        table.wait(60_000.0);
        let lab = table.lab();
        assert!(lab.shots().len() < 400 && lab.fires().len() < 60);
        let mut kills = 0;
        for id in lab.drivers() {
            let (p, k) = (lab.driver(id), lab.kart(id));
            let numbers = [k.x, k.y, k.z, k.yaw, k.vx, k.vy, k.vz, p.hp];
            assert!(numbers.iter().all(|v| v.is_finite()), "{} {k:?}", p.name);
            kills += p.kills;
        }
        assert!(kills > 5, "{kills}");
    });
}
