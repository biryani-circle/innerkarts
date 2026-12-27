//! The Randomizer: what a mixed weapon does where it hits, and the shots that nobody
//! pressed for.
//!
//! Every pickup of a game with the Randomizer on carries a mix (see [`crate::mixes`]). A
//! mixed shot flies as its weapon's own and then does something else where it lands, which
//! is one of the `HITS`: [`Game::unleash`] has them all.

use std::f64::consts::PI;

use super::Game;
use super::events::{Cause, Event};
use super::player::{By, Catching, Punched, Spread};
use super::shots::Shot;
use super::sight::los;
use super::traps::{StrikeCall, StrikeOver};
use crate::js;
use crate::mixes::{Hit, Mix, MixGun, MixPunch, mixes};
use crate::rules::{ProjKind, rules};
use crate::surfaces::{Pose, bodies_touch};
use crate::weapons::{Flight, Vec3, fire_radius, orbit_ball};

/// The golden angle, near enough: each mine of a scattered handful lies this much further
/// round the circle than the one before.
const MINE_TURN: f64 = 2.4;
/// A ball of a mixed Spiky leaves the same enemy alone for this long after it went off on
/// them.
const MET_MS: f64 = 700.0;
/// Rounds of a Freeze Ray that come further apart than this start counting afresh.
const RAY_GAP_MS: f64 = 500.0;

/// What [`Game::unleash`] is told besides the place: the options of `unleash`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct Unleashed {
    /// The slot of the kart that was hit directly.
    pub target: Option<usize>,
    /// The kind of shot that brought it.
    pub kind: Option<ProjKind>,
    /// The direction that shot flew in, over the ground.
    pub dir: Option<(f64, f64)>,
}

