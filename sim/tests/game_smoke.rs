//! The table itself: that a game can be set up, driven and read the way the ported tests
//! do it. The tests of the game's rules are in the `game_*.rs` files next to this one.

mod support;

use innerkarts_sim::rules::Weapon;
use serde_json::json;
use support::table::{Table, in_each_arena};

#[test]
fn two_drivers_join_drive_and_see_each_other() {
    in_each_arena(|arena| {
        let mut table = Table::plain(arena);
        let (red, blue) = (table.join("red"), table.join("blue"));
        assert_eq!(table.got(red.conn, "welcome")[0]["team"], "red");
        assert_eq!(table.got(blue.conn, "respawn").len(), 1);
        let before = table.lab().kart(red.id).clone();
        for s in 1..=64 {
            table.send(
                red.conn,
                json!({ "t": "input", "q": 1, "s": s, "throttle": 1, "steer": 0 }),
            );
            table.tick(1);
        }
        let after = table.lab().kart(red.id).clone();
        assert!(
            (after.x - before.x).hypot(after.z - before.z) > 1.0,
            "the kart drove"
        );
        let seen = table.last_snapshot(blue.conn);
        assert_eq!(seen["p"].as_array().map(Vec::len), Some(2));
        assert_eq!(seen["self"]["ack"], 0);
        assert_eq!(table.last_snapshot(red.conn)["self"]["ack"], 64);
    });
}

#[test]
fn a_weapon_handed_over_in_the_lab_fires_through_the_socket() {
    in_each_arena(|arena| {
        let mut table = Table::plain(arena);
        let red = table.join("red");
        let now = table.now;
        table.lab().give_weapon(red.id, Weapon::Rocket, now);
        let pickup = table.lab().driver(red.id).pickup_id;
        table.send(
            red.conn,
            json!({ "t": "fire", "d": 1, "s": 1, "w": pickup }),
        );
        assert_eq!(table.lab().shots().len(), 3);
        assert_eq!(table.lab().driver(red.id).weapon, None);
    });
}
