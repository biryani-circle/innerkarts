//! The one task that owns every match.
//!
//! The quick match and all private rooms live here and nowhere else. Sockets and HTTP
//! handlers never touch a game: they send a [`Command`] through a channel and, where they
//! need an answer, wait for it. So there is no lock around any game, no two things ever
//! happen to a match at once, and the order of what happens is the order of the channel.
//!
//! Between commands the engine keeps time. It runs every match [`Net::tick_hz`] times a
//! second and, after each tick and each command, moves what the games want sent into the
//! queues of the connections it is for. It never waits for a socket.
//!
//! A test replaces the timer by its own word: on the manual clock time moves only when a
//! socket sends a `step`, and a `lab` message reaches into a match. Both are described in
//! [`crate::control`], and neither exists on the real clock.
//!
//! [`Net::tick_hz`]: innerkarts_sim::net::Net::tick_hz

use std::collections::HashMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::time::Duration;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::game::{ConnId, Game, GameConfig};
use innerkarts_sim::js::Num;
use innerkarts_sim::net::net;
use innerkarts_sim::rng::Rng;
use innerkarts_sim::setup::GameSetup;
use serde::Serialize;
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};
use tokio::time::{Instant, sleep_until, timeout};

use crate::clock::Clock;
use crate::control::{self, Control, LabOp, Step};
use crate::outbound::{Close, Outbound};
use crate::random;
use crate::rooms::Rooms;
use crate::stats::TickStats;

/// Commands that may wait in the channel. A socket that finds it full waits its turn,
/// which slows down exactly the connections that are flooding and nobody else's ticks.
const COMMAND_QUEUE: usize = 1024;
/// How long a shutdown waits for the sockets to say goodbye.
const GOODBYE: Duration = Duration::from_secs(1);

/// A private room as the HTTP API describes it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct RoomInfo {
    /// The code in its link.
    pub code: String,
    /// Its settings.
    pub setup: GameSetup,
}

/// What the rest of the server can ask of the engine.
#[derive(Debug)]
enum Command {
    /// A socket has opened, for the quick match or for the room with this code. The
    /// answer is its name from now on, or `None` when there is no such room.
    Open {
        room: Option<String>,
        outbound: Outbound,
        reply: oneshot::Sender<Option<ConnId>>,
    },
    /// A socket received this text.
    Text { conn: ConnId, text: String },
    /// A socket has closed.
    Closed { conn: ConnId },
    /// Open a private room with these settings. `None` when the server is full.
    CreateRoom {
        raw: Value,
        reply: oneshot::Sender<Option<RoomInfo>>,
    },
    /// Look a private room up by its code.
    FindRoom {
        code: String,
        reply: oneshot::Sender<Option<RoomInfo>>,
    },
    /// Write the tick figures to the log now.
    Report,
    /// Say goodbye to every socket and stop.
    Shutdown { done: oneshot::Sender<()> },
}

/// The way to reach the engine from any task. Cheap to clone.
///
/// Every method quietly does nothing, or answers `None`, once the engine has stopped: by
/// then the server is on its way down and there is nobody left to tell.
#[derive(Clone, Debug)]
pub struct EngineHandle {
    commands: mpsc::Sender<Command>,
}

impl EngineHandle {
    /// Registers a socket that has just opened and hands the engine the queue to write
    /// to it. `room` is the code from `?room=`, or `None` for the quick match. Returns the
    /// connection's name, or `None` if that room does not exist.
    pub async fn open(&self, room: Option<String>, outbound: Outbound) -> Option<ConnId> {
        self.ask(|reply| Command::Open {
            room,
            outbound,
            reply,
        })
        .await
    }

    /// Passes on one message a socket received. Waits while the engine is busy, which is
    /// what makes a flooding client wait.
    pub async fn text(&self, conn: ConnId, text: String) {
        let _ = self.commands.send(Command::Text { conn, text }).await;
    }

    /// Reports that a socket has closed.
    pub async fn closed(&self, conn: ConnId) {
        let _ = self.commands.send(Command::Closed { conn }).await;
    }

    /// Opens a private room for whatever settings a browser sent.
    pub async fn create_room(&self, raw: Value) -> Option<RoomInfo> {
        self.ask(|reply| Command::CreateRoom { raw, reply }).await
    }

