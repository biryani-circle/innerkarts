//! The two tests of `Game` in `tests/smooth.test.js` and `tests/rooms.test.js`.
//!
//! Left out of `tests/smooth.test.js`:
//! * "a kart does not jump back and forth at N FPS" and "an uneven connection rarely moves
//!   the kart" measure the browser's `Prediction` against a server.
//! * "the stats tell a slow screen, a bad connection and a slow server apart" tests the
//!   browser's `Stats`.
//!
//! Left out of `tests/rooms.test.js`:
//! * "game rules are clamped to safe values" tests `cleanSetup` of `shared/setup.js`.
//! * "a custom game keeps the chosen number of bots and evens out the teams" is in
//!   `game_bots.rs`.
//! * "rooms are separate matches, and an abandoned link expires" tests the `Rooms` class,
//!   all but its last lines, which are here.
//! * "create a game over HTTP and join it by code" tests the server around the game.

mod support;

use innerkarts_sim::game::{Cause, ConnId, GameConfig};
use innerkarts_sim::rules::Phase;
use innerkarts_sim::team::{PerTeam, Team};
use serde_json::{Value, json};
use support::table::{Table, in_each_arena};

/// The `c` of every answer a socket got to its pings.
fn pongs(table: &Table, conn: ConnId) -> Vec<&Value> {
    table.got(conn, "pong").iter().map(|m| &m["c"]).collect()
}

#[test]
fn every_driver_and_every_spectator_gets_answers_to_pings_a_few_per_second() {
    in_each_arena(|arena| {
        let mut table = Table::plain(arena);
        let driver = table.join_with(json!({ "t": "join", "name": "x", "team": "auto" }));
        table.send(driver.conn, json!({ "t": "ping", "c": 5 }));
        let login = json!({ "name": "super user", "password": "super user" });
        let boss =
            table.join_with(json!({ "t": "join", "name": "y", "team": "auto", "login": login }));
        table.send(boss.conn, json!({ "t": "ping", "c": 6 }));
        let watcher = table.watch();
        table.send(watcher, json!({ "t": "ping", "c": 7 }));
        assert_eq!(pongs(&table, driver.conn), [5]);
        assert_eq!(pongs(&table, boss.conn), [6]);
        assert_eq!(pongs(&table, watcher), [7]);
        assert!(
            table.got(driver.conn, "pong")[0]["ms"].is_number(),
            "with the time a tick takes"
        );
        table.send(watcher, json!({ "t": "ping", "c": "x" }));
        // A ping from a socket the game has never heard of (`onPing(null, ...)`)
        let nobody = ConnId(u64::MAX);
        table.send(nobody, json!({ "t": "ping", "c": 1 }));
        assert!(table.inbox(nobody).is_empty());
        assert_eq!(pongs(&table, watcher).len(), 1, "nonsense gets no answer");
        // Asking over and over gets no more than a handful of answers per second
        for ms in (0..1000).step_by(10) {
            table.now += 10.0;
            table.send(watcher, json!({ "t": "ping", "c": ms }));
        }
        let answers = pongs(&table, watcher).len();
        assert!(answers > 2 && answers <= 6, "{answers}");
    });
}

/// The end of "rooms are separate matches, and an abandoned link expires": a room that
/// has emptied is reset, which is `resetMatch` with nobody there.
#[test]
fn the_next_visitor_gets_a_fresh_match() {
    in_each_arena(|arena| {
        let mut table = Table::plain(arena);
        let p = table.join_with(json!({ "t": "join", "name": "A", "team": "red" }));
        table.lab().set_score(PerTeam { red: 1, blue: 0 });
        table.close(p.conn);
        assert!(!table.game.occupied());
        assert!(table.lab().drivers().is_empty());
        let now = table.now;
        table.game.reset_match(now);
        assert_eq!(table.lab().score().red, 0);
    });
}

/// Changing sides from the menu: the driver keeps their numbers and the match goes on.
#[test]
fn a_driver_changes_sides_and_bots_make_up_the_difference() {
    in_each_arena(|arena| {
        let mut table = Table::new(
            arena,
            GameConfig {
                bots: true,
                team_size: 3,
                ..GameConfig::default()
            },
        );
        let p = table.join("red");
        table.wait(4500.0); // through the countdown
        table.lab().set_score(PerTeam { red: 2, blue: 1 });
        let deaths = {
            let now = table.now;
            table.lab().kill(p.id, None, Cause::Fell, now);
            table.wait(3200.0);
            table.send(p.conn, json!({ "t": "respawn" }));
            table.lab().driver(p.id).deaths
        };
        let life = table.lab().driver(p.id).spawn_seq;
        table.send(p.conn, json!({ "t": "team" }));

        let welcome = table.got(p.conn, "welcome");
        assert_eq!(welcome.len(), 2);
        assert_eq!(welcome[1]["team"], "blue");
        assert_eq!(welcome[1]["id"], p.id);
        let me = table.lab().driver(p.id);
        assert_eq!(me.team, Team::Blue);
        assert!(me.alive && me.spawn_seq == life + 1, "at the new base");
        assert_eq!(me.deaths, deaths, "the scoreboard remembers");
        assert_eq!(table.lab().score(), PerTeam { red: 2, blue: 1 });
        let sides: Vec<Team> = (table.lab().drivers().into_iter())
            .map(|id| table.lab().driver(id).team)
            .collect();
        assert_eq!(sides.iter().filter(|t| **t == Team::Red).count(), 3);
        assert_eq!(sides.iter().filter(|t| **t == Team::Blue).count(), 3);

        // Not again right away, and later back
        table.send(p.conn, json!({ "t": "team" }));
        assert_eq!(table.got(p.conn, "noteam")[0]["why"], "wait");
        assert_eq!(table.lab().driver(p.id).team, Team::Blue);
        table.wait(5100.0);
        table.send(p.conn, json!({ "t": "team" }));
        assert_eq!(table.lab().driver(p.id).team, Team::Red);
    });
}

