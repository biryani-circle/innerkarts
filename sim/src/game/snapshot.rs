//! The state of the match, as every browser gets it after every second tick.
//!
//! Nearly all of a snapshot is the same for everyone, so that part is written once. A
//! spectator gets it as it is. A driver gets it with their own state (`self`) added at the
//! end, and a connection that was skipped while it could not keep up gets the events it
//! missed put in front of the new ones.
//!
//! The layout is `broadcastSnapshot` of `server/game.js`, key for key and column for
//! column: the browser reads the rows by position.

use std::fmt::Write as _;

use super::events::write_all;
use super::player::Player;
use super::seats::{Missed, write_winner};
use super::wire::Wire;
use super::{Frame, Game};
use crate::kart::Kart;
use crate::mixes::{hit_index, mixes_of};
use crate::rules::{ProjKind, Weapon};
use crate::team::Team;

/// A connection that falls behind keeps at most about this many events for later. Past
/// it, a snapshot's events are no longer added.
const MISSED_MAX: usize = 500;

/// The bits of a kart's flags in a snapshot row.
mod bit {
    pub const ALIVE: u32 = 1;
    pub const SHIELDED: u32 = 2;
    pub const BOOSTING: u32 = 4;
    pub const CARRYING: u32 = 8;
    pub const FROZEN: u32 = 16;
    pub const SPIKY: u32 = 32;
    pub const AIMING: u32 = 64;
    pub const ACTING: u32 = 128;
    pub const ALIGHT: u32 = 256;
    pub const COLD: u32 = 512;
}

impl Game {
    /// Sends everyone the state of the match and what happened since the last time:
    /// `broadcastSnapshot`.
    pub(super) fn broadcast_snapshot(&mut self, now: f64) {
        let mut wire = std::mem::take(&mut self.wire);
        wire.clear();
        self.write_state(&mut wire, now);
        // Up to here the text is the same for everyone, and ends in `"e":[`.
        let head = wire.len();
        write_all(&self.events, &mut wire);
        let (state, events) = wire.as_str().split_at(head);
        let count = self.events.len();

        let mut own = Wire::with_capacity(512);
        for p in &self.players {
            let Some(conn) = p.conn else {
                continue;
            };
            let Some(seat) = self.seats.get_mut(&conn) else {
                continue;
            };
            if seat.congested {
                keep(&mut seat.missed, events, count);
                continue;
            }
            own.clear();
            write_own(&mut own, p, now);
            let mut text = String::with_capacity(wire.len() + own.len() + 16);
            text.push_str(state);
            caught_up(&mut text, seat.missed.take(), events);
            let _ = write!(text, "],\"self\":{}}}", own.as_str());
            self.outbox.push(conn, text.into());
        }

        // Every spectator who missed nothing gets the very same frame.
        let mut shared: Option<Frame> = None;
        for conn in &self.watchers {
            let Some(seat) = self.seats.get_mut(conn) else {
                continue;
            };
            if seat.congested {
                keep(&mut seat.missed, events, count);
                continue;
            }
            let frame = match seat.missed.take() {
                None => shared
                    .get_or_insert_with(|| format!("{state}{events}]}}").into())
                    .clone(),
                missed => {
                    let mut text = String::with_capacity(wire.len() + 2);
                    text.push_str(state);
                    caught_up(&mut text, missed, events);
                    text.push_str("]}");
                    text.into()
                }
            };
            self.outbox.push(*conn, frame);
        }

        self.wire = wire;
        self.events.clear();
        // Everyone has been told where these shots came from.
        for shot in &mut self.shots {
            shot.from = None;
        }
    }

