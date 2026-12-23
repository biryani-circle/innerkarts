//! What is left on the field to do its work later: mines and Fake Loot Boxes, Lob
//! Sentries, and the rockets of an Airstrike on their way down.

use std::collections::VecDeque;

use super::Game;
use super::combat::Muzzle;
use super::events::{Cause, Event};
use super::shots::Shot;
use crate::js;
use crate::rules::rules;
use crate::solid::KART_RADIUS;
use crate::surfaces::{Pose, body_dist2};
use crate::team::Team;

/// A mine lies this far behind the middle of the kart that dropped it.
const DROP_BEHIND: f64 = 2.8;
/// A mine nobody drove over is gone after this long, with a small puff this wide.
pub(super) const TRAP_LIFE_MS: f64 = 40000.0;
const FIZZLE_RADIUS: f64 = 1.5;
/// A Fake Loot Box goes off where a real one would be collected.
const BOX_REACH: f64 = 2.7;
/// The golden angle, near enough: each rocket of an Airstrike lands this much further
/// round the circle than the one before, which spreads them evenly.
const ROCKET_TURN: f64 = 2.4;

/// A mine, or a Fake Loot Box (`decoy`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Trap {
    /// Its number in snapshots.
    pub id: u32,
    /// The id of the driver who dropped it.
    pub owner: u32,
    /// Whose side it is on.
    pub team: Team,
    /// Where it lies.
    pub at: [f64; 3],
    /// From when it goes off.
    pub arm_at: f64,
    /// When it is gone if nobody set it off.
    pub expire: f64,
    /// A Fake Loot Box.
    pub decoy: bool,
}

/// A Lob Sentry: a gun on a post that shoots at enemies in view.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Turret {
    /// Its number in snapshots.
    pub id: u32,
    owner: u32,
    /// Whose side it is on.
    pub team: Team,
    /// Where its gun is.
    pub at: [f64; 3],
    /// It shoots from this moment until it expires.
    from: f64,
    expire: f64,
    /// Rounds that have come due, as a fraction below one between two ticks.
    due: f64,
    /// The part of a health point its rounds have left over.
    rest: f64,
}

/// An Airstrike under way.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Barrage {
    owner: u32,
    team: Team,
    /// Where the flare landed: the middle of the circle the rockets fall in.
    x: f64,
    z: f64,
    /// Where each rocket still to come lands and when, as `[x, y, z, ms]`, soonest first.
    drops: VecDeque<[f64; 4]>,
}

impl Barrage {
    /// The circle to keep out of, as a bot is shown it.
    pub fn hazard(&self) -> crate::bots::Hazard {
        crate::bots::Hazard {
            team: self.team,
            x: self.x,
            z: self.z,
        }
    }
}

impl Game {
    /// A kart lets a mine or a Fake Loot Box go behind it: `dropMine`. `t` is the moment
    /// it was due, which for the mines of one press is not always now.
    pub(super) fn drop_trap(&mut self, slot: usize, t: f64, decoy: bool) {
        let p = &self.players[slot];
        let k = &p.kart;
        let (fx, fz) = (js::sin(k.yaw), js::cos(k.yaw));
        let (mx, mz) = (k.x - fx * DROP_BEHIND, k.z - fz * DROP_BEHIND);
        // Mines fall to the ground. A fake box floats where it is let go.
        let ground = if decoy && !k.grounded {
            k.y
        } else {
            self.arena.surfaces.ground_at(mx, mz, k.y + 0.5)
        };
        let (owner, team) = (p.id, p.team);
        let shoot = Event::Shoot {
            weapon: if decoy {
                crate::rules::Weapon::Decoy
            } else {
                crate::rules::Weapon::Mine
            },
            player: owner,
            x: k.x,
            z: k.z,
        };
        if ground > f64::NEG_INFINITY {
            let id = self.take_id();
            self.traps.push(Trap {
                id,
                owner,
                team,
                at: [mx, ground, mz],
                arm_at: t + rules().weapons.trap_arm_ms,
                expire: t + TRAP_LIFE_MS,
                decoy,
            });
        }
        self.events.push(shoot);
    }

    /// One tick for every mine and Fake Loot Box: the second half of `updateProjectiles`.
    pub(super) fn update_traps(&mut self, now: f64) {
        let weapons = &rules().weapons;
        let mine_reach = KART_RADIUS + weapons.mine.r;
        // Out of the game while they are judged, as the shots are.
        let mut traps = std::mem::take(&mut self.traps);
        traps.retain(|trap| {
            let [x, y, z] = trap.at;
            if now > trap.expire {
                self.events.push(Event::Explode {
                    at: trap.at,
                    radius: FIZZLE_RADIUS,
                    cause: None,
                    shot: None,
                });
                return false;
            }
            if now < trap.arm_at {
                return true;
            }
            let hit = self.players.iter().position(|e| {
                if !e.alive || e.team == trap.team || e.away_until > now {
                    return false;
                }
                // Stars pass through a fake box without setting it off.
                if trap.decoy && e.acts(crate::rules::Weapon::Shield) {
                    return false;
                }
                // A fake box triggers where a real one would be collected, a mine when
                // the kart touches it.
                let k = &e.kart;
                let near = if trap.decoy {
                    (k.x - x) * (k.x - x) + (k.z - z) * (k.z - z) < BOX_REACH * BOX_REACH
                } else {
                    body_dist2(Pose::from(k), x, z) < mine_reach * mine_reach
                };
                near && (k.y - y).abs() < 1.6
            });
            let Some(hit) = hit else {
                return true;
            };
            let (spec, how) = if trap.decoy {
                (&weapons.decoy, Cause::Decoy)
            } else {
                (&weapons.mine.blast, Cause::Mine)
            };
            self.explode(
                [x, y + 0.5, z],
                trap.owner,
                trap.team,
                spec,
                how,
                Some(hit),
                None,
                now,
            );
            false
        });
        traps.append(&mut self.traps);
        self.traps = traps;
    }

