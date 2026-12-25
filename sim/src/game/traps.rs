//! What is left on the field to do its work later: mines and Fake Loot Boxes, Lob
//! Sentries, and the rockets of an Airstrike on their way down.

use std::collections::VecDeque;

use super::Game;
use super::combat::Muzzle;
use super::events::{Cause, Event};
use super::mixed::Unleashed;
use super::player::By;
use crate::js;
use crate::mixes::{Hit, Mix, MixDrop, MixOpen, mixes};
use crate::rules::{ProjKind, Weapon, rules};
use crate::solid::KART_RADIUS;
use crate::surfaces::{Pose, body_dist2};
use crate::team::Team;
use crate::weapons::{Vec3, sentry_spot};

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
    /// What is inside a mixed box, which cracks open when someone is near.
    pub open: Option<MixOpen>,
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
    /// When it folds up.
    pub expire: f64,
    /// Rounds that have come due, as a fraction below one between two ticks.
    due: f64,
    /// The part of a health point its rounds have left over.
    rest: f64,
    /// The mix that makes it fire boxing gloves or snowballs, one at a time.
    mix: Option<&'static Mix>,
    /// When a mixed sentry fires next.
    next: f64,
}

/// An Airstrike under way.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Barrage {
    owner: u32,
    team: Team,
    /// The middle of the circle the rockets fall in.
    x: f64,
    z: f64,
    /// How far that circle reaches.
    radius: f64,
    /// What each rocket does where it lands, if not its own blast.
    fx: Option<Hit>,
    /// Where each rocket still to come lands and when, as `[x, y, z, ms]`, soonest first.
    drops: VecDeque<[f64; 4]>,
}

impl Barrage {
    /// The middle of the circle to keep out of, as a bot is shown it.
    pub fn hazard(&self) -> crate::bots::Hazard {
        crate::bots::Hazard {
            team: self.team,
            x: self.x,
            z: self.z,
        }
    }

    /// The circle to keep out of, as a bot is shown it.
    pub fn zone(&self) -> crate::bots::Zone {
        crate::bots::Zone {
            team: self.team,
            x: self.x,
            z: self.z,
            radius: self.radius,
        }
    }
}

/// Where an Airstrike is called, and whose it is: the `pr` of `callStrike`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct StrikeCall {
    /// The middle of it. The height only counts where there is no ground below.
    pub at: [f64; 3],
    /// The direction it was called along, which the browser draws the planes by.
    pub vx: f64,
    /// See [`StrikeCall::vx`].
    pub vz: f64,
    /// The id of the driver who gets the credit.
    pub owner: u32,
    /// Their side.
    pub team: Team,
    /// What each rocket does where it lands, if not its own blast.
    pub fx: Option<Hit>,
}

/// What is different about an Airstrike that is not the usual one: the `over` of
/// `callStrike`. Whatever is left out is as `STRIKE` has it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct StrikeOver {
    /// How far it reaches.
    pub radius: Option<f64>,
    /// How many rockets fall.
    pub rockets: Option<u32>,
    /// How long they keep falling.
    pub ms: Option<f64>,
    /// How long until the first one.
    pub delay_ms: Option<f64>,
}

impl StrikeOver {
    /// One of the small strikes that the Randomizer calls several of at once
    /// (`SMALL_STRIKE`).
    pub fn small() -> Self {
        let small = &mixes().small_strike;
        StrikeOver {
            radius: Some(small.radius),
            rockets: Some(small.rockets),
            ms: Some(small.ms),
            delay_ms: None,
        }
    }
}

impl Game {
    /// A kart lets a mine or a Fake Loot Box go behind it: `dropMine`. `t` is the moment
    /// it was due, which for the mines of one press is not always now.
    ///
    /// `drop` is what the Randomizer drops instead of a mine, and `open` what is inside
    /// its box.
    pub(super) fn drop_trap(
        &mut self,
        slot: usize,
        t: f64,
        decoy: bool,
        drop: Option<MixDrop>,
        open: Option<MixOpen>,
        now: f64,
    ) {
        let decoy = decoy || drop == Some(MixDrop::Box);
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
        let by = By {
            owner: p.id,
            team: p.team,
        };
        let shoot = Event::Shoot {
            weapon: if decoy { Weapon::Decoy } else { Weapon::Mine },
            player: by.owner,
            x: k.x,
            z: k.z,
        };
        if ground > f64::NEG_INFINITY && drop == Some(MixDrop::Lay) {
            self.lay([mx, ground, mz], by, now);
        } else if ground > f64::NEG_INFINITY {
            let id = self.take_id();
            self.traps.push(Trap {
                id,
                owner: by.owner,
                team: by.team,
                at: [mx, ground, mz],
                arm_at: t + rules().weapons.trap_arm_ms,
                expire: t + TRAP_LIFE_MS,
                decoy,
                open,
            });
        }
        self.events.push(shoot);
    }

