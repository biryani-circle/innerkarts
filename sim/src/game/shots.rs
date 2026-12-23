//! Everything in flight: bullets, rockets, snowballs, and what is thrown.

use super::Game;
use super::events::{Cause, Event, ShotInfo};
use super::lagcomp::seen_or_here;
use super::sight::los;
use crate::arena::kill_y;
use crate::js;
use crate::kart::Kart;
use crate::net::net;
use crate::rules::{ProjKind, rules};
use crate::solid::KART_RADIUS;
use crate::surfaces::{Pose, body_dist2};
use crate::team::Team;
use crate::weapons::{Flight, fly_shot, hits_terrain, shot_launch};

/// A shot is moved in pieces no longer than this, so a fast or small one cannot skip a
/// thin wall.
const SWEEP: f64 = 0.3;
/// A flight with less time left than this is over. Its time is counted down in pieces
/// that do not add up exactly.
const SPENT: f64 = 1e-8;

/// One projectile.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Shot {
    /// Its number in snapshots.
    pub id: u32,
    /// What it is.
    pub kind: ProjKind,
    /// The id of the driver who fired it.
    pub owner: u32,
    /// Whose side it is on.
    pub team: Team,
    /// What it does its damage as.
    pub how: Cause,
    /// Fire sequence number times 64, plus its count within that press, so the shooter's
    /// browser can match it to the one it drew.
    pub tag: f64,
    /// Where it is and how fast it moves.
    pub flight: Flight,
    /// Seconds it has left to fly.
    pub life: f64,
    /// A Lob-Grenuke that has landed and lies waiting.
    pub stuck: bool,
    /// The cannon volley it belongs to.
    pub volley: Option<u32>,
    /// Seconds until it can hit a kart: a throw first has to clear its own.
    pub arm: f64,
    /// The muzzle, rounded, until everyone has been told about this shot.
    pub from: Option<[f64; 3]>,
    /// When a stuck Lob-Grenuke goes off by itself.
    fuse_at: f64,
    /// From when a kart coming close sets it off.
    live_at: f64,
}

impl Shot {
    /// Which shot an impact belongs to: `shotInfo`.
    pub fn info(&self) -> ShotInfo {
        ShotInfo {
            id: self.id,
            owner: self.owner,
            tag: self.tag,
            from: self.from,
            kind: self.kind,
            team: self.team,
        }
    }

    fn at(&self) -> [f64; 3] {
        [self.flight.x, self.flight.y, self.flight.z]
    }
}

/// What the cannonballs of one volley have dealt each kart so far, by driver id.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Volley {
    /// The volley's number.
    pub id: u32,
    /// The strongest splash each driver has taken from it.
    pub dealt: Vec<(u32, f64)>,
}

impl Game {
    /// Every projectile of one straight shot leaves the kart: `spawnShots`.
    pub(super) fn spawn_shots(&mut self, slot: usize, kind: ProjKind, now: f64) {
        for flight in shot_launch(&self.players[slot].kart, kind) {
            self.spawn_shot(slot, kind, flight, None, 0.0, None, now);
        }
    }

