//! How weapons aim, fly and hurt: the functions of `shared/weapons.js` that the server
//! calls. Its tables are data and live in [`crate::rules`].
//!
//! The browser draws a shot with the JavaScript the moment the trigger is pulled, and the
//! server decides with this what the shot hits. Both have to launch it from the same place
//! at the same speed, so the arithmetic keeps the JavaScript's order. `tests/weapons.rs`
//! replays recorded JavaScript results.
//!
//! Left out, because only the browser calls them: `lobPath`, `lobPreview` and `aimShare`,
//! which draw the guide while aiming, and `strikeSpot`, which marks where an Airstrike will
//! come down. The server flies the flare itself and finds out.

use std::f64::consts::PI;

use crate::arena::Arena;
use crate::js;
use crate::kart::Kart;
use crate::physics::{ground_tilt, or_zero};
use crate::rules::{Blast, DamageAt, ProjKind, Weapon, rules};
use crate::solid::KART_REACH;
use crate::surfaces::{Pose, body_dist2};

/// The shortest throw lands this far from the middle of a standing kart. `LOB_NEAR`.
const LOB_NEAR: f64 = 8.9;
/// The longest throw carries from the tip of a flag platform to the first purple diamond
/// in the middle of Showdown. `LOB_FAR`.
const LOB_FAR: f64 = 100.0;
/// At full charge the Lob-Grenuke flies 95 units, 5% less far than the other lobs.
/// `STICKY_POWER`.
const STICKY_POWER: f64 = (LOB_FAR * 0.95 - LOB_NEAR) / (LOB_FAR - LOB_NEAR);
/// How far ahead of the kart's middle a throw starts. `LOB_AHEAD`.
const LOB_AHEAD: f64 = 1.9;
/// How far above the wheels a throw starts. `LOB_UP`.
const LOB_UP: f64 = 2.15;
/// A ball passes over anyone closer than this, so a tap kills from about 1.5 kart lengths
/// away without wrecking the kart right in front. `LOB_CLEAR`.
const LOB_CLEAR: f64 = 7.1;
/// The balls of a cannon volley. `VOLLEY_BALLS`, which the rules export as `SEQ.cannonBalls`.
const VOLLEY_BALLS: f64 = 4.0;

/// A point or a direction in the arena.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Vec3 {
    /// Over the ground.
    pub x: f64,
    /// Up.
    pub y: f64,
    /// Over the ground.
    pub z: f64,
}

/// A kart's own axes in the world.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Frame {
    /// Forward, along the nose.
    pub f: Vec3,
    /// To the side: +x when facing +z.
    pub s: Vec3,
    /// Up through the roof.
    pub u: Vec3,
}

/// Something in the air: where it is and how fast it moves.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Flight {
    /// Position.
    pub x: f64,
    /// See [`Flight::x`].
    pub y: f64,
    /// See [`Flight::x`].
    pub z: f64,
    /// Velocity.
    pub vx: f64,
    /// See [`Flight::vx`].
    pub vy: f64,
    /// See [`Flight::vx`].
    pub vz: f64,
}

/// A throw as it leaves the kart.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Lob {
    /// Where it starts and how fast.
    pub flight: Flight,
    /// Seconds until the ball can hit a kart.
    pub arm: f64,
    /// Seconds until it is back at the kart's level.
    pub time: f64,
}

/// Seconds from a tap to full range: `chargeTime`. The Lob-Grenuke throws itself at its
/// `autoAt`, and the Airstrike's aim moves out 10% slower so it is easier to place.
pub fn charge_time(weapon: Weapon) -> f64 {
    let weapons = &rules().weapons;
    weapons
        .spec(weapon)
        .auto_at
        .unwrap_or(if weapon == Weapon::Airstrike {
            weapons.charge_full / 0.9
        } else {
            weapons.charge_full
        })
}

/// How much of the charge a hold of `held_s` seconds is, from 0 to 1: `chargeFraction`.
pub fn charge_fraction(held_s: f64, weapon: Weapon) -> f64 {
    js::min(1.0, js::max(0.0, held_s / charge_time(weapon)))
}

