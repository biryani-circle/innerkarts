//! One match, as the server sees it: connections go in, text frames come out.
//!
//! This is the whole surface between the simulation and whatever runs it. The server's
//! network code (the "shell") owns the sockets, the timer and the clock. A [`Game`] owns the
//! match. Neither reaches into the other: the shell calls the methods of [`Game`], and the
//! game answers by appending frames to its outbox, which the shell drains and writes.
//!
//! # The contract
//!
//! * **One caller at a time.** A game is a plain value behind `&mut`. The shell keeps every
//!   game on one task, so nothing here locks.
//! * **Connections.** The shell names each socket with a [`ConnId`] that it never reuses
//!   while the process runs. It calls [`Game::connect`] once when the socket opens, then any
//!   number of [`Game::receive`], then [`Game::disconnect`] exactly once. A connected socket
//!   is nobody yet: it becomes a driver by sending `join` and a spectator by sending
//!   `spectate`, both through [`Game::receive`]. Calls that name a connection the game does
//!   not know are ignored, never a panic.
//! * **Messages.** [`Game::receive`] takes the text of one WebSocket message exactly as it
//!   arrived. The game parses it itself and leniently: text that is not JSON, JSON that is
//!   not an object, an unknown `t` or a field of the wrong type is dropped without a word,
//!   and never costs the sender its connection.
//! * **Time.** Every call that needs the time is given `now_ms`, milliseconds since the
//!   Unix epoch, as JavaScript's `Date.now()` counts them. It never runs backwards from one
//!   call to the next. A game reads no clock of its own, so a test can pass any times it
//!   likes.
//! * **Ticks.** [`Game::tick`] advances the match by one step of [`crate::net::Net::step`]
//!   seconds. The shell calls it [`crate::net::Net::tick_hz`] times a second, as evenly as
//!   it can, and after a stall may call it several times in a row. Snapshots go out from
//!   inside a tick, on every [`crate::net::Net::snapshot_every`]th one.
//! * **Frames out.** After every call to [`Game::receive`], [`Game::tick`],
//!   [`Game::connect`] or [`Game::disconnect`] the shell calls [`Game::drain_outbox`] and
//!   writes each frame to its socket, in order. A frame for a connection that has gone in
//!   the meantime is dropped by the shell.
//! * **Slow connections.** Before a tick the shell reports, with [`Game::set_congested`],
//!   each connection whose socket has more than 32 KiB waiting to be written. The game
//!   skips the snapshots of a congested connection and keeps the events it missed for the
//!   first snapshot after it has caught up. Everything else (welcome, roster, pong) is sent
//!   regardless. A connection that never catches up is the shell's to drop.
//!
//! # How it is laid out
//!
//! [`Game`] is a port of `server/game.js`, `server/flags.js` and `server/match.js`: the same
//! steps in the same order with the same arithmetic, so a match played from the same seed
//! and the same messages sends the same frames from either (`tests/transcript.rs` holds it
//! to recordings of the JavaScript). Where the JavaScript is one web of objects calling
//! each other, this is plain state in one struct and behaviour split by concern:
//!
//! * `roster`: who is here. Joining, leaving, teams, spawning, the scoreboard.
//! * `seats`: the sockets behind them, and sending.
//! * `messages`, `input`: what a browser says, and the queue of drive commands.
//! * `combat`: the use button, weapons that take time, damage, wrecks and ramming.
//! * `shots`: everything in flight. `traps`: mines, sentries and airstrikes. `blast`:
//!   explosions. `sight`: lines of sight. `lagcomp`: where a shooter saw their target.
//! * `fires`: burning ground and pools of ice. `punch`: the Power Punch and the karts it
//!   sends flying. `mixed`: what the weapons of the Randomizer do instead.
//! * `flags`, `phase`: the two flags, and the life of a match.
//! * `boxes`: loot.
//! * `snapshot`, `events`, `wire`: what goes out.
//! * `bots`: how many bots there are, what they see of the match and when they think.
//!
//! Drivers are kept in the order they joined and named by their **slot**, their place in
//! that order. A slot stays good for as long as nobody leaves, and a newcomer joins at the
//! end. Nothing that fights removes a driver, so everything inside a tick or the handling
//! of a message passes slots around. The few places where someone does leave in the
//! middle (a super user's dummy that was wrecked, the bots a super user kicks) look their
//! slots up again afterwards. Whatever outlives a pass (the owner of a shot, the carrier
//! of a flag, who hurt whom) is an id.