impl Game {
    /// What a mixed weapon does at a spot, see `HITS`: `unleash`. `by` is whose it is.
    pub(super) fn unleash(&mut self, fx: Hit, at: [f64; 3], by: By, how: Unleashed, now: f64) {
        let weapons = &rules().weapons;
        let mix = mixes();
        let [x, y, z] = at;
        let By { owner, team } = by;
        let direct: &[usize] = how.target.as_slice();
        let strike = |at: [f64; 3]| StrikeCall {
            at,
            vx: how.dir.map_or(0.0, |dir| dir.0),
            vz: how.dir.map_or(1.0, |dir| dir.1),
            owner,
            team,
            fx: None,
        };
        match fx {
            Hit::Nuke => {
                let spec = &mix.mix_nuke.blast;
                self.explode(at, owner, team, spec, Cause::Heavy, direct, None, now);
            }
            Hit::Lob => {
                let spec = &weapons.projectile(ProjKind::Sticky).blast;
                self.explode(at, owner, team, spec, Cause::Sticky, direct, None, now);
            }
            Hit::Shell => {
                let spec = &weapons.projectile(ProjKind::Shell).blast;
                self.explode(at, owner, team, spec, Cause::Cannon, direct, None, now);
            }
            Hit::Strike => self.call_strike(strike(at), StrikeOver::small(), now),
            // One in the middle and four around it.
            Hit::Strikes => {
                for i in 0..5 {
                    let a = f64::from(i) * PI / 2.0 + PI / 4.0;
                    let r = if i < 4 { 10.0 } else { 0.0 };
                    let spot = [x + js::cos(a) * r, y, z + js::sin(a) * r];
                    self.call_strike(strike(spot), StrikeOver::small(), now);
                }
            }
            Hit::Sentries => {
                for i in 0..3 {
                    let a = f64::from(i) * PI * 2.0 / 3.0;
                    let (sx, sz) = (x + js::cos(a) * 6.0, z + js::sin(a) * 6.0);
                    let open = los(self.arena, [x, y + 0.5, z], [sx, y + 0.5, sz]);
                    let (sx, sz) = if open { (sx, sz) } else { (x, z) };
                    let ball = Vec3 { x: sx, y, z: sz };
                    self.deploy_turret(ball, by, None, mix.burst_sentry_ms, now);
                }
            }
            Hit::Mines => {
                let loose = &mix.loose_mines;
                for i in 0..loose.count {
                    let i = f64::from(i);
                    let a = i * MINE_TURN;
                    let r = loose.radius * (i / (f64::from(loose.count) - 1.0)).sqrt();
                    let (mx, mz) = (x + js::cos(a) * r, z + js::sin(a) * r);
                    if i == 0.0 || los(self.arena, [x, y + 0.5, z], [mx, y + 0.5, mz]) {
                        self.loose_mine([mx, y, mz], by, now);
                    }
                }
            }
            // A kart that is hit burns, and so does the ground it is heading for.
            Hit::Fire if how.target.is_some() => {
                let Some(e) = how.target else {
                    return;
                };
                let ball = &mix.fireball;
                let spot = self.ground_ahead(e, ball.size, ball.ahead, ball.lead);
                let (size, ms) = (Some(ball.size), Some(ball.ms));
                self.ignite(spot, by, size, ms, false, now);
                self.set_alight(e, by, now);
                self.damage(e, ball.dmg, owner, Cause::Molotov, now);
            }
            Hit::Fire => {
                let small = &mix.small_fire;
                self.ignite(at, by, Some(small.size), Some(small.ms), false, now);
            }
            Hit::Ice => self.ignite(at, by, None, Some(mix.ice_pool.ms), true, now),
            Hit::Sentry => {
                let life = weapons.sentry.life_ms;
                self.deploy_turret(Vec3 { x, y, z }, by, None, life, now);
            }
            Hit::Lay => self.lay(at, by, now),
            Hit::Freeze => {
                self.events.push(Event::Shatter {
                    victim: None,
                    at: [x, y - 0.6, z],
                });
                let frost = weapons.projectile(ProjKind::Frost).freeze;
                for e in self.foes_within(at, by, how.target, mix.freeze_burst.radius, now) {
                    self.damage(e, mix.freeze_burst.dmg, owner, Cause::Frost, now);
                    self.freeze_on(e, by, frost.unwrap_or(f64::NAN), now);
                }
            }
            Hit::Punch => {
                let burst = &mix.punch_burst;
                let bullet = how.kind == Some(ProjKind::Bullet);
                let flight = self.new_flight(by, None);
                if !bullet {
                    self.events.push(Event::Explode {
                        at,
                        radius: 4.0,
                        cause: None,
                        shot: None,
                    });
                }
                let reach = if bullet { burst.bullet } else { burst.radius };
                for e in self.foes_within(at, by, how.target, reach, now) {
                    let k = &self.players[e].kart;
                    let (dx, dz) = (k.x - x, k.z - z);
                    let yaw = match how.dir.filter(|_| bullet) {
                        Some((vx, vz)) => js::atan2(vx, vz),
                        None => js::atan2(dx, dz),
                    };
                    // The further from the burst, the weaker the punch.
                    let power = if bullet {
                        0.8
                    } else if how.target == Some(e) {
                        1.0
                    } else {
                        let far = js::hypot3(dx, k.y + 0.6 - y, dz) / burst.radius;
                        1.0 - (1.0 - burst.keep) * js::min(1.0, far)
                    };
                    let turn = if self.rng.random() < 0.5 { -2.0 } else { 2.0 };
                    let victim = self.players[e].id;
                    self.send_flying(e, yaw, turn * power, js::round2(power), flight, now, 0.0);
                    self.events.push(Event::Slam {
                        by: 0,
                        victim,
                        combo: None,
                    });
                }
            }
            Hit::Scatter => {
                for i in 0..5 {
                    let a = f64::from(i) * PI * 0.4 + self.rng.random();
                    let v = 13.0 + self.rng.random() * 8.0;
                    let flight = Flight {
                        x,
                        y: y + 0.6,
                        z,
                        vx: js::sin(a) * v,
                        vy: 34.0,
                        vz: js::cos(a) * v,
                    };
                    self.add_shot(ProjKind::Sticky, by, flight);
                }
            }
        }
    }