/// The share of the full range a hold of `held_s` seconds throws: `chargePower`.
/// It starts gently, so short throws are easy to place.
pub fn charge_power(held_s: f64, weapon: Weapon) -> f64 {
    let p = charge_fraction(held_s, weapon);
    p * (0.6 + 0.4 * p)
        * (if weapon == Weapon::Sticky {
            STICKY_POWER
        } else {
            1.0
        })
}

/// Landing distance from the middle of a standing kart: `lobRange`.
pub fn lob_range(power: f64) -> f64 {
    LOB_NEAR + (LOB_FAR - LOB_NEAR) * power
}

/// The power of ball `i` of a cannon volley aimed with `power`: `volleyPower`.
///
/// The balls walk outward and end at the aimed range. Close throws start at the nearest
/// spot instead. `i` is a number and not a count because a bot asks for the middle of a
/// volley, ball 1.5.
pub fn volley_power(power: f64, i: f64) -> f64 {
    let far = lob_range(power);
    let step = 2.5 + 0.055 * far;
    (js::max(LOB_NEAR, far - step * (VOLLEY_BALLS - 1.0)) + step * i - LOB_NEAR)
        / (LOB_FAR - LOB_NEAR)
}

/// Seconds a throw of this power takes to come back to the kart's level: `lobTime`.
pub fn lob_time(power: f64) -> f64 {
    0.35 + 0.78 * power
}

/// The kart's own axes in the world: `kartFrame`.
pub fn kart_frame(k: &Kart) -> Frame {
    let (sy, cy) = (js::sin(k.yaw), js::cos(k.yaw));
    let (sp, cp) = (js::sin(or_zero(k.pitch)), js::cos(or_zero(k.pitch)));
    let (sr, cr) = (js::sin(or_zero(k.roll)), js::cos(or_zero(k.roll)));
    let turn = |x: f64, y: f64, z: f64| Vec3 {
        x: x * cy + z * sy,
        y,
        z: z * cy - x * sy,
    };
    Frame {
        f: turn(0.0, -sp, cp),
        s: turn(cr, sr * cp, sr * sp),
        u: turn(-sr, cr * cp, cr * sp),
    }
}

/// How a throw of this power leaves the kart: `lobLaunch`.
///
/// Only the heading and the charge aim a throw. The kart's tilt is left out on purpose:
/// crossing the lip of a ramp would swing the landing by the length of the arena, and a
/// lean to the side would start the throw beside the kart. The kart's own forward speed
/// carries over, so it cannot outrun its shot. Each ball of a volley uses the kart's pose
/// at that moment.
pub fn lob_launch(k: &Kart, power: f64) -> Lob {
    let gravity = rules().weapons.lob_gravity;
    let time = lob_time(power);
    let (sy, cy) = (js::sin(k.yaw), js::cos(k.yaw));
    let h = (lob_range(power) - LOB_AHEAD) / time;
    let own = or_zero(k.vx) * sy + or_zero(k.vz) * cy;
    Lob {
        flight: Flight {
            x: k.x + sy * LOB_AHEAD,
            y: k.y + LOB_UP,
            z: k.z + cy * LOB_AHEAD,
            vx: sy * (h + own),
            vy: gravity * time / 2.0 - LOB_UP / time,
            vz: cy * (h + own),
        },
        arm: (LOB_CLEAR - LOB_AHEAD) / h,
        time,
    }
}