mod blast;
mod bots;
mod boxes;
mod combat;
mod config;
mod events;
mod fires;
mod flags;
mod input;
pub mod lab;
mod lagcomp;
mod messages;
mod mixed;
mod outbox;
mod phase;
mod player;
mod punch;
mod roster;
mod seats;
mod shots;
mod sight;
mod snapshot;
mod traps;
mod wire;

use std::collections::BTreeMap;

pub use config::GameConfig;
pub use events::{Cause, Event, FlagNews, ShotInfo, Winner};
pub use outbox::{ConnId, Frame, Outbox};

use crate::arena::{Arena, kill_y};
use crate::bots::Bots;
use crate::js;
use crate::net::net;
use crate::physics::{Input, Stood};
use crate::rng::Rng;
use crate::rules::{Weapon, rules};
use crate::team::{PerTeam, Team};
use boxes::LootBox;
use fires::Blaze;
use flags::Flags;
use phase::MatchClock;
use player::{Player, Punched};
use seats::Seat;
use shots::{Shot, Volley};
use traps::{Barrage, Trap, Turret};
use wire::Wire;

/// Between two scoreboards, when nothing else sent one (`ROSTER_MS`).
const ROSTER_MS: f64 = 1000.0;
/// The real clock and the even one may be this far apart before the even one starts over
/// (`CLOCK_JUMP_MS`).
const CLOCK_JUMP_MS: f64 = 100.0;
/// Shots and flags never move by more time than this at once (`LONGEST_TICK_MS`).
const LONGEST_TICK_MS: f64 = 100.0;
/// The even clock closes 63% of its gap to the real one in this long (`CLOCK_FOLLOW`).
const CLOCK_FOLLOW_MS: f64 = 1650.0;
/// The average cost of a tick closes 63% of its gap to the latest in this long
/// (`LOAD_FOLLOW`).
const LOAD_FOLLOW_MS: f64 = 650.0;
/// An empty match that has run this long starts over, so the next visitor gets a full one.
const STALE_MS: f64 = 5000.0;

/// The share of a gap that is closed in one tick, by something that closes 63% of it in
/// `ms`: `follow` of `server/game.js`.
fn follow(ms: f64) -> f64 {
    1.0 - js::exp(-net().tick_ms / ms)
}

/// One match. See the [module above](self) for how the shell must call it.
#[derive(Debug)]
pub struct Game {
    config: GameConfig,
    arena: &'static Arena,
    /// The match's only source of chance.
    rng: Rng,
    /// What a loot box can hold (`itemPool`).
    item_pool: Vec<Weapon>,

    /// Every driver, in the order they joined.
    players: Vec<Player>,
    /// Every socket the shell has opened.
    seats: BTreeMap<ConnId, Seat>,
    /// The sockets that watch, in the order they started to.
    watchers: Vec<ConnId>,
    outbox: Outbox,
    /// The next id for a driver, a shot, a mine or a sentry. They share one count, as in
    /// the JavaScript, so a recorded match can be compared id for id.
    next_id: u32,

    /// What happened since the last snapshot.
    events: Vec<Event>,
    /// The even clock: it advances by one tick's time per tick and follows the real clock
    /// slowly, so positions and their times always agree. Zero until the first tick.
    clock: f64,
    ticks: u64,
    /// How long a tick takes to work out, on average, as the shell reports it.
    step_ms: f64,
    last_roster: f64,

    flags: Flags,
    phase: MatchClock,
    score: PerTeam<u32>,
    boxes: Vec<LootBox>,
    /// Everything in flight, oldest first.
    shots: Vec<Shot>,
    /// Mines and Fake Loot Boxes, oldest first.
    traps: Vec<Trap>,
    /// Lob Sentries, oldest first.
    turrets: Vec<Turret>,
    /// Airstrikes whose rockets are still falling.
    barrages: Vec<Barrage>,
    /// Burning ground and pools of ice, oldest first.
    fires: Vec<Blaze>,
    /// The punches that karts are flying from, and who each has thrown.
    flights: Vec<Punched>,
    next_flight: u32,
    /// The id of the super user who sent the bots away, or 0 (`botsKicked`).
    bots_kicked: u32,
    /// What each cannon volley in the air has already done to whom.
    volleys: Vec<Volley>,
    next_volley: u32,