    /// Looks up a private room.
    pub async fn find_room(&self, code: String) -> Option<RoomInfo> {
        self.ask(|reply| Command::FindRoom { code, reply }).await
    }

    /// Asks for the tick figures in the log.
    pub async fn report(&self) {
        let _ = self.commands.send(Command::Report).await;
    }

    /// Closes every socket politely and stops the engine. Returns when that is done.
    pub async fn shutdown(&self) {
        let (done, finished) = oneshot::channel();
        if self.commands.send(Command::Shutdown { done }).await.is_ok() {
            let _ = finished.await;
        }
    }

    async fn ask<T>(
        &self,
        command: impl FnOnce(oneshot::Sender<Option<T>>) -> Command,
    ) -> Option<T> {
        let (reply, answer) = oneshot::channel();
        self.commands.send(command(reply)).await.ok()?;
        answer.await.ok().flatten()
    }
}

/// Which match a connection belongs to.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Seat {
    /// The match everyone shares.
    Quick,
    /// The private room with this code.
    Room(String),
}

/// One open socket, as the engine keeps it.
#[derive(Debug)]
struct Conn {
    seat: Seat,
    outbound: Outbound,
    /// What the game was last told about this connection being behind.
    congested: bool,
}

/// Every match on this server, and the connections into them.
#[derive(Debug)]
pub struct Engine {
    clock: Clock,
    /// The seed of every match's dice when a test asked for one.
    seed: Option<u32>,
    arena: &'static Arena,
    /// The quick match's settings, kept to build a new one should it ever break.
    quick_config: GameConfig,
    quick: Game,
    rooms: Rooms,
    conns: HashMap<ConnId, Conn>,
    next_conn: u64,
    commands: mpsc::Receiver<Command>,
    stats: TickStats,
    /// Ticks since the figures were last written to the log.
    unreported: u32,
    /// Whether anyone was connected in that time.
    had_company: bool,
}

impl Engine {
    /// Sets up the quick match and an empty list of rooms, and returns the engine with
    /// the handle that reaches it. Nothing runs until [`Engine::run`] is awaited.
    pub fn new(
        clock: Clock,
        seed: Option<u32>,
        arena: &'static Arena,
        quick_config: GameConfig,
        rooms: Rooms,
    ) -> (Self, EngineHandle) {
        let (sender, commands) = mpsc::channel(COMMAND_QUEUE);
        let quick = Game::new(quick_config.clone(), arena, dice(seed), clock.now_ms());
        let engine = Engine {
            clock,
            seed,
            arena,
            quick_config,
            quick,
            rooms,
            conns: HashMap::new(),
            next_conn: 1,
            commands,
            stats: TickStats::new(tick_length()),
            unreported: 0,
            had_company: false,
        };
        (engine, EngineHandle { commands: sender })
    }

    /// The match everyone shares, for the banner and the page.
    pub fn quick(&self) -> &Game {
        &self.quick
    }

    /// Runs until it is told to shut down or every handle is gone.
    ///
    /// A plain interval drifts, which slowly starves or floods the drivers' command
    /// queues. So the loop aims at fixed moments, one tick apart, and after a short stall
    /// runs the ticks it missed. After a long one it gives up on the past and starts over.
    /// This is the loop at the bottom of `server/index.js`.
    pub async fn run(mut self) {
        let net = net();
        let tick = tick_length();
        let timed = !self.clock.is_manual();
        let mut next_tick = Instant::now();
        loop {
            tokio::select! {
                // Ticks come first: a burst of messages must not make the match late.
                biased;
                () = sleep_until(next_tick), if timed => {
                    let now = Instant::now();
                    let mut ran = 0;
                    while ran < net.catch_up_ticks && next_tick <= now {
                        next_tick += tick;
                        self.tick();
                        ran += 1;
                    }
                    if next_tick <= now {
                        next_tick = now + tick;
                        self.stats.stall();
                    }
                }
                command = self.commands.recv() => match command {
                    Some(Command::Shutdown { done }) => {
                        self.shut_down().await;
                        let _ = done.send(());
                        return;
                    }
                    Some(command) => self.handle(command),
                    None => return,
                },
            }
        }
    }

