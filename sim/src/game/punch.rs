//! The Power Punch: the glove, the karts it sends flying, and what they slam into.
//!
//! A punch does no damage by itself. Only the fall can wreck a kart, or slamming into a
//! wall or another kart on the way, which costs the more the earlier in the flight it
//! happens.

use super::Game;
use super::events::{Cause, Event};
use super::lagcomp::seen_or_here;
use super::mixed::Unleashed;
use super::player::{By, Glove, Marked, Thrown};
use crate::js;
use crate::mixes::{Hit, MixPunch, mixes};
use crate::physics::{Stood, crash_damage, on_ramp, pass_punch, punch_kart, punch_spin};
use crate::rules::rules;
use crate::surfaces::{Pose, bodies_touch};
use crate::weapons::{KART_LENGTH, glove_at, punch_hits};

/// A punch from further away has less force left for a crash: this much of the gap
/// between the two karts counts as way already flown.
const GAP_SHARE: f64 = 0.3;
/// A punched kart flies up to half a kart length high, which still counts as hitting the
/// kart below.
const FLIGHT_HEIGHT: f64 = 2.7;

impl Game {
    /// Everyone right in front goes flying: `punch`. Only the fall can wreck them.
    pub(super) fn punch(&mut self, slot: usize, now: f64) {
        let p = &self.players[slot];
        let by = By {
            owner: p.id,
            team: p.team,
        };
        let (x, z) = (p.kart.x, p.kart.z);
        let mix = p.using.and_then(|mix| mix.punch);
        let flight = self.new_flight(by, mix);
        self.players[slot].glove = Some(Glove {
            t0: now,
            ms: 0.0,
            // `gloveAt(0)`, which is the nose.
            at: glove_at(0.0).unwrap_or(crate::weapons::NOSE),
            flight,
        });
        self.events.push(Event::Punch {
            player: by.owner,
            x,
            z,
        });
        self.update_glove(slot, now);
    }

    /// Moves the glove on and throws whoever it touches, where the puncher sees them:
    /// `updateGlove`.
    pub(super) fn update_glove(&mut self, slot: usize, now: f64) {
        let out_ms = rules().weapons.punch.out_ms;
        let p = &mut self.players[slot];
        let Some(glove) = p.glove else {
            return;
        };
        let ms = now - glove.t0;
        let Some(to) = glove_at(ms).filter(|_| p.alive) else {
            p.glove = None;
            return;
        };
        // It may be on its way back already.
        let far = if glove.ms < out_ms && ms >= out_ms {
            glove_at(out_ms).unwrap_or(to)
        } else {
            to
        };
        p.glove = Some(Glove {
            ms,
            at: to,
            ..glove
        });
        let (id, team, lag) = (p.id, p.team, p.lag);
        for e in 0..self.players.len() {
            let (p, enemy) = (&self.players[slot], &self.players[e]);
            let thrown =
                (self.flights.iter()).any(|f| f.id == glove.flight && f.hit.contains(&enemy.id));
            let safe = js::max(enemy.shield_until, enemy.away_until) > now;
            if !enemy.alive || enemy.team == team || thrown || safe {
                continue;
            }
            let k = &p.kart;
            let seen = seen_or_here(enemy, Some(p), now - lag);
            if !punch_hits(self.arena, k, seen.pose(), seen.y, glove.at, far) {
                continue;
            }
            // Punched again while still flying or sliding from the last one: a combo,
            // whoever threw them.
            let combo = if enemy.flight.is_some() && enemy.kart.slide_t > 0.0 {
                enemy.combo.max(1) + 1
            } else {
                1
            };
            // A punch from further away has less force left for a crash.
            let apart = ((k.x - seen.x) * (k.x - seen.x) + (k.z - seen.z) * (k.z - seen.z)).sqrt();
            let gap = js::max(0.0, apart - KART_LENGTH);
            let (yaw, spin) = (k.yaw, punch_spin(Pose::from(k), seen.x, seen.z));
            self.players[e].combo = combo;
            self.send_flying(e, yaw, spin, 1.0, glove.flight, now, GAP_SHARE * gap);
            let enemy = &self.players[e];
            self.events.push(Event::Slam {
                by: id,
                victim: enemy.id,
                combo: Some(enemy.combo).filter(|combo| *combo > 1),
            });
        }
    }

