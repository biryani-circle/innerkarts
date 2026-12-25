//! Commands, queues and the clock, who is in the match, flags and loot.

use innerkarts_sim::arena::{Arena, Spot};
use innerkarts_sim::game::GameConfig;
use innerkarts_sim::kart::Kart;
use innerkarts_sim::net::net;
use innerkarts_sim::physics::{
    ACCELERATION, Input, MAX_SPEED, SPIKY_MULTIPLIER, STAR_MULTIPLIER, step_kart,
};
use innerkarts_sim::rules::{FlagState, Weapon, rules};
use innerkarts_sim::team::Team;
use serde_json::{Value, json};

use super::support::table::{START, Table, in_each_arena};
use super::{AHEAD, Duel, name_of, steps_in};

/// The spot a kart stands on.
fn spot_of(k: &Kart) -> Spot {
    Spot {
        x: k.x,
        z: k.z,
        y: k.y,
    }
}

/// Puts a kart on a spot, as it is (`Object.assign(p.kart, spot)`).
fn stand_on(k: &mut Kart, spot: Spot) {
    (k.x, k.y, k.z) = (spot.x, spot.y, spot.z);
}

#[test]
fn two_clients_only_control_their_own_inputs_with_bounded_queues_and_respawn_isolation() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let start = d.kart(red);
        let q = d.driver(red).spawn_seq;
        // A browser cannot say where its kart is
        let claim = json!({ "t": "st", "q": q, "x": 0, "y": 100, "z": 0, "yaw": 2, "vx": 99, "vz": 99, "bo": 1 });
        d.send(red, claim);
        d.input_with(red, 1, json!({ "steer": null })); // NaN, as JSON writes it
        d.input_with(red, 1, json!({ "q": 0 }));
        d.update(1);
        assert_eq!(d.kart(red), start);

        let queue = net().input_queue;
        for i in 1..=100 {
            d.input_with(red, i, json!({ "throttle": 500 }));
        }
        d.input_with(red, 100, json!({ "throttle": -1 }));
        d.input_with(blue, 1, json!({ "throttle": -1 }));
        d.tick(queue);
        let speed = d.kart(red).speed;
        assert!((speed - ACCELERATION * f64::from(queue) * net().step).abs() < 1e-8);
        assert_eq!(d.kart(blue).speed, -speed);
        assert_eq!(d.snap(red)["ack"], 100);
        assert_eq!(d.snap(blue)["ack"], 1);
        assert_eq!(d.snap_kart(red), d.kart(red));
        d.wait(1300.0);
        assert_eq!(d.kart(red).speed, 0.0, "release stale controls");

        let old = d.driver(red).spawn_seq;
        d.spawn(red);
        d.input_with(red, 101, json!({ "q": old }));
        d.update(1);
        assert_eq!(d.snap(red)["ack"], 0);
        assert_eq!(d.kart(red).speed, 0.0);
    });
}

/// The server's half of "local prediction replays only unacknowledged commands and
/// converges after a delayed correction": the messages a browser sends for eight frames of
/// two steps each move the kart exactly as the same steps move it in the browser.
#[test]
fn commands_sent_a_frame_at_a_time_move_the_kart_as_the_browser_predicted() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let red = d.red;
        let q = d.driver(red).spawn_seq;
        let mut mirror = d.kart(red);
        for frame in 0..8 {
            let steer = if frame < 4 { 0.0 } else { 0.3 };
            let controls = Input {
                throttle: 1.0,
                steer,
            };
            for _ in 0..2 {
                step_kart(arena, &mut mirror, controls, net().step, None);
            }
            let s = 2 * (frame + 1);
            d.send(
                red,
                json!({ "t": "input", "q": q, "s": s, "n": 2, "throttle": 1, "steer": steer }),
            );
            d.update(1);
            assert_eq!(d.snap(red)["ack"], s);
            assert_eq!(d.snap_kart(red), mirror);
        }
        assert_eq!(d.kart(red), mirror);
    });
}