/// Every projectile of one straight shot, as it leaves the muzzle: `shotLaunch`.
/// Shared with the browser so it can draw the shot before the server answers.
///
/// Any kind that is not a Nuke, a rocket or a snowball leaves like bullets do, as in the
/// JavaScript. A thrown kind has no muzzle speed there and flies off at "not a number".
/// The server never asks.
pub fn shot_launch(k: &Kart, kind: ProjKind) -> Vec<Flight> {
    let Frame { f, s, u } = kart_frame(k);
    let muzzle = rules().weapons.projectile(kind).speed.unwrap_or(f64::NAN);
    let at = |ahead: f64, side: f64, angle: f64, up: f64| {
        let (c, n) = (js::cos(angle), js::sin(angle));
        let d = Vec3 {
            x: f.x * c + s.x * n,
            y: f.y * c + s.y * n,
            z: f.z * c + s.z * n,
        };
        // The kart's forward speed carries over, never its reverse speed.
        let speed = muzzle + js::max(0.0, or_zero(k.vx) * d.x + or_zero(k.vz) * d.z);
        Flight {
            x: k.x + f.x * ahead + s.x * side + u.x * up,
            y: k.y + f.y * ahead + s.y * side + u.y * up - or_zero(k.dip),
            z: k.z + f.z * ahead + s.z * side + u.z * up,
            vx: d.x * speed,
            vy: d.y * speed,
            vz: d.z * speed,
        }
    };
    match kind {
        ProjKind::Heavy => vec![at(2.4, 0.0, 0.0, 1.0)],
        // Rockets drift apart.
        ProjKind::Rocket => [-1.4, 0.0, 1.4]
            .map(|side| at(2.2, side, side * 0.016, 0.9))
            .to_vec(),
        ProjKind::Frost => [-0.07, 0.0, 0.07]
            .map(|angle| at(2.2, 0.0, angle, 0.9))
            .to_vec(),
        _ => [-0.55, 0.0, 0.55]
            .map(|side| at(2.0, side, side * 0.025, 0.9))
            .to_vec(),
    }
}

/// Moves something through the air for `dt` seconds: `advanceProjectile`.
pub fn advance_projectile(s: &mut Flight, gravity: f64, dt: f64) {
    s.x += s.vx * dt;
    s.y += (s.vy - gravity * dt / 2.0) * dt;
    s.z += s.vz * dt;
    s.vy -= gravity * dt;
}

/// Moves a projectile of this kind: `flyShot`. Shots without gravity fly in a straight
/// line along the nose of the kart that fired them.
pub fn fly_shot(s: &mut Flight, kind: ProjKind, dt: f64) {
    advance_projectile(s, rules().weapons.projectile(kind).grav, dt);
}

/// Whether a falling shot is inside a piece of the arena or has come down to the ground:
/// `hitsTerrain`. `previous_y` is its height before the step that brought it here.
pub fn hits_terrain(arena: &Arena, s: &Flight, previous_y: f64) -> bool {
    arena.surfaces.solid_at(s.x, s.y, s.z) || s.y <= arena.surfaces.ground_at(s.x, s.z, previous_y)
}

/// Damage of a blast to a kart at distance `d`, always a whole number: `blastDamage`.
///
/// Rings give whole steps of damage. Otherwise the damage slides from one point of the
/// falloff to the next, and only the lethal core kills outright.
///
/// A spec that has neither rings nor a falloff nor a splash is not a blast. The JavaScript
/// answers `undefined` for it at distance zero, and this answers "not a number".
pub fn blast_damage(spec: &Blast, d: f64) -> f64 {
    if let Some(rings) = &spec.rings {
        return rings
            .iter()
            .find(|[r, _]| d <= *r)
            .map_or(0.0, |[_, damage]| *damage);
    }
    let [near, far] = spec.splash.unwrap_or([f64::NAN; 2]);
    let plain = [[2.5, near], [spec.blast, far]];
    let points: &[DamageAt] = spec.falloff.as_deref().unwrap_or(&plain);
    if d > spec.blast {
        return 0.0;
    }
    let reached = points.iter().position(|[r, _]| d <= *r);
    let Some(i) = reached.filter(|&i| i > 0) else {
        return points.first().map_or(f64::NAN, |[_, damage]| *damage);
    };
    let ([a, from], [b, to]) = (points[i - 1], points[i]);
    let damage = js::round(from + (to - from) * (d - a) / (b - a));
    let max_hp = rules().weapons.max_hp;
    if damage == max_hp && to < from {
        max_hp - 1.0
    } else {
        damage
    }
}

