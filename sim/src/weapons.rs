//! How weapons aim, fly and hurt: the functions of `shared/weapons.js` that the server
//! calls. Its tables are data and live in [`crate::rules`].
//!
//! The browser draws a shot with the JavaScript the moment the trigger is pulled, and the
//! server decides with this what the shot hits. Both have to launch it from the same place
//! at the same speed, so the arithmetic keeps the JavaScript's order. `tests/weapons.rs`
//! replays recorded JavaScript results.
//!
//! Left out, because only the browser calls them: `lobPath`, `lobPreview`, `lobArrow` and
//! `aimShare`, which draw the guide while aiming, and `shownPower` and `arrowBlocks`, which
//! say how long the aiming arrow is.

use std::f64::consts::PI;

use crate::arena::Arena;
use crate::js;
use crate::kart::Kart;
use crate::physics::{MAX_SPEED, ground_tilt, or_zero};
use crate::rules::{Blast, DamageAt, ProjKind, Weapon, rules};
use crate::solid::{KART_RADIUS, KART_REACH, STEP};
use crate::surfaces::{Pose, body_dist2};

/// How long a kart is. `KART_LENGTH`, which the rules export too.
pub const KART_LENGTH: f64 = 4.42;
/// The shortest throw lands this far from the middle of a standing kart. `LOB_NEAR`.
const LOB_NEAR: f64 = 8.449;
/// The longest throw carries from the tip of a flag platform to just past the first purple
/// diamond in the middle of Showdown. `LOB_FAR`.
const LOB_FAR: f64 = 94.941;
/// The Airstrike reaches 20% further. Its aim simply keeps going past the others' full
/// range. `STRIKE_POWER`.
const STRIKE_POWER: f64 = (LOB_FAR * 1.2 - LOB_NEAR) / (LOB_FAR - LOB_NEAR);
/// The Airstrike's aim brakes evenly over the last part of its way, from full pace at this
/// share of it down to [`BRAKE_END`] of that pace. `BRAKE.from`.
const BRAKE_FROM: f64 = 0.6;
/// `BRAKE.end`. See [`BRAKE_FROM`].
const BRAKE_END: f64 = 0.25;
/// `BRAKE_TIME`: how long the braking takes, in shares of the unbraked way.
const BRAKE_TIME: f64 = (1.0 - BRAKE_FROM) / ((1.0 + BRAKE_END) / 2.0);
/// `BRAKE_RATE`: how fast the aim loses pace while it brakes.
const BRAKE_RATE: f64 = (1.0 - BRAKE_END) / 2.0 / BRAKE_TIME;
/// A Lob-Grenuke is in the air 20% shorter. It falls harder to match, so it flies the same
/// arc. `STICKY_TIME`.
const STICKY_TIME: f64 = 0.8;
/// The Lob-Grenuke has its own range, from a tap (`STICKY_START`) to a full hold
/// (`STICKY_END`). At full it stays 5% short of the others.
const STICKY_START: f64 = (8.775 * 0.95 - LOB_NEAR) / (LOB_FAR - LOB_NEAR);
/// See [`STICKY_START`].
const STICKY_END: f64 = (LOB_FAR * 0.95 - LOB_NEAR) / (LOB_FAR - LOB_NEAR);
/// How far ahead of the kart's middle a throw starts. `LOB_AHEAD`.
const LOB_AHEAD: f64 = 1.9;
/// How far above the wheels a throw starts. `LOB_UP`.
const LOB_UP: f64 = 2.15;
/// A ball passes over anyone closer than this, so a tap kills from about 1.5 kart lengths
/// away without wrecking the kart right in front. `LOB_CLEAR`.
const LOB_CLEAR: f64 = 7.1;
/// The balls of a cannon volley. `VOLLEY_BALLS`, which the rules export as `SEQ.cannonBalls`.
const VOLLEY_BALLS: f64 = 4.0;
/// No ball of a volley lands closer than this. `VOLLEY_NEAR`.
const VOLLEY_NEAR: f64 = 14.927;
/// A Lob Sentry's ball settles on top of a ledge up to 0.15 kart lengths above the ground
/// it came from. `LEDGE`.
const LEDGE: f64 = 0.15 * KART_LENGTH;
/// How far the nose of a kart is from its middle, where the glove of a Power Punch starts.
/// `NOSE`.
pub const NOSE: f64 = KART_REACH + KART_RADIUS;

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