    // ---------- commands ----------

    fn handle(&mut self, command: Command) {
        match command {
            Command::Open {
                room,
                outbound,
                reply,
            } => {
                let _ = reply.send(self.open(room, outbound));
            }
            Command::Text { conn, text } => match self.control_request(&text) {
                Some(Ok(Control::Step(step))) => self.step(conn, &step),
                Some(Ok(Control::Lab { ops })) => self.lab(conn, &ops),
                Some(Err(why)) => self.answer(conn, &control::error(&why)),
                None => self.receive(conn, &text),
            },
            Command::Closed { conn } => self.drop_conn(conn, None),
            Command::CreateRoom { raw, reply } => {
                let room = self
                    .rooms
                    .create(&raw, self.clock.now_ms(), dice(self.seed));
                let _ = reply.send(room.map(|room| RoomInfo {
                    code: room.code.clone(),
                    setup: room.setup.clone(),
                }));
                self.close_ended_rooms();
            }
            Command::FindRoom { code, reply } => {
                let room = self.rooms.find(&code);
                let _ = reply.send(room.map(|room| RoomInfo {
                    code: room.code.clone(),
                    setup: room.setup.clone(),
                }));
            }
            Command::Report => self.report("since the start", self.stats.total()),
            // Taken out by `run`, which has to stop its loop for it.
            Command::Shutdown { .. } => {}
        }
        self.flush();
    }

    /// Hands a match what one of its sockets sent.
    fn receive(&mut self, conn: ConnId, text: &str) {
        let now_ms = self.clock.now_ms();
        self.with_game_of(conn, |game| game.receive(conn, text, now_ms));
    }

    fn open(&mut self, room: Option<String>, outbound: Outbound) -> Option<ConnId> {
        let seat = match room {
            None => Seat::Quick,
            Some(code) => Seat::Room(self.rooms.find(&code)?.code.clone()),
        };
        let conn = ConnId(self.next_conn);
        self.next_conn += 1;
        self.conns.insert(
            conn,
            Conn {
                seat,
                outbound,
                congested: false,
            },
        );
        self.with_game_of(conn, |game| game.connect(conn));
        Some(conn)
    }

    /// Forgets a connection and takes its driver out of the match. With a `close`, the
    /// socket is told why before it is let go.
    fn drop_conn(&mut self, conn: ConnId, close: Option<Close>) {
        let now_ms = self.clock.now_ms();
        self.with_game_of(conn, |game| game.disconnect(conn, now_ms));
        if let (Some(gone), Some(close)) = (self.conns.remove(&conn), close) {
            gone.outbound.close(close);
        }
    }

    // ---------- time ----------

    /// One tick of every match that has to run, and everything around it.
    fn tick(&mut self) {
        let began = Instant::now();
        self.mark_congestion();
        let now_ms = self.clock.now_ms();
        let clock = &self.clock;

        // Each match is timed by itself: a driver's pong reports the load of its own.
        let run = |game: &mut Game| {
            let began = std::time::Instant::now();
            let sound = catch_unwind(AssertUnwindSafe(|| game.tick(now_ms))).is_ok();
            game.tick_took(clock.cost_ms(began));
            sound
        };
        let quick_sound = run(&mut self.quick);
        let mut broken = Vec::new();
        self.rooms.tick(now_ms, |code, game| {
            if !run(game) {
                broken.push(Seat::Room(code.to_owned()));
            }
        });
        if !quick_sound {
            broken.push(Seat::Quick);
        }
        for seat in broken {
            self.wreck(&seat);
        }
        self.close_ended_rooms();
        self.flush();

        self.stats.record(began.elapsed());
        self.had_company |= !self.conns.is_empty();
        self.unreported += 1;
        if self.unreported >= net().tick_hz * 60 {
            let recent = self.stats.take_recent();
            // An idle server that keeps up has nothing to say.
            if self.had_company || recent.overruns > 0 || recent.stalls > 0 {
                self.report("last minute", recent);
            }
            self.unreported = 0;
            self.had_company = false;
        }
    }