    /// A thrown sentry has landed and unfolds: `deploySentry`.
    pub(super) fn deploy_turret(&mut self, shot: &Shot, now: f64) {
        let spec = &rules().weapons.sentry;
        let s = &shot.flight;
        let ground = self.arena.surfaces.ground_at(s.x, s.z, s.y + 0.5);
        if ground == f64::NEG_INFINITY {
            return;
        }
        let id = self.take_id();
        self.turrets.push(Turret {
            id,
            owner: shot.owner,
            team: shot.team,
            at: [s.x, js::max(ground, s.y - 1.0) + spec.height, s.z],
            from: now + spec.start_ms,
            expire: now + spec.life_ms,
            due: 0.0,
            rest: 0.0,
        });
        self.events.push(Event::Deploy {
            at: [s.x, ground, s.z],
        });
    }

    /// One tick for every sentry: `updateSentries`.
    pub(super) fn update_turrets(&mut self, dt: f64, now: f64) {
        let rate = rules().weapons.gun.rate;
        for i in 0..self.turrets.len() {
            let turret = &mut self.turrets[i];
            if now < turret.from {
                continue;
            }
            turret.due += dt * rate;
            let rounds = turret.due.floor();
            // Rounds do not build up while there is nothing to shoot.
            turret.due -= rounds;
            if rounds != 0.0 && !rounds.is_nan() {
                let gun = Muzzle {
                    id: turret.id,
                    owner: turret.owner,
                    team: turret.team,
                    at: turret.at,
                };
                let carried = turret.rest;
                let rest = self.fire_at(gun, carried, rounds, Cause::Sentry, now);
                self.turrets[i].rest = rest;
            }
        }
        let events = &mut self.events;
        self.turrets.retain(|turret| {
            if now < turret.expire {
                return true;
            }
            events.push(Event::Spark {
                at: turret.at,
                snow: false,
                shot: None,
            });
            false
        });
    }

    /// The flare landed: rockets fall on the ground around it, spread over the whole
    /// circle: `callStrike`. Browsers get every landing spot and time up front, so they
    /// can mark and draw them on time.
    pub(super) fn call_strike(&mut self, at: [f64; 3], owner: u32, team: Team, now: f64) {
        let spec = &rules().weapons.strike;
        let [fx, fy, fz] = at;
        let rockets = spec.rockets as usize;
        // 6.28 and not a full turn to the last digit: it is what the JavaScript multiplies
        // by, and the same dice must give the same spots.
        #[allow(clippy::approx_constant)]
        let turn = self.rng.random() * 6.28;
        // The rockets land in a shuffled order.
        let mut order: Vec<usize> = (0..rockets).collect();
        for i in (1..rockets).rev() {
            let j = self.rng.below(i + 1);
            order.swap(i, j);
        }
        let mut drops = VecDeque::with_capacity(rockets);
        for (i, n) in order.into_iter().enumerate() {
            let (i, n) = (i as f64, n as f64);
            let r = (spec.radius - 1.5) * ((n + 0.5) / f64::from(spec.rockets)).sqrt();
            let a = turn + n * ROCKET_TURN;
            let (x, z) = (fx + js::cos(a) * r, fz + js::sin(a) * r);
            let y = self.arena.surfaces.ground_at(x, z, 200.0);
            if y > f64::NEG_INFINITY {
                let at = now + spec.delay_ms + i * spec.ms / (f64::from(spec.rockets) - 1.0);
                drops.push_back([js::round2(x), js::round2(y), js::round2(z), js::round(at)]);
            }
        }
        let ground = self.arena.surfaces.ground_at(fx, fz, 200.0);
        self.events.push(Event::Strike {
            at: [
                fx,
                if ground > f64::NEG_INFINITY {
                    ground
                } else {
                    fy
                },
                fz,
            ],
            until: now + spec.delay_ms + spec.ms,
            // A copy for the browsers: the barrage uses its own list up.
            drops: drops.iter().copied().collect(),
        });
        self.barrages.push(Barrage {
            owner,
            team,
            x: fx,
            z: fz,
            drops,
        });
    }

    /// The rockets whose time has come land: `updateStrikes`.
    pub(super) fn update_barrages(&mut self, now: f64) {
        let spec = &rules().weapons.strike;
        for i in 0..self.barrages.len() {
            while let Some(barrage) = self.barrages.get_mut(i) {
                let (owner, team) = (barrage.owner, barrage.team);
                if !barrage.drops.front().is_some_and(|drop| drop[3] <= now) {
                    break;
                }
                let Some([x, y, z, _]) = barrage.drops.pop_front() else {
                    break;
                };
                self.explode(
                    [x, y + 0.4, z],
                    owner,
                    team,
                    &spec.blast,
                    Cause::Airstrike,
                    None,
                    None,
                    now,
                );
            }
        }
        self.barrages.retain(|barrage| !barrage.drops.is_empty());
    }
}