    /// The slots of the enemies of `by` that a burst at `at` reaches: the `foes` of
    /// `unleash`. Whoever was hit directly, and everyone within `r` in plain sight. A star
    /// and a Sonic Slash keep a kart out of it.
    fn foes_within(
        &self,
        [x, y, z]: [f64; 3],
        by: By,
        target: Option<usize>,
        r: f64,
        now: f64,
    ) -> Vec<usize> {
        let reached = |slot: usize| {
            let e = &self.players[slot];
            if !e.alive || e.team == by.team || js::max(e.shield_until, e.away_until) > now {
                return false;
            }
            let chest = [e.kart.x, e.kart.y + 0.6, e.kart.z];
            let near = js::hypot3(chest[0] - x, chest[1] - y, chest[2] - z) < r;
            target == Some(slot) || (near && los(self.arena, [x, y, z], chest))
        };
        (0..self.players.len())
            .filter(|&slot| reached(slot))
            .collect()
    }

    /// The ground in front of the kart in slot `e` for a fire of this size: its edge is
    /// `ahead` from the kart and `lead` seconds of driving further. Closer when a wall or a
    /// drop is in between, and the kart's own spot when there is nothing but that.
    fn ground_ahead(&self, e: usize, size: f64, ahead: f64, lead: f64) -> [f64; 3] {
        let k = &self.players[e].kart;
        let speed = js::hypot(k.vx, k.vz);
        let (fx, fz) = if speed > 4.0 {
            (k.vx / speed, k.vz / speed)
        } else {
            (js::sin(k.yaw), js::cos(k.yaw))
        };
        let pool = crate::weapons::FirePool {
            x: k.x,
            y: k.y,
            z: k.z,
            size,
        };
        let far = fire_radius(&pool) + ahead + speed * lead;
        for share in [1.0, 0.75, 0.5, 0.25] {
            let (x, z) = (k.x + fx * far * share, k.z + fz * far * share);
            let y = self.arena.surfaces.ground_at(x, z, k.y + 2.5);
            let level = (y - k.y).abs() < 3.0;
            if level && los(self.arena, [k.x, k.y + 0.9, k.z], [x, y + 0.9, z]) {
                return [x, y, z];
            }
        }
        [k.x, k.y, k.z]
    }

    // ---------- from kart to kart ----------

    /// The kart in slot `e` starts to give what a mix did to it to teammates it touches.
    /// More of the same from the same driver only makes that last longer.
    pub(super) fn catch(&mut self, e: usize, fx: Catching, by: By, until: f64) {
        let t = &mut self.players[e];
        match &mut t.spread {
            Some(had) if had.fx == fx && had.by == by => had.until = js::max(had.until, until),
            // Ice is not undone by the frostbite that comes with it.
            Some(had) if had.fx == Catching::Freeze && fx == Catching::Cold => {}
            spread => {
                *spread = Some(Spread {
                    fx,
                    by,
                    until,
                    met: vec![t.id],
                });
            }
        }
    }

    /// A mix freezes a kart, and whoever it touches while it is ice.
    pub(super) fn freeze_on(&mut self, e: usize, by: By, ms: f64, now: f64) {
        self.freeze(e, ms, now);
        let t = &self.players[e];
        if t.alive && t.frozen_until > now {
            let until = t.frozen_until;
            self.catch(e, Catching::Freeze, by, until);
        }
    }

    /// A kart burns for as long as someone who just got out of a fire, and sets its
    /// teammates alight.
    pub(super) fn set_alight(&mut self, e: usize, by: By, now: f64) {
        let after = &rules().weapons.fire.after;
        let t = &mut self.players[e];
        if !t.alive || js::max(t.shield_until, t.away_until) > now {
            return;
        }
        // Made with the first tick.
        let Some(burn) = &mut t.burn else {
            return;
        };
        // Written as the JavaScript's `!(b.left > 0)`.
        #[allow(clippy::neg_cmp_op_on_partial_ord)]
        if !(burn.left > 0.0) {
            burn.after = 0.0;
            burn.next = now + after.gap * 1000.0;
        }
        burn.left = after.hits;
        burn.owner = by.owner;
        self.catch(e, Catching::Burn, by, now + after.hits * after.gap * 1000.0);
    }