    /// Sends the kart in slot `e` flying toward `yaw`, as part of the punch `flight`:
    /// `sendFlying`. `way` is how far the punch had come before it reached this kart.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn send_flying(
        &mut self,
        e: usize,
        yaw: f64,
        spin: f64,
        power: f64,
        flight: u32,
        now: f64,
        way: f64,
    ) {
        let arena = self.arena;
        let punch = self.flights.iter().find(|f| f.id == flight);
        let by = punch.map_or(0, |f| f.by);
        let mark = punch.and_then(|f| {
            let by = By {
                owner: f.by,
                team: f.team,
            };
            f.mix.map(|mix| (mix, by))
        });
        let t = &mut self.players[e];
        // Written as the JavaScript's `!e.flight || !(e.kart.slideT > 0)`.
        #[allow(clippy::neg_cmp_op_on_partial_ord)]
        if t.flight.is_none() || !(t.kart.slide_t > 0.0) {
            t.combo = 1;
        }
        let ramp = js::round2(on_ramp(arena, &t.kart, Some(yaw)));
        punch_kart(&mut t.kart, yaw, spin, power, ramp);
        t.flight = Some(flight);
        t.thrown = Thrown {
            x: t.kart.x,
            z: t.kart.z,
            way,
        };
        // Whoever a mixed punch throws, also at second hand, carries what it does.
        let here = [t.kart.x, t.kart.y, t.kart.z];
        match mark {
            Some((MixPunch::Strike, by)) => {
                t.marked = Some(Marked::Strike { by, ground: here });
            }
            Some((MixPunch::Mines, by)) => {
                t.marked = Some(Marked::Mines {
                    drops: mixes().loose_mines.most,
                    by,
                    at: here,
                });
            }
            None => {}
        }
        // A fall soon after counts as a wreck.
        t.last_attacker = by;
        t.last_attack_t = now;
        t.hurt_by(by, now);
        let id = t.id;
        // One punch throws nobody twice.
        if let Some(f) = self.flights.iter_mut().find(|f| f.id == flight) {
            if !f.hit.contains(&id) {
                f.hit.push(id);
            }
        }
        self.tell_punched(e, yaw, spin, power, ramp);
    }

    /// How far a punched kart has come: `flown`.
    fn flown(&self, e: usize) -> f64 {
        let p = &self.players[e];
        let (dx, dz) = (p.kart.x - p.thrown.x, p.kart.z - p.thrown.z);
        p.thrown.way + (dx * dx + dz * dz).sqrt()
    }

    /// What slamming into something costs a punched kart: `crash`. `into` is the speed it
    /// lost there.
    pub(super) fn crash(&mut self, e: usize, into: f64, now: f64) {
        let Some(flight) = self.players[e].flight else {
            return;
        };
        let cost = crash_damage(into, self.flown(e));
        if cost != 0.0 && !cost.is_nan() {
            let by = (self.flights.iter())
                .find(|f| f.id == flight)
                .map_or(0, |f| f.by);
            self.damage(e, cost, by, Cause::Powerpunch, now);
        }
    }

    /// A punched kart knocks away whoever it slams into, and those knock away the next.
    /// Both get hurt: `updateFlights`.
    pub(super) fn update_flights(&mut self, now: f64) {
        let loose = &mixes().loose_mines;
        let arena = self.arena;
        for s in 0..self.players.len() {
            let p = &mut self.players[s];
            let Some(flight) = p.flight else {
                continue;
            };
            let k = &p.kart;
            let here = [k.x, k.y, k.z];
            if !p.alive || k.slide_t <= 0.0 {
                p.flight = None;
                match p.marked.take() {
                    Some(Marked::Strike { by, ground }) => {
                        let over = arena.surfaces.ground_at(here[0], here[2], here[1] + 0.5);
                        let [x, y, z] = if over > f64::NEG_INFINITY {
                            here
                        } else {
                            ground
                        };
                        self.unleash(Hit::Strike, [x, y + 0.6, z], by, Unleashed::default(), now);
                    }
                    // It did not get far enough to lose one, so it leaves one where it stood.
                    Some(Marked::Mines { drops, by, at }) if drops == loose.most => {
                        self.loose_mine(at, by, now);
                    }
                    _ => {}
                }
                continue;
            }
            if let Some(Marked::Strike { ground, .. }) = &mut p.marked {
                if arena.surfaces.ground_at(here[0], here[2], here[1] + 0.5) > f64::NEG_INFINITY {
                    *ground = here;
                }
            }
            if let Some(Marked::Mines { drops, by, at }) = &mut p.marked {
                let far = js::hypot(here[0] - at[0], here[2] - at[2]);
                if *drops != 0 && far > loose.every {
                    // Where it just was, so it does not set it off itself.
                    let (spot, by) = (*at, *by);
                    *at = here;
                    *drops -= 1;
                    self.loose_mine(spot, by, now);
                }
            }
            let Some((by, team)) = (self.flights.iter())
                .find(|f| f.id == flight)
                .map(|f| (f.by, f.team))
            else {
                continue;
            };
            for e in 0..self.players.len() {
                let (flyer, other) = (&self.players[s], &self.players[e]);
                let thrown =
                    (self.flights.iter()).any(|f| f.id == flight && f.hit.contains(&other.id));
                let safe = js::max(other.shield_until, other.away_until) > now;
                if !other.alive || team == other.team || thrown || safe {
                    continue;
                }
                let apart = (other.kart.y - flyer.kart.y).abs() > FLIGHT_HEIGHT;
                let (a, b) = (Pose::from(&flyer.kart), Pose::from(&other.kart));
                if apart || !bodies_touch(a, b, 0.3) {
                    continue;
                }
                let stood = Stood::from(&other.kart);
                let victim = other.id;
                let Some(pass) = pass_punch(&mut self.players[s].kart, stood) else {
                    continue;
                };
                let way = self.flown(s);
                self.send_flying(e, pass.yaw, pass.spin, pass.power, flight, now, way);
                self.events.push(Event::Slam {
                    by,
                    victim,
                    combo: None,
                });
                self.crash(e, pass.into, now);
                self.crash(s, pass.into, now);
                if !self.players[s].alive {
                    break;
                }
            }
        }
        // A punch that nobody flies from and no glove carries is over.
        let players = &self.players;
        self.flights.retain(|f| {
            let flies = |p: &super::player::Player| {
                p.flight == Some(f.id) || p.glove.is_some_and(|glove| glove.flight == f.id)
            };
            players.iter().any(flies)
        });
    }
}
