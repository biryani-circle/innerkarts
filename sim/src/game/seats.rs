//! The sockets behind a match, and what is sent to them besides snapshots.
//!
//! Each message here is the object `server/game.js` passes to `sendTo` or `broadcast`,
//! with its keys in that order.

use std::sync::Arc;

use super::events::Winner;
use super::wire::Wire;
use super::{ConnId, Frame, Game};
use crate::arena::Spawn;
use crate::team::Team;

/// A connection gets an answer to a ping this often at most (`PING_GAP_MS`).
const PING_GAP_MS: f64 = 200.0;

/// What a connection is to the match.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Role {
    /// Connected, and has asked for nothing yet.
    #[default]
    Nobody,
    /// Watching without a kart.
    Watcher,
    /// Driving the kart of the player with this id.
    Driver(u32),
}

/// Events a congested connection has not been sent, already written as JSON: the items
/// of a list, without its brackets.
#[derive(Debug, Default)]
pub(super) struct Missed {
    /// The events as text.
    pub text: String,
    /// How many there are.
    pub count: usize,
}

/// One socket, as the game sees it.
#[derive(Debug)]
pub(super) struct Seat {
    /// What it has asked to be.
    pub role: Role,
    /// Set by the shell while the socket has too much waiting to be written.
    pub congested: bool,
    /// When this connection's last ping was answered.
    pub pinged_at: f64,
    /// What happened in the snapshots it was not sent.
    pub missed: Option<Missed>,
}

impl Default for Seat {
    fn default() -> Self {
        Seat {
            role: Role::Nobody,
            congested: false,
            pinged_at: f64::NEG_INFINITY,
            missed: None,
        }
    }
}

/// Writes one message and returns it as a frame.
fn frame(fill: impl FnOnce(&mut Wire)) -> Frame {
    let mut wire = Wire::with_capacity(128);
    fill(&mut wire);
    wire.frame()
}

impl Game {
    /// Sends a frame to everyone who follows the match: `broadcast`. Drivers first, in
    /// the order they joined, then spectators.
    pub(super) fn broadcast(&mut self, frame: &Frame) {
        let drivers = self.players.iter().filter_map(|p| p.conn);
        for conn in drivers.chain(self.watchers.iter().copied()) {
            self.outbox.push(conn, Arc::clone(frame));
        }
    }

    /// Sends a frame to the human driving in this slot. A bot hears nothing.
    fn tell(&mut self, slot: usize, frame: Frame) {
        if let Some(conn) = self.players[slot].conn {
            self.outbox.push(conn, frame);
        }
    }

    /// `welcome`: which arena to load, which rules the server runs, and who you are. A
    /// spectator is driver 0 on no team.
    pub(super) fn send_welcome(&mut self, conn: ConnId, driver: Option<(u32, Team, bool)>) {
        let welcome = frame(|w| {
            w.object(|o| {
                o.key("t").string("welcome");
                o.key("arena").string(&self.arena.name);
                o.key("build").string(&self.config.build);
                o.key("id").int(driver.map_or(0, |(id, ..)| id));
                match driver {
                    Some((_, team, _)) => o.key("team").string(team.name()),
                    None => o.key("team").null(),
                };
                o.key("capLimit").int(self.config.cap_limit);
                if let Some((.., super_user)) = driver {
                    o.key("su").boolean(super_user);
                    o.key("random").boolean(self.config.random);
                }
            });
        });
        self.outbox.push(conn, welcome);
    }

    /// Sends each livery once on entry, before the roster creates the models:
    /// `sendLooks`. The newcomer's own goes to everyone, everyone else's to `conn` alone.
    pub(super) fn send_looks(&mut self, conn: Option<ConnId>, newcomer: Option<u32>) {
        for slot in 0..self.players.len() {
            let driver = &self.players[slot];
            let look = frame(|w| {
                w.object(|o| {
                    o.key("t").string("look");
                    o.key("id").int(driver.id);
                    o.key("look").json(&driver.look);
                });
            });
            if newcomer == Some(driver.id) {
                self.broadcast(&look);
            } else if let Some(conn) = conn {
                self.outbox.push(conn, look);
            }
        }
    }

    /// `noteam`: you stay on your side, because the other is `full` or because you have
    /// only just changed (`wait`).
    pub(super) fn refuse_team(&mut self, slot: usize, why: &str) {
        self.tell(
            slot,
            frame(|w| {
                w.object(|o| {
                    o.key("t").string("noteam");
                    o.key("why").string(why);
                });
            }),
        );
    }

