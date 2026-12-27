//! When to pull the trigger: `combat` of `server/bots.js` and the aiming around it.
//!
//! Bots use the same press and release as humans. A think asks for at most one of them,
//! as an [`Act`] that the game carries out.

use std::f64::consts::PI;

use crate::kart::Kart;
use crate::rules::{FlagState, ProjKind, Weapon, rules};
use crate::surfaces::Pose;
use crate::weapons::{
    NOSE, advance_projectile, ball_launch, charge_full, charge_power, glove_far, hits_terrain,
    lob_gravity, lob_launch, lob_range, lob_time, punch_hits, slash_hits, slash_path, volley_power,
};
use crate::{arena::Arena, js, net::net};

use super::brain::{Brain, Scene};
use super::goal::Purpose;
use super::place::{Point, gap, heading, wrap};
use super::sight::clear_shot;
use super::style::Job;
use super::tactics::{INTERVAL, Move};
use super::world::{Act, Driver, World};

/// Milliseconds a guard holds a sentry gun before dropping it at its feet.
const SENTRY_TAP_MS: f64 = 100.0;

/// What a straight shot of this weapon flies as, and from how far a bot tries it:
/// `SHOT` and `RANGE`. Nothing for a weapon that does not fire along the nose.
const fn straight_shot(weapon: Weapon) -> Option<(ProjKind, f64)> {
    match weapon {
        Weapon::Heavy => Some((ProjKind::Heavy, 45.0)),
        Weapon::Rocket => Some((ProjKind::Rocket, 45.0)),
        Weapon::Frost => Some((ProjKind::Frost, 45.0)),
        Weapon::Burst => Some((ProjKind::Bullet, 40.0)),
        _ => None,
    }
}

/// How long to hold a throw so that it lands roughly `d` units ahead on flat ground, in
/// milliseconds: `lobHold`. `speed` is the kart's own, which the throw inherits.
pub fn lob_hold(d: f64, speed: f64, weapon: Weapon) -> f64 {
    let charge = charge_full(weapon);
    let (mut best, mut err) = (0.0, f64::INFINITY);
    let mut p = 0.0;
    while p <= 1.001 {
        let full = charge_power(p * charge, weapon);
        // A volley is centred on its target.
        let power = if weapon == Weapon::Cannon {
            volley_power(full, 1.5)
        } else {
            full
        };
        let e = (lob_range(power) + speed * (charge * p + lob_time(power, weapon)) - d).abs();
        if e < err {
            (err, best) = (e, p);
        }
        p += 0.01;
    }
    best * charge * 1000.0
}

/// Predict the first ball landing on the target's deck, including the
/// shooter's drift during charge and the target's motion during flight.
/// Check only the best arc against terrain. The live physics still decides hits.
fn arc_hold(arena: &Arena, k: &Kart, enemy: &Kart, w: Weapon) -> Option<f64> {
    let gravity = lob_gravity(w);
    let step = net().bot_step;
    let mut best = None;
    let mut error = if w == Weapon::Cannon { 6.0 } else { 4.0 };
    for i in 1..=(charge_full(w) / step).ceil() as u32 {
        let hold = f64::from(i) * step;
        let power = charge_power(hold, w);
        let mut shot = if w == Weapon::Cannon {
            ball_launch(k, power, 0, w)
        } else {
            lob_launch(k, power, w)
        }
        .flight;
        shot.x += k.vx * hold;
        shot.z += k.vz * hold;
        let disc = shot.vy * shot.vy + 2.0 * gravity * (shot.y - enemy.y);
        if disc < 0.0 {
            continue;
        }
        let flight = (shot.vy + disc.sqrt()) / gravity;
        let t = hold + flight;
        let miss = js::hypot(
            shot.x + shot.vx * flight - enemy.x - enemy.vx * t,
            shot.z + shot.vz * flight - enemy.z - enemy.vz * t,
        );
        if miss < error {
            error = miss;
            best = Some((hold, shot, flight));
        }
    }
    let (hold, mut shot, flight) = best?;
    let samples = (flight * js::hypot(shot.vx, shot.vz)).ceil().max(1.0);
    for _ in 1..samples as usize {
        let y = shot.y;
        advance_projectile(&mut shot, gravity, flight / samples);
        if hits_terrain(arena, &shot, y) {
            return None;
        }
    }
    Some(hold * 1000.0)
}

