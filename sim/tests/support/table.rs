//! A game on a table: a clock the test moves by hand, sockets that keep what they are
//! sent, and dice that fall the same way every run.
//!
//! The JavaScript tests build the same thing at the top of each file (`match(t)`), with a
//! faked `Date.now` and sockets that push into an `inbox`. Here a test reads as theirs do:
//!
//! ```ignore
//! let mut table = Table::new(arena, GameConfig { bots: false, ..GameConfig::default() });
//! let red = table.join("red");
//! table.lab().give_weapon(red.id, Weapon::Rocket, table.now);
//! table.send(red.conn, json!({ "t": "fire", "d": 1, "s": 1, "w": 1 }));
//! table.tick(2);
//! assert!(table.last_snapshot(red.conn)["r"].as_array().unwrap().len() == 3);
//! ```
//!
//! What a test needs from inside the game it asks of [`Table::lab`]
//! (`innerkarts_sim::game::lab`).

use std::collections::BTreeMap;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::game::lab::Lab;
use innerkarts_sim::game::{ConnId, Game, GameConfig};
use innerkarts_sim::net::net;
use innerkarts_sim::rng::Rng;
use serde_json::{Value, json};

/// Where the JavaScript tests start their clocks.
pub const START: f64 = 1e9;

/// Someone who joined: their socket and their driver's id.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Seat {
    pub conn: ConnId,
    pub id: u32,
}

/// One game, its clock and its sockets.
pub struct Table {
    pub game: Game,
    pub arena: &'static Arena,
    /// The time passed to every call. Only [`Table::tick`] and its kin move it.
    pub now: f64,
    inboxes: BTreeMap<ConnId, Vec<Value>>,
    next_conn: u64,
}

impl Table {
    /// A game with these settings, seeded with 1.
    pub fn new(arena: &'static Arena, config: GameConfig) -> Table {
        Table::seeded(arena, config, 1)
    }

    /// A game without bots and otherwise as `new Game()` makes it.
    pub fn plain(arena: &'static Arena) -> Table {
        Table::new(
            arena,
            GameConfig {
                bots: false,
                ..GameConfig::default()
            },
        )
    }

    pub fn seeded(arena: &'static Arena, config: GameConfig, seed: u32) -> Table {
        Table {
            game: Game::new(config, arena, Rng::from_seed(seed), START),
            arena,
            now: START,
            inboxes: BTreeMap::new(),
            next_conn: 1,
        }
    }

    /// Opens a socket that has asked for nothing yet.
    pub fn connect(&mut self) -> ConnId {
        let conn = ConnId(self.next_conn);
        self.next_conn += 1;
        self.inboxes.insert(conn, Vec::new());
        self.game.connect(conn);
        conn
    }

    /// A driver joins the team asked for, under the team's name, as the JavaScript tests'
    /// `join(team)` does. Its spawn guard is left as the game set it.
    pub fn join(&mut self, team: &str) -> Seat {
        self.join_with(json!({ "t": "join", "name": team, "team": team }))
    }

    /// A driver joins with this `join` message.
    pub fn join_with(&mut self, message: Value) -> Seat {
        let conn = self.connect();
        self.send(conn, message);
        let id = self.lab().driver_of(conn).expect("the join made a driver");
        Seat { conn, id }
    }

    /// A socket that watches.
    pub fn watch(&mut self) -> ConnId {
        let conn = self.connect();
        self.send(conn, json!({ "t": "spectate" }));
        conn
    }

    /// Closes a socket.
    pub fn close(&mut self, conn: ConnId) {
        self.game.disconnect(conn, self.now);
        self.pump();
    }

    /// One message from a socket, as JSON.
    pub fn send(&mut self, conn: ConnId, message: Value) {
        self.send_text(conn, &message.to_string());
    }

    /// One message from a socket, as whatever text.
    pub fn send_text(&mut self, conn: ConnId, text: &str) {
        self.game.receive(conn, text, self.now);
        self.pump();
    }

    /// `n` ticks, the clock moving on by one tick's time before each.
    pub fn tick(&mut self, n: u32) {
        for _ in 0..n {
            self.now += net().tick_ms;
            self.game.tick(self.now);
            self.pump();
        }
    }

    /// Whole updates: afterwards the newest snapshot shows the game as it is.
    pub fn update(&mut self, n: u32) {
        self.tick(n * net().snapshot_every);
    }

    /// As many ticks as fit into `ms` (`tick(ticksIn(ms))`).
    pub fn wait(&mut self, ms: f64) {
        self.tick(net().ticks_in(ms));
    }

    /// As many whole updates as cover `ms` (`update(Math.ceil(ms / SNAPSHOT_MS))`).
    pub fn wait_updates(&mut self, ms: f64) {
        self.update((ms / net().snapshot_ms).ceil() as u32);
    }

    /// The inside of the game, for what the JavaScript tests do to `game` directly.
    pub fn lab(&mut self) -> Lab<'_> {
        self.game.lab()
    }

    /// Everything a socket has been sent, oldest first.
    pub fn inbox(&self, conn: ConnId) -> &[Value] {
        self.inboxes.get(&conn).map_or(&[], Vec::as_slice)
    }

    /// What a socket has been sent of one kind (`inbox.filter((m) => m.t === kind)`).
    pub fn got(&self, conn: ConnId, kind: &str) -> Vec<&Value> {
        self.inbox(conn).iter().filter(|m| m["t"] == kind).collect()
    }

    /// The newest snapshot a socket has been sent. `Value::Null` if there is none.
    pub fn last_snapshot(&self, conn: ConnId) -> &Value {
        self.got(conn, "s").last().copied().unwrap_or(&Value::Null)
    }

    /// Forgets what a socket has been sent so far.
    pub fn clear_inbox(&mut self, conn: ConnId) {
        if let Some(inbox) = self.inboxes.get_mut(&conn) {
            inbox.clear();
        }
    }

    /// Moves what the game wants sent into the sockets' inboxes. Every method here that
    /// calls the game does this. Call it after using [`Table::lab`] to send something.
    pub fn pump(&mut self) {
        for (conn, frame) in self.game.drain_outbox() {
            let message = serde_json::from_str(&frame).expect("the game sends JSON");
            self.inboxes.entry(conn).or_default().push(message);
        }
    }
}

/// Runs a test once in each arena, as `npm test` and `ARENA=stormspire npm test` do.
pub fn in_each_arena(test: impl Fn(&'static Arena)) {
    for name in Arena::NAMES {
        test(Arena::named(name).expect("a listed arena"));
    }
}