    /// `respawn`: where the kart was put, and which life this is.
    pub(super) fn tell_respawn(&mut self, slot: usize, at: Spawn) {
        let seq = self.players[slot].spawn_seq;
        self.tell(
            slot,
            frame(|w| {
                w.object(|o| {
                    o.key("t").string("respawn");
                    o.key("x").num(at.x);
                    o.key("y").num(at.y);
                    o.key("z").num(at.z);
                    o.key("yaw").num(at.yaw);
                    o.key("seq").int(seq);
                });
            }),
        );
    }

    /// `nofire`: the shooter's screen already shows this shot. Tell it to take the shot
    /// back: `refuse`. `seq` is missing when a release is refused before any press.
    pub(super) fn refuse(&mut self, slot: usize, seq: Option<f64>) {
        self.tell(
            slot,
            frame(|w| {
                w.object(|o| {
                    o.key("t").string("nofire");
                    if let Some(seq) = seq {
                        o.key("s").num(seq);
                    }
                });
            }),
        );
    }

    /// `freeze`: the kart is frozen for `ms`, or free again at zero.
    pub(super) fn tell_frozen(&mut self, slot: usize, ms: f64) {
        self.tell(
            slot,
            frame(|w| {
                w.object(|o| {
                    o.key("t").string("freeze");
                    o.key("d").num(ms);
                });
            }),
        );
    }

    /// `kb`: a blast threw the kart, so the driver's browser throws its copy too.
    pub(super) fn tell_knocked(&mut self, slot: usize, [vx, vy, vz]: [f64; 3]) {
        self.tell(
            slot,
            frame(|w| {
                w.object(|o| {
                    o.key("t").string("kb");
                    o.key("vx").r2(vx);
                    o.key("vy").r2(vy);
                    o.key("vz").r2(vz);
                });
            }),
        );
    }

    /// `punch`: the kart was sent flying, so the driver's browser throws its copy too.
    pub(super) fn tell_punched(&mut self, slot: usize, yaw: f64, spin: f64, power: f64, ramp: f64) {
        self.tell(
            slot,
            frame(|w| {
                w.object(|o| {
                    o.key("t").string("punch");
                    o.key("yaw").num(yaw);
                    o.key("spin").num(spin);
                    o.key("power").num(power);
                    o.key("ramp").num(ramp);
                });
            }),
        );
    }

    /// `noroom`: there is no place in front of the super user's kart for an enemy.
    pub(super) fn tell_no_room(&mut self, slot: usize) {
        self.tell(
            slot,
            frame(|w| {
                w.object(|o| {
                    o.key("t").string("noroom");
                });
            }),
        );
    }

    /// `bots`: whether the bots are kicked now, for the super user who asked.
    pub(super) fn tell_bots_kicked(&mut self, slot: usize, kicked: bool) {
        self.tell(
            slot,
            frame(|w| {
                w.object(|o| {
                    o.key("t").string("bots");
                    o.key("kicked").boolean(kicked);
                });
            }),
        );
    }

    /// Anyone connected may time the trip to the server and back, a spectator too:
    /// `onPing`. `ms` in the answer is how long the server works on one tick.
    pub(super) fn on_ping(&mut self, conn: ConnId, c: Option<f64>, now: f64) {
        let (Some(c), Some(seat)) = (c, self.seats.get_mut(&conn)) else {
            return;
        };
        if now - seat.pinged_at < PING_GAP_MS {
            return;
        }
        seat.pinged_at = now;
        let load = self.step_ms;
        self.outbox.push(
            conn,
            frame(|w| {
                w.object(|o| {
                    o.key("t").string("pong");
                    o.key("c").num(c);
                    o.key("ms").r2(load);
                });
            }),
        );
    }

    /// `roster`: the scoreboard, to everyone: `sendRoster`.
    pub(super) fn send_roster(&mut self, now: f64) {
        self.last_roster = now;
        let roster = frame(|w| {
            w.object(|o| {
                o.key("t").string("roster");
                o.key("list").array(|list| {
                    for p in &self.players {
                        list.item().object(|o| {
                            o.key("id").int(p.id);
                            o.key("name").string(&p.name);
                            o.key("team").string(p.team.name());
                            o.key("bot").boolean(p.is_bot());
                            if let Some(brain) = self.bots.brain(p.id) {
                                o.key("st").string(brain.style().label());
                            }
                            o.key("k").int(p.kills);
                            o.key("d").int(p.deaths);
                            o.key("c").int(p.caps);
                            o.key("r").int(p.returns);
                            o.key("as").int(p.assists);
                        });
                    }
                });
            });
        });
        self.broadcast(&roster);
    }
}

/// The `w` of a snapshot: who won, or `null` while nobody has.
pub(super) fn write_winner(wire: &mut Wire, winner: Option<Winner>) {
    match winner {
        Some(winner) => wire.string(winner.name()),
        None => wire.null(),
    };
}