/// The enemy a bot is aiming at, and how well.
struct Aim<'a> {
    /// The enemy's kart.
    kart: &'a Kart,
    /// How far away it is.
    d: f64,
    /// On the same level, not shielded, and nothing solid in between.
    open: bool,
    shielded: bool,
    /// The angle between the nose and where the target will be.
    off: f64,
    /// Whether it is behind the kart.
    behind: bool,
    /// The error that still hits.
    tol: f64,
}

impl Brain {
    /// Whether it has something to fight with: `armed()`. Mines and decoys do not count,
    /// a running shield, spikes or minigun do.
    pub(super) fn armed(&self, p: &Driver) -> bool {
        p.weapon
            .is_some_and(|w| !matches!(w, Weapon::Mine | Weapon::Decoy))
            || matches!(
                p.running,
                Some(Weapon::Shield | Weapon::Orbit | Weapon::Minigun)
            )
    }

    /// Seconds of target movement to aim ahead: `leadTime(d)`.
    pub(super) fn lead_time(&self, weapon: Option<Weapon>, d: f64) -> f64 {
        let flight = match weapon.and_then(straight_shot) {
            Some((kind, _)) => d / rules().weapons.projectile(kind).speed.unwrap_or(f64::NAN),
            None => js::min(0.6, d / 60.0),
        };
        flight * self.skill.lead
    }

    /// Use the same lead to turn the wheel and to judge a firing window.
    pub(super) fn intercept_time(&self, k: &Kart, e: &Kart, weapon: Option<Weapon>, d: f64) -> f64 {
        let mut t = self.lead_time(weapon, d);
        if self.play.is_some() {
            if let Some((kind, _)) = weapon.and_then(straight_shot) {
                let speed = rules().weapons.projectile(kind).speed.unwrap_or(1.0)
                    + (k.vx * js::sin(k.yaw) + k.vz * js::cos(k.yaw)).max(0.0);
                for _ in 0..3 {
                    let reach = js::hypot(e.x + e.vx * t - k.x, e.z + e.vz * t - k.z);
                    t = (reach - 2.2).max(0.0) / speed;
                }
            } else if matches!(
                weapon,
                Some(Weapon::Cannon | Weapon::Sticky | Weapon::Molotov)
            ) {
                t = (d / 42.0).clamp(0.35, 1.35);
            }
        }
        t
    }