/// The way a Sonic Slash takes: `slashPath`, whose array carries the heading as a property.
#[derive(Clone, Debug, PartialEq)]
pub struct SlashPath {
    /// The heading it was made along.
    pub yaw: f64,
    /// Where the kart is after each step, as `[x, y, z]`. The first is where it started,
    /// so there is always one.
    pub points: Vec<[f64; 3]>,
}

impl SlashPath {
    /// Where the kart started.
    pub fn start(&self) -> [f64; 3] {
        self.points[0]
    }

    /// Where the kart comes out.
    pub fn end(&self) -> [f64; 3] {
        self.points[self.points.len() - 1]
    }
}

/// The way a Sonic Slash takes from here: straight along the nose, over ramps and curbs,
/// until a wall stops it. Past an edge it stays level, and the kart falls from where it
/// comes out.
pub fn slash_path(arena: &Arena, k: &Kart) -> SlashPath {
    let slash = &rules().weapons.slash;
    let n = f64::from(slash.steps);
    let (dx, dz) = (
        js::sin(k.yaw) * slash.range / n,
        js::cos(k.yaw) * slash.range / n,
    );
    let (mut x, mut y, mut z, mut grounded) = (k.x, k.y, k.z, k.grounded);
    let mut points = vec![[x, y, z]];
    for _ in 0..slash.steps {
        if arena.surfaces.blocked(x + dx, z + dz, y, Some(k.yaw)) {
            break;
        }
        x += dx;
        z += dz;
        let g = arena.surfaces.ground_at(x, z, y);
        grounded = g > y || (grounded && y - g < 0.9);
        if grounded {
            y = g;
        }
        points.push([x, y, z]);
    }
    SlashPath { yaw: k.yaw, points }
}

/// Moves a kart to the end of its Sonic Slash and returns the way it took: `slashKart`.
///
/// Used by the server and by the driver's own browser. [`Kart::hops`] counts them, so the
/// two can tell whether a position from the server already includes the latest one.
pub fn slash_kart(arena: &Arena, k: &mut Kart) -> SlashPath {
    let path = slash_path(arena, k);
    [k.x, k.y, k.z] = path.end();
    // It comes out already lying on the slope there, instead of digging in until it has
    // swung over.
    if k.grounded && k.y - arena.surfaces.ground_at(k.x, k.z, k.y) < 0.1 {
        let tilt = ground_tilt(arena, k.x, k.y, k.z, k.yaw);
        k.pitch = tilt.pitch;
        k.roll = tilt.roll;
        k.dip = tilt.dip;
        k.pitch_v = 0.0;
        k.roll_v = 0.0;
    }
    k.hops += 1;
    path
}

/// Whether a Sonic Slash along `path` cuts the kart standing at `k`, `y` high: `slashHits`.
///
/// The line has to pass close to the middle of the kart. It cuts at the height the slashing
/// kart travels, and also up or down a slope to anyone standing in plain sight of where it
/// started, even if a lip stopped the kart on the way or it left the ground. A kart that
/// jumps over the line is safe.
pub fn slash_hits(arena: &Arena, path: &SlashPath, k: Pose, y: f64) -> bool {
    let slash = &rules().weapons.slash;
    let [x0, y0, z0] = path.start();
    let (sx, sz) = (js::sin(path.yaw), js::cos(path.yaw));
    let reach = slash.range + KART_REACH;
    let along = js::min(reach, js::max(0.0, (k.x - x0) * sx + (k.z - z0) * sz));
    let cut = [-1.0, -0.5, 0.0, 0.5, 1.0]
        .map(|f| along + f * KART_REACH)
        .into_iter()
        .filter(|&d| d >= 0.0 && d <= reach)
        .find(|&d| body_dist2(k, x0 + sx * d, z0 + sz * d) < slash.half * slash.half);
    let Some(d) = cut else {
        return false;
    };
    let step = slash.range / f64::from(slash.steps);
    let last = path.points.len() - 1;
    let travelled = last as f64 * step;
    let passed = path.points[last.min(js::round(d / step) as usize)];
    if d <= travelled + KART_REACH && (y - passed[1]).abs() < 1.6 {
        return true;
    }
    if (y - y0).abs() > 1.6 + d * 0.4 || y - arena.surfaces.ground_at(k.x, k.z, y) > 1.0 {
        return false;
    }
    // In plain sight of where the slash started: nothing solid on the line between them.
    let n = (d / 0.3).ceil();
    let mut i = 1.0;
    while i < n {
        if arena.surfaces.solid_at(
            x0 + (k.x - x0) * i / n,
            y0 + 0.9 + (y - y0) * i / n,
            z0 + (k.z - z0) * i / n,
        ) {
            return false;
        }
        i += 1.0;
    }
    true
}