#[test]
fn boost_ice_blocked_inputs_and_the_two_second_thaw_are_enforced_for_human_drivers() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        d.nudge(blue, |k| k.boost_t = 1.2); // boost pad
        d.use_weapon(red, Weapon::Frost);
        d.wait(300.0);
        assert!(d.hp(blue) < 100.0 && d.hp(blue) > 0.0);
        assert_eq!(d.kart(blue).boost_t, 0.0);
        let frozen = d.snap(blue)["frozen"].as_f64().expect("a time");
        assert!(frozen > 1800.0 && frozen <= 2000.0);
        let until = d.driver(blue).frozen_until;
        d.freeze(blue, 2000.0);
        assert_eq!(
            d.driver(blue).frozen_until,
            until,
            "another hit does not make it longer"
        );
        let mut s = 0;
        while d.now() + net().tick_ms < d.driver(blue).frozen_until {
            s += 1;
            d.input(blue, s);
            d.tick(1);
            assert_eq!(d.kart(blue).speed, 0.0);
        }
        d.input(blue, s + 1);
        d.wait(70.0);
        assert!(d.kart(blue).speed > 0.0);
    });
}

/// Red, empty-handed, collects a box where it stands while the dice fall on `v`: what
/// was in it.
fn draw(d: &mut Duel, spot: Spot, v: f64) -> Option<Weapon> {
    let (red, now) = (d.red.id, d.now());
    let mut lab = d.table.lab();
    lab.set_boxes(&[spot]);
    lab.spend(red);
    lab.roll_next(v);
    lab.update_boxes(now);
    lab.driver(red).weapon
}

#[test]
fn weighted_item_intervals_and_a_restricted_two_player_pool_produce_the_expected_pickups() {
    in_each_arena(|arena| {
        // The JavaScript also asks for 'turret' and 'boost', which are no weapons and are
        // dropped by its constructor. A list of weapons cannot hold them.
        let mut d = Duel::with_items(arena, vec![Weapon::Frost, Weapon::Shield]);
        let red = d.red;
        let spot = spot_of(&d.kart(red));
        assert_eq!(draw(&mut d, spot, 0.6), Some(Weapon::Frost));
        assert_eq!(draw(&mut d, spot, 0.63), Some(Weapon::Shield));

        let weapons = &rules().weapons.weapons;
        d.table
            .lab()
            .set_item_pool(weapons.keys().copied().collect());
        let total: f64 = weapons.values().map(|w| w.weight).sum();
        let mut i = 0.0;
        for (name, w) in weapons.iter() {
            for part in [0.05, 0.5, 0.95] {
                assert_eq!(
                    draw(&mut d, spot, (i + w.weight * part) / total),
                    Some(*name)
                );
            }
            i += w.weight;
        }
    });
}

#[test]
fn capture_requires_a_real_server_side_visit_to_both_bases() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        let bases = arena.flag_bases;
        d.nudge(red, |k| stand_on(k, bases.blue));
        d.tick(1);
        assert_eq!(d.driver(red).carrying, Some(Team::Blue));
        let q = d.driver(red).spawn_seq;
        let home = bases.red;
        let claim = json!({ "t": "st", "q": q, "x": home.x, "y": home.y, "z": home.z, "yaw": 0, "vx": 0, "vz": 0 });
        d.send(red, claim);
        d.tick(1);
        assert_eq!(d.table.lab().score().red, 0);
        d.nudge(red, |k| stand_on(k, bases.red));
        d.tick(1);
        assert_eq!(d.table.lab().score().red, 1);
        assert_eq!(d.driver(blue).carrying, None);
    });
}

