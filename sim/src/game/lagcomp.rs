//! Where a kart was a moment ago, and where the driver aiming at it saw it.
//!
//! A browser draws the other karts slightly in the past. A shot or a ram that looks like a
//! hit on the attacker's screen should be one, so the server keeps each kart's recent
//! positions and judges against the one the attacker was looking at.

use super::Game;
use super::player::{Footprint, Player};
use crate::js;
use crate::kart::Kart;
use crate::net::net;
use crate::rules::rules;
use crate::surfaces::Pose;

/// A kart that seems to have moved further than this between then and now was moved by a
/// respawn, not by driving. Squared.
const RESPAWN_JUMP2: f64 = 36.0;

/// Where a kart is or was: enough to test whether something touches it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct At {
    /// Position.
    pub x: f64,
    /// See [`At::x`].
    pub y: f64,
    /// See [`At::x`].
    pub z: f64,
    /// Heading.
    pub yaw: f64,
}

impl At {
    /// Its body on the ground.
    pub fn pose(self) -> Pose {
        Pose {
            x: self.x,
            z: self.z,
            yaw: self.yaw,
        }
    }
}

impl From<&Kart> for At {
    fn from(k: &Kart) -> Self {
        At {
            x: k.x,
            y: k.y,
            z: k.z,
            yaw: k.yaw,
        }
    }
}

/// Where a kart is, and where the driver attacking it saw it if that is somewhere else.
/// Contact counts for either, so what looks like a hit on the attacker's screen is one.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Poses {
    now: At,
    seen: Option<At>,
}

impl Poses {
    /// Whether `test` holds for where the kart is or for where it was seen.
    pub fn any(self, test: impl Fn(At) -> bool) -> bool {
        test(self.now) || self.seen.is_some_and(test)
    }

    /// Where the attacker saw the kart, or where it is if that is the same: the last of
    /// the JavaScript's list.
    pub fn last(self) -> At {
        self.seen.unwrap_or(self.now)
    }
}

/// Positions kept for judging shots: the longest catch-up plus the longest view delay, in
/// ticks, and two to spare (`TRAIL`).
pub(super) fn trail_length() -> usize {
    let weapons = &rules().weapons;
    net().ticks_in(weapons.max_catch_up_ms + weapons.max_view_delay_ms) as usize + 2
}

/// Where `shooter` saw this kart at the server time `when`, if that is not simply where it
/// is: `seenKart`, which answers with the kart itself where this answers `None`.
///
/// People see others slightly late, bots do not. A shooter who has left sees nothing late
/// either.
pub(super) fn seen_kart(e: &Player, shooter: Option<&Player>, when: f64) -> Option<At> {
    let shooter = shooter.filter(|shooter| !shooter.is_bot())?;
    let at = when - shooter.view;
    let mut i = e.trail.len().checked_sub(1)?;
    while i > 0 && e.trail[i].t > at {
        i -= 1;
    }
    let a: Footprint = e.trail[i];
    let b = e.trail.get(i + 1).copied().unwrap_or(a);
    let f = if b.t > a.t {
        js::min(1.0, js::max(0.0, (at - a.t) / (b.t - a.t)))
    } else {
        0.0
    };
    let turn = js::atan2(js::sin(b.yaw - a.yaw), js::cos(b.yaw - a.yaw));
    let seen = At {
        x: a.x + (b.x - a.x) * f,
        y: a.y + (b.y - a.y) * f,
        z: a.z + (b.z - a.z) * f,
        yaw: a.yaw + turn * f,
    };
    let (dx, dz) = (seen.x - e.kart.x, seen.z - e.kart.z);
    // Written as the JavaScript's `> 36 ? kart : seen`, which keeps a distance that is not
    // a number.
    let jumped = dx * dx + dz * dz > RESPAWN_JUMP2;
    (!jumped).then_some(seen)
}

/// Where `shooter` saw this kart, or where it is if that is the same thing.
pub(super) fn seen_or_here(e: &Player, shooter: Option<&Player>, when: f64) -> At {
    seen_kart(e, shooter, when).unwrap_or(At::from(&e.kart))
}

impl Game {
    /// Where the kart in slot `e` is, and where the driver in slot `attacker` saw it:
    /// `poses`.
    pub(super) fn poses(&self, e: usize, attacker: usize, now: f64) -> Poses {
        let (e, attacker) = (&self.players[e], &self.players[attacker]);
        Poses {
            now: At::from(&e.kart),
            seen: seen_kart(e, Some(attacker), now - attacker.lag),
        }
    }

    /// Notes where every kart is now: `remember`, for all of them.
    pub(super) fn remember_karts(&mut self) {
        let (t, keep) = (self.clock, trail_length());
        for p in &mut self.players {
            let k = &p.kart;
            p.trail.push_back(Footprint {
                t,
                x: k.x,
                y: k.y,
                z: k.z,
                yaw: k.yaw,
            });
            if p.trail.len() > keep {
                p.trail.pop_front();
            }
        }
    }
}