    /// Every kart that a mix has hit hands that on to the teammates it touches, who hand
    /// it on in turn. Nobody gets the same one twice.
    pub(super) fn update_spreads(&mut self, now: f64) {
        if self.players.iter().all(|p| p.spread.is_none()) {
            return;
        }
        // Where everyone is, side by side: with a thousand karts nearly all the time goes
        // into finding out that two of them are nowhere near each other.
        let places: Vec<[f64; 2]> = (self.players.iter())
            .map(|p| [p.kart.x, p.kart.z])
            .collect();
        for s in 0..self.players.len() {
            let p = &mut self.players[s];
            let Some(mut spread) = p.spread.take() else {
                continue;
            };
            if !p.alive || now >= spread.until {
                continue;
            }
            let [x, z] = places[s];
            for (e, &[ex, ez]) in places.iter().enumerate() {
                // Karts further apart than this never touch.
                if (ex - x).powi(2) + (ez - z).powi(2) > 100.0 {
                    continue;
                }
                let (from, to) = (&self.players[s], &self.players[e]);
                let safe = js::max(to.shield_until, to.away_until) > now;
                if !to.alive || to.team != from.team || safe || spread.met.contains(&to.id) {
                    continue;
                }
                let has = to.spread.as_ref().is_some_and(|had| had.fx == spread.fx);
                let apart = (to.kart.y - from.kart.y).abs() > 1.6;
                let (a, b) = (Pose::from(&from.kart), Pose::from(&to.kart));
                if has || apart || !bodies_touch(a, b, 0.3) {
                    continue;
                }
                let (id, by) = (to.id, spread.by);
                let at = [to.kart.x, to.kart.y + 0.6, to.kart.z];
                spread.met.push(id);
                match spread.fx {
                    Catching::Burn => self.set_alight(e, by, now),
                    Catching::Freeze => {
                        let frost = rules().weapons.projectile(ProjKind::Frost).freeze;
                        self.freeze_on(e, by, frost.unwrap_or(f64::NAN), now);
                    }
                    Catching::Cold => self.chill(e, by, mixes().freeze_ray.bite_s, now),
                    Catching::Strike => {
                        self.catch(e, Catching::Strike, by, now + mixes().chain.strike_ms);
                        self.unleash(Hit::Strike, at, by, Unleashed::default(), now);
                    }
                }
                if let Some(next) = &mut self.players[e].spread {
                    if next.fx == spread.fx {
                        next.met.clone_from(&spread.met);
                    }
                }
            }
            self.players[s].spread = Some(spread);
        }
    }

    /// Frostbite for `bite_s` seconds, which whoever the kart touches catches too.
    fn chill(&mut self, e: usize, by: By, bite_s: f64, now: f64) {
        let t = &mut self.players[e];
        #[allow(clippy::neg_cmp_op_on_partial_ord)]
        if !(t.kart.cold_t > 0.0) {
            self.events.push(Event::Cold {
                victim: t.id,
                ray: true,
            });
        }
        t.kart.cold_t = js::max(t.kart.cold_t, bite_s);
        self.catch(e, Catching::Cold, by, now + bite_s * 1000.0);
    }

    /// A new punch that nobody has been thrown by yet, and its number. `mix` is what it does
    /// to everyone it throws.
    pub(super) fn new_flight(&mut self, by: By, mix: Option<MixPunch>) -> u32 {
        let id = self.next_flight;
        self.next_flight = id.wrapping_add(1);
        self.flights.push(Punched {
            id,
            by: by.owner,
            team: by.team,
            mix,
            hit: Vec::new(),
        });
        id
    }

    /// A shot that nobody pressed for: `addShot`. Its tag matches none that a browser
    /// drew by itself. What comes back is the shot, in flight, for whoever adds it to
    /// change what is special about it.
    pub(super) fn add_shot(&mut self, kind: ProjKind, by: By, flight: Flight) -> &mut Shot {
        let id = self.take_id();
        self.shots.push(Shot {
            id,
            kind,
            owner: by.owner,
            team: by.team,
            how: Cause::of_shot(kind),
            tag: -f64::from(id),
            flight,
            life: rules().weapons.projectile(kind).life,
            stuck: false,
            volley: None,
            arm: 0.0,
            from: Some([flight.x, flight.y, flight.z].map(js::round2)),
            mix: None,
            fx: None,
            free: true,
            lost: Vec::new(),
            fuse_at: 0.0,
            trip_at: None,
            bounced: false,
        });
        let last = self.shots.len() - 1;
        &mut self.shots[last]
    }