/// How far an Airstrike's aim goes past the other lobs' full range: `topPower`.
fn top_power(weapon: Weapon) -> f64 {
    if weapon == Weapon::Airstrike {
        STRIKE_POWER
    } else {
        1.0
    }
}

/// The seconds a lob's aim takes to the full range of the other lobs: `sweep`. `AIM_PACE`
/// has how fast it moves next to the Cannonballs' and the Lob Sentry's.
fn sweep(weapon: Weapon) -> f64 {
    let pace = match weapon {
        Weapon::Sticky => 0.9 * 0.85,
        Weapon::Molotov => 0.85,
        Weapon::Airstrike => 0.85 * 0.6,
        _ => 1.0,
    };
    rules().weapons.charge_full / pace
}

/// The Airstrike's aim, braking over the last part of its way: `eased`.
fn eased(u: f64) -> f64 {
    if u <= BRAKE_FROM {
        u
    } else {
        BRAKE_FROM + (u - BRAKE_FROM) - BRAKE_RATE * ((u - BRAKE_FROM) * (u - BRAKE_FROM))
    }
}

/// Seconds from the press until a lob's aim is at its full range: `chargeFull`. Some aim
/// slower, and the Airstrike goes further and slows down on the way.
pub fn charge_full(weapon: Weapon) -> f64 {
    sweep(weapon)
        * top_power(weapon)
        * (if weapon == Weapon::Airstrike {
            BRAKE_FROM + BRAKE_TIME
        } else {
            1.0
        })
}

/// How much of the way to full range the aim has come after `held_s` seconds, from 0 to 1:
/// `chargeFraction`.
pub fn charge_fraction(held_s: f64, weapon: Weapon) -> f64 {
    if held_s >= charge_full(weapon) {
        return 1.0;
    }
    let u = js::max(0.0, held_s / (sweep(weapon) * top_power(weapon)));
    js::min(
        1.0,
        if weapon == Weapon::Airstrike {
            eased(u)
        } else {
            u
        },
    )
}

/// The Lob-Grenuke's own range for a share of its charge: `powerAt`.
fn power_at(power: f64, weapon: Weapon) -> f64 {
    if weapon == Weapon::Sticky {
        STICKY_START + (STICKY_END - STICKY_START) * power
    } else {
        power
    }
}

/// How far a throw goes, as a share of the full range: exactly as far as it was held for.
/// `chargePower`.
pub fn charge_power(held_s: f64, weapon: Weapon) -> f64 {
    power_at(top_power(weapon) * charge_fraction(held_s, weapon), weapon)
}

/// Landing distance from the middle of a standing kart: `lobRange`.
pub fn lob_range(power: f64) -> f64 {
    LOB_NEAR + (LOB_FAR - LOB_NEAR) * power
}

/// The power of ball `i` of a cannon volley aimed with `power`: `volleyPower`.
///
/// The first ball goes to the aimed range and the others walk back in from there, so the
/// outer ones also land first. `i` is the ball in firing order. No ball lands closer than
/// `VOLLEY_NEAR`, and the furthest throw is the same as the other lobs'. The further the
/// throw, the further apart they land. `i` is a number and not a count because a bot asks
/// for the middle of a volley, ball 1.5.
pub fn volley_power(power: f64, i: f64) -> f64 {
    let near = VOLLEY_NEAR;
    let far = near + (LOB_FAR - near) * power;
    let step = js::min(
        3.5 + 0.14 * far,
        js::max(3.5, (far - near) / (VOLLEY_BALLS - 1.0)),
    );
    (js::max(near, far - step * (VOLLEY_BALLS - 1.0)) + step * (VOLLEY_BALLS - 1.0 - i) - LOB_NEAR)
        / (LOB_FAR - LOB_NEAR)
}

/// The power that lands strike `i` of a carpet of `count`, counted from the near end. The
/// last one falls at the aimed range of a cannon volley and the others `gap` apart up to it.
pub fn carpet_power(power: f64, i: u32, count: u32, gap: f64) -> f64 {
    let far = VOLLEY_NEAR + (LOB_FAR - VOLLEY_NEAR) * power;
    let first = js::max(VOLLEY_NEAR, far - gap * f64::from(count.saturating_sub(1)));
    (first + gap * f64::from(i) - LOB_NEAR) / (LOB_FAR - LOB_NEAR)
}