    /// The part of a snapshot that is the same for everyone, up to and including the
    /// opening bracket of its events.
    fn write_state(&self, w: &mut Wire, now: f64) {
        w.raw("{\"t\":\"s\",\"st\":").r2(self.clock);
        w.raw(",\"ph\":").int(self.phase.phase as u8);
        w.raw(",\"w\":");
        write_winner(w, self.phase.winner);
        w.raw(",\"tl\":");
        // `null` in a match without a time limit.
        match self.phase.time_left(now) {
            Some(left) => w.num(left),
            None => w.null(),
        };
        w.raw(",\"sc\":").array(|a| {
            a.item().int(self.score.red);
            a.item().int(self.score.blue);
        });
        w.raw(",\"p\":").array(|rows| {
            for p in &self.players {
                write_kart_row(rows.item(), p, now);
            }
        });
        w.raw(",\"f\":").array(|rows| {
            for team in Team::ALL {
                let f = &self.flags.of[team];
                rows.item().array(|a| {
                    a.item().int(f.state as u8);
                    a.item().r2(f.x);
                    a.item().r2(f.y);
                    a.item().r2(f.z);
                    a.item().int(f.carrier);
                    a.item().num(self.flags.returns_in(team, now));
                });
            }
        });
        w.raw(",\"b\":\"");
        for b in &self.boxes {
            w.bit(b.active);
        }
        w.raw("\",\"r\":").array(|rows| {
            // An Airstrike is called, not thrown: nobody sees its call fly.
            for s in (self.shots.iter()).filter(|s| s.kind != ProjKind::Airstrike) {
                rows.item().array(|a| {
                    a.item().int(s.id);
                    a.item().int(s.kind as u8);
                    a.item().r2(s.flight.x);
                    a.item().r2(s.flight.y);
                    a.item().r2(s.flight.z);
                    a.item().r2(s.flight.vx);
                    a.item().r2(s.flight.vy);
                    a.item().r2(s.flight.vz);
                    a.item().bit(s.stuck);
                    a.item().int(s.team.index() as u8);
                    a.item().int(s.owner);
                    a.item().num(s.tag);
                    // Whether it is armed yet, and what a mixed shot does where it lands,
                    // so other browsers know that it will not go off the way it looks.
                    let fx = s.fx.map_or(0, |fx| hit_index(fx) as u32 + 1);
                    a.item().int(u32::from(s.arm > 0.0) + 2 * fx);
                    // The muzzle, the first time anyone hears of this shot.
                    if let Some([x, y, z]) = s.from {
                        a.item().array(|from| {
                            from.item().num(x);
                            from.item().num(y);
                            from.item().num(z);
                        });
                    }
                });
            }
        });
        w.raw(",\"m\":").array(|rows| {
            for m in &self.traps {
                rows.item().array(|a| {
                    a.item().int(m.id);
                    a.item().r2(m.at[0]);
                    a.item().r2(m.at[1]);
                    a.item().r2(m.at[2]);
                    a.item().int(m.team.index() as u8);
                    a.item().bit(now >= m.arm_at);
                    a.item().bit(m.decoy);
                });
            }
        });
        w.raw(",\"g\":").array(|rows| {
            for g in &self.turrets {
                rows.item().array(|a| {
                    a.item().int(g.id);
                    a.item().r2(g.at[0]);
                    a.item().r2(g.at[1]);
                    a.item().r2(g.at[2]);
                    a.item().int(g.team.index() as u8);
                });
            }
        });
        w.raw(",\"h\":").array(|rows| {
            for f in &self.fires {
                rows.item().array(|a| {
                    a.item().int(f.id);
                    a.item().r2(f.at[0]);
                    a.item().r2(f.at[1]);
                    a.item().r2(f.at[2]);
                    a.item().int(f.team.index() as u8);
                    a.item().num(f.until);
                    if f.size.is_some() || f.ice {
                        a.item().num(f.size.unwrap_or(1.0));
                        a.item().bit(f.ice);
                    }
                });
            }
        });
        w.raw(",\"e\":[");
    }
}

/// One kart's row of `p`: id, position, heading, health, flags, weapon, ammo, seconds to
/// respawn, pickup id, and how long its spikes have been spinning. A kart that holds a
/// mixed weapon has two more: what the balls of its Spiky do and which are gone (`om`),
/// and which mix it is, counted from 1 (`mi`).
fn write_kart_row(w: &mut Wire, p: &Player, now: f64) {
    let k = &p.kart;
    let spikes = p.action.filter(|action| action.weapon == Weapon::Orbit);
    let flags = [
        (p.alive, bit::ALIVE),
        (p.shield_until > now, bit::SHIELDED),
        (k.boost_t > 0.0, bit::BOOSTING),
        (p.carrying.is_some(), bit::CARRYING),
        (p.frozen_until > now, bit::FROZEN),
        (spikes.is_some(), bit::SPIKY),
        (p.charge.is_some(), bit::AIMING),
        (p.action.is_some(), bit::ACTING),
        (p.burn.is_some_and(|burn| burn.left > 0.0), bit::ALIGHT),
        (k.cold_t > 0.0, bit::COLD),
    ];
    let flags = flags
        .iter()
        .fold(0, |all, (set, bit)| if *set { all | bit } else { all });
    let respawn_in = if p.alive {
        0.0
    } else {
        crate::js::max(0.0, ((p.respawn_at - now) / 1000.0).ceil())
    };
    w.array(|a| {
        a.item().int(p.id);
        a.item().r2(k.x);
        a.item().r2(k.y);
        a.item().r2(k.z);
        a.item().r3(k.yaw);
        a.item().num(crate::js::max(0.0, p.hp.ceil()));
        a.item().int(flags);
        a.item().int(p.weapon.map_or(0, |weapon| weapon as u8 + 1));
        a.item().int(p.ammo);
        a.item().num(respawn_in);
        a.item().int(p.pickup_id);
        a.item().num(spikes.map_or(0.0, |action| now - action.t0));
        if let (Some(weapon), Some(mix)) = (p.weapon, p.mix) {
            let balls = spikes.map_or(0, |action| {
                let touch = mix.touch.map_or(0, |touch| hit_index(touch) as u32 + 1);
                touch * 32 + action.used
            });
            let place = mixes_of(weapon).iter().position(|m| std::ptr::eq(m, mix));
            a.item().int(balls);
            a.item().int(place.map_or(0, |place| place as u32 + 1));
        }
    });
}