    /// One of the mines that a mix scatters: `looseMine`. It lies on the ground below
    /// `at`, if there is ground and room.
    pub(super) fn loose_mine(&mut self, [x, y, z]: [f64; 3], by: By, now: f64) {
        let ground = self.arena.surfaces.ground_at(x, z, y + 0.5);
        if ground > f64::NEG_INFINITY && !self.arena.surfaces.blocked(x, z, ground, None) {
            let id = self.take_id();
            self.traps.push(Trap {
                id,
                owner: by.owner,
                team: by.team,
                at: [x, ground, z],
                arm_at: now + rules().weapons.trap_arm_ms,
                expire: now + mixes().loose_mines.ms,
                decoy: false,
                open: None,
            });
        }
    }

    /// One tick for every mine and Fake Loot Box: the second half of `updateProjectiles`.
    pub(super) fn update_traps(&mut self, now: f64) {
        let weapons = &rules().weapons;
        let mine_reach = KART_RADIUS + weapons.mine.r;
        let opens = mixes().opens;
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
                let k = &e.kart;
                let flat2 = (k.x - x) * (k.x - x) + (k.z - z) * (k.z - z);
                // A mixed box cracks open as soon as someone is near.
                if trap.open.is_some() {
                    return flat2 < js::pow(opens, 2.0) && (k.y - y).abs() < 4.0;
                }
                // Stars pass through a fake box without setting it off.
                if trap.decoy && e.acts(Weapon::Shield) {
                    return false;
                }
                // A fake box triggers where a real one would be collected, a mine when
                // the kart touches it.
                let near = if trap.decoy {
                    flat2 < js::pow(BOX_REACH, 2.0)
                } else {
                    body_dist2(Pose::from(k), x, z) < js::pow(mine_reach, 2.0)
                };
                near && (k.y - y).abs() < 1.6
            });
            let Some(hit) = hit else {
                return true;
            };
            let by = By {
                owner: trap.owner,
                team: trap.team,
            };
            if let Some(open) = trap.open {
                let at = [x, y + 0.5, z];
                self.events.push(Event::Explode {
                    at,
                    radius: FIZZLE_RADIUS,
                    cause: None,
                    shot: None,
                });
                let fx = match open {
                    MixOpen::Sentry => Hit::Sentry,
                    MixOpen::Ice => Hit::Ice,
                };
                self.unleash(fx, at, by, Unleashed::default(), now);
                return false;
            }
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
                &[hit],
                None,
                now,
            );
            false
        });
        traps.append(&mut self.traps);
        self.traps = traps;
    }

    /// A sentry unfolds where its ball came to rest, or where a mix puts one:
    /// `deploySentry`. It lasts `ms`. `mix` makes it fire something else than rounds.
    pub(super) fn deploy_turret(
        &mut self,
        ball: Vec3,
        by: By,
        mix: Option<&'static Mix>,
        ms: f64,
        now: f64,
    ) {
        let Some(spot) = sentry_spot(self.arena, ball) else {
            return;
        };
        let id = self.take_id();
        self.turrets.push(Turret {
            id,
            owner: by.owner,
            team: by.team,
            at: [spot.x, spot.y, spot.z],
            from: now + rules().weapons.sentry.start_ms,
            expire: now + ms,
            due: 0.0,
            rest: 0.0,
            mix,
            next: 0.0,
        });
        self.events.push(Event::Deploy {
            at: [spot.x, spot.g, spot.z],
        });
    }

    /// A mixed sentry fires a boxing glove or a snowball at the closest enemy, a little
    /// ahead of where they are: `sentryShot`.
    fn turret_shot(&mut self, i: usize, mix: &'static Mix, now: f64) {
        let turret = self.turrets[i];
        let Some(kind) = mix.shoot.filter(|_| now >= turret.next) else {
            return;
        };
        let range = rules().weapons.sentry.range;
        let Some(e) = self.gun_target(turret.team, turret.at, range, now) else {
            return;
        };
        self.turrets[i].next = now + mix.gap.unwrap_or(f64::NAN);
        let speed = (rules().weapons.projectile(kind).speed).unwrap_or(f64::NAN);
        let k = &self.players[e].kart;
        let [sx, sy, sz] = turret.at;
        let y = k.y + 0.8 - sy;
        let t = js::hypot3(k.x - sx, y, k.z - sz) / speed;
        let (dx, dz) = (k.x + k.vx * t * 0.8 - sx, k.z + k.vz * t * 0.8 - sz);
        let d = match js::hypot3(dx, y, dz) {
            d if d == 0.0 || d.is_nan() => 1.0,
            d => d,
        };
        let aim = Event::Aim {
            sentry: turret.id,
            x: k.x,
            z: k.z,
        };
        let flight = crate::weapons::Flight {
            x: sx + dx / d,
            y: sy + y / d,
            z: sz + dz / d,
            vx: dx / d * speed,
            vy: y / d * speed,
            vz: dz / d * speed,
        };
        let by = By {
            owner: turret.owner,
            team: turret.team,
        };
        let shot = self.add_shot(kind, by, flight);
        shot.fx = mix.hit;
        // What it fires is named as the weapon that fires the same: a boxing glove as the
        // Power Punch, and anything else by its own name.
        let weapon = match (mix.hit, kind) {
            (Some(Hit::Punch), _) => Weapon::Powerpunch,
            (_, ProjKind::Frost) => Weapon::Frost,
            (_, ProjKind::Rocket) => Weapon::Rocket,
            (_, ProjKind::Heavy) => Weapon::Heavy,
            _ => Weapon::Burst,
        };
        self.events.push(aim);
        self.events.push(Event::Shoot {
            weapon,
            player: 0,
            x: sx,
            z: sz,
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
            if let Some(mix) = turret.mix {
                self.turret_shot(i, mix, now);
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
                let rest = self.fire_at(gun, carried, rounds, Cause::Sentry, None, now);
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

    /// The call came through: rockets fall on the ground around it, spread over the whole
    /// circle: `callStrike`. Browsers get every landing spot and time up front, so they
    /// can mark and draw them on time.
    pub(super) fn call_strike(&mut self, call: StrikeCall, over: StrikeOver, now: f64) {
        let spec = &rules().weapons.strike;
        let radius = over.radius.unwrap_or(spec.radius);
        let rockets = over.rockets.unwrap_or(spec.rockets);
        let delay_ms = over.delay_ms.unwrap_or(spec.delay_ms);
        let ms = over.ms.unwrap_or(spec.ms);
        let [fx, fy, fz] = call.at;
        let count = rockets as usize;
        // 6.28 and not a full turn to the last digit: it is what the JavaScript multiplies
        // by, and the same dice must give the same spots.
        #[allow(clippy::approx_constant)]
        let turn = self.rng.random() * 6.28;
        // The rockets land in a shuffled order.
        let mut order: Vec<usize> = (0..count).collect();
        for i in (1..count).rev() {
            let j = self.rng.below(i + 1);
            order.swap(i, j);
        }
        let mut drops = VecDeque::with_capacity(count);
        for (i, n) in order.into_iter().enumerate() {
            let (i, n) = (i as f64, n as f64);
            let r = (radius - 1.5) * js::pow((n + 0.5) / f64::from(rockets), spec.spread);
            let a = turn + n * ROCKET_TURN;
            let (x, z) = (fx + js::cos(a) * r, fz + js::sin(a) * r);
            let y = self.arena.surfaces.ground_at(x, z, 200.0);
            if y > f64::NEG_INFINITY {
                let at = now + delay_ms + i * ms / (f64::from(rockets) - 1.0);
                drops.push_back([js::round2(x), js::round2(y), js::round2(z), js::round(at)]);
            }
        }
        let ground = self.arena.surfaces.ground_at(fx, fz, 200.0);
        self.events.push(Event::Strike {
            team: call.team,
            yaw: js::atan2(call.vx, call.vz),
            fx: call.fx,
            radius: over.radius.filter(|r| *r != 0.0).map(|_| radius),
            at: [
                fx,
                if ground > f64::NEG_INFINITY {
                    ground
                } else {
                    fy
                },
                fz,
            ],
            until: now + delay_ms + ms,
            // A copy for the browsers: the barrage uses its own list up.
            drops: drops.iter().copied().collect(),
        });
        self.barrages.push(Barrage {
            owner: call.owner,
            team: call.team,
            x: fx,
            z: fz,
            radius,
            fx: call.fx,
            drops,
        });
    }

    /// The rockets whose time has come land: `updateStrikes`.
    pub(super) fn update_barrages(&mut self, now: f64) {
        let spec = &rules().weapons.strike;
        for i in 0..self.barrages.len() {
            while let Some(barrage) = self.barrages.get_mut(i) {
                let by = By {
                    owner: barrage.owner,
                    team: barrage.team,
                };
                let fx = barrage.fx;
                if !barrage.drops.front().is_some_and(|drop| drop[3] <= now) {
                    break;
                }
                let Some([x, y, z, _]) = barrage.drops.pop_front() else {
                    break;
                };
                let at = [x, y + 0.4, z];
                match fx {
                    Some(fx) => self.unleash(fx, at, by, Unleashed::default(), now),
                    None => self.explode(
                        at,
                        by.owner,
                        by.team,
                        &spec.blast,
                        Cause::Airstrike,
                        &[],
                        None,
                        now,
                    ),
                }
            }
        }
        self.barrages.retain(|barrage| !barrage.drops.is_empty());
    }
}