    /// Takes aim at the enemy it chases, or else the nearest it has noticed.
    fn aim<'a, W: World>(&self, scene: &Scene<'a, W>, weapon: Weapon) -> Option<Aim<'a>> {
        let (k, now) = (scene.me.kart, scene.now);
        let foes = self.enemies(scene);
        let chased = foes.iter().find(|f| Some(f.id) == self.chase);
        let nearest = || {
            foes.iter().reduce(|a, b| {
                if gap(b.kart, k) < gap(a.kart, k) {
                    b
                } else {
                    a
                }
            })
        };
        let e = if self.play.is_some() {
            // Take the shot passing across the nose, even while pursuing
            // another driver. A carrier in reach is the squad's first target.
            let priority = |f: &Driver| {
                let angle = wrap(heading(k, f.kart) - k.yaw).abs();
                gap(f.kart, k) + 16.0 * angle
                    - if f.carrying { 30.0 } else { 0.0 }
                    - if Some(f.id) == self.chase { 8.0 } else { 0.0 }
                    + if f.shield_until > now { 60.0 } else { 0.0 }
            };
            foes.iter()
                .min_by(|a, b| priority(a).total_cmp(&priority(b)))?
        } else {
            chased.or_else(nearest)?
        };
        let d = gap(e.kart, k);
        let level = (e.kart.y - k.y).abs() < 2.5;
        let open = level
            && (e.shield_until <= now || !self.skill.tactics)
            && clear_shot(scene.nav.arena(), k.into(), e.kart.into());
        let t = self.intercept_time(k, e.kart, Some(weapon), d);
        let ahead = js::atan2(
            e.kart.x + e.kart.vx * t - k.x,
            e.kart.z + e.kart.vz * t - k.z,
        );
        let wide = if weapon == Weapon::Heavy { 4.0 } else { 2.0 };
        Some(Aim {
            kart: e.kart,
            d,
            open,
            shielded: e.shield_until > now,
            off: wrap(ahead - k.yaw).abs(),
            behind: wrap(heading(k, e.kart) - k.yaw).abs() > 2.2,
            tol: js::atan(wide / js::max(d, 1.0)) + self.skill.aim * 0.6,
        })
    }

    /// Decides whether to press or release: `combat(now, inp)`.
    pub(super) fn combat<W: World>(&mut self, scene: &Scene<W>) -> Option<Act> {
        let (p, k, now) = (scene.me, scene.me.kart, scene.now);
        if p.charging {
            return (now >= self.release_at).then_some(Act::Release);
        }
        let weapon = p
            .weapon
            .filter(|_| !p.carrying && p.running.is_none() && now >= p.cooldown_until);
        let Some(w) = weapon else {
            self.lined = 0.0;
            return None;
        };
        let skill = self.skill;
        let action = self.decision.action;
        if action == Move::Trade
            && self.decision.trade.is_some_and(|(i, held)| {
                held == w && self.loot == Some(i) && now < self.decision.next
            })
        {
            return None;
        }
        if action == Move::Wait && now < self.decision.next - INTERVAL * 0.5 {
            return None;
        }
        if action == Move::Use {
            match w {
                Weapon::Mine | Weapon::Decoy | Weapon::Shield | Weapon::Orbit | Weapon::Minigun => {
                    return Some(Act::Press);
                }
                Weapon::Sentry => {
                    self.release_at = now + SENTRY_TAP_MS;
                    return Some(Act::Press);
                }
                _ => {}
            }
        }
        let aim = self.aim(scene, w);
        // A remembered sighting or a public flag is also a possible landing
        // point, even when a ledge blocks a direct shot. Never shoot through it.
        if aim.is_none()
            && matches!(action, Move::Sight | Move::Wait | Move::Use)
            && matches!(
                w,
                Weapon::Cannon
                    | Weapon::Sticky
                    | Weapon::Molotov
                    | Weapon::Sentry
                    | Weapon::Airstrike
            )
        {
            if let Some(t) = &self.decision.focus {
                let off = wrap(heading(k, t) - k.yaw).abs();
                if off < 0.2 && gap(k, t) > 9.0 {
                    let hold = if w == Weapon::Airstrike {
                        Some(lob_hold(gap(k, t), k.speed, w))
                    } else {
                        arc_hold(scene.nav.arena(), k, t, w)
                    };
                    if let Some(ms) = hold {
                        self.release_at = now + ms;
                        return Some(Act::Press);
                    }
                }
            }
        }
        let theirs = scene.world.flag(p.team.other());
        // The flag replaces a held pickup, but an effect that is already running carries on.
        let attacking = matches!(self.purpose, Purpose::Attack(_));
        let grabbing = |within: f64| {
            skill.tactics
                && theirs.state != FlagState::Carried
                && attacking
                && gap(&theirs, k) < 26.0
                && gap(&theirs, k) < within
        };
        let base = Point::from(&scene.nav.arena().flag_bases[p.team]);
        let (defending, settled) = (self.job == Job::Defend, self.parked && !self.shuffle);
        let guarding = |within: f64| (defending && gap(&base, k) < within) || settled;

        // No enemy at all is infinitely far away and half a turn off.
        let d = aim.as_ref().map_or(f64::INFINITY, |aim| aim.d);
        let off = aim.as_ref().map_or(PI, |aim| aim.off);
        let tol = aim.as_ref().map_or(0.0, |aim| aim.tol);
        let open = aim.as_ref().is_some_and(|aim| aim.open);
        let aimed = open && off < tol;
        self.lined = match aimed {
            true if self.lined != 0.0 => self.lined,
            true => now,
            false => 0.0,
        };
        let steady = self.lined != 0.0
            && (now - self.lined >= skill.react * 0.35 || (self.play.is_some() && off < tol * 0.5));

        let fire = match w {
            Weapon::Heavy | Weapon::Rocket | Weapon::Frost | Weapon::Burst => {
                // The shot follows the kart's tilt, so wait until it is level with the target.
                let range = straight_shot(w).map_or(0.0, |(_, range)| range);
                aim.as_ref().is_some_and(|aim| {
                    steady && d < range && (aim.kart.y - k.y + js::tan(k.pitch) * d).abs() < 2.0
                })
            }
            // Only along a line that cuts someone and comes out with ground to stop on.
            Weapon::Slash => aim.as_ref().is_some_and(|aim| {
                open && steady
                    && d <= rules().weapons.slash.range
                    && self.slash_pays(scene, aim.kart)
            }),
            Weapon::Powerpunch => aim.as_ref().is_some_and(|aim| {
                let (arena, e) = (scene.nav.arena(), aim.kart);
                open && steady && punch_hits(arena, k, Pose::from(e), e.y, NOSE, glove_far())
            }),
            Weapon::Minigun => open && d < rules().weapons.gun.range * 0.8,
            Weapon::Orbit | Weapon::Shield => (open && d < 16.0) || grabbing(14.0),
            Weapon::Mine | Weapon::Decoy => {
                aim.as_ref().is_some_and(|aim| aim.behind && d < 22.0)
                    || guarding(9.0)
                    || grabbing(8.0)
            }
            Weapon::Sentry => {
                // Guard the home flag, or throw it into a fight. The gun aims itself.
                let guard = guarding(16.0);
                if !guard && !(open && d < 45.0 && off < 0.5) {
                    return None;
                }
                let hold = if guard {
                    SENTRY_TAP_MS
                } else {
                    lob_hold(js::max(10.0, d * 0.8), k.speed, w)
                };
                self.release_at = now + hold;
                true
            }
            Weapon::Airstrike | Weapon::Sticky | Weapon::Cannon | Weapon::Molotov => {
                if self.play.is_some()
                    && w != Weapon::Airstrike
                    && (10.0..85.0).contains(&d)
                    && off < 0.4
                {
                    let target = aim.as_ref().filter(|a| !a.shielded)?.kart;
                    if let Some(hold) = arc_hold(scene.nav.arena(), k, target, w) {
                        self.release_at = now + hold;
                        return Some(Act::Press);
                    }
                }
                let wide = off > tol + 0.12;
                let aim = aim.as_ref().filter(|_| open && !wide)?;
                // Aim at the spot the target reaches after the hold and the flight.
                let t = (lob_hold(d, k.speed, w) / 1000.0 + 0.9) * skill.lead;
                let e = aim.kart;
                let ahead = js::hypot(e.x + e.vx * t - k.x, e.z + e.vz * t - k.z);
                // Two tests, as the JavaScript has them: a range would also turn away what is
                // not a number.
                #[allow(clippy::manual_range_contains)]
                if ahead > 60.0 || ahead < (if w == Weapon::Cannon { 10.0 } else { 7.0 }) {
                    return None;
                }
                self.release_at = now + lob_hold(ahead, k.speed, w) * (1.0 + self.wobble);
                true
            }
        };
        fire.then_some(Act::Press)
    }

    /// Whether a Sonic Slash from here cuts this kart and ends with ground to stop on.
    fn slash_pays<W: World>(&self, scene: &Scene<W>, target: &Kart) -> bool {
        let (arena, k) = (scene.nav.arena(), scene.me.kart);
        let path = slash_path(arena, k);
        let [x, y, z] = path.end();
        slash_hits(arena, &path, Pose::from(target), target.y)
            && [0.0, 5.0, 10.0].into_iter().all(|far| {
                let (fx, fz) = (x + js::sin(k.yaw) * far, z + js::cos(k.yaw) * far);
                y - arena.surfaces.ground_at(fx, fz, y) < 4.0
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cannonball_can_land_on_the_raised_midfield_deck() {
        let arena = Arena::stormspire();
        let shooter = Kart::new(-42.0, 0.0, 0.0, PI / 2.0);
        let target = Kart::new(0.0, 3.0, 0.0, 0.0);
        let hold = arc_hold(arena, &shooter, &target, Weapon::Cannon).expect("uphill throw");
        let power = charge_power(hold / 1000.0, Weapon::Cannon);
        let mut s = ball_launch(&shooter, power, 0, Weapon::Cannon).flight;
        for _ in 0..2 * net().tick_hz {
            let y = s.y;
            crate::weapons::fly_shot(&mut s, ProjKind::Shell, net().step);
            if hits_terrain(arena, &s, y) {
                assert!(s.x.abs() < 4.0 && (s.y - target.y).abs() < 0.6, "{s:?}");
                return;
            }
        }
        panic!("the shot never landed");
    }

    #[test]
    fn a_longer_hold_throws_further() {
        for weapon in [
            Weapon::Sticky,
            Weapon::Cannon,
            Weapon::Sentry,
            Weapon::Airstrike,
            Weapon::Molotov,
        ] {
            let (near, far) = (lob_hold(15.0, 0.0, weapon), lob_hold(60.0, 0.0, weapon));
            assert!(near < far, "{weapon:?}");
            assert!(far <= charge_full(weapon) * 1000.0);
            // A kart at speed carries its throw, so it holds for less.
            assert!(lob_hold(60.0, 20.0, weapon) < far);
        }
    }
}