/// Seconds a throw of this power takes to come back to the kart's level: `lobTime`.
pub fn lob_time(power: f64, weapon: Weapon) -> f64 {
    let time = 0.35 + 0.78 * power;
    if weapon == Weapon::Sticky {
        time * STICKY_TIME
    } else {
        time
    }
}

/// How hard a throw of this weapon falls: `lobGravity`.
///
/// Cannonballs rise about 20% higher than other lobs, to get onto ledges from below. They
/// are thrown up harder and fall harder, so they land in the same spot after the same time.
/// A Lob-Grenuke falls harder to match its shorter flight.
pub fn lob_gravity(weapon: Weapon) -> f64 {
    let weapons = &rules().weapons;
    match weapon {
        Weapon::Cannon => weapons.projectile(ProjKind::Shell).grav,
        Weapon::Sticky => weapons.projectile(ProjKind::Sticky).grav,
        _ => weapons.lob_gravity,
    }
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
/// at that moment. `weapon` decides how long it flies and how hard it falls.
pub fn lob_launch(k: &Kart, power: f64, weapon: Weapon) -> Lob {
    let time = lob_time(power, weapon);
    let (sy, cy) = (js::sin(k.yaw), js::cos(k.yaw));
    let h = (lob_range(power) - LOB_AHEAD) / time;
    let own = or_zero(k.vx) * sy + or_zero(k.vz) * cy;
    Lob {
        flight: Flight {
            x: k.x + sy * LOB_AHEAD,
            y: k.y + LOB_UP,
            z: k.z + cy * LOB_AHEAD,
            vx: sy * (h + own),
            vy: lob_gravity(weapon) * time / 2.0 - LOB_UP / time,
            vz: cy * (h + own),
        },
        arm: (LOB_CLEAR - LOB_AHEAD) / h,
        time,
    }
}

/// Ball `i` of a cannon volley: `ballLaunch`.
///
/// The kart drives on between the balls and would carry the later, shorter throws up to the
/// first one. They leave slower by that much, so they land as far apart as from a standing
/// kart. `weapon` is [`Weapon::Cannon`], or [`Weapon::Sticky`] when the cannon fires
/// Lob-Grenukes, which fly their own arc.
pub fn ball_launch(k: &Kart, power: f64, i: u32, weapon: Weapon) -> Lob {
    let i = f64::from(i);
    let mut s = lob_launch(k, volley_power(power, i), weapon);
    let (sy, cy) = (js::sin(k.yaw), js::cos(k.yaw));
    let own = or_zero(k.vx) * sy + or_zero(k.vz) * cy;
    let lag = own
        * (i * rules().weapons.seq.cannon_gap / 1000.0 + s.time
            - lob_time(volley_power(power, 0.0), weapon))
        / s.time;
    s.flight.vx -= sy * lag;
    s.flight.vz -= cy * lag;
    s
}

/// Where an Airstrike comes down, as `[x, y, z]`: the aimed distance ahead, whatever
/// stands in between. `strikeSpot`.
pub fn strike_spot(k: &Kart, power: f64) -> [f64; 3] {
    let s = lob_launch(k, power, Weapon::Airstrike);
    [
        s.flight.x + s.flight.vx * s.time,
        k.y,
        s.flight.z + s.flight.vz * s.time,
    ]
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
            .map(|side| at(2.2, side, side * 0.03, 0.9))
            .to_vec(),
        ProjKind::Frost => [-0.105, 0.0, 0.105]
            .map(|angle| at(2.2, 0.0, angle, 0.9))
            .to_vec(),
        _ => [-0.55, 0.0, 0.55]
            .map(|side| at(2.0, side, side * 0.05, 0.9))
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

/// Lets a Lob Sentry's ball find ground to stand on: `settle`. True once it has settled.
///
/// `s` has just entered something, coming from the free point `from`. It settles on the
/// ground, or on top of a ledge up to 0.15 kart lengths above it. Off anything taller it
/// bounces and drops down in front: it is put back at `from` with its speed turned.
pub fn settle(arena: &Arena, s: &mut Flight, from: Vec3) -> bool {
    let top = arena.surfaces.ground_at(s.x, s.z, from.y + LEDGE - STEP);
    if top > f64::NEG_INFINITY && s.y <= top {
        s.y = top;
        return true;
    }
    let out = arena.surfaces.way_out(s.x, s.y, s.z);
    (s.x, s.y, s.z) = (from.x, from.y, from.z);
    let Some(out) = out else {
        return true;
    };
    if out.y != 0.0 {
        s.vy = -0.3 * s.vy.abs();
        return false;
    }
    let into = s.vx * out.x + s.vz * out.z;
    s.vx = 0.4 * (s.vx - into * out.x) + 0.12 * into.abs() * out.x;
    s.vz = 0.4 * (s.vz - into * out.z) + 0.12 * into.abs() * out.z;
    if s.vy > 0.0 {
        s.vy *= 0.4;
    }
    false
}

/// Where a sentry hovers, and the ground below it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SentrySpot {
    /// Where the gun is.
    pub x: f64,
    /// See [`SentrySpot::x`].
    pub y: f64,
    /// See [`SentrySpot::x`].
    pub z: f64,
    /// The height of the ground under it.
    pub g: f64,
}

/// Where the sentry unfolds whose ball came to rest at `s`: `sentrySpot`.
///
/// The closest spot to its ball with room for the whole gun, hovering at full height, or
/// lower under a roof. A ledge too thin for it sends it to the ground beside. Nothing where
/// there is no ground at all.
pub fn sentry_spot(arena: &Arena, s: Vec3) -> Option<SentrySpot> {
    let surfaces = &arena.surfaces;
    let sentry = &rules().weapons.sentry;
    let fits = |x: f64, y: f64, z: f64| {
        if surfaces.solid_at(x, y, z) {
            return false;
        }
        for a in 0..12 {
            let turn = f64::from(a) * PI / 6.0;
            for h in [-0.9, 0.0, 0.9, 1.2] {
                if surfaces.solid_at(
                    x + js::cos(turn) * sentry.r,
                    y + h,
                    z + js::sin(turn) * sentry.r,
                ) {
                    return false;
                }
            }
        }
        true
    };
    // Further out only when nothing closer has room, as in the crack between a pillar and a
    // rail.
    for (near, far) in [(0.0, 4.5), (4.8, 9.0)] {
        for drop in [1.0, f64::INFINITY] {
            for height in [sentry.height, 1.9, 1.3] {
                // The JavaScript adds 0.3 each time round, rounding errors and all.
                let mut r = near;
                while r <= far {
                    for a in 0..(if r != 0.0 { 16 } else { 1 }) {
                        let turn = f64::from(a) * PI / 8.0;
                        let (x, z) = (s.x + js::cos(turn) * r, s.z + js::sin(turn) * r);
                        let g = surfaces.ground_at(x, z, s.y);
                        if g > f64::NEG_INFINITY && s.y - g <= drop && fits(x, g + height, z) {
                            return Some(SentrySpot {
                                x,
                                y: g + height,
                                z,
                                g,
                            });
                        }
                    }
                    r += 0.3;
                }
            }
        }
    }
    let g = surfaces.ground_at(s.x, s.z, s.y + 0.5);
    (g > f64::NEG_INFINITY).then_some(SentrySpot {
        x: s.x,
        y: g + sentry.height,
        z: s.z,
        g,
    })
}

/// Damage of a blast to a kart at distance `d`, always a whole number: `blastDamage`.
///
/// Rings give whole steps of damage. A fade kills up to its core and outside it follows
/// one formula to the edge. Otherwise the damage slides from one point of the falloff to
/// the next, and only the lethal core kills outright.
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
    let max_hp = rules().weapons.max_hp;
    if let Some(fade) = spec.fade {
        if d <= fade.core {
            return max_hp;
        }
        return if d > spec.blast {
            0.0
        } else {
            let share = (spec.blast - d) / (spec.blast - fade.core);
            js::round(fade.far + (fade.near - fade.far) * js::pow(share, fade.curve))
        };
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
    if damage == max_hp && to < from {
        max_hp - 1.0
    } else {
        damage
    }
}

/// Ground on fire, or a Frost Molotov's pool, which is found the same way.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FirePool {
    /// The middle of it, on the ground.
    pub x: f64,
    /// See [`FirePool::x`].
    pub y: f64,
    /// See [`FirePool::x`].
    pub z: f64,
    /// Its size next to a Molotov's own, which is 1. The Randomizer has small ones. The
    /// JavaScript leaves `size` out of a fire of full size, and zero reads as that here.
    pub size: f64,
}