    /// One projectile comes into being: `spawnProj`. `life` is how long it may fly, if
    /// not as long as its kind does.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn spawn_shot(
        &mut self,
        slot: usize,
        kind: ProjKind,
        mut flight: Flight,
        volley: Option<u32>,
        arm: f64,
        life: Option<f64>,
        now: f64,
    ) {
        let spec = rules().weapons.projectile(kind);
        let k = &self.players[slot].kart;
        // The muzzle sits ahead of the kart. Pull it back if a wall is in between, so a
        // shot fired point blank hits that wall instead of starting behind it.
        let (mx, mz, y0) = (flight.x - k.x, flight.z - k.z, k.y + 0.9);
        let my = flight.y - y0;
        let steps = (js::hypot(mx, mz) / 0.2).ceil();
        let mut i = 0.0;
        while i <= steps && !spec.through {
            let (px, py, pz) = (
                k.x + mx * i / steps,
                y0 + my * i / steps,
                k.z + mz * i / steps,
            );
            if self.arena.surfaces.solid_at(px, py, pz) {
                let t = js::max(0.0, i - 1.0) / steps;
                (flight.x, flight.y, flight.z) = (k.x + mx * t, y0 + my * t, k.z + mz * t);
                break;
            }
            i += 1.0;
        }
        let id = self.take_id();
        let p = &mut self.players[slot];
        p.shot_n += 1.0;
        let mut shot = Shot {
            id,
            kind,
            owner: p.id,
            team: p.team,
            how: Cause::of_shot(kind),
            tag: p.shot_seq.unwrap_or(0.0) * 64.0 + p.shot_n,
            flight,
            life: life.unwrap_or(spec.life),
            stuck: false,
            volley,
            arm,
            from: Some([flight.x, flight.y, flight.z].map(js::round2)),
            fuse_at: 0.0,
            live_at: 0.0,
        };
        // Replay the time the shot already flew on the shooter's screen, against where
        // the other karts were on that screen at each moment. In slices no finer than the
        // updates the shooter drew them from.
        let slice_ms = net().snapshot_ms;
        let mut left = p.lag;
        while left > 0.0 {
            let slice = js::min(left, slice_ms);
            if self.step_shot(&mut shot, slice / 1000.0, now, now - (left - slice)) {
                return;
            }
            left -= slice_ms;
        }
        self.shots.push(shot);
    }

    /// Moves one projectile and resolves what it hits. Returns true once it is gone:
    /// `stepShot`. `when` is the moment being simulated, earlier than `now` while a shot
    /// catches up.
    pub(super) fn step_shot(&mut self, shot: &mut Shot, dt: f64, now: f64, when: f64) -> bool {
        let weapons = &rules().weapons;
        let spec = weapons.projectile(shot.kind);
        if shot.stuck {
            if when < shot.fuse_at && !self.sets_off(shot, now, when) {
                return false;
            }
            self.explode(
                shot.at(),
                shot.owner,
                shot.team,
                &spec.blast,
                shot.how,
                None,
                Some(shot),
                now,
            );
            return true;
        }
        // Swept movement in short steps.
        let time = js::min(dt, shot.life);
        let speed = js::hypot3(shot.flight.vx, shot.flight.vy, shot.flight.vz);
        let n = js::max(1.0, (speed * time / SWEEP).ceil());
        let h = time / n;
        let mut i = 0.0;
        while i < n {
            i += 1.0;
            let before = shot.at();
            fly_shot(&mut shot.flight, shot.kind, h);
            shot.life -= h;
            shot.arm -= h;

            let mut target = None;
            if spec.r > 0.0 && shot.arm <= 0.0 {
                target = self.kart_in_the_way(shot, spec.r, now, when);
            }
            let s = &shot.flight;
            let hit_world = if spec.through {
                false
            } else if spec.grav != 0.0 {
                hits_terrain(self.arena, s, before[1])
            } else {
                self.arena.surfaces.solid_at(s.x, s.y, s.z)
            };
            if hit_world {
                target = None;
            }
            let snow = shot.kind == ProjKind::Frost;
            if target.is_none() && !hit_world {
                if shot.life >= SPENT && s.y >= kill_y() {
                    continue;
                }
                // Snowballs break up at the end of their flight.
                if snow {
                    self.spark(shot, true);
                }
                if shot.kind == ProjKind::Airstrike {
                    self.spark(shot, false);
                    self.call_strike(shot.at(), shot.owner, shot.team, now);
                }
                return true;
            }
            if spec.stick && hit_world {
                // It stays where it hit, on the ground or up on a wall.
                let [x, y, z] = before;
                shot.flight = Flight {
                    x,
                    y,
                    z,
                    vx: 0.0,
                    vy: 0.0,
                    vz: 0.0,
                };
                shot.stuck = true;
                shot.fuse_at = when + weapons.sticky.quiet_ms + weapons.sticky.fuse_ms;
                shot.live_at = when + weapons.sticky.arm_ms;
                self.events.push(Event::Stick { at: before });
                return false;
            }
            if shot.kind == ProjKind::Sentry {
                [shot.flight.x, shot.flight.y, shot.flight.z] = before;
                self.deploy_turret(shot, now);
                return true;
            }
            if spec.blast.blast != 0.0 {
                let at = if hit_world { before } else { shot.at() };
                self.explode(
                    at,
                    shot.owner,
                    shot.team,
                    &spec.blast,
                    shot.how,
                    target,
                    Some(shot),
                    now,
                );
            } else {
                self.spark(shot, snow);
                if let Some(target) = target {
                    self.damage(target, spec.blast.dmg, shot.owner, shot.how, now);
                    if let Some(ms) = spec.freeze.filter(|ms| *ms != 0.0) {
                        self.freeze(target, ms, now);
                    }
                }
            }
            return true;
        }
        false
    }

    /// The slot of the first enemy the shot touches, judged against where its shooter
    /// saw them at `when`. A shooter who has left, or a bot, sees everyone where they are.
    fn kart_in_the_way(&self, shot: &Shot, r: f64, now: f64, when: f64) -> Option<usize> {
        let shooter = self.player(shot.owner);
        let s = &shot.flight;
        self.players.iter().position(|e| {
            if !e.alive || e.team == shot.team || e.away_until > now {
                return false;
            }
            // Worked out afresh for each piece of the sweep. The JavaScript keeps the
            // answer for the length of one call. It is the same answer, and cheap.
            let k = seen_or_here(e, shooter, when);
            body_dist2(k.pose(), s.x, s.z) < r * r && (k.y + 0.6 - s.y).abs() < 1.8
        })
    }

    /// Whether an enemy sets a stuck Lob-Grenuke off: one that comes right up to it once
    /// it is live, or one that is already driving away from it.
    fn sets_off(&self, shot: &Shot, now: f64, when: f64) -> bool {
        let sticky = &rules().weapons.sticky;
        let s = &shot.flight;
        let sets = |k: &Kart| {
            let gap = body_dist2(Pose::from(k), s.x, s.z).sqrt() - KART_RADIUS;
            let away = match js::hypot(k.x - s.x, k.z - s.z) {
                d if d == 0.0 || d.is_nan() => 1.0,
                d => d,
            };
            let leaving = (k.vx * (k.x - s.x) + k.vz * (k.z - s.z)) / away > 3.0;
            (when >= shot.live_at && gap < sticky.near) || (leaving && gap < sticky.reach)
        };
        self.players.iter().any(|e| {
            let k = &e.kart;
            e.alive
                && e.team != shot.team
                && e.shield_until <= now
                && e.away_until <= now
                && (k.y - s.y).abs() < 2.0
                && sets(k)
                && los(self.arena, [s.x, s.y + 0.5, s.z], [k.x, k.y + 0.8, k.z])
        })
    }

    /// A shot ended without a blast.
    fn spark(&mut self, shot: &Shot, snow: bool) {
        self.events.push(Event::Spark {
            at: shot.at(),
            snow,
            shot: Some(shot.info()),
        });
    }

    /// One tick for everything in flight: the first half of `updateProjectiles`.
    pub(super) fn update_shots(&mut self, dt: f64, now: f64) {
        // Out of the game while they move, so each can be handed the game to act on.
        // Nothing a shot does puts another in the air.
        let mut shots = std::mem::take(&mut self.shots);
        shots.retain_mut(|shot| !self.step_shot(shot, dt, now, now));
        shots.append(&mut self.shots);
        self.shots = shots;
        // A volley is forgotten once its last ball has landed and nobody is firing it.
        if !self.volleys.is_empty() {
            let (shots, players) = (&self.shots, &self.players);
            self.volleys.retain(|volley| {
                let id = Some(volley.id);
                shots.iter().any(|s| s.volley == id)
                    || players
                        .iter()
                        .any(|p| p.action.is_some_and(|a| a.volley == id))
            });
        }
    }
}