#[test]
fn a_wrecked_driver_who_changes_sides_waits_like_anyone_else() {
    in_each_arena(|arena| {
        let mut table = Table::new(
            arena,
            GameConfig {
                bots: true,
                team_size: 3,
                ..GameConfig::default()
            },
        );
        let p = table.join("red");
        table.wait(4500.0);
        let now = table.now;
        table.lab().kill(p.id, None, Cause::Fell, now);
        table.send(p.conn, json!({ "t": "team" }));
        assert!(!table.lab().driver(p.id).alive);
        table.wait(3200.0);
        table.send(p.conn, json!({ "t": "respawn" }));
        let me = table.lab().driver(p.id);
        assert!(me.alive && me.team == Team::Blue);
    });
}

/// Two seconds of the own wreck, three of whoever did it, and then any button.
#[test]
fn a_wrecked_human_waits_out_the_kill_camera_and_then_presses_a_button() {
    in_each_arena(|arena| {
        let mut table = Table::plain(arena);
        let (red, blue) = (table.join("red"), table.join("blue"));
        table.wait(4500.0);
        let press = json!({ "t": "respawn" });
        let life = table.lab().driver(red.id).spawn_seq;
        table.send(red.conn, press.clone());
        assert_eq!(
            table.lab().driver(red.id).spawn_seq,
            life,
            "not while driving"
        );

        for (killer, wait) in [(Some(blue.id), 5000.0), (None, 3000.0)] {
            let now = table.now;
            table.lab().set_shield_until(red.id, 0.0);
            table.lab().kill(red.id, killer, Cause::Rocket, now);
            table.wait(wait - 200.0);
            table.send(red.conn, press.clone());
            assert!(!table.lab().driver(red.id).alive, "too early");
            table.wait(4000.0);
            assert!(!table.lab().driver(red.id).alive, "never by itself");
            table.send(red.conn, press.clone());
            assert!(table.lab().driver(red.id).alive);
        }
    });
}

#[test]
fn nobody_leaves_the_other_side_outnumbered() {
    in_each_arena(|arena| {
        let mut table = Table::plain(arena); // no bots to make up the difference
        let (red, _blue) = (table.join("red"), table.join("blue"));
        table.send(red.conn, json!({ "t": "team" }));
        assert_eq!(table.got(red.conn, "noteam")[0]["why"], "full");
        assert_eq!(table.lab().driver(red.id).team, Team::Red);
        // Someone who only watches has no side to change
        let watcher = table.watch();
        table.send(watcher, json!({ "t": "team" }));
        assert!(table.got(watcher, "noteam").is_empty());
    });
}

/// The protection of a new kart counts from when it can drive, not from when it was wrecked
/// or put on the track for the countdown.
#[test]
fn spawn_protection_starts_when_the_kart_can_drive() {
    in_each_arena(|arena| {
        let mut table = Table::plain(arena);
        let (red, blue) = (table.join("red"), table.join("blue"));
        while table.lab().phase() != Phase::Playing {
            table.wait(10.0);
        }
        let left = |table: &mut Table| {
            let now = table.now;
            table.lab().driver(red.id).shield_until - now
        };
        let at_start = left(&mut table);
        assert!((2450.0..=2500.0).contains(&at_start), "{at_start}");

        table.wait(3000.0);
        let now = table.now;
        table.lab().kill(red.id, Some(blue.id), Cause::Rocket, now);
        table.wait(9000.0); // watches for a while
        assert!(left(&mut table) < 0.0);
        table.send(red.conn, json!({ "t": "respawn" }));
        let back = left(&mut table);
        assert!(
            table.lab().driver(red.id).alive && (2450.0..=2500.0).contains(&back),
            "{back}"
        );
    });
}

/// Nobody has to wait for a bot: it is back in the next tick.
#[test]
fn a_wrecked_bot_is_back_at_once() {
    in_each_arena(|arena| {
        let mut table = Table::new(arena, GameConfig::default());
        let red = table.join("red");
        table.wait(100.0);
        let bot = (table.lab().drivers().into_iter())
            .find(|id| *id != red.id)
            .expect("a bot");
        let (now, life) = (table.now, table.lab().driver(bot).spawn_seq);
        table.lab().kill(bot, Some(red.id), Cause::Rocket, now);
        table.wait(40.0);
        let bot = table.lab().driver(bot);
        assert!(bot.alive && bot.spawn_seq == life + 1);
    });
}