/// How far a fire reaches from its middle: `fireRadius`.
pub fn fire_radius(f: &FirePool) -> f64 {
    // `f.size || 1`
    let size = if f.size == 0.0 || f.size.is_nan() {
        1.0
    } else {
        f.size
    };
    rules().weapons.fire.radius * size
}

/// Whether a kart at `k`, or a spot at that height, is in the fire: `inFire`. Walls keep
/// the fire out, and a jump clears it.
pub fn in_fire(arena: &Arena, f: &FirePool, k: Vec3) -> bool {
    let surfaces = &arena.surfaces;
    let d = js::hypot(k.x - f.x, k.z - f.z);
    let y = f.y + 1.0;
    let rise = k.y + 0.8 - y;
    if d > fire_radius(f) + 0.5
        || (k.y - f.y).abs() > rules().weapons.fire.tall
        || k.y - surfaces.ground_at(k.x, k.z, k.y) > 1.2
    {
        return false;
    }
    let n = (d / 0.5).ceil();
    let mut i = 1.0;
    while i < n {
        if surfaces.solid_at(
            f.x + (k.x - f.x) * i / n,
            y + rise * i / n,
            f.z + (k.z - f.z) * i / n,
        ) {
            return false;
        }
        i += 1.0;
    }
    true
}

