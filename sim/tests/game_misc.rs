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
//! * "a custom game keeps the chosen number of bots and evens out the teams": the Rust
//!   game has no bots yet.
//! * "rooms are separate matches, and an abandoned link expires" tests the `Rooms` class,
//!   all but its last lines, which are here.
//! * "create a game over HTTP and join it by code" tests the server around the game.

mod support;

use innerkarts_sim::game::ConnId;
use innerkarts_sim::team::PerTeam;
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