    /// Tells each game which of its connections have fallen behind or caught up, and
    /// drops the ones that are not coming back.
    fn mark_congestion(&mut self) {
        let mut hopeless = Vec::new();
        for (&id, conn) in &mut self.conns {
            if conn.outbound.hopeless() {
                hopeless.push(id);
                continue;
            }
            let congested = conn.outbound.congested();
            if congested != conn.congested {
                conn.congested = congested;
                if let Some(game) = game_at(&mut self.quick, &mut self.rooms, &conn.seat) {
                    game.set_congested(id, congested);
                }
            }
        }
        for conn in hopeless {
            eprintln!("[engine] connection {conn} is too far behind and was dropped");
            self.drop_conn(conn, Some(Close::TOO_SLOW));
        }
    }

    /// With the manual clock, what a message asks of the engine itself: see
    /// [`crate::control`]. `None` for every other message, and always with the real
    /// clock, so that in production the words "step" and "lab" mean nothing.
    fn control_request(&self, text: &str) -> Option<Result<Control, String>> {
        if !self.clock.is_manual() {
            return None;
        }
        control::parse(text)
    }

    /// Hands over the messages a test wants heard first, runs its ticks of test time and
    /// says when it is done. The answer is queued after everything all of that sent.
    fn step(&mut self, asker: ConnId, step: &Step) {
        for (conn, text) in &step.first {
            self.receive(ConnId(*conn), text);
        }
        for _ in 0..step.ticks() {
            self.clock.step();
            self.tick();
        }
        self.flush();
        let now = Num(self.clock.now_ms());
        let told = |conn: &ConnId| step.all || *conn == asker;
        for (id, conn) in self.conns.iter().filter(|(id, _)| told(id)) {
            let stepped = json!({ "t": "stepped", "now": now, "conn": id.0 });
            conn.outbound.send(stepped.to_string().into());
        }
    }

    /// Lets a test reach into the match of the socket that asks, and answers it.
    fn lab(&mut self, asker: ConnId, ops: &[LabOp]) {
        let now_ms = self.clock.now_ms();
        let mut answer = control::error("lab: this socket is in no match");
        self.with_game_of(asker, |game| {
            answer = control::run(&mut game.lab(), ops, now_ms)
        });
        self.flush();
        self.answer(asker, &answer);
    }

    /// Sends a socket an answer of the engine's own.
    fn answer(&self, conn: ConnId, message: &Value) {
        if let Some(conn) = self.conns.get(&conn) {
            conn.outbound.send(message.to_string().into());
        }
    }

    // ---------- sending ----------

    /// Moves every frame the games have produced into the queues of their connections.
    /// A frame for a connection that has gone is dropped.
    fn flush(&mut self) {
        let conns = &self.conns;
        let deliver = |game: &mut Game| {
            for (conn, frame) in game.drain_outbox() {
                if let Some(conn) = conns.get(&conn) {
                    conn.outbound.send(frame);
                }
            }
        };
        deliver(&mut self.quick);
        self.rooms.games_mut().for_each(deliver);
    }

    /// Closes the sockets still sitting in rooms that have just expired.
    fn close_ended_rooms(&mut self) {
        for code in self.rooms.take_ended() {
            self.empty_seat(&Seat::Room(code), Close::GAME_ENDED);
        }
    }

    /// Closes every connection of one match, without telling the match.
    fn empty_seat(&mut self, seat: &Seat, close: Close) {
        self.conns.retain(|_, conn| {
            let stays = conn.seat != *seat;
            if !stays {
                conn.outbound.close(close);
            }
            stays
        });
    }

    // ---------- when a match breaks ----------

    /// Runs `action` on the match a connection belongs to. Nothing happens for a
    /// connection the engine does not know.
    ///
    /// A panic inside a match is a bug, and after one its state cannot be trusted. It
    /// must not take the other matches down with it, so the panic stops here and only the
    /// match it happened in is closed.
    fn with_game_of(&mut self, conn: ConnId, action: impl FnOnce(&mut Game)) {
        let Some(seat) = self.conns.get(&conn).map(|conn| conn.seat.clone()) else {
            return;
        };
        let Some(game) = game_at(&mut self.quick, &mut self.rooms, &seat) else {
            return;
        };
        if catch_unwind(AssertUnwindSafe(|| action(game))).is_err() {
            self.wreck(&seat);
        }
    }