    /// The brains of the bots, and each team's plan for them.
    bots: Bots,
    /// Kept between ticks so that a tick allocates nothing for them: the buffer a
    /// snapshot is written into, who steers how in this tick, and where each kart stood
    /// before they were pushed apart, with its team and whether it rams.
    wire: Wire,
    steering: Vec<(usize, Input)>,
    stood: Vec<(Stood, Team, bool)>,
    /// Whether a super user's dummy may be on the track. Checked once in each tick.
    dummies: bool,
}

/// Where the player with this id is. They stand in the order they joined, so their ids only
/// ever go up. With a thousand bots that all look each other up, a walk through the list
/// would take longer than the match has.
fn slot_of(players: &[Player], id: u32) -> Option<usize> {
    debug_assert!(players.is_sorted_by_key(|p| p.id));
    players.binary_search_by_key(&id, |p| p.id).ok()
}

impl Game {
    /// A fresh match in `arena`, waiting for its first visitor.
    ///
    /// `rng` is the match's only source of chance, and `now_ms` the time of its creation.
    pub fn new(config: GameConfig, arena: &'static Arena, rng: Rng, now_ms: f64) -> Self {
        // An empty list of items, or one without a single weapon the loot boxes know,
        // means all of them.
        let known = &rules().weapons.weapon_list;
        let mut item_pool = config.items.clone();
        item_pool.retain(|weapon| known.contains(weapon));
        if item_pool.is_empty() {
            item_pool = known.clone();
        }
        let mut game = Game {
            flags: Flags::new(arena, config.flag_return_seconds * 1000.0),
            phase: MatchClock::new(&config, now_ms),
            bots: Bots::new(arena, config.bot_level),
            config,
            arena,
            rng,
            item_pool,
            players: Vec::new(),
            seats: BTreeMap::new(),
            watchers: Vec::new(),
            outbox: Outbox::new(),
            next_id: 1,
            events: Vec::new(),
            clock: 0.0,
            ticks: 0,
            step_ms: 0.0,
            last_roster: 0.0,
            score: PerTeam { red: 0, blue: 0 },
            boxes: Vec::new(),
            shots: Vec::new(),
            traps: Vec::new(),
            turrets: Vec::new(),
            barrages: Vec::new(),
            fires: Vec::new(),
            flights: Vec::new(),
            next_flight: 1,
            bots_kicked: 0,
            volleys: Vec::new(),
            next_volley: 0,
            wire: Wire::with_capacity(4096),
            steering: Vec::new(),
            stood: Vec::new(),
            dummies: false,
        };
        if game.config.trained_bots {
            for team in Team::ALL {
                if game.config.bot_level[team] == crate::setup::Level::Hard {
                    game.bots
                        .set_policy(team, crate::bots::policy::Policy::trained(arena));
                }
            }
        }
        game.reset_match(now_ms);
        game.balance_bots(now_ms);
        game
    }

    // ---------- what the HTTP side asks ----------

    /// Whether bots play in this match (`botsEnabled`).
    pub fn bots_enabled(&self) -> bool {
        self.config.bots
    }

    /// Karts on each side when bots fill the teams (`teamSize`).
    pub fn team_size(&self) -> u32 {
        self.config.team_size
    }

    /// Captures that win (`capLimit`).
    pub fn cap_limit(&self) -> u32 {
        self.config.cap_limit
    }

    /// Whether the Randomizer is on: every pickup gets a mix (`random`).
    pub fn random(&self) -> bool {
        self.config.random
    }

    /// Whether anyone is here to play for: a human driver or a spectator. A socket that
    /// has connected and asked for nothing does not count.
    pub fn occupied(&self) -> bool {
        !self.watchers.is_empty() || self.players.iter().any(|p| !p.is_bot())
    }

    // ---------- connections ----------

    /// A socket has opened. It is nobody until it sends `join` or `spectate`.
    pub fn connect(&mut self, conn: ConnId) {
        self.seats.entry(conn).or_default();
    }