/// Where ball `i` of a Spiky-Go-Round is, `elapsed_ms` after it started around a kart at
/// `(x, y, z)`: `orbitBall`.
pub fn orbit_ball(x: f64, y: f64, z: f64, elapsed_ms: f64, i: u32) -> Vec3 {
    let seq = &rules().weapons.seq;
    let a = (elapsed_ms / 1000.0) * seq.orbit_spin
        + (f64::from(i) * PI * 2.0) / f64::from(seq.orbit_balls);
    Vec3 {
        x: x + js::sin(a) * seq.orbit_radius,
        y: y + 0.8,
        z: z + js::cos(a) * seq.orbit_radius,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_volley_is_as_long_as_the_rules_say() {
        assert_eq!(VOLLEY_BALLS, f64::from(rules().weapons.seq.cannon_balls));
    }

    #[test]
    fn a_full_charge_throws_the_whole_range() {
        assert_eq!(charge_power(60.0, Weapon::Cannon), 1.0);
        assert_eq!(lob_range(charge_power(60.0, Weapon::Cannon)), LOB_FAR);
        assert_eq!(charge_power(-1.0, Weapon::Sentry), 0.0);
        assert!((lob_range(charge_power(60.0, Weapon::Sticky)) - 95.0).abs() < 1e-9);
        assert!(charge_time(Weapon::Airstrike) > charge_time(Weapon::Cannon));
    }

    #[test]
    fn the_last_ball_of_a_volley_lands_where_it_was_aimed() {
        let last = volley_power(1.0, VOLLEY_BALLS - 1.0);
        assert!((last - 1.0).abs() < 1e-12);
        assert_eq!(volley_power(0.0, 0.0), 0.0);
    }

    #[test]
    fn only_the_core_of_a_blast_kills_outright() {
        let weapons = &rules().weapons;
        let nuke = &weapons.projectile(ProjKind::Heavy).blast;
        assert_eq!(blast_damage(nuke, 0.0), weapons.max_hp);
        assert_eq!(blast_damage(nuke, 3.0), weapons.max_hp);
        assert_eq!(blast_damage(nuke, 3.000_001), weapons.max_hp - 1.0);
        assert_eq!(blast_damage(nuke, 13.03), 0.0);
        let ball = &weapons.projectile(ProjKind::Shell).blast;
        assert_eq!(blast_damage(ball, 1.1), weapons.max_hp);
        assert_eq!(blast_damage(ball, 6.82), 44.0);
        assert_eq!(blast_damage(ball, 6.83), 0.0);
    }

    #[test]
    fn a_slash_counts_and_ends_ahead() {
        let arena = Arena::showdown();
        let spawn = arena.spawns.red[0];
        let mut kart = Kart::new(spawn.x, spawn.y, spawn.z, spawn.yaw);
        let path = slash_kart(arena, &mut kart);
        assert_eq!(kart.hops, 1);
        assert_eq!(path.start(), [spawn.x, spawn.y, spawn.z]);
        assert_eq!(path.end(), [kart.x, kart.y, kart.z]);
        assert!(path.points.len() > 1);
    }
}