/// A driver's own state: which of their commands have run, and their kart in full, which
/// their browser corrects its prediction by. Nothing is rounded here.
fn write_own(w: &mut Wire, p: &Player, now: f64) {
    w.object(|o| {
        o.key("q").int(p.spawn_seq);
        o.key("ack").num(p.ack);
        o.key("gives").int(p.gives);
        o.key("owed").int(p.owed);
        write_kart(o.key("kart"), &p.kart);
        o.key("frozen")
            .num(crate::js::max(0.0, p.frozen_until - now));
        if let Some(mix) = p.mix {
            o.key("mix").string(&mix.key);
        }
    });
}

/// A kart with the fields and the order of `newKart` in `shared/physics.js`.
fn write_kart(w: &mut Wire, k: &Kart) {
    w.object(|o| {
        o.key("x").num(k.x);
        o.key("y").num(k.y);
        o.key("z").num(k.z);
        o.key("yaw").num(k.yaw);
        o.key("vx").num(k.vx);
        o.key("vy").num(k.vy);
        o.key("vz").num(k.vz);
        o.key("speed").num(k.speed);
        o.key("corner").num(k.corner);
        o.key("bite").num(k.bite);
        o.key("thrown").num(k.thrown);
        o.key("grounded").boolean(k.grounded);
        o.key("boostT").num(k.boost_t);
        o.key("orbitT").num(k.orbit_t);
        o.key("starT").num(k.star_t);
        o.key("iceT").num(k.ice_t);
        o.key("coldT").num(k.cold_t);
        o.key("slideT").num(k.slide_t);
        o.key("spin").num(k.spin);
        o.key("padCd").num(k.pad_cd);
        o.key("pitch").num(k.pitch);
        o.key("roll").num(k.roll);
        o.key("pitchV").num(k.pitch_v);
        o.key("rollV").num(k.roll_v);
        o.key("dip").num(k.dip);
        o.key("hops").int(k.hops);
        o.key("climb").num(k.climb);
        o.key("climbY").num(k.climb_y);
        o.key("climbX").num(k.climb_x);
        o.key("climbZ").num(k.climb_z);
        o.key("hop").num(k.hop);
        o.key("hopY").num(k.hop_y);
    });
}

/// A connection that cannot keep up would get older and older positions. It is skipped
/// instead, and what happened is kept for it: `congested`.
fn keep(missed: &mut Option<Missed>, events: &str, count: usize) {
    let missed = missed.get_or_insert_with(Missed::default);
    if missed.count >= MISSED_MAX || count == 0 {
        return;
    }
    if !missed.text.is_empty() {
        missed.text.push(',');
    }
    missed.text.push_str(events);
    missed.count += count;
}

/// Appends a snapshot's events, behind those the connection missed if it missed any:
/// `caughtUp`.
fn caught_up(text: &mut String, missed: Option<Missed>, events: &str) {
    if let Some(missed) = missed.filter(|missed| !missed.text.is_empty()) {
        text.push_str(&missed.text);
        if !events.is_empty() {
            text.push(',');
        }
    }
    text.push_str(events);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missed_events_come_first_and_keep_their_commas() {
        let mut missed = None;
        keep(&mut missed, "", 0);
        keep(&mut missed, r#"{"k":"start"}"#, 1);
        keep(&mut missed, r#"{"k":"a"},{"k":"b"}"#, 2);
        assert_eq!(missed.as_ref().map(|m| m.count), Some(3));
        let mut text = String::from("[");
        caught_up(&mut text, missed, r#"{"k":"c"}"#);
        assert_eq!(text, r#"[{"k":"start"},{"k":"a"},{"k":"b"},{"k":"c"}"#);

        let mut text = String::from("[");
        let only_missed = Some(Missed {
            text: r#"{"k":"a"}"#.to_owned(),
            count: 1,
        });
        caught_up(&mut text, only_missed, "");
        assert_eq!(text, r#"[{"k":"a"}"#);
    }

    #[test]
    fn a_kart_is_written_with_every_field_of_new_kart() {
        let kart = Kart::new(1.5, 0.0, -2.0, 0.25);
        let mut wire = Wire::default();
        write_kart(&mut wire, &kart);
        let read: Kart = serde_json::from_str(wire.as_str()).expect("a kart");
        assert_eq!(read, kart);
        assert!(
            wire.as_str()
                .starts_with(r#"{"x":1.5,"y":0,"z":-2,"yaw":0.25,"vx":0,"#)
        );
    }
}