    /// Ends a match that panicked: its players are sent away with an explanation, a room
    /// is closed, and the quick match is replaced by a new one.
    fn wreck(&mut self, seat: &Seat) {
        self.empty_seat(seat, Close::BROKEN);
        match seat {
            Seat::Quick => {
                eprintln!("[engine] the quick match panicked and was replaced by a new one");
                self.quick = Game::new(
                    self.quick_config.clone(),
                    self.arena,
                    dice(self.seed),
                    self.clock.now_ms(),
                );
            }
            Seat::Room(code) => {
                eprintln!("[engine] room {code} panicked and was closed");
                self.rooms.remove(code);
            }
        }
    }

    // ---------- the log and the end ----------

    fn report(&self, span: &str, figures: crate::stats::Window) {
        eprintln!(
            "[engine] {span}: {figures}; {} connections, {} rooms",
            self.conns.len(),
            self.rooms.len()
        );
    }

    /// Sends every socket away and waits a moment for them to go, so that browsers see a
    /// proper close and not a dead connection.
    async fn shut_down(&mut self) {
        self.report("since the start", self.stats.total());
        let mut leaving = self.conns.len();
        for (_, conn) in self.conns.drain() {
            conn.outbound.close(Close::GOING_AWAY);
        }
        let all_gone = async {
            while leaving > 0 {
                match self.commands.recv().await {
                    Some(Command::Closed { .. }) => leaving -= 1,
                    Some(_) => {}
                    None => break,
                }
            }
        };
        let _ = timeout(GOODBYE, all_gone).await;
    }
}

/// The time between two ticks.
fn tick_length() -> Duration {
    Duration::from_secs_f64(net().tick_ms / 1000.0)
}

/// Dice for a new match: seeded as the test asked, or else from the operating system.
fn dice(seed: Option<u32>) -> Rng {
    seed.map_or_else(|| Rng::from_entropy(random::entropy()), Rng::from_seed)
}

