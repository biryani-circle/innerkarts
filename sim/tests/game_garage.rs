//! Liveries and emotes, as the server handles them: a port of the server's part of
//! `tests/garage.test.js`.
//!
//! Left out:
//! * "garage accepts only fixed-size pixel data and known options" makes no `Game`: it
//!   tests `cleanLook` of `shared/garage.js`, which `rules.rs` replays against the
//!   JavaScript.
//! * "every part has a model, and every preset uses parts that exist" and "identical karts
//!   share a model, and it is freed with the last of them" test the browser's models
//!   (`public/js/kart.js`, `public/js/kart-parts.js`).

mod support;

use innerkarts_sim::game::{Cause, Event};
use innerkarts_sim::garage::preset_look;
use innerkarts_sim::rules::{Weapon, rules};
use serde_json::{Value, json};
use support::table::{Table, in_each_arena};

/// A decal of white pixels, in base64 (`Buffer.alloc(DECAL_SIZE * DECAL_SIZE * 4, 255)`).
fn image() -> String {
    let side = rules().garage.decal_size as usize;
    // Three bytes of 255 are four slashes.
    "/".repeat(side * side * 4 / 3 * 4)
}

/// The Pizza Night kart, wrapped in that picture.
fn look() -> Value {
    let mut look = serde_json::to_value(preset_look("Pizza Night")).expect("a look as JSON");
    look["mode"] = json!("wrap");
    look["image"] = json!(image());
    look
}

#[test]
fn new_and_existing_drivers_and_spectators_get_liveries_once_outside_snapshots() {
    in_each_arena(|arena| {
        let mut table = Table::plain(arena);
        let first =
            table.join_with(json!({ "t": "join", "name": "A", "team": "red", "look": look() }));
        let watcher = table.watch();
        let second = table.join_with(json!({ "t": "join", "name": "B", "team": "blue" }));
        let now = table.now;
        table.lab().send_roster(now);
        table.pump();
        table.tick(1);
        for conn in [first.conn, second.conn, watcher] {
            let looks = table.got(conn, "look");
            let ids: Vec<&Value> = looks.iter().map(|m| &m["id"]).collect();
            assert_eq!(ids, [first.id, second.id]);
            assert_eq!(looks[0]["look"], look());
            let leaked = |m: &Value| m["t"] != "look" && m.to_string().contains(&image());
            assert!(!table.inbox(conn).iter().any(leaked));
        }
    });
}

#[test]
fn emotes_use_the_sender_identity_respect_cooldown_and_never_activate_pickups() {
    in_each_arena(|arena| {
        let mut table = Table::plain(arena);
        let p = table.join_with(json!({ "t": "join", "name": "A", "team": "red" }));
        let now = table.now;
        table.lab().give_weapon(p.id, Weapon::Cannon, now);
        let react = |table: &mut Table, index: Value| {
            table.send(p.conn, json!({ "t": "emote", "index": index, "p": 1234 }));
        };
        for index in [Value::Null, json!(-1), json!(3.5), json!("0"), json!(100)] {
            react(&mut table, index);
        }
        react(&mut table, json!(0));
        react(&mut table, json!(1));
        table.now += rules().garage.emote_ms;
        react(&mut table, json!(2));
        let now = table.now;
        table.lab().kill(p.id, None, Cause::Reset, now);
        table.now += rules().garage.emote_ms;
        react(&mut table, json!(3));

        let lab = table.lab();
        let events = lab.events();
        let emotes: Vec<&Event> = events
            .iter()
            .filter(|e| matches!(e, Event::Emote { .. }))
            .collect();
        let shown = |index| Event::Emote {
            player: p.id,
            index,
        };
        assert_eq!(emotes, [&shown(0), &shown(2)]);
        let used = |e: &Event| matches!(e, Event::Charge { .. } | Event::Shoot { .. });
        assert!(!events.iter().any(used));
    });
}