    /// A Lob-Grenuke that lies there from the start: `lay`.
    pub(super) fn lay(&mut self, [x, y, z]: [f64; 3], by: By, now: f64) {
        let ground = self.arena.surfaces.ground_at(x, z, y + 0.5);
        if ground == f64::NEG_INFINITY {
            return;
        }
        let sticky = &rules().weapons.sticky;
        let flight = Flight {
            x,
            y: ground + 0.3,
            z,
            vx: 0.0,
            vy: 0.0,
            vz: 0.0,
        };
        let shot = self.add_shot(ProjKind::Sticky, by, flight);
        shot.stuck = true;
        shot.fuse_at = now + sticky.quiet_ms + sticky.fuse_ms;
        self.events.push(Event::Stick { at: [x, ground, z] });
    }

    /// What the rounds of a mixed Machine Gun do besides their damage: `sear`. `by` is the
    /// slot of the gunner and `e` the slot of whoever they hit.
    pub(super) fn sear(&mut self, by: usize, e: usize, mix: &Mix, rounds: f64, now: f64) {
        let weapons = &rules().weapons;
        let gunner = By {
            owner: self.players[by].id,
            team: self.players[by].team,
        };
        let t = &self.players[e];
        if !t.alive || js::max(t.shield_until, t.away_until) > now {
            return;
        }
        if mix.gun == Some(MixGun::Burn) {
            self.set_alight(e, gunner, now);
            return;
        }
        let ray = &mixes().freeze_ray;
        self.chill(e, gunner, ray.bite_s, now);
        let t = &mut self.players[e];
        if t.frozen_until > now {
            return;
        }
        let so_far = if now - t.rayed_at < RAY_GAP_MS {
            t.rayed
        } else {
            0.0
        };
        t.rayed = so_far + rounds / weapons.gun.rate;
        t.rayed_at = now;
        if t.rayed >= ray.solid_s {
            t.rayed = 0.0;
            let frost = weapons.projectile(ProjKind::Frost).freeze;
            self.freeze_on(e, gunner, frost.unwrap_or(f64::NAN), now);
        }
    }

    /// A ball around the mixed Spiky of the kart in slot `p` goes off on the one in slot
    /// `e`: `touchOff`. Without a number it is the closest ball left. Each ball works once.
    pub(super) fn touch_off(&mut self, p: usize, e: usize, ball: Option<u32>, now: f64) {
        let balls = rules().weapons.seq.orbit_balls;
        let (spiky, enemy) = (&self.players[p], &self.players[e]);
        let Some(action) = spiky.action else {
            return;
        };
        let Some(touch) = action.mix.and_then(|mix| mix.touch) else {
            return;
        };
        let met = spiky.met.iter().find(|(id, _)| *id == enemy.id);
        if met.is_some_and(|(_, until)| now < *until) {
            return;
        }
        let (k, ek) = (&spiky.kart, &enemy.kart);
        let used = |n: u32| action.used >> n & 1 == 1;
        let ball = ball.or_else(|| {
            let mut closest = None;
            let mut best = f64::INFINITY;
            for n in (0..balls).filter(|n| !used(*n)) {
                let b = orbit_ball(k.x, k.y, k.z, now - action.t0, n);
                let d = (b.x - ek.x) * (b.x - ek.x) + (b.z - ek.z) * (b.z - ek.z);
                if d < best {
                    (best, closest) = (d, Some(n));
                }
            }
            closest
        });
        let Some(ball) = ball.filter(|n| !used(*n)) else {
            return;
        };
        let by = By {
            owner: spiky.id,
            team: spiky.team,
        };
        let at = [ek.x, ek.y + 0.6, ek.z];
        let how = Unleashed {
            dir: Some((k.vx, k.vz)),
            ..Unleashed::default()
        };
        let enemy = enemy.id;
        let spiky = &mut self.players[p];
        if let Some(action) = &mut spiky.action {
            action.used |= 1 << ball;
        }
        match spiky.met.iter_mut().find(|(id, _)| *id == enemy) {
            Some(entry) => entry.1 = now + MET_MS,
            None => spiky.met.push((enemy, now + MET_MS)),
        }
        if touch == Hit::Strike {
            self.catch(e, Catching::Strike, by, now + mixes().chain.strike_ms);
        }
        self.unleash(touch, at, by, how, now);
    }
}