/// How fast a kart in the fire burns: `burnRate`.
///
/// Every unit driven through it costs the same, wherever and in whichever direction, so
/// only the length of the way through counts. Standing still burns at 1. A kart that was
/// already there when the fire broke out (`caught`) gets off lighter while it heads out.
pub fn burn_rate(f: &FirePool, k: &Kart, caught: bool) -> f64 {
    let leaving = caught && k.vx * (k.x - f.x) + k.vz * (k.z - f.z) >= 0.0;
    js::max(
        1.0,
        (if leaving { 2.5 } else { 4.4 }) * js::hypot(k.vx, k.vz) / MAX_SPEED,
    )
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
    k.climb = 0.0;
    k.hop = 0.0;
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

/// How far the middle of the glove is from the middle of the kart when it has gone as far
/// as it goes. `GLOVE_FAR`.
pub fn glove_far() -> f64 {
    let punch = &rules().weapons.punch;
    NOSE + punch.reach - punch.size
}

/// How far the middle of a Power Punch's glove is from the middle of the kart, `ms` after
/// it was fired: `gloveAt`. Nothing once it is back.
///
/// The glove shoots out, stays out for a moment and snaps back, turning with the kart all
/// the while. The browser draws it from the same numbers.
pub fn glove_at(ms: f64) -> Option<f64> {
    let punch = &rules().weapons.punch;
    let back = ms - punch.out_ms - punch.hold_ms;
    if back >= punch.back_ms {
        return None;
    }
    let far = glove_far();
    let out = if ms < punch.out_ms {
        js::max(0.0, ms) / punch.out_ms
    } else if back < 0.0 {
        1.0
    } else {
        1.0 - back / punch.back_ms
    };
    Some(NOSE + (far - NOSE) * out)
}

/// Whether the glove of the kart `k` touches the kart standing at `e`, `y` high, while it
/// moves between the distances `from` and `to`: `punchHits`. The JavaScript's defaults are
/// [`NOSE`] and [`glove_far`]: anywhere on its way out.
///
/// A wall between the two karts stops the glove. Closer than the glove only its thin spring
/// is in the way, measured from the nose, so a kart alongside is safe.
pub fn punch_hits(arena: &Arena, k: &Kart, e: Pose, y: f64, from: f64, to: f64) -> bool {
    let punch = &rules().weapons.punch;
    let (sx, sz) = (js::sin(k.yaw), js::cos(k.yaw));
    let slope = -js::tan(or_zero(k.pitch));
    let (dx, dy, dz) = (e.x - k.x, y - k.y, e.z - k.z);
    let n = (js::hypot3(dx, dy, dz) * 2.0).ceil();
    if n > 2.0 * (glove_far() + 4.0) {
        return false;
    }
    let mut i = 1.0;
    while i < n - 1.0 {
        if arena
            .surfaces
            .solid_at(k.x + dx * i / n, k.y + 0.9 + dy * i / n, k.z + dz * i / n)
        {
            return false;
        }
        i += 1.0;
    }
    let touches = |d: f64, size: f64| {
        body_dist2(e, k.x + sx * d, k.z + sz * d) < (KART_RADIUS + size) * (KART_RADIUS + size)
            && (y - k.y - slope * d).abs() < 1.8
    };
    let (near, far) = (js::min(from, to), js::max(from, to));
    let mut d = NOSE;
    loop {
        if touches(d, if d >= near { punch.size } else { punch.spring }) {
            return true;
        }
        if d >= far {
            return false;
        }
        d = js::min(far, d + 0.4);
    }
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
    fn the_constants_are_those_of_the_rules() {
        let weapons = &rules().weapons;
        assert_eq!(VOLLEY_BALLS, f64::from(weapons.seq.cannon_balls));
        assert_eq!(KART_LENGTH, weapons.kart_length);
        assert_eq!(lob_gravity(Weapon::Cannon), weapons.lob_gravity * 1.22);
        assert_eq!(
            lob_gravity(Weapon::Sticky),
            weapons.lob_gravity / (STICKY_TIME * STICKY_TIME)
        );
        assert_eq!(lob_gravity(Weapon::Molotov), weapons.lob_gravity);
    }

    #[test]
    fn a_full_charge_throws_the_whole_range() {
        assert_eq!(charge_power(60.0, Weapon::Cannon), 1.0);
        assert_eq!(lob_range(charge_power(60.0, Weapon::Cannon)), LOB_FAR);
        assert_eq!(charge_power(-1.0, Weapon::Sentry), 0.0);
        let sticky = lob_range(charge_power(60.0, Weapon::Sticky));
        assert!((sticky - LOB_FAR * 0.95).abs() < 1e-9);
        assert!(charge_full(Weapon::Airstrike) > charge_full(Weapon::Cannon));
        let strike = lob_range(charge_power(60.0, Weapon::Airstrike));
        assert!((strike - LOB_FAR * 1.2).abs() < 1e-9);
    }

    #[test]
    fn the_first_ball_of_a_volley_lands_where_it_was_aimed() {
        assert!((volley_power(1.0, 0.0) - 1.0).abs() < 1e-12);
        assert!(volley_power(1.0, 3.0) < volley_power(1.0, 0.0));
        assert!((lob_range(volley_power(0.0, 3.0)) - VOLLEY_NEAR).abs() < 1e-9);
    }

    #[test]
    fn only_the_core_of_a_blast_kills_outright() {
        let weapons = &rules().weapons;
        let nuke = &weapons.projectile(ProjKind::Heavy).blast;
        assert_eq!(blast_damage(nuke, 0.0), weapons.max_hp);
        assert_eq!(blast_damage(nuke, 3.0), weapons.max_hp);
        assert_eq!(blast_damage(nuke, 3.000_001), weapons.max_hp - 1.0);
        assert_eq!(blast_damage(nuke, 13.03), 0.0);
        let grenuke = &weapons.projectile(ProjKind::Sticky).blast;
        assert_eq!(blast_damage(grenuke, weapons.lethal), weapons.max_hp);
        assert_eq!(blast_damage(grenuke, weapons.lethal + 1e-6), 70.0);
        assert_eq!(blast_damage(grenuke, weapons.trip), 50.0);
        assert_eq!(blast_damage(grenuke, grenuke.blast + 1e-6), 0.0);
    }

    #[test]
    fn the_glove_goes_out_and_comes_back() {
        let punch = &rules().weapons.punch;
        assert_eq!(glove_at(0.0), Some(NOSE));
        assert_eq!(glove_at(-5.0), Some(NOSE));
        assert_eq!(glove_at(punch.out_ms), Some(glove_far()));
        assert_eq!(glove_at(punch.out_ms + punch.hold_ms), Some(glove_far()));
        assert_eq!(glove_at(punch.out_ms + punch.hold_ms + punch.back_ms), None);
    }

    #[test]
    fn a_fire_burns_those_who_drive_through_it_faster() {
        let fire = FirePool {
            x: 0.0,
            y: 0.0,
            z: 0.0,
            size: 0.0,
        };
        assert_eq!(fire_radius(&fire), rules().weapons.fire.radius);
        let mut kart = Kart::new(1.0, 0.0, 0.0, 0.0);
        assert_eq!(burn_rate(&fire, &kart, false), 1.0);
        kart.vx = MAX_SPEED;
        assert_eq!(burn_rate(&fire, &kart, false), 4.4);
        assert_eq!(burn_rate(&fire, &kart, true), 2.5);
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