#[test]
fn a_flag_replaces_the_equipped_weapon_blocks_pickups_and_can_be_handed_off_without_a_stale_press_dropping_it()
 {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let red = d.red;
        let base = arena.flag_bases.blue;
        d.give(red, Weapon::Cannon);
        d.press(red);
        let old = d.driver(red).pickup_id;
        d.nudge(red, |k| stand_on(k, base));
        d.tick(1);
        assert!(!d.driver(red).charging);
        assert_eq!(d.driver(red).weapon, None);
        let here = spot_of(&d.kart(red));
        d.table.lab().set_boxes(&[here]);
        d.send(red, json!({ "t": "fire", "d": 1, "s": 3, "w": old }));
        d.tick(1);
        assert_eq!(d.driver(red).carrying, Some(Team::Blue));
        assert!(d.table.lab().boxes()[0].1, "the box is still there");
        let pickup = d.driver(red).pickup_id;
        d.send(red, json!({ "t": "fire", "d": 1, "s": 4, "w": pickup }));
        // The JavaScript calls `updateFlags(now())` without a time step. Nothing is in
        // the air here for one to move.
        let now = d.now();
        d.table.lab().update_flags(now, 0.0);
        assert_eq!(d.driver(red).carrying, None);
        assert_eq!(d.table.lab().flag(Team::Blue).state, FlagState::Dropped);
        let friend = d.join("Partner", "red");
        d.nudge(friend, |k| stand_on(k, base));
        d.table.lab().update_flags(now, 0.0);
        assert_eq!(d.driver(friend).carrying, Some(Team::Blue));
    });
}

#[test]
fn spiky_boosts_human_driving_and_prediction_only_during_the_five_second_action() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        d.nudge(blue, |k| k.z += 10.0);
        d.use_weapon(red, Weapon::Orbit);
        assert_eq!(d.kart(red).orbit_t, 5.0);
        let predicted = drive_ahead_as_predicted(&mut d, arena);
        assert_eq!(predicted.speed, MAX_SPEED * SPIKY_MULTIPLIER);
        assert_eq!(predicted.boost_t, 0.0);
        d.wait(4800.0);
        assert_eq!(d.kart(red).orbit_t, 0.0);
        assert_eq!(d.driver(red).acting, None);
        d.use_weapon(red, Weapon::Orbit);
        d.reset(red);
        assert_eq!(d.kart(red).orbit_t, 0.0);
        d.spawn(red);
        assert_eq!(d.kart(red).orbit_t, 0.0);
    });
}

#[test]
fn invincibility_is_a_touch_slower_than_spiky_in_prediction_and_on_the_server_and_ends_on_time() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let (red, blue) = (d.red, d.blue);
        d.nudge(blue, |k| k.z += 10.0);
        d.use_weapon(red, Weapon::Shield);
        assert_eq!(d.kart(red).star_t, 5.0);
        let predicted = drive_ahead_as_predicted(&mut d, arena);
        assert!((predicted.speed - MAX_SPEED * STAR_MULTIPLIER).abs() < 1e-9);
        assert_eq!(SPIKY_MULTIPLIER, 1.5);
        assert_eq!(STAR_MULTIPLIER, 1.4625);
        d.wait(4000.0);
        assert_eq!(d.kart(red).star_t, 0.0);
        d.use_weapon(red, Weapon::Shield);
        d.reset(red);
        assert_eq!(d.kart(red).star_t, 0.0);
    });
}

/// Red drives straight ahead for 1.47 s, which is how long top speed takes, an update's
/// worth of commands in each message.
/// After every update its kart is where the browser's physics put it. Returns that kart.
fn drive_ahead_as_predicted(d: &mut Duel, arena: &Arena) -> Kart {
    let red = d.red;
    let every = net().snapshot_every;
    let mut predicted = d.kart(red);
    let mut s = every;
    while s <= steps_in(1.47) {
        d.input_with(red, s, json!({ "n": every }));
        d.update(1);
        for _ in 0..every {
            step_kart(arena, &mut predicted, AHEAD, net().step, None);
        }
        assert_eq!(d.snap_kart(red), predicted);
        s += every;
    }
    predicted
}

#[test]
fn spectators_receive_the_match_without_taking_a_team_slot() {
    in_each_arena(|arena| {
        let config = GameConfig {
            team_size: 2,
            ..GameConfig::default()
        };
        let mut table = Table::new(arena, config);
        let drivers = table.lab().drivers().len();
        let watcher = table.watch();
        assert_eq!(table.inbox(watcher)[0]["id"], 0);
        assert_eq!(table.lab().drivers().len(), drivers);
        table.update(1);
        let snap = table.last_snapshot(watcher);
        assert_eq!(snap["p"].as_array().map(Vec::len), Some(drivers));
        assert_eq!(snap.get("self"), None);
        table.close(watcher);
        table.clear_inbox(watcher);
        table.update(1);
        assert!(table.inbox(watcher).is_empty());
    });
}