    /// A socket has closed. Its driver, if it had one, leaves the match: a flag it carried
    /// falls where the kart stood, at `now_ms`.
    pub fn disconnect(&mut self, conn: ConnId, now_ms: f64) {
        let Some(seat) = self.seats.remove(&conn) else {
            return;
        };
        self.watchers.retain(|watcher| *watcher != conn);
        if let seats::Role::Driver(id) = seat.role {
            self.remove_player(id, false, now_ms);
        }
    }

    /// The shell's word on whether this socket is behind with its writing. While it is,
    /// the connection gets no snapshots.
    pub fn set_congested(&mut self, conn: ConnId, congested: bool) {
        if let Some(seat) = self.seats.get_mut(&conn) {
            seat.congested = congested;
        }
    }

    /// One message from a socket, as text. The dispatch of `ws.on('message')` in
    /// `server/index.js`.
    pub fn receive(&mut self, conn: ConnId, text: &str, now_ms: f64) {
        use messages::Inbound;
        use seats::Role;

        let Some(message) = messages::parse(text) else {
            return;
        };
        let Some(role) = self.seats.get(&conn).map(|seat| seat.role) else {
            return;
        };
        match (message, role) {
            (Inbound::Join(_), Role::Driver(_)) | (Inbound::Spectate, Role::Watcher) => {}
            (Inbound::Join(join), _) => {
                // Before the newcomer is counted: a lone spectator who takes the wheel
                // leaves the match empty for a moment, and so gets a fresh one.
                self.watchers.retain(|watcher| *watcher != conn);
                self.add_human(conn, join, now_ms);
            }
            (Inbound::Spectate, role) => {
                if let Role::Driver(id) = role {
                    self.remove_player(id, false, now_ms);
                }
                self.add_watcher(conn, now_ms);
            }
            (message, Role::Driver(id)) => {
                if let Some(slot) = self.slot_of(id) {
                    self.on_message(slot, message, now_ms);
                }
            }
            (Inbound::Ping { c }, Role::Watcher) => self.on_ping(conn, c, now_ms),
            _ => {}
        }
    }

    // ---------- the match ----------

    /// Starts the match over: `resetMatch`. The shell calls it for a private room that has
    /// emptied, so the next visitor gets a fresh one.
    pub fn reset_match(&mut self, now_ms: f64) {
        // The enemies a super user spawned do not see the next match.
        let dummy = |p: &&Player| p.dummy.is_some();
        let dummies: Vec<u32> = self.players.iter().filter(dummy).map(|p| p.id).collect();
        for id in dummies {
            self.remove_player(id, true, now_ms);
        }
        self.score = PerTeam { red: 0, blue: 0 };
        self.reset_flags();
        let staffed = self.staffed();
        self.phase.begin(staffed, now_ms);
        self.boxes = self.arena.box_spots.iter().map(LootBox::at).collect();
        self.clear_field();
        self.bots.restart();
        for p in &mut self.players {
            (p.kills, p.deaths, p.caps, p.returns, p.assists) = (0, 0, 0, 0, 0);
            // So nobody avoids where a kart stood in the last match.
            p.alive = false;
        }
        for slot in 0..self.players.len() {
            self.spawn(slot, now_ms);
        }
        if self.phase.phase == crate::rules::Phase::Playing {
            self.events.push(Event::Start);
        }
    }