/// The match at a seat. A free function over the two fields it needs, so that the caller
/// can hold the list of connections at the same time.
fn game_at<'a>(quick: &'a mut Game, rooms: &'a mut Rooms, seat: &Seat) -> Option<&'a mut Game> {
    match seat {
        Seat::Quick => Some(quick),
        Seat::Room(code) => rooms.game_mut(code),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::MANUAL_EPOCH_MS;
    use crate::outbound::{self, Outgoing, Pending};
    use crate::rooms::MAX_ROOMS;

    /// An engine on the manual clock that has not been started.
    fn build() -> (Engine, EngineHandle) {
        let config = GameConfig {
            build: "test-build".to_owned(),
            // These tests count messages, and bots would add their own.
            bots: false,
            ..GameConfig::default()
        };
        let rooms = Rooms::new(MAX_ROOMS, config.clone(), Arena::showdown());
        Engine::new(Clock::manual(), Some(1), Arena::showdown(), config, rooms)
    }

    /// An engine on the manual clock, running on the test's own runtime.
    fn start() -> EngineHandle {
        let (engine, handle) = build();
        tokio::spawn(engine.run());
        handle
    }

    async fn next_json(pending: &mut Pending) -> Value {
        match pending.next().await {
            Some(Outgoing::Text(frame)) => serde_json::from_str(&frame).unwrap(),
            other => panic!("expected a frame, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn a_join_reaches_the_game_and_its_answer_comes_back() {
        let engine = start();
        let (outbound, mut pending) = outbound::channel();
        let conn = engine.open(None, outbound).await.unwrap();
        engine
            .text(conn, r#"{"t":"join","name":"Ada"}"#.to_owned())
            .await;
        let welcome = next_json(&mut pending).await;
        assert_eq!(
            (welcome["t"].as_str(), welcome["build"].as_str()),
            (Some("welcome"), Some("test-build"))
        );
        // Then the kart's livery, where it was put on the track, and the scoreboard.
        for kind in ["look", "respawn", "roster"] {
            assert_eq!(next_json(&mut pending).await["t"], kind);
        }
    }

    #[tokio::test]
    async fn time_moves_only_by_steps_and_by_exactly_that_many_ticks() {
        let engine = start();
        let (outbound, mut pending) = outbound::channel();
        let conn = engine.open(None, outbound).await.unwrap();
        engine.text(conn, r#"{"t":"spectate"}"#.to_owned()).await;
        assert_eq!(next_json(&mut pending).await["t"], "welcome");
        assert_eq!(next_json(&mut pending).await["t"], "roster");

        engine.text(conn, r#"{"t":"step","n":8}"#.to_owned()).await;
        let mut snapshots = 0;
        let stepped = loop {
            let message = next_json(&mut pending).await;
            match message["t"].as_str() {
                Some("s") => snapshots += 1,
                Some("stepped") => break message,
                other => panic!("unexpected {other:?}"),
            }
        };
        assert_eq!(snapshots, 8 / net().snapshot_every);
        assert_eq!(
            stepped["now"].as_f64().unwrap(),
            MANUAL_EPOCH_MS + (8.0 * net().tick_ms).round()
        );
        assert_eq!(stepped["conn"], json!(conn.0));
    }

    /// Everything waiting for a socket up to its next `stepped`, and that answer.
    async fn until_stepped(pending: &mut Pending) -> (Vec<Value>, Value) {
        let mut before = Vec::new();
        loop {
            let message = next_json(pending).await;
            if message["t"] == "stepped" {
                return (before, message);
            }
            before.push(message);
        }
    }

    #[tokio::test]
    async fn a_step_hands_over_the_messages_of_other_sockets_first_and_in_its_order() {
        let engine = start();
        let (to_a, mut a) = outbound::channel();
        let (to_b, mut b) = outbound::channel();
        let (to_c, mut c) = outbound::channel();
        let conn_a = engine.open(None, to_a).await.unwrap();
        let conn_b = engine.open(None, to_b).await.unwrap();
        let conn_c = engine.open(None, to_c).await.unwrap();
        // B joins before A although A's socket asks, and C only watches.
        let first = json!([
            [
                conn_b.0,
                r#"{"t":"join","name":"second socket","team":"red"}"#
            ],
            [
                conn_a.0,
                r#"{"t":"join","name":"first socket","team":"red"}"#
            ],
            [conn_c.0, r#"{"t":"spectate"}"#],
            [999, r#"{"t":"join","name":"nobody"}"#],
        ]);
        let step = json!({ "t": "step", "n": 0, "first": first, "all": true });
        engine.text(conn_a, step.to_string()).await;

        let (to_a, stepped_a) = until_stepped(&mut a).await;
        let (to_b, stepped_b) = until_stepped(&mut b).await;
        let (to_c, stepped_c) = until_stepped(&mut c).await;
        assert_eq!(to_a[0]["t"], "welcome");
        assert_eq!(to_b[0]["t"], "welcome");
        assert!(
            to_b[0]["id"].as_u64() < to_a[0]["id"].as_u64(),
            "B got its seat first: {} and {}",
            to_b[0]["id"],
            to_a[0]["id"]
        );
        assert!(to_c.iter().any(|m| m["t"] == "roster"));
        // No time has passed, and each socket learns its own number.
        for (stepped, conn) in [
            (stepped_a, conn_a),
            (stepped_b, conn_b),
            (stepped_c, conn_c),
        ] {
            assert_eq!(stepped["now"].as_f64(), Some(MANUAL_EPOCH_MS));
            assert_eq!(stepped["conn"], json!(conn.0));
        }
    }

    #[tokio::test]
    async fn the_lab_sets_a_match_up_and_reads_it_and_refuses_what_it_cannot_do() {
        let engine = start();
        let (outbound, mut pending) = outbound::channel();
        let conn = engine.open(None, outbound).await.unwrap();
        engine
            .text(conn, r#"{"t":"join","name":"Ada"}"#.to_owned())
            .await;
        let id = next_json(&mut pending).await["id"].as_u64().unwrap();
        for kind in ["look", "respawn", "roster"] {
            assert_eq!(next_json(&mut pending).await["t"], kind);
        }

        let ops = json!([
            { "op": "give", "id": id, "weapon": "rocket" },
            { "op": "clear_boxes" },
            { "op": "driver", "id": id },
        ]);
        engine
            .text(conn, json!({ "t": "lab", "ops": ops }).to_string())
            .await;
        let answer = next_json(&mut pending).await;
        assert_eq!(answer["t"], "lab");
        assert_eq!(answer["r"][0], Value::Null);
        assert_eq!(answer["r"][2]["weapon"], "rocket");
        assert_eq!(answer["r"][2]["alive"], true);
        assert!(answer["r"][2]["kart"]["x"].is_number());

        for bad in [
            json!({ "t": "lab", "ops": [{ "op": "give", "id": id + 50, "weapon": "rocket" }] }),
            json!({ "t": "lab", "ops": [{ "op": "conjure" }] }),
            json!({ "t": "step", "n": "many" }),
        ] {
            engine.text(conn, bad.to_string()).await;
            let answer = next_json(&mut pending).await;
            assert_eq!(answer["t"], "error", "{bad}: {answer}");
        }
    }

    #[tokio::test]
    async fn on_the_real_clock_step_and_lab_are_words_no_match_knows() {
        let config = GameConfig::default();
        let rooms = Rooms::new(MAX_ROOMS, config.clone(), Arena::showdown());
        let (mut engine, _handle) =
            Engine::new(Clock::real(), None, Arena::showdown(), config, rooms);
        let (outbound, mut pending) = outbound::channel();
        let conn = engine.open(None, outbound).unwrap();
        let before = engine.clock.now_ms();
        for text in [
            r#"{"t":"step","n":500}"#,
            r#"{"t":"lab","ops":[{"op":"clear_boxes"}]}"#,
            r#"{"t":"step","n":"many"}"#,
        ] {
            assert!(engine.control_request(text).is_none(), "{text}");
            engine.handle(Command::Text {
                conn,
                text: text.to_owned(),
            });
        }
        assert!(
            engine.clock.now_ms() - before < 1000.0,
            "no time was made up"
        );
        assert!(!engine.quick.occupied(), "and nobody joined");
        // The socket was told nothing: the next thing it hears is the answer to this.
        engine.handle(Command::Text {
            conn,
            text: r#"{"t":"spectate"}"#.to_owned(),
        });
        assert_eq!(next_json(&mut pending).await["t"], "welcome");
    }

    #[tokio::test]
    async fn a_socket_for_an_unknown_room_is_refused() {
        let engine = start();
        let (outbound, _pending) = outbound::channel();
        assert_eq!(engine.open(Some("NOPE".to_owned()), outbound).await, None);
    }

    #[tokio::test]
    async fn rooms_are_created_found_and_joined() {
        let engine = start();
        let made = engine.create_room(json!({ "captures": 5 })).await.unwrap();
        assert_eq!(made.setup.captures, 5);
        assert_eq!(
            engine.find_room(made.code.to_lowercase()).await,
            Some(made.clone())
        );
        assert_eq!(engine.find_room("NOPE".to_owned()).await, None);

        let (outbound, mut pending) = outbound::channel();
        let conn = engine.open(Some(made.code), outbound).await.unwrap();
        engine.text(conn, r#"{"t":"join"}"#.to_owned()).await;
        assert_eq!(next_json(&mut pending).await["capLimit"], 5);
    }

    #[tokio::test]
    async fn the_server_fills_up_at_forty_rooms() {
        let engine = start();
        for _ in 0..MAX_ROOMS {
            assert!(engine.create_room(Value::Null).await.is_some());
        }
        assert_eq!(engine.create_room(Value::Null).await, None);
    }

    /// Steps the engine and returns the `t` of everything that arrived before `stepped`.
    async fn step(
        engine: &EngineHandle,
        conn: ConnId,
        pending: &mut Pending,
        ticks: u32,
    ) -> Vec<String> {
        engine
            .text(conn, format!(r#"{{"t":"step","n":{ticks}}}"#))
            .await;
        let mut kinds = Vec::new();
        loop {
            let Some(Outgoing::Text(frame)) = pending.next().await else {
                panic!("the connection was closed");
            };
            pending.written(frame.len());
            let message: Value = serde_json::from_str(&frame).unwrap();
            match message["t"].as_str().unwrap() {
                "stepped" => return kinds,
                kind => kinds.push(kind.to_owned()),
            }
        }
    }

    #[tokio::test]
    async fn a_connection_that_is_behind_gets_no_snapshots_until_it_catches_up() {
        let engine = start();
        let (outbound, mut pending) = outbound::channel();
        // A socket that already has more than 32 KiB waiting when the match first looks.
        let backlog = "x".repeat(crate::outbound::CONGESTED_BYTES + 1);
        outbound.send(backlog.as_str().into());
        let conn = engine.open(None, outbound).await.unwrap();
        engine.text(conn, r#"{"t":"spectate"}"#.to_owned()).await;
        assert!(matches!(pending.next().await, Some(Outgoing::Text(frame)) if *frame == *backlog));

        // Still unwritten: welcome and roster arrive, snapshots do not.
        assert_eq!(
            step(&engine, conn, &mut pending, 4).await,
            ["welcome", "roster"]
        );
        pending.written(backlog.len());
        let updates = step(&engine, conn, &mut pending, 4).await;
        assert_eq!(updates, vec!["s"; 4 / net().snapshot_every as usize]);
    }

    #[tokio::test]
    async fn a_connection_that_is_hopelessly_behind_is_dropped() {
        let engine = start();
        let (outbound, mut pending) = outbound::channel();
        outbound.send("x".repeat(crate::outbound::HOPELESS_BYTES + 1).into());
        let conn = engine.open(None, outbound).await.unwrap();
        engine.text(conn, r#"{"t":"join"}"#.to_owned()).await;
        engine.text(conn, r#"{"t":"step"}"#.to_owned()).await;
        let mut last = None;
        while let Some(outgoing) = pending.next().await {
            last = Some(outgoing);
        }
        assert!(matches!(last, Some(Outgoing::Close(close)) if close == Close::TOO_SLOW));
    }

    #[tokio::test]
    async fn a_match_that_panics_takes_only_its_own_players_with_it() {
        let (mut engine, _handle) = build();
        let made = engine
            .rooms
            .create(&Value::Null, MANUAL_EPOCH_MS, dice(Some(1)));
        let code = made.unwrap().code.clone();
        let (to_room, mut in_room) = outbound::channel();
        let (to_quick, mut in_quick) = outbound::channel();
        let room_conn = engine.open(Some(code.clone()), to_room).unwrap();
        let quick_conn = engine.open(None, to_quick).unwrap();
        engine.handle(Command::Text {
            conn: quick_conn,
            text: r#"{"t":"spectate"}"#.to_owned(),
        });

        engine.with_game_of(room_conn, |_| panic!("a bug in the room's match"));
        assert!(
            matches!(in_room.next().await, Some(Outgoing::Close(close)) if close == Close::BROKEN)
        );
        assert!(in_room.next().await.is_none());
        assert!(engine.rooms.find(&code).is_none(), "the room is closed");
        assert!(engine.conns.contains_key(&quick_conn) && engine.quick.occupied());

        engine.with_game_of(quick_conn, |_| panic!("a bug in the quick match"));
        assert_eq!(next_json(&mut in_quick).await["t"], "welcome");
        assert_eq!(next_json(&mut in_quick).await["t"], "roster");
        assert!(
            matches!(in_quick.next().await, Some(Outgoing::Close(close)) if close == Close::BROKEN)
        );
        assert!(!engine.quick.occupied(), "a new quick match took its place");
    }

    #[tokio::test]
    async fn shutdown_says_goodbye_to_every_socket() {
        let engine = start();
        let (outbound, mut pending) = outbound::channel();
        let conn = engine.open(None, outbound).await.unwrap();
        let closing = {
            let engine = engine.clone();
            tokio::spawn(async move { engine.shutdown().await })
        };
        assert!(matches!(
            pending.next().await,
            Some(Outgoing::Close(Close { code: 1001, .. }))
        ));
        engine.closed(conn).await;
        closing.await.unwrap();
        assert_eq!(
            engine.find_room("ANY".to_owned()).await,
            None,
            "the engine has stopped"
        );
    }
}
