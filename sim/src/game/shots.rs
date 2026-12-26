//! Everything in flight: bullets, rockets, snowballs, and what is thrown.

use super::Game;
use super::blast::blast_reach;
use super::events::{Cause, Event, ShotInfo};
use super::lagcomp::{At, seen_or_here};
use super::mixed::Unleashed;
use super::player::{By, Player, Trigger};
use super::sight::stuck_sees;
use super::traps::{StrikeCall, StrikeOver};
use crate::arena::kill_y;
use crate::js;
use crate::mixes::{Hit, Mix, mixes};
use crate::net::net;
use crate::rules::{ProjKind, Weapon, rules};
use crate::surfaces::body_dist2;
use crate::team::Team;
use crate::weapons::{Flight, Vec3, fly_shot, hits_terrain, settle, shot_launch};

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
    /// browser can match it to the one it drew. Below zero for a shot that nobody pressed
    /// for, which matches none that a browser drew by itself.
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
    /// The mix of the pickup it was fired from.
    pub mix: Option<&'static Mix>,
    /// What it does where it lands, instead of its own blast.
    pub fx: Option<Hit>,
    /// Nobody pressed for it: a sentry fired it, or a mix threw it out. It is judged
    /// against where the karts are, not where a shooter saw them.
    pub free: bool,
    /// The ids of the drivers who slashed away from it. It flies past them.
    pub lost: Vec<u32>,
    /// When a stuck Lob-Grenuke goes off by itself.
    pub fuse_at: f64,
    /// When it goes off because someone came close, once someone has.
    pub trip_at: Option<f64>,
    /// A Lob Sentry's ball that has bounced off something too tall to stand on.
    pub bounced: bool,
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
            fx: self.fx,
        }
    }

    pub(super) fn at(&self) -> [f64; 3] {
        [self.flight.x, self.flight.y, self.flight.z]
    }

    fn by(&self) -> By {
        By {
            owner: self.owner,
            team: self.team,
        }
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

/// A straight shot that was already on its way when a driver slashed has lost them: once
/// they are back it flies past from behind, instead of catching up along the very line
/// they took: `shakeOff`. `fired` is when the shooter let go of it.
pub(super) fn shake_off(p: &Player, shot: &mut Shot, fired: f64) {
    let falls = rules().weapons.projectile(shot.kind).grav != 0.0;
    if p.team == shot.team || shot.stuck || falls || fired > p.away_until {
        return;
    }
    let (k, s) = (&p.kart, &shot.flight);
    let (dx, dz) = (s.x - k.x, s.z - k.z);
    let behind = dx * js::sin(k.yaw) + dz * js::cos(k.yaw) < 0.0;
    if dx * s.vx + dz * s.vz < 0.0 && behind && !shot.lost.contains(&p.id) {
        shot.lost.push(p.id);
    }
}

impl Game {
    /// Every projectile of one straight shot leaves the kart: `spawnShots`. `middle`: only
    /// the shot straight ahead.
    pub(super) fn spawn_shots(&mut self, slot: usize, kind: ProjKind, middle: bool, now: f64) {
        let flights = shot_launch(&self.players[slot].kart, kind);
        let only = middle.then(|| flights.get(1).copied()).flatten();
        match (middle, only) {
            (true, Some(flight)) => self.spawn_shot(slot, kind, flight, None, 0.0, None, now),
            // A kind without a shot in the middle, which the mixes do not ask for.
            (true, None) => {}
            (false, _) => {
                for flight in flights {
                    self.spawn_shot(slot, kind, flight, None, 0.0, None, now);
                }
            }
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
            mix: p.using,
            // A thrown sentry lands as a sentry, whatever it then fires.
            fx: (p.using.filter(|_| kind != ProjKind::Sentry)).and_then(|mix| mix.hit),
            free: false,
            lost: Vec::new(),
            fuse_at: 0.0,
            trip_at: None,
            bounced: false,
        };
        let lag = p.lag;
        // Whoever slashed a moment ago has lost this shot, if it left before they did.
        let lately = now - rules().weapons.max_catch_up_ms;
        for e in self.players.iter().filter(|e| e.away_until > lately) {
            shake_off(e, &mut shot, now - lag);
        }
        // Replay the time the shot already flew on the shooter's screen, against where
        // the other karts were on that screen at each moment. In slices no finer than the
        // updates the shooter drew them from.
        let slice_ms = net().snapshot_ms;
        let mut left = lag;
        while left > 0.0 {
            let slice = js::min(left, slice_ms);
            if self.step_shot(&mut shot, slice / 1000.0, now, now - (left - slice)) {
                return;
            }
            left -= slice_ms;
        }
        self.shots.push(shot);
    }

    /// The driver has pressed a Sonic Slash that waits for the drive commands before it.
    /// It is already gone: `leaving`.
    pub(super) fn leaving(&self, slot: usize, now: f64) -> bool {
        let p = &self.players[slot];
        let pressed = |queued: &super::player::Queued| match queued.what {
            Trigger::Fire(fire) => fire.press && fire.pickup == Some(f64::from(p.pickup_id)),
            _ => false,
        };
        p.weapon == Some(Weapon::Slash) && p.fires.iter().any(pressed) && self.can_use(slot, now)
    }

    /// A mixed shot lands: a spark where its own blast would be, and what its mix does
    /// there instead. `land` of `stepShot`.
    fn land(&mut self, shot: &Shot, at: [f64; 3], target: Option<usize>, now: f64) {
        let Some(fx) = shot.fx else {
            return;
        };
        self.events.push(Event::Spark {
            at,
            snow: false,
            shot: Some(shot.info()),
        });
        if shot.kind == ProjKind::Heavy {
            // It is still a nuke.
            let core = &mixes().nuke_core.blast;
            let direct: &[usize] = target.as_slice();
            self.explode(
                at,
                shot.owner,
                shot.team,
                core,
                Cause::Heavy,
                direct,
                None,
                now,
            );
            self.events.push(Event::Explode {
                at,
                radius: core.blast,
                cause: None,
                shot: None,
            });
        }
        let how = Unleashed {
            target,
            kind: Some(shot.kind),
            dir: Some((shot.flight.vx, shot.flight.vz)),
        };
        self.unleash(fx, at, shot.by(), how, now);
    }

    /// A shot goes off at `at`: its own blast, or what its mix does instead. `boom` of
    /// `stepShot`. `targets` are the karts it hit directly.
    fn boom(&mut self, shot: &Shot, at: [f64; 3], targets: &[usize], now: f64) {
        if shot.fx.is_some() {
            self.land(shot, at, targets.first().copied(), now);
            return;
        }
        let spec = &rules().weapons.projectile(shot.kind).blast;
        self.explode(
            at,
            shot.owner,
            shot.team,
            spec,
            shot.how,
            targets,
            Some(shot),
            now,
        );
    }

    /// Moves one projectile and resolves what it hits. Returns true once it is gone:
    /// `stepShot`. `when` is the moment being simulated, earlier than `now` while a shot
    /// catches up.
    pub(super) fn step_shot(&mut self, shot: &mut Shot, dt: f64, now: f64, when: f64) -> bool {
        let weapons = &rules().weapons;
        let spec = weapons.projectile(shot.kind);
        if shot.stuck {
            let near = self.comes_near(shot, now, when);
            if when < js::min(shot.fuse_at, shot.trip_at.unwrap_or(f64::INFINITY)) && !near {
                return false;
            }
            self.boom(shot, shot.at(), &[], now);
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
                target = self.kart_in_the_way(shot, spec.r, spec.grav != 0.0, now, when);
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
                    let call = StrikeCall {
                        at: shot.at(),
                        vx: shot.flight.vx,
                        vz: shot.flight.vz,
                        owner: shot.owner,
                        team: shot.team,
                        fx: shot.fx,
                    };
                    let over = StrikeOver {
                        rockets: shot.mix.and_then(|mix| mix.rockets).filter(|n| *n != 0),
                        ..StrikeOver::default()
                    };
                    self.call_strike(call, over, now);
                }
                return true;
            }
            if spec.stick && hit_world {
                // Whoever it lands next to dies at once, judged where the thrower sees
                // them, like a direct hit.
                let under = self.lands_beside(shot, before, now, when);
                if !under.is_empty() {
                    self.boom(shot, before, &under, now);
                    return true;
                }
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
                self.events.push(Event::Stick { at: before });
                return false;
            }
            if shot.fx.is_some() {
                if hit_world {
                    self.land(shot, before, None, now);
                } else {
                    self.land(shot, shot.at(), target, now);
                }
                return true;
            }
            if shot.kind == ProjKind::Molotov {
                if hit_world {
                    [shot.flight.x, shot.flight.y, shot.flight.z] = before;
                }
                self.spark(shot, false);
                self.ignite(shot.at(), shot.by(), None, None, false, now);
                if let Some(target) = target {
                    self.damage(target, spec.blast.dmg, shot.owner, shot.how, now);
                }
                return true;
            }
            if shot.kind == ProjKind::Sentry {
                let [x, y, z] = before;
                // Off anything too tall to stand on it bounces, and flies on.
                if !settle(self.arena, &mut shot.flight, Vec3 { x, y, z }) {
                    shot.bounced = true;
                    continue;
                }
                let [x, y, z] = shot.at();
                let mix = shot.mix.filter(|mix| mix.shoot.is_some());
                let life = weapons.sentry.life_ms;
                self.deploy_turret(Vec3 { x, y, z }, shot.by(), mix, life, now);
                return true;
            }
            if spec.blast.blast != 0.0 {
                let at = if hit_world { before } else { shot.at() };
                let direct: &[usize] = target.as_slice();
                self.boom(shot, at, direct, now);
            } else {
                self.spark(shot, snow);
                if let Some(target) = target {
                    self.damage(target, spec.blast.dmg, shot.owner, shot.how, now);
                    if let Some(ms) = spec.freeze.filter(|ms| *ms != 0.0) {
                        // A Snow Sentry's, and those only come out of a mix.
                        if shot.free {
                            self.freeze_on(target, shot.by(), ms, now);
                        } else {
                            self.freeze(target, ms, now);
                        }
                    }
                }
            }
            return true;
        }
        false
    }

    /// Whoever fired a shot, to judge it by what they saw. Nobody for a shot that nobody
    /// pressed for, or whose shooter has left.
    fn shooter(&self, shot: &Shot) -> Option<&Player> {
        self.player(shot.owner).filter(|_| !shot.free)
    }

    /// The slot of the first enemy the shot touches, judged against where its shooter
    /// saw them at `when`. A shooter who has left, or a bot, sees everyone where they are.
    /// `falls`: it is a throw, which a driver about to slash away does not get out of.
    fn kart_in_the_way(
        &self,
        shot: &Shot,
        r: f64,
        falls: bool,
        now: f64,
        when: f64,
    ) -> Option<usize> {
        let shooter = self.shooter(shot);
        let s = &shot.flight;
        (0..self.players.len()).find(|&slot| {
            let e = &self.players[slot];
            if !e.alive || e.team == shot.team || e.away_until > now || shot.lost.contains(&e.id) {
                return false;
            }
            if !falls && self.leaving(slot, now) {
                return false;
            }
            // Worked out afresh for each piece of the sweep. The JavaScript keeps the
            // answer for the length of one call. It is the same answer, and cheap.
            let k = seen_or_here(e, shooter, when);
            body_dist2(k.pose(), s.x, s.z) < r * r && (k.y + 0.6 - s.y).abs() < 1.8
        })
    }

    /// The slots of the enemies a Lob-Grenuke lands right next to, at `at`: inside its
    /// lethal core where its thrower sees them, with nothing solid in between.
    fn lands_beside(&self, shot: &Shot, at: [f64; 3], now: f64, when: f64) -> Vec<usize> {
        let weapons = &rules().weapons;
        let spec = &weapons.projectile(shot.kind).blast;
        let shooter = self.shooter(shot);
        let under = |e: &Player| {
            if !e.alive || e.team == shot.team || e.shield_until > now || e.away_until > now {
                return false;
            }
            let k = seen_or_here(e, shooter, when);
            let [gap, rise] = blast_reach(spec, at, k);
            js::hypot(gap, rise) <= weapons.lethal && stuck_sees(self.arena, at, [k.x, k.y, k.z])
        };
        (0..self.players.len())
            .filter(|&slot| under(&self.players[slot]))
            .collect()
    }

    /// Whether an enemy is inside the lethal core of a Lob-Grenuke that lies waiting, so
    /// that it goes off at once. The first one who merely comes close starts its timer:
    /// the proximity mine of `stepShot`.
    ///
    /// Measured exactly like the blast, so whoever is inside the lethal core dies.
    fn comes_near(&mut self, shot: &mut Shot, now: f64, when: f64) -> bool {
        let weapons = &rules().weapons;
        let spec = &weapons.projectile(shot.kind).blast;
        let at = shot.at();
        let mut near = false;
        for e in &self.players {
            if !e.alive || e.team == shot.team || e.shield_until > now || e.away_until > now {
                continue;
            }
            let k = &e.kart;
            let [gap, rise] = blast_reach(spec, at, At::from(k));
            let gap = js::hypot(gap, rise);
            if gap > weapons.trip || !stuck_sees(self.arena, at, [k.x, k.y, k.z]) {
                continue;
            }
            if gap <= weapons.lethal {
                near = true;
                continue;
            }
            // One heading straight for the core does not start the timer: it is about to
            // die there. Everyone else does, parked or driving.
            let v2 = js::pow(k.vx, 2.0) + js::pow(k.vz, 2.0);
            let over = if v2 == 0.0 || v2.is_nan() { 1.0 } else { v2 };
            let t = js::max(0.0, ((at[0] - k.x) * k.vx + (at[2] - k.z) * k.vz) / over);
            let there = At {
                x: k.x + k.vx * t,
                z: k.z + k.vz * t,
                ..At::from(k)
            };
            let [gap, rise] = blast_reach(spec, at, there);
            let passes = js::hypot(gap, rise);
            if shot.trip_at.is_none() && (v2 < 9.0 || passes > weapons.lethal) {
                shot.trip_at = Some(when + weapons.sticky.trip_ms);
                self.events.push(Event::Trip { shot: shot.id });
            }
        }
        near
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
        // Out of the game while they move, so each can be handed the game to act on. One
        // that flies on is put back at once, so whatever a later shot throws out comes
        // after it, in the order the JavaScript keeps them.
        for mut shot in std::mem::take(&mut self.shots) {
            if !self.step_shot(&mut shot, dt, now, now) {
                self.shots.push(shot);
            }
        }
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