    /// One step of the match: `step`. Sends a snapshot on every [`Net::snapshot_every`](crate::net::Net::snapshot_every)th tick.
    pub fn tick(&mut self, now_ms: f64) {
        let now = now_ms;
        let dt = self.advance_clock(now);
        self.ticks += 1;
        // Nobody connected: hold the match at a fresh state instead of simulating bots
        // for nobody.
        if !self.config.always_run && !self.occupied() {
            let scored = self.score.red != 0 || self.score.blue != 0;
            if scored || now - self.phase.start_t > STALE_MS {
                self.reset_match(now);
            }
            self.events.clear();
            return;
        }
        self.dummies = self.players.iter().any(|p| p.dummy.is_some());
        self.advance_phase(now);
        let playing = self.phase.live();
        if playing {
            self.plan_teams(now);
        }

        self.move_karts(now, playing);
        let mut slot = 0;
        while slot < self.players.len() {
            let p = &self.players[slot];
            if !p.alive && p.conn.is_none() && playing && now >= p.respawn_at {
                // A wrecked dummy is not replaced. The next driver moves into its slot.
                if p.dummy.is_some() {
                    let id = p.id;
                    self.remove_player(id, true, now);
                    self.send_roster(now);
                    continue;
                }
                self.spawn(slot, now);
            }
            if self.players[slot].alive && self.players[slot].kart.y < kill_y() {
                self.kill(slot, None, Cause::Fell, now);
            }
            let p = &self.players[slot];
            let k = &p.kart;
            if p.alive && k.y < -3.0 && self.arena.surfaces.blocked(k.x, k.z, k.y, None) {
                self.kill(slot, None, Cause::Fell, now);
            }
            slot += 1;
        }
        self.remember_karts();

        if playing {
            // By id: a super user's new dummy can make an older one leave, which moves
            // the drivers behind it up a slot.
            let waiting = |p: &&Player| !p.fires.is_empty();
            let pressed: Vec<u32> = self.players.iter().filter(waiting).map(|p| p.id).collect();
            for id in pressed {
                if let Some(slot) = self.slot_of(id) {
                    self.flush_fires(slot, now);
                }
            }
            self.update_actions(now);
            self.update_shots(dt, now);
            self.update_traps(now);
            self.update_turrets(dt, now);
            self.update_barrages(now);
            self.update_fires(dt, now);
            if self.phase.scoring() {
                self.update_flags(now, dt);
            }
            // After every flag has been judged, so a capture on the last tick still counts.
            self.judge(now);
            if self.phase.live() {
                self.update_boxes(now);
            }
        } else {
            self.settle_flags(now);
        }

        // Browsers hear about the ticks in between with the next update.
        if self.ticks % u64::from(net().snapshot_every) != 0 {
            return;
        }
        self.broadcast_snapshot(now);
        if now - self.last_roster > ROSTER_MS {
            self.send_roster(now);
        }
    }

    /// How long the last [`Game::tick`] took, measured by the shell, since the game has no
    /// clock. Its running average is the `ms` of a `pong`, which the browser shows as the
    /// server's load.
    pub fn tick_took(&mut self, ms: f64) {
        self.step_ms += (ms - self.step_ms) * follow(LOAD_FOLLOW_MS);
    }

    /// Everything the game wants sent since the last call, oldest first.
    pub fn drain_outbox(&mut self) -> impl Iterator<Item = (ConnId, Frame)> + '_ {
        self.outbox.drain()
    }

    // ---------- inside ----------

    /// Timers fire unevenly (15 ms apart on Windows) but every tick moves the karts
    /// equally far. The even clock follows the real one slowly, so positions and their
    /// times always agree. Returns the seconds it moved on by: `advanceClock`.
    fn advance_clock(&mut self, now: f64) -> f64 {
        let tick_ms = net().tick_ms;
        let last = if self.clock == 0.0 {
            now - tick_ms
        } else {
            self.clock
        };
        let next = last + tick_ms;
        self.clock = if (now - next).abs() > CLOCK_JUMP_MS {
            now
        } else {
            next + (now - next) * follow(CLOCK_FOLLOW_MS)
        };
        js::max(0.0, js::min(LONGEST_TICK_MS, self.clock - last)) / 1000.0
    }

    /// The next id for a driver or for something on the field.
    ///
    /// The ids of one game are never used twice, and 0 means nobody. A match would have to
    /// hand out four thousand million of them to run out, which play does not do in years.
    /// Should it happen all the same, the match ends here, loudly, and the shell starts a
    /// new one: carrying on with ids that name two things at once would be worse.
    fn take_id(&mut self) -> u32 {
        let id = self.next_id;
        self.next_id = id.checked_add(1).expect("this game has used up its ids");
        id
    }

    /// Where a driver is in the order of joining.
    fn slot_of(&self, id: u32) -> Option<usize> {
        slot_of(&self.players, id)
    }

    /// The driver with this id: `players.get(id)`.
    fn player(&self, id: u32) -> Option<&Player> {
        self.slot_of(id).map(|slot| &self.players[slot])
    }

    /// Nothing is in the air or on the ground any more: `clearField`.
    fn clear_field(&mut self) {
        self.shots.clear();
        self.traps.clear();
        self.turrets.clear();
        self.barrages.clear();
        self.fires.clear();
        self.volleys.clear();
    }
}