#[test]
fn only_a_super_user_with_the_password_can_take_any_weapon() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let mut join = |name: &str, password: &str, nick: &str| {
            let login = json!({ "name": name, "password": password });
            d.table
                .join_with(json!({ "t": "join", "name": nick, "team": "auto", "login": login }))
        };
        let boss = join("Super User", "super user", "Speedy");
        let fake = join("super user", "guess", "super user");
        let other = join("Racer", "super user", "Racer");
        let weapons = &rules().weapons;
        for &w in &weapons.weapon_list {
            for p in [boss, fake, other] {
                d.send(p, json!({ "t": "give", "w": name_of(w) }));
            }
            assert_eq!(d.driver(boss).weapon, Some(w));
            assert_eq!(d.driver(boss).ammo, weapons.spec(w).count);
            assert_eq!(d.driver(fake).weapon, None);
            assert_eq!(d.driver(other).weapon, None);
        }
        // Everyone sees the nickname, never the login name, and a bare name unlocks nothing
        let names = [boss, fake, other].map(|p| d.driver(p).name);
        assert_eq!(names, ["Speedy", "Racer", "Racer"]);
        let sent: Vec<String> = [boss, fake, other]
            .iter()
            .flat_map(|p| d.table.inbox(p.conn))
            .map(|m| m.to_string().to_lowercase())
            .collect();
        assert!(sent.iter().any(|m| m.contains("speedy")));
        assert!(
            !sent
                .iter()
                .any(|m| m.contains("superuser") || m.contains("super user"))
        );
        // No login at all, an empty one, one that is only a name, one without a name
        let logins = [
            None,
            Some(Value::Null),
            Some(json!("super user")),
            Some(json!({})),
        ];
        for login in logins {
            let mut message = json!({ "t": "join", "name": "super user", "team": "auto" });
            if let Some(login) = login {
                message["login"] = login;
            }
            let p = d.table.join_with(message);
            assert!(!d.driver(p).super_user);
        }
        for w in ["nope", "constructor"] {
            d.send(boss, json!({ "t": "give", "w": w }));
        }
        d.send(boss, json!({ "t": "give" }));
        assert_eq!(d.driver(boss).weapon, weapons.weapon_list.last().copied());
    });
}

#[test]
fn a_late_command_is_skipped_once_its_time_was_already_covered_so_input_delay_cannot_build_up() {
    in_each_arena(|arena| {
        let mut d = Duel::new(arena);
        let red = d.red;
        d.input(red, 1);
        d.tick(1);
        d.tick(3); // three commands are late
        for s in [2, 3, 4, 5] {
            d.input(red, s);
        }
        d.tick(1);
        assert_eq!(d.driver(red).ack, 5.0);
        assert_eq!(d.driver(red).queued, 0);
    });
}

#[test]
fn uneven_timers_do_not_make_karts_speed_up_and_slow_down() {
    in_each_arena(|arena| {
        let mut table = Table::plain(arena);
        let red = table.join("red");
        let (tick_ms, snapshot_ms) = (net().tick_ms, net().snapshot_ms);
        // Ten seconds of ticks that only ever run when a 15.6 ms timer fires
        for i in 0..net().ticks_in(10000.0) {
            table.now = START + (f64::from(i + 1) * tick_ms / 15.6).ceil() * 15.6;
            table.game.tick(table.now);
            table.pump();
        }
        let snapshots = table.got(red.conn, "s");
        let times: Vec<f64> = snapshots.iter().filter_map(|s| s["st"].as_f64()).collect();
        assert!(times.len() > 600);
        for pair in times.windows(2) {
            let gap = pair[1] - pair[0];
            assert!((gap - snapshot_ms).abs() < 1.0, "gap {gap}");
        }
        let last = times[times.len() - 1];
        assert!(
            (last - table.now).abs() < 20.0,
            "and still follows the real clock"
        );
    });
}
