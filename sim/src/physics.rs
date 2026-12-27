//! How a kart drives, falls, leans, is punched and bumps into others: `shared/physics.js`.
//!
//! The browser runs the JavaScript to move its own kart before the server answers, and the
//! server runs this. Where the two disagree the kart is corrected on screen, so every
//! function here keeps the JavaScript's order of tests and of arithmetic. Please keep it that
//! way, even where a shorter form looks equal: `tests/physics.rs` replays single calls
//! recorded from the JavaScript and `tests/drive.rs` replays whole drives.
//!
//! The JavaScript reads the arena from `shared/map.js`, of which there is one per process.
//! Here every function that needs the ground takes the [`Arena`] it is played on.
//!
//! Left out: `groundLift`, which only tells the browser how high to draw a leaning kart.

use std::f64::consts::PI;

use serde::Deserialize;

use crate::arena::{Arena, PadKind};
use crate::js;
use crate::kart::Kart;
use crate::solid::{KART_RADIUS, KART_REACH};
use crate::surfaces::Pose;

/// The fastest a kart drives forward without help.
pub const MAX_SPEED: f64 = 24.0;
/// How much a kart keeps its motion. It is this much slower to give up or turn it, slides
/// this much longer when nothing drives it, and knocks carry it this much harder. Top speed
/// and picking up speed stay the same.
const MOMENTUM: f64 = 1.95;
/// Speeding up and slowing down take this much of the time they would otherwise. Sliding
/// sideways is not affected.
const PACE: f64 = 0.85;
/// How quickly the motor builds speed, in units per second each second.
pub const ACCELERATION: f64 = 14.4 / PACE;
/// How quickly a kart slows down with no throttle.
const COAST_DRAG: f64 = 16.5 / MOMENTUM / PACE;
/// The speed a kart holds at full lock. Steering always slides.
const CORNER_SPEED: f64 = 19.2;
/// How fast the heading turns at full lock, in radians per second.
const CORNER_RATE: f64 = 2.51;
/// How much of the steering is left while braking to change direction.
const BRAKE_STEER: f64 = 0.1;
/// How fast the steering comes back after a change of direction, per second.
const BITE: f64 = 0.9;
/// How fast a kart stops sliding sideways.
const GRIP: f64 = 5.5 / MOMENTUM;
/// How fast the wheels pull a kart up to their own speed.
const PULL: f64 = 4.68;
/// The grip at full lock, where the tail breaks loose. Not less, or a held turn would eat
/// up the speed.
const SLIDE_GRIP: f64 = 1.7;
/// The speed on a boost pad.
pub const BOOST_SPEED: f64 = MAX_SPEED * 1.5;
/// The fastest a kart drives backward.
pub const REVERSE_SPEED: f64 = MAX_SPEED;
/// How much faster a kart is with the Spiky-Go-Round.
pub const SPIKY_MULTIPLIER: f64 = 1.5;
/// How much faster a kart is with Invincibility.
pub const STAR_MULTIPLIER: f64 = 1.4625;
/// How fast a kart in the air gains speed downward.
pub const GRAVITY: f64 = 34.0;
/// The upward speed a jump pad gives.
pub const JUMP_VY: f64 = 15.0;
/// The speed over the ground a jump pad gives.
pub const JUMP_SPEED: f64 = 30.0;

/// A frozen kart keeps this share of its speed and slides to a stop on the ice.
const ICE_KEEP: f64 = 0.3 * MOMENTUM;
/// How quickly that slide dies away.
const ICE_DRAG: f64 = 1.3 / MOMENTUM;
/// The speed a punch sends a kart off with. A punched kart leaves the ground and then
/// slides without grip or steering. Walls still stop it.
pub const PUNCH_SPEED: f64 = 86.4;
/// The speed upward a punch gives: about half a kart length high.
const PUNCH_UP: f64 = 13.53;
/// How long a punched kart slides, in seconds.
const PUNCH_SLIDE: f64 = 1.5;
/// How quickly that slide dies away.
const SLIDE_DRAG: f64 = 0.9 / MOMENTUM;
/// Every punch turns a kart 60 degrees.
const PUNCH_TURN: f64 = PI / 3.0;
/// And up to 45 degrees more, the nearer to its ends the punch lands.
const EDGE_TURN: f64 = PI / 4.0;
/// From the middle of a kart to its nose or tail.
const HALF: f64 = KART_RADIUS + KART_REACH;
/// Hitting a wall this fast turns a punched kart as much as a punch does.
const HARD_BUMP: f64 = 45.0;
/// How quickly a spin dies away. Most of the turn happens in the first second of the flight.
const SPIN_DRAG: f64 = 2.5;
/// How far ahead of and behind the middle the wheels stand.
const WHEEL_Z: f64 = 1.3;
/// How far to each side of the middle the wheels stand.
const WHEEL_X: f64 = 1.15;
/// How deep a drop has to be for the kart to hang over it.
const HANG: f64 = 0.9;
/// The weight sits low, so a kart stays balanced until its middle is this far past an edge.
pub const BALANCE: f64 = 0.95;
/// The furthest a kart leans out over an edge, in radians.
const MAX_LEAN: f64 = 0.7;
/// The body swings on a spring, so it rocks past its resting angle and settles.
const SWAY: f64 = 95.0;
/// What makes it settle.
const SWAY_DRAG: f64 = 12.0;

/// The most a kart is moved out of a wall per step after falling or turning into it.
const EASE: f64 = 0.2;

/// How much of the full lift a punch straight up a ramp gets. See [`on_ramp`].
const UPHILL: f64 = 0.4;

/// What it costs a punched kart to slam into something: `CRASH` of `shared/physics.js`.
mod crash {
    /// Up to 37 degrees off square a wall counts in full: the speed lost times this.
    pub const SQUARE: f64 = 1.25;
    /// Losing less speed than this costs nothing.
    pub const MIN: f64 = 12.0;
    /// Losing this much speed right after the punch kills.
    pub const KILLS: f64 = 0.85 * super::PUNCH_SPEED;
    /// Up to this far from the punch a hit counts in full.
    pub const NEAR: f64 = 6.0;
    /// From this far on hardly anything is left.
    pub const FAR: f64 = 40.0;
    /// The share that is left then.
    pub const REST: f64 = 0.05;
}

/// A punched kart passes on this share of the speed it slams into another with.
const PASS_ON: f64 = 0.9;
/// And keeps this share of it for itself.
const PASS_KEEP: f64 = 0.55;
/// Slower than this it only brushes past.
const PASS_MIN: f64 = 15.0;

/// Every hit follows one formula: `HIT` of `shared/physics.js`. What counts is the speed
/// straight into the surface, whatever the angle: the tyres soak up most of a soft hit and
/// little of a hard one, so its force grows from nothing without a threshold. The force
/// lifts the wheels at that end, sends the kart up the wall and rolls it back.
mod hit {
    /// The force is `speed^2 / (speed + SOAK)`.
    pub const SOAK: f64 = 5.0;
    /// How fast the body tips.
    pub const TIP: f64 = 0.8;
    /// The same when the ground turns up under the nose.
    pub const SLOPE: f64 = 2.2;
    /// How fast the kart goes up the wall.
    pub const LIFT: f64 = 0.46;
    /// It gets at most this far up.
    pub const HIGH: f64 = 2.5;
    /// How fast it rolls off again.
    pub const BACK: f64 = 0.27;
}

/// How a kart flies off the top of a ramp: `HOP` of `shared/physics.js`.
#[derive(Clone, Copy)]
struct Hop {
    /// The share of the speed it climbed at that it leaves with.
    keep: f64,
    /// It leaves with at most this much.
    most: f64,
}
/// Leaving with less than this is no hop at all.
const HOP_MIN: f64 = 2.5;
/// Karts that only go fast get low.
const HOP_LOW: Hop = Hop {
    keep: 0.6,
    most: 7.0,
};
/// A Spiky gets high.
const HOP_HIGH: Hop = Hop {
    keep: 1.1,
    most: 12.1,
};

/// The share of its weight that pulls a kart down a slope the way its wheels point. The
/// motor is stronger than that, so it only takes longer to get going uphill.
const ROLL: f64 = 0.9;
/// The share that makes it slip sideways down the slope.
const SLIP: f64 = 0.35;
/// How fast a kart that rolls down a slope loses speed.
const ROLL_DRAG: f64 = 2.5;

/// How fast a kart still goes with frostbite. Only the Randomizer has it.
const FROSTBITE: f64 = 0.55;

/// Two karts closer than this, middle to middle, move apart.
const BUMP_DISTANCE: f64 = 2.5;
/// Below this speed into each other the other kart is just in the way.
const BUMP_SOFT: f64 = 4.0;
/// From this speed on it is shared evenly.
const BUMP_FULL: f64 = 16.0;
/// How much of a hard bump comes back on top.
const BUMP_BOUNCE: f64 = 0.5;

/// The `clamp` of `shared/physics.js`: `v < a ? a : v > b ? b : v`.
///
/// It is not [`js::clamp`]. That one goes through `Math.min` and `Math.max`, which prefer
/// one zero over the other. This one hands back whichever of the three it picked, sign and
/// all, and lets what is not a number through.
fn clamp(v: f64, low: f64, high: f64) -> f64 {
    if v < low {
        low
    } else if v > high {
        high
    } else {
        v
    }
}

/// Moves `v` toward `target` by at most `step`: the `approach` of `shared/physics.js`.
fn approach(v: f64, target: f64, step: f64) -> f64 {
    if v < target {
        js::min(target, v + step)
    } else {
        js::max(target, v - step)
    }
}

/// `v || 0`: zero for what is not a number, and plain zero for negative zero.
///
/// The JavaScript guards fields that a kart from an older message may lack. A [`Kart`] here
/// always has them, and what is left of the guard is the sign of a zero, which shows in the
/// sums that follow.
pub(crate) fn or_zero(v: f64) -> f64 {
    if v == 0.0 || v.is_nan() { 0.0 } else { v }
}

/// `v || 1`: one for zero and for what is not a number.
fn or_one(v: f64) -> f64 {
    if v == 0.0 || v.is_nan() { 1.0 } else { v }
}

/// `!v` for a number: nothing asked of this control, or nothing in this field.
fn released(v: f64) -> bool {
    v == 0.0 || v.is_nan()
}

/// What `if (v)` asks of a number.
fn truthy(v: f64) -> bool {
    !released(v)
}

/// The speed along the nose that a kart's motion over the ground comes to.
fn rolling(s: &Kart) -> f64 {
    s.vx * js::sin(s.yaw) + s.vz * js::cos(s.yaw)
}

/// What a driver asks of the kart in one step.
#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Input {
    /// From -1, full reverse, to 1, full throttle.
    pub throttle: f64,
    /// From -1, hard left, to 1, hard right.
    pub steer: f64,
}

impl Input {
    /// Hands off the controls.
    pub const STILL: Input = Input {
        throttle: 0.0,
        steer: 0.0,
    };
}

/// Something notable that happened to a kart in a step. The browser plays a sound for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum KartEvent {
    /// A jump pad threw it.
    Jump,
    /// A boost pad sped it up.
    BoostPad,
    /// It came down on its wheels.
    Land,
}

impl KartEvent {
    /// What `stepKart` returns for it.
    pub const fn name(self) -> &'static str {
        match self {
            KartEvent::Jump => "jump",
            KartEvent::BoostPad => "boostpad",
            KartEvent::Land => "land",
        }
    }
}

/// How a kart's body lies: what [`ground_tilt`] works out and [`tilt_kart`] swings toward.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Tilt {
    /// Positive is nose down.
    pub pitch: f64,
    /// Positive lifts the left side, which is +x when facing +z.
    pub roll: f64,
    /// How far the middle sinks as the kart pivots on an edge.
    pub dip: f64,
}

/// Where a kart stands and how it moves over the ground. That is all another kart needs to
/// know to bump into it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Stood {
    /// The middle of the kart.
    pub x: f64,
    /// The height of its wheels.
    pub y: f64,
    /// See [`Stood::x`].
    pub z: f64,
    /// Its velocity over the ground. Zero for what does not move.
    pub vx: f64,
    /// See [`Stood::vx`].
    pub vz: f64,
}

impl From<&Kart> for Stood {
    fn from(k: &Kart) -> Self {
        Stood {
            x: k.x,
            y: k.y,
            z: k.z,
            vx: k.vx,
            vz: k.vz,
        }
    }
}

/// Freezes a kart for `seconds`. It keeps a little of its speed and slides on.
///
/// The JavaScript also clears a `drift` that nothing reads. A [`Kart`] has no such field.
pub fn freeze_kart(k: &mut Kart, seconds: f64) {
    k.ice_t = seconds;
    k.boost_t = 0.0;
    k.speed = 0.0;
    k.corner = 0.0;
    k.vx *= ICE_KEEP;
    k.vz *= ICE_KEEP;
}

/// Throws a kart into the air: a blast adds to its speed over the ground and sets its speed
/// upward. The motor loses most of what it had built up.
pub fn knock_kart(k: &mut Kart, vx: f64, vy: f64, vz: f64) {
    k.climb = 0.0;
    k.hop = 0.0;
    k.vx += vx * MOMENTUM;
    k.vz += vz * MOMENTUM;
    k.vy = vy;
    k.grounded = false;
    k.speed *= 0.3;
}

/// How a punch from `from` turns the kart at `(x, z)`: away from the side the glove caught,
/// always by `PUNCH_TURN`, and the further from its middle it lands the more. `punchSpin`,
/// which is handed the kart and reads only where it is.
pub fn punch_spin(from: Pose, x: f64, z: f64) -> f64 {
    let off = (x - from.x) * js::cos(from.yaw) - (z - from.z) * js::sin(from.yaw);
    let turn = clamp(off / HALF, -1.0, 1.0);
    SPIN_DRAG * (if turn < 0.0 { -1.0 } else { 1.0 }) * (PUNCH_TURN + EDGE_TURN * turn.abs())
}

/// A punched kart hits a wall or pillar at `[ahead, beside]` of its middle, which pushes it
/// along `(px, pz)` and takes away `lost` units of speed. That end stays behind while the
/// rest flies on: whatever turned it into the wall is reversed, and the push turns it
/// further, both the more the further out it touches.
fn bump_spin(k: &mut Kart, [ahead, beside]: [f64; 2], px: f64, pz: f64, lost: f64) {
    let (sy, cy) = (js::sin(k.yaw), js::cos(k.yaw));
    let d = or_one(js::hypot(px, pz));
    // How far ahead or behind the line across its middle counts in full, how far to the
    // side half
    let out = clamp(
        (ahead * (px * cy - pz * sy) - 0.5 * beside * (px * sy + pz * cy)) / d / HALF,
        -1.0,
        1.0,
    );
    let arm = js::sign(out) * js::pow(out.abs(), 0.7);
    let most = (PUNCH_TURN + EDGE_TURN) * SPIN_DRAG;
    if k.spin * arm < 0.0 {
        k.spin *= 1.0 - 2.0 * arm.abs();
    }
    k.spin = clamp(
        k.spin + arm * EDGE_TURN * SPIN_DRAG * js::min(1.0, lost / HARD_BUMP),
        -most,
        most,
    );
}

/// How steeply the ground rises along x and along z where a kart stands at height `y`:
/// `slopeAt`. Edges and steps do not count.
fn slope_at(arena: &Arena, k: &Kart, y: f64) -> [f64; 2] {
    let ground = &arena.surfaces;
    [(1.0, 0.0), (0.0, 1.0)].map(|(x, z)| {
        let up = ground.ground_at(k.x + x, k.z + z, k.y + 0.5) - y;
        let down = y - ground.ground_at(k.x - x, k.z - z, k.y + 0.5);
        if (up - down).abs() < 0.1 { up } else { 0.0 }
    })
}

/// How much of a ramp a kart stands on: 0 on level ground or in the air, 1 on any real
/// ramp. Edges and steps are no ramps.
///
/// With a `yaw` it is how much a punch that way goes upward: straight up the ramp `UPHILL`
/// of the full lift, because the slope is in the way and the kart is dragged along it. Down
/// the ramp there is no lift at all: the result is minus the slope, and the kart is thrown
/// straight back along it.
pub fn on_ramp(arena: &Arena, k: &Kart, yaw: Option<f64>) -> f64 {
    let ground = &arena.surfaces;
    let y = ground.ground_at(k.x, k.z, k.y);
    if k.y - y > 0.6 {
        return 0.0;
    }
    let lean = slope_at(arena, k, y);
    let steep = js::hypot(lean[0], lean[1]);
    let along = match yaw {
        Some(yaw) if truthy(steep) => (js::sin(yaw) * lean[0] + js::cos(yaw) * lean[1]) / steep,
        _ => 0.0,
    };
    let up = js::max(0.0, along);
    if along < -0.5 {
        return along * steep;
    }
    js::min(1.0, steep / 0.25) * (1.0 - (1.0 - UPHILL) * up)
}

/// Sends a kart flying toward `yaw`, however it was moving before: `punchKart`.
///
/// `power` is 1 for the glove itself and less for a kart that another one was knocked
/// into. `ramp` is what [`on_ramp`] said: a punch on a ramp goes upward, so the kart flies
/// about 2.5 kart lengths high instead of half of one, and slower ahead to land about as
/// far away. Below 0 it is a punch down a ramp. The JavaScript's defaults are a `spin` of
/// 0, a `power` of 1 and a `ramp` of 0.
pub fn punch_kart(k: &mut Kart, yaw: f64, spin: f64, power: f64, ramp: f64) {
    let down = if ramp < 0.0 { -ramp } else { 0.0 };
    let ramp = if truthy(down) { 0.0 } else { ramp };
    let ahead = PUNCH_SPEED * power * (1.0 - 0.35 * ramp);
    k.spin = spin;
    k.climb = 0.0;
    k.hop = 0.0;
    k.vx = js::sin(yaw) * ahead;
    k.vz = js::cos(yaw) * ahead;
    k.vy = if truthy(down) {
        -down * ahead
    } else {
        PUNCH_UP * power * (1.0 + ramp)
    };
    k.grounded = down > 0.0; // it slides down on its wheels
    k.speed = 0.0;
    k.corner = 0.0;
    k.boost_t = 0.0;
    k.slide_t = PUNCH_SLIDE * (1.0 + 0.4 * ramp);
}

/// What it costs a punched kart to slam into something, in health.
///
/// `into` is the speed it loses there, so a glancing hit costs less. `way` is how far it
/// has come, which takes the force out of it. Right after the punch a hard hit kills. From
/// 40 units on hardly anything is left.
pub fn crash_damage(into: f64, way: f64) -> f64 {
    if into < crash::MIN {
        return 0.0;
    }
    let left = js::pow(
        clamp((crash::FAR - way) / (crash::FAR - crash::NEAR), 0.0, 1.0),
        1.5,
    );
    js::round(100.0 * js::min(1.0, into / crash::KILLS) * js::max(crash::REST, left))
}

/// What [`punch_kart`] needs for a kart that a punched one slammed into.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Passed {
    /// The way it flies: between where the first was heading and straight away from it.
    pub yaw: f64,
    /// How the hit turns it.
    pub spin: f64,
    /// How much of a full punch it is.
    pub power: f64,
    /// The speed the first one came into it with.
    pub into: f64,
}

/// A punched kart `s` slams into another, `o`: it passes on most of its speed and flies on
/// with the rest. Nothing if it only brushes past, and then `s` is left as it was.
pub fn pass_punch(s: &mut Kart, o: Stood) -> Option<Passed> {
    let (dx, dz) = (o.x - s.x, o.z - s.z);
    let d = or_one(js::hypot(dx, dz));
    let v = or_one(js::hypot(s.vx, s.vz));
    let (nx, nz) = (dx / d, dz / d);
    let into = (s.vx - o.vx) * nx + (s.vz - o.vz) * nz;
    if into < PASS_MIN {
        return None;
    }
    let yaw = js::atan2(s.vx / v + nx, s.vz / v + nz);
    let power = js::min(1.0, PASS_ON * into / PUNCH_SPEED);
    let from = Pose {
        x: s.x,
        z: s.z,
        yaw,
    };
    let spin = punch_spin(from, o.x, o.z) * power;
    s.vx -= into * nx * (1.0 - PASS_KEEP);
    s.vz -= into * nz * (1.0 - PASS_KEEP);
    Some(Passed {
        yaw,
        spin,
        power,
        into,
    })
}

/// The surface that carries a kart: the ground below it, or an edge it balances on.
pub fn support_at(arena: &Arena, x: f64, y: f64, z: f64) -> f64 {
    let ground = &arena.surfaces;
    let under = ground.ground_at(x, z, y);
    if y - under < HANG {
        return under;
    }
    for r in [BALANCE / 2.0, BALANCE] {
        let mut best = f64::NEG_INFINITY;
        for i in 0..8 {
            let around = f64::from(i) * PI / 4.0;
            let g = ground.ground_at(x + js::sin(around) * r, z + js::cos(around) * r, y);
            if (g - y).abs() < 0.4 && (g - y).abs() < (best - y).abs() {
                best = g;
            }
        }
        if best > f64::NEG_INFINITY {
            return best;
        }
    }
    under
}

/// How a kart lies along one of its axes.
struct Rest {
    /// The angle. Positive tips toward the axis.
    lean: f64,
    /// How far the middle is beyond the edge that carries it.
    past: f64,
}

/// How the kart lies along one of its axes, `(dx, dz)` being that axis on the ground and
/// `half` the distance from the middle to the wheels on it.
fn rest_on(arena: &Arena, x: f64, y: f64, z: f64, dx: f64, dz: f64, half: f64) -> Rest {
    let at = |t: f64| arena.surfaces.ground_at(x + dx * t, z + dz * t, y);
    let over = |t: f64| y - at(t) > HANG;
    let (ahead, behind) = (over(half), over(-half));
    if !ahead && !behind {
        return Rest {
            lean: js::atan2(at(-half) - at(half), half * 2.0),
            past: 0.0,
        };
    }
    if ahead && behind {
        return Rest {
            lean: 0.0,
            past: 0.0,
        };
    }
    // One end hangs over a drop. Halve the way to it until the edge is found.
    let way = if ahead { 1.0 } else { -1.0 };
    let (mut on, mut off) = (-half, half);
    for _ in 0..7 {
        let mid = (on + off) / 2.0;
        if over(mid * way) {
            off = mid;
        } else {
            on = mid;
        }
    }
    let drop = js::min(4.0, y - at(half * way));
    Rest {
        lean: way
            * js::min(
                MAX_LEAN * (half - on) / (half * 2.0),
                js::atan2(drop, half * 2.0),
            ),
        past: js::max(0.0, -on),
    }
}

/// How a kart rests on the ground here. The further it hangs over an edge, the more it
/// leans out.
pub fn ground_tilt(arena: &Arena, x: f64, y: f64, z: f64, yaw: f64) -> Tilt {
    let (fx, fz) = (js::sin(yaw), js::cos(yaw));
    let nose = rest_on(arena, x, y, z, fx, fz, WHEEL_Z);
    let side = rest_on(arena, x, y, z, fz, -fx, WHEEL_X);
    Tilt {
        pitch: nose.lean,
        roll: or_zero(-side.lean),
        dip: js::max(
            nose.past * js::sin(nose.lean.abs()),
            side.past * js::sin(side.lean.abs()),
        ),
    }
}

/// One step of the spring that carries the body, for one of its two angles. `settle` lets
/// it come to rest once it is as good as there.
fn swing(angle: &mut f64, rate: &mut f64, to: f64, spring: f64, drag: f64, dt: f64, settle: bool) {
    *rate = or_zero(*rate) + ((to - *angle) * spring - or_zero(*rate) * drag) * dt;
    *angle = clamp(*angle + *rate * dt, -0.9, 0.9);
    if settle && (to - *angle).abs() < 2e-4 && rate.abs() < 2e-3 {
        *angle = to;
        *rate = 0.0;
    }
}

/// Swings the body toward its resting angle. In the air the nose follows the arc instead,
/// and a kart that went over an edge keeps tipping the way it was going. On a wall the end
/// that hit it rides up.
pub fn tilt_kart(arena: &Arena, s: &mut Kart, dt: f64) {
    if s.climb > 0.0 {
        let lean = js::min(0.85, js::max(0.0, s.y - s.climb_y) * 0.65);
        let (sy, cy) = (js::sin(s.yaw), js::cos(s.yaw));
        let pitch = -lean * (s.climb_x * sy + s.climb_z * cy);
        let roll = 0.7 * lean * (s.climb_x * cy - s.climb_z * sy);
        swing(&mut s.pitch, &mut s.pitch_v, pitch, 260.0, 28.0, dt, false);
        swing(&mut s.roll, &mut s.roll_v, roll, 260.0, 28.0, dt, false);
        s.dip = or_zero(s.dip) * js::exp(-14.0 * dt);
        return;
    }
    let to = if s.grounded {
        ground_tilt(arena, s.x, s.y, s.z, s.yaw)
    } else {
        Tilt {
            pitch: clamp(-s.vy / 60.0, -0.3, 0.3),
            roll: 0.0,
            dip: 0.0,
        }
    };
    let (spring, drag) = if s.grounded {
        (SWAY, SWAY_DRAG)
    } else {
        (7.0, 3.5)
    };
    swing(
        &mut s.pitch,
        &mut s.pitch_v,
        to.pitch,
        spring,
        drag,
        dt,
        true,
    );
    swing(&mut s.roll, &mut s.roll_v, to.roll, spring, drag, dt, true);
    let dip = or_zero(s.dip);
    s.dip = if (to.dip - dip).abs() < 1e-4 {
        to.dip
    } else {
        dip + (to.dip - dip) * (1.0 - js::exp(-14.0 * dt))
    };
}

/// The force of a hit at this speed straight into something.
fn hit_force(speed: f64) -> f64 {
    speed * speed / (speed + hit::SOAK)
}

/// A hit for a kart that is only seen from outside: `v` is how much its speed changed, and
/// `up` whether that was upward by a slope. `(x, z)` points at what it hit. Only the
/// kart's heading is read, and only how fast its body tips is changed.
pub fn seen_hit(tilt: &mut Kart, x: f64, z: f64, v: f64, up: bool) {
    jolt(
        tilt,
        x,
        z,
        (if up { hit::SLOPE } else { hit::TIP }) * hit_force(v),
    );
}

/// Tips the end of the body that hit something up. The springs bring it back down.
/// `(x, z)` points at the thing.
fn jolt(s: &mut Kart, x: f64, z: f64, force: f64) {
    let (sy, cy) = (js::sin(s.yaw), js::cos(s.yaw));
    s.pitch_v = or_zero(s.pitch_v) - force * (x * sy + z * cy);
    s.roll_v = or_zero(s.roll_v) + 0.7 * force * (x * cy - z * sy);
}

/// A kart drove into a wall. `(x, z)` is the speed the wall took and `going` the speed it
/// came with. Along the wall it just keeps going, so a glancing hit carries it up less.
fn hit_wall(arena: &Arena, s: &mut Kart, x: f64, z: f64, going: f64) {
    let lost = js::hypot(x, z);
    if lost < 1e-6 {
        return;
    }
    let force = hit_force(lost);
    let (dx, dz) = (x / lost, z / lost);
    let up = hit::LIFT * force * js::min(1.0, lost / going);
    jolt(s, dx, dz, hit::TIP * force);
    s.thrown = 1.0;
    if up < 1.0 {
        // Not even a hand's breadth off the ground
        if s.grounded {
            // It only rolls off. The wheels keep turning, so a kart held against the wall
            // still steers
            s.vx -= dx * hit::BACK * force;
            s.vz -= dz * hit::BACK * force;
        }
        return;
    }
    let most = (2.0
        * GRAVITY
        * js::max(
            0.0,
            hit::HIGH - (s.y - arena.surfaces.ground_at(s.x, s.z, s.y)),
        ))
    .sqrt();
    s.climb = force;
    s.climb_x = dx;
    s.climb_z = dz;
    s.climb_y = s.y;
    s.grounded = false;
    s.vy = js::max(s.vy, js::min(most, up));
}

/// The speed upward a kart leaves a ramp with, having climbed it at `climb`.
fn hop_up(climb: f64, hop: Hop) -> f64 {
    if hop.keep * climb < HOP_MIN {
        0.0
    } else {
        js::min(hop.most, hop.keep * climb)
    }
}

/// A Spiky that drives up a ramp flies off its top with a part of the speed it climbed at.
/// `(x, z)` is where it was a step ago. Returns that speed, or 0 when it is not leaving a
/// ramp. A single step or lip is no ramp.
fn ramp_hop(arena: &Arena, s: &Kart, x: f64, z: f64, ground: f64) -> f64 {
    let way = js::hypot(s.x - x, s.z - z);
    let v = js::hypot(s.vx, s.vz);
    if way < 1e-3 {
        return 0.0;
    }
    let (dx, dz) = ((s.x - x) / way, (s.z - z) / way);
    let at = |d: f64| arena.surfaces.ground_at(x - dx * d, z - dz * d, s.y);
    let from = at(0.0);
    let slope = (from - at(2.0)) / 2.0;
    // `!(slope > 0.1)` as the JavaScript has it, which also turns away what is not a number.
    #[allow(clippy::neg_cmp_op_on_partial_ord)]
    if !(slope > 0.1)
        || (from - at(1.0) - slope).abs() > 0.03
        || (ground - from) / way > slope * 0.98
    {
        return 0.0;
    }
    hop_up(slope * v, HOP_HIGH)
}

/// Anything faster than a kart drives by itself also flies when flat ground turns into a
/// slope down. It leaves that slope as fast as it would leave the top of a ramp as steep,
/// so it is in the air for as long. Returns the speed upward, which may be downward, or 0.
fn drop_hop(arena: &Arena, s: &Kart, x: f64, z: f64, ground: f64) -> f64 {
    let surfaces = &arena.surfaces;
    let way = js::hypot(s.x - x, s.z - z);
    let v = js::hypot(s.vx, s.vz);
    if way < 1e-3 {
        return 0.0;
    }
    let (dx, dz) = ((s.x - x) / way, (s.z - z) / way);
    let at = |d: f64| surfaces.ground_at(s.x + dx * d, s.z + dz * d, s.y);
    let slope = (ground - at(2.0)) / 2.0;
    let from = surfaces.ground_at(x, z, s.y);
    if !(slope > 0.1 && slope < 1.0) || (ground - at(1.0) - slope).abs() > 0.03 {
        return 0.0;
    }
    if (from - surfaces.ground_at(x - dx, z - dz, s.y)).abs() > 0.03
        || from - ground > slope * way + 0.03
    {
        return 0.0;
    }
    let up = hop_up(slope * v, if s.orbit_t > 0.0 { HOP_HIGH } else { HOP_LOW });
    // `up && up - slope * v`
    if truthy(up) { up - slope * v } else { up }
}

/// Back at the foot of the wall, the kart rolls away from it with a part of what it came
/// with.
fn roll_back(s: &mut Kart) {
    let back = js::min(8.0, hit::BACK * s.climb);
    s.vx -= s.climb_x * back;
    s.vz -= s.climb_z * back;
    s.speed = rolling(s);
    s.climb = 0.0;
}

/// What a kart's timers mean for one step.
#[derive(Clone, Copy)]
struct Timers {
    /// A boost is running.
    boosting: bool,
    /// The Spiky-Go-Round was running when the step began.
    spiky: bool,
    /// How much faster or slower its pickups make it.
    multiplier: f64,
}

/// Runs down the timers a kart carries and says what they mean for this step.
///
/// The timers travel with the kart so that the browser's prediction replays the same speed
/// cap. Spikes, the star and frostbite still count in the step that uses them up. A boost
/// does not.
fn run_timers(s: &mut Kart, dt: f64) -> Timers {
    if s.boost_t > 0.0 {
        s.boost_t = js::max(0.0, s.boost_t - dt);
    }
    if s.pad_cd > 0.0 {
        s.pad_cd -= dt;
    }
    let boosting = s.boost_t > 0.0;
    let spiky = s.orbit_t > 0.0;
    if spiky {
        s.orbit_t = js::max(0.0, s.orbit_t - dt);
    }
    let star = s.star_t > 0.0;
    if star {
        s.star_t = js::max(0.0, s.star_t - dt);
    }
    let cold = s.cold_t > 0.0;
    if cold {
        s.cold_t = js::max(0.0, s.cold_t - dt);
    }
    let multiplier = (if star {
        STAR_MULTIPLIER
    } else if spiky {
        SPIKY_MULTIPLIER
    } else {
        1.0
    }) * (if cold { FROSTBITE } else { 1.0 });
    Timers {
        boosting,
        spiky,
        multiplier,
    }
}

/// A frozen kart has no motor. On the ground it slides to a stop.
fn slide_frozen(s: &mut Kart, slope: Option<[f64; 2]>, dt: f64) {
    s.ice_t = js::max(0.0, s.ice_t - dt);
    s.speed = 0.0;
    if s.grounded {
        let keep = if js::hypot(s.vx, s.vz) < 0.3 {
            0.0
        } else {
            js::exp(-ICE_DRAG * dt)
        };
        s.vx *= keep;
        s.vz *= keep;
        if let Some([x, z]) = slope {
            s.vx -= x * GRAVITY * dt;
            s.vz -= z * GRAVITY * dt;
        }
    }
}

/// The motor, the steering and the grip of a kart on its wheels.
fn drive(
    s: &mut Kart,
    inp: Input,
    boosting: bool,
    multiplier: f64,
    slope: Option<[f64; 2]>,
    dt: f64,
) {
    let mut target = if boosting {
        BOOST_SPEED
    } else {
        (if inp.throttle < 0.0 {
            REVERSE_SPEED
        } else {
            MAX_SPEED
        }) * multiplier
            * inp.throttle
    };
    // Let the front wheels load up and unwind. The signed steering state is replayed with
    // the kart, including when the driver switches from one side to the other.
    // Driven against the way it still rolls, forward or back, the wheels are busy braking
    // and steer less. Not when a wall threw it back: the driver did not ask for that and
    // needs the wheel to get away.
    let against = inp.throttle * rolling(s);
    if against >= 0.0 {
        s.thrown = 0.0;
    }
    let braking = released(s.thrown) && against < -0.5 * inp.throttle.abs();
    let wheel = inp.steer * (if braking { BRAKE_STEER } else { 1.0 });
    let unwinding = s.corner * wheel < 0.0 || wheel.abs() < s.corner.abs();
    s.corner = approach(s.corner, wheel, (if unwinding { 7.0 } else { 3.8 }) * dt);
    let tightness = s.corner * s.corner;
    let limit = MAX_SPEED * multiplier;
    let corner_limit = limit - (limit - CORNER_SPEED * multiplier) * tightness;
    if !boosting {
        target = clamp(target, -corner_limit, corner_limit);
    }
    let rate = if boosting {
        43.0
    } else if released(inp.throttle) {
        if slope.is_some() {
            ROLL_DRAG
        } else {
            COAST_DRAG
        }
    } else if s.speed * target < 0.0 {
        40.0 / MOMENTUM / PACE
    } else if s.speed.abs() > corner_limit {
        30.0 / MOMENTUM / PACE * multiplier
    } else {
        ACCELERATION * multiplier
    };
    if let Some([x, z]) = slope.filter(|_| !boosting) {
        s.speed -= (x * js::sin(s.yaw) + z * js::cos(s.yaw)) * GRAVITY * ROLL * dt;
    }
    s.speed = approach(s.speed, target, rate * dt);

    let coasting = !boosting && released(inp.throttle);
    let turn = if coasting { 2.2 } else { CORNER_RATE };
    // The speed from which it turns at the full rate
    let full = if coasting { 9.0 } else { 7.0 };
    // When the driver changes direction the wheels do so first and the kart rolls on for a
    // while. It keeps steering the way it rolls, and then turns the other way only as fast
    // as it gets going.
    let rolls = rolling(s);
    let turning = rolls.abs() > 0.5 && (s.speed * rolls < 0.0 || inp.throttle * rolls < 0.0);
    s.bite = if truthy(s.thrown) {
        1.0
    } else if turning {
        js::min(1.0, rolls.abs() / full)
    } else {
        js::min(1.0, s.bite + BITE * dt)
    };
    s.yaw -= s.corner
        * turn
        * clamp(
            (if turning { rolls } else { s.speed }) / full,
            -s.bite,
            s.bite,
        )
        * dt;

    // The tail breaks loose as the wheels reach full lock, and grip returns as they
    // straighten. Small corrections stay precise and exits do not fishtail.
    let grip = GRIP - (GRIP - SLIDE_GRIP) * tightness;
    let k = 1.0 - js::exp(-grip * dt);
    let (fx, fz) = (js::sin(s.yaw), js::cos(s.yaw));
    // Forward it follows the wheels at once. Sideways, and when they slow down, it keeps
    // sliding.
    let along = s.vx * fx + s.vz * fz;
    let pull = truthy(inp.throttle) && s.speed.abs() > along.abs() && s.speed * along >= 0.0;
    // At full lock this is no quicker than the slide, or a held turn would get faster and
    // wider.
    let ahead = (if pull { PULL } else { GRIP }) / PACE;
    let gain =
        (s.speed - along) * (1.0 - js::exp(-(ahead - (ahead - SLIDE_GRIP) * tightness) * dt));
    s.vx += fx * gain - (s.vx - fx * along) * k;
    s.vz += fz * gain - (s.vz - fz * along) * k;
    // Allow sideways momentum through the turn, then roll to a definite stop.
    if coasting && slope.is_none() {
        let speed = js::hypot(s.vx, s.vz);
        let cap = s.speed.abs() * 1.08;
        if speed > cap {
            s.vx *= cap / speed;
            s.vz *= cap / speed;
        }
    }
    if let Some([x, z]) = slope {
        let side = (x * fz - z * fx) * GRAVITY * SLIP * dt;
        s.vx -= fz * side;
        s.vz += fx * side;
    }
}

/// Raises the rear of a reversing kart against the lip of a ledge. True while it is still
/// climbing, which is all it does in that step.
fn climbing(s: &mut Kart, ledge: Option<f64>, dt: f64) -> bool {
    let Some(top) = ledge else {
        return false;
    };
    // `s.y < ledge` as the JavaScript has it, which lets what is not a number through.
    #[allow(clippy::neg_cmp_op_on_partial_ord)]
    if !(s.y < top) {
        return false;
    }
    s.vy = 0.0;
    s.y = js::min(top, s.y + 18.0 * dt);
    s.y < top
}

/// What a step has worked out by the time the kart moves.
struct Moving<'a, 'b> {
    /// Where the kart is headed.
    nx: f64,
    /// See [`Moving::nx`].
    nz: f64,
    /// Where it was.
    old_x: f64,
    /// See [`Moving::old_x`].
    old_z: f64,
    /// It was frozen when the step began.
    frozen: bool,
    /// It was sliding from a punch when the step began.
    sliding: bool,
    /// Who is told how hard a punched kart hits a wall.
    crashed: Option<&'a mut (dyn FnMut(f64) + 'b)>,
}

/// Moves the kart to where it is headed and resolves the whole displacement against the
/// face it meets, including diagonal walls.
fn travel(arena: &Arena, s: &mut Kart, m: &mut Moving, dt: f64) {
    let ground = &arena.surfaces;
    let (nx, nz, old_x, old_z) = (m.nx, m.nz, m.old_x, m.old_z);
    let overlapping = ground.blocked(old_x, old_z, s.y, Some(s.yaw));
    s.x = nx;
    s.z = nz;
    // A punched kart can cross a rising ramp faster than it climbs. The slope carries it
    // up, or it would sink in and be pushed out through the side.
    if m.sliding && !s.grounded {
        let rise = ground.ground_at(nx, nz, s.y) - s.y;
        if rise > 0.0 && rise < 0.9 {
            s.y += rise;
            // It keeps half of that climb, for a hop off the top
            let climb = (s.y - ground.ground_at(old_x, old_z, s.y)) / dt;
            if truthy(on_ramp(arena, s, None)) {
                s.vy = js::max(s.vy, js::min(14.0, 0.5 * climb));
            }
        }
    }
    if !ground.blocked(nx, nz, s.y, Some(s.yaw)) {
        return;
    }
    let touch = m.sliding.then(|| ground.touch_point(s));
    let (vx, vz) = (s.vx, s.vz);
    let speed = or_one(js::hypot(vx, vz));
    let limit = if overlapping { EASE } else { f64::INFINITY };
    ground.separate_kart(s, true, limit);
    if !m.frozen && !m.sliding && released(s.climb) && speed < BOOST_SPEED * 1.1 {
        hit_wall(arena, s, vx - s.vx, vz - s.vz, speed);
    }
    // A punched kart slams into it and drops, or skids along it, also later on while it is
    // still faster than any kart drives
    if let Some(touch) = touch {
        let lost = js::hypot(s.vx - vx, s.vz - vz);
        if lost > 0.5 {
            bump_spin(s, touch, s.vx - vx, s.vz - vz, lost);
            if let Some(crashed) = m.crashed.as_mut() {
                crashed(js::min(speed, crash::SQUARE * lost));
            }
        } else {
            bump_spin(s, touch, s.x - nx, s.z - nz, 0.0);
        }
    }
    // A punched kart that clips a corner waits there for a step instead of hopping around it
    let hop =
        m.sliding && js::hypot(s.x - old_x, s.z - old_z) > js::hypot(nx - old_x, nz - old_z) + 0.3;
    if !overlapping && (hop || ground.blocked(s.x, s.z, s.y, Some(s.yaw))) {
        s.x = old_x;
        s.z = old_z;
    }
}

/// Keeps the kart on what carries it, sends it off a ramp, or lets it fall. True when it
/// lands in this step.
fn settle(
    arena: &Arena,
    s: &mut Kart,
    ledge: Option<f64>,
    m: &Moving,
    spiky: bool,
    dt: f64,
) -> bool {
    let ground = &arena.surfaces;
    if s.grounded {
        // Up to the balance point an edge still carries the kart, driving or parked.
        // Whatever speed is left at that point takes it over.
        let g = ledge.unwrap_or_else(|| support_at(arena, s.x, s.y, s.z));
        if g > f64::NEG_INFINITY && s.y - g < 0.9 {
            let free = !m.frozen && !m.sliding;
            let fast = js::hypot(s.vx, s.vz) > MAX_SPEED * 1.1;
            // `(free && spiky && rampHop()) || (free && (spiky || fast) && dropHop()) || 0`
            let mut hop = 0.0;
            if free && spiky {
                hop = ramp_hop(arena, s, m.old_x, m.old_z, g);
            }
            if !truthy(hop) && free && (spiky || fast) {
                hop = drop_hop(arena, s, m.old_x, m.old_z, g);
            }
            let hops = truthy(hop);
            let vy = if hops {
                hop
            } else {
                clamp((g - s.y) / dt, -4.0, 12.0)
            };
            if free && !hops && ledge.is_none() && vy > s.vy {
                // The ground turned up under the nose
                let v = js::hypot(s.vx, s.vz);
                if v > 1e-3 {
                    let force = hit::SLOPE * hit_force(js::min(vy - s.vy, v * 0.6));
                    jolt(s, s.vx / v, s.vz / v, force);
                }
            }
            s.vy = vy;
            s.y = g;
            if hops {
                s.grounded = false;
                s.hop = 1.0;
                s.hop_y = g;
                // Onto a slope down it is already this far along the slope, so it must not
                // land in this very step
                s.y += js::max(0.0, (GRAVITY * dt - hop) * dt + 0.02);
            }
        } else {
            s.grounded = false;
        }
    }
    if s.grounded {
        return false;
    }
    let previous_y = s.y;
    s.vy -= GRAVITY * dt;
    s.y += s.vy * dt;
    if released(s.hop) {
        ground.slide_off(s, 13.0 * dt);
    }
    let g = ground.ground_at(s.x, s.z, previous_y);
    let landed = g > f64::NEG_INFINITY && s.y <= g && s.vy <= 0.0;
    if landed {
        s.y = g;
        s.vy = 0.0;
        s.grounded = true;
        s.speed = rolling(s);
        s.hop = 0.0;
        if truthy(s.climb) {
            roll_back(s);
        }
    }
    landed
}

/// What the pad under a kart does to it, if it stands on one that is ready for it.
fn ride_pad(arena: &Arena, s: &mut Kart) -> Option<KartEvent> {
    let hopping = truthy(s.hop);
    if !((s.grounded || hopping) && s.pad_cd <= 0.0) {
        return None;
    }
    // A jump pad also catches a kart that flies over it from a ramp, or it would miss the
    // jump and fall
    let low = if hopping {
        arena.surfaces.ground_at(s.x, s.z, s.y)
    } else {
        s.y
    };
    // `s.y - low < 4 ? padAt(...) : null`, which has no pad for what is not a number.
    #[allow(clippy::neg_cmp_op_on_partial_ord)]
    if !(s.y - low < 4.0) {
        return None;
    }
    let pad = arena.pad_at(s.x, s.z, low)?;
    match pad.kind {
        PadKind::Jump => {
            s.vy = JUMP_VY;
            s.vx = pad.dx * JUMP_SPEED;
            s.vz = pad.dz * JUMP_SPEED;
            s.yaw = js::atan2(pad.dx, pad.dz);
            s.speed = JUMP_SPEED;
            s.grounded = false;
            s.hop = 0.0;
            s.pad_cd = 0.6;
            Some(KartEvent::Jump)
        }
        PadKind::Boost if s.grounded => {
            s.boost_t = js::max(s.boost_t, 1.2);
            s.pad_cd = 0.4;
            Some(KartEvent::BoostPad)
        }
        PadKind::Boost => None,
    }
}

/// Moves a kart by one step of `dt` seconds: `stepKart`.
///
/// Returns what the driver should hear about. A pad the kart lands on counts over the
/// landing itself. `crashed` is told how hard a punched kart hits a wall, at most once in
/// a step: the speed it lost there, for [`crash_damage`].
pub fn step_kart(
    arena: &Arena,
    s: &mut Kart,
    inp: Input,
    dt: f64,
    crashed: Option<&mut dyn FnMut(f64)>,
) -> Option<KartEvent> {
    let Timers {
        boosting,
        spiky,
        multiplier,
    } = run_timers(s, dt);
    let sliding = s.slide_t > 0.0;
    if sliding {
        s.slide_t = js::max(0.0, s.slide_t - dt);
        if js::hypot(s.vx, s.vz) < 6.0 {
            s.slide_t = 0.0; // a wall stopped it
        }
    }
    if truthy(s.spin) {
        s.yaw += s.spin * dt;
        s.spin *= js::exp(-SPIN_DRAG * dt);
        if s.spin.abs() < 0.02 {
            s.spin = 0.0;
        }
    }
    let frozen = s.ice_t > 0.0;
    let slope = (s.grounded && !sliding)
        .then(|| slope_at(arena, s, s.y))
        .filter(|[x, z]| js::hypot(*x, *z) > 0.05);
    if frozen {
        slide_frozen(s, slope, dt);
    } else if sliding && s.grounded {
        let keep = js::exp(-SLIDE_DRAG * dt);
        s.vx *= keep;
        s.vz *= keep;
        s.corner = 0.0;
        s.speed = rolling(s); // drives on from here
    } else if s.grounded {
        drive(s, inp, boosting, multiplier, slope, dt);
    } else if !sliding {
        // After a punch the driver cannot steer against the turn. Otherwise the same way
        // round as when it left the ground
        s.yaw -= inp.steer * (if s.speed < 0.0 { -1.4 } else { 1.4 }) * dt;
    }

    // Resolve the whole displacement against the contacted face, including diagonal walls.
    let (nx, nz) = (s.x + s.vx * dt, s.z + s.vz * dt);
    // Raise the rear against the lip first. Horizontal collision still runs against every
    // solid at the new elevation, including the ramp sides.
    let ledge = if s.grounded && inp.throttle < 0.0 && s.speed < 0.0 {
        arena.surfaces.reverse_ledge(s, nx, nz)
    } else {
        None
    };
    if climbing(s, ledge, dt) {
        return None;
    }
    let mut moving = Moving {
        nx,
        nz,
        old_x: s.x,
        old_z: s.z,
        frozen,
        sliding,
        crashed,
    };
    // On its way up a wall and back down, a kart collides as if it was still at the wall's
    // foot, and off a ramp as if it was still at the ramp's top, so neither takes it over
    // a rail
    let height = s.y;
    if truthy(s.climb) {
        s.y = js::min(s.y, s.climb_y);
    } else if truthy(s.hop) {
        s.y = js::min(s.y, s.hop_y);
    }
    travel(arena, s, &mut moving, dt);
    if truthy(s.climb) {
        // The ground may rise along the wall. Past its end the kart simply falls.
        s.climb_y = js::max(s.climb_y, arena.surfaces.ground_at(s.x, s.z, s.y));
        s.y = js::max(height, s.y);
    } else if truthy(s.hop) {
        s.hop_y = js::max(s.hop_y, arena.surfaces.ground_at(s.x, s.z, s.y));
        s.y = js::max(height, s.y);
    }

    let landed = settle(arena, s, ledge, &moving, spiky, dt);
    if released(s.climb) && arena.surfaces.blocked(s.x, s.z, s.y, Some(s.yaw)) {
        arena.surfaces.separate_kart(s, false, EASE);
    }
    tilt_kart(arena, s, dt);
    ride_pad(arena, s).or(landed.then_some(KartEvent::Land))
}

/// A kart with spikes or a star runs enemies over instead of bumping into them.
pub fn ramming(k: &Kart) -> bool {
    k.orbit_t > 0.0 || k.star_t > 0.0
}

/// Pushes kart `s` out of the others.
///
/// They weigh the same, so in a bump the speed between them is shared: whoever drives into
/// someone shoves them away and is held back. That takes an impact: below `BUMP_SOFT` the
/// other kart is just in the way, and only from `BUMP_FULL` on is the speed shared evenly.
/// Each kart works out its own part, with the speeds from before the bump.
///
/// The JavaScript is also handed lists that hold `s` itself and skips it. Here the others
/// are places, not karts, so the caller leaves `s` out. It also counts a speed that is
/// missing as zero, which a [`Stood`] that does not move says outright.
pub fn collide_karts(arena: &Arena, s: &mut Kart, others: impl IntoIterator<Item = Stood>) {
    // Still a bump when the other kart already made room
    let near = BUMP_DISTANCE + 0.05;
    for o in others {
        if (s.y - o.y).abs() > 1.6 {
            continue;
        }
        let (dx, dz) = (s.x - o.x, s.z - o.z);
        let d2 = dx * dx + dz * dz;
        // Two tests, as the JavaScript has them. A range would also turn away what is not
        // a number, and that is not the same.
        #[allow(clippy::manual_range_contains)]
        if d2 >= near * near || d2 < 1e-6 {
            continue;
        }
        let d = d2.sqrt();
        let (nx, nz) = (dx / d, dz / d);
        let (ovx, ovz) = (or_zero(o.vx), or_zero(o.vz));
        let vn = (s.vx - ovx) * nx + (s.vz - ovz) * nz;
        // How hard they meet, and s's part of it: whoever drives into the other takes what
        // is not passed on
        let force = clamp((-vn - BUMP_SOFT) / (BUMP_FULL - BUMP_SOFT), 0.0, 1.0);
        let drives = -(s.vx * nx + s.vz * nz);
        let driven = ovx * nx + ovz * nz;
        let part = if vn < 0.0 {
            0.5 + 0.5 * (1.0 - force) * clamp((drives - driven) / -vn, -1.0, 1.0)
        } else {
            0.5
        };
        let push = js::max(0.0, BUMP_DISTANCE - d) * js::min(1.0, 2.0 * part);
        // Straight apart, or along a wall that is in the way
        let (px, pz) = (nx * push, nz * push);
        for (tx, tz) in [(s.x + px, s.z + pz), (s.x + px, s.z), (s.x, s.z + pz)] {
            if arena.surfaces.blocked(tx, tz, s.y, Some(s.yaw)) {
                continue;
            }
            s.x = tx;
            s.z = tz;
            break;
        }
        if vn < 0.0 {
            let shove = -vn * (1.0 + BUMP_BOUNCE * force) * part;
            s.vx += shove * nx;
            s.vz += shove * nz;
            s.speed += shove * (nx * js::sin(s.yaw) + nz * js::cos(s.yaw));
        }
    }
}

/// All karts at once, one after the other, after each has made its step.
///
/// Each meets the others where they stand by then, with the speeds everyone had before the
/// first bump. `bumps(a, b)` says whether the karts at these two places in `karts` touch at
/// all. The JavaScript hands its predicate the karts themselves. The server's asks for their
/// teams and whether either is [`ramming`], which nothing in here changes, so it can be
/// answered from what was true before the call.
pub fn collide_all(arena: &Arena, karts: &mut [&mut Kart], bumps: impl Fn(usize, usize) -> bool) {
    let mut stood: Vec<Stood> = karts.iter().map(|k| Stood::from(&**k)).collect();
    for (i, s) in karts.iter_mut().enumerate() {
        let others = (stood.iter().enumerate())
            .filter(|&(j, _)| j != i && bumps(i, j))
            .map(|(_, o)| *o);
        collide_karts(arena, s, others);
        (stood[i].x, stood[i].y, stood[i].z) = (s.x, s.y, s.z);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rules::rules;

    #[test]
    fn the_constants_are_those_of_physics_js() {
        let physics = &rules().physics;
        assert_eq!(MAX_SPEED, physics.max_speed);
        assert_eq!(ACCELERATION, physics.acceleration);
        assert_eq!(BOOST_SPEED, physics.boost_speed);
        assert_eq!(REVERSE_SPEED, physics.reverse_speed);
        assert_eq!(SPIKY_MULTIPLIER, physics.spiky_multiplier);
        assert_eq!(STAR_MULTIPLIER, physics.star_multiplier);
        assert_eq!(GRAVITY, physics.gravity);
        assert_eq!(JUMP_VY, physics.jump_vy);
        assert_eq!(JUMP_SPEED, physics.jump_speed);
        assert_eq!(BALANCE, physics.balance);
    }

    #[test]
    fn a_clamp_keeps_the_zero_it_was_given() {
        assert!(clamp(-0.0, -1.0, 1.0).is_sign_negative());
        assert!(clamp(0.0, -1.0, 1.0).is_sign_positive());
        assert!(clamp(f64::NAN, -1.0, 1.0).is_nan());
        assert_eq!(clamp(7.0, -1.0, 1.0), 1.0);
    }

    #[test]
    fn a_missing_number_counts_as_zero() {
        assert!(or_zero(-0.0).is_sign_positive());
        assert_eq!(or_zero(f64::NAN), 0.0);
        assert_eq!(or_zero(-2.5), -2.5);
    }

    #[test]
    fn a_parked_kart_stays_where_it_is() {
        for name in Arena::NAMES {
            let arena = Arena::named(name).expect("a listed arena");
            let spawn = arena.spawns.red[0];
            let mut kart = Kart::new(spawn.x, spawn.y, spawn.z, spawn.yaw);
            for _ in 0..64 {
                assert_eq!(
                    step_kart(arena, &mut kart, Input::STILL, 1.0 / 60.0, None),
                    None
                );
            }
            assert_eq!((kart.x, kart.y, kart.z), (spawn.x, spawn.y, spawn.z));
            assert!(kart.grounded);
        }
    }

    #[test]
    fn the_first_kart_makes_all_the_room() {
        let arena = Arena::showdown();
        let spawn = arena.spawns.red[0];
        let pair = |first: f64, second: f64| {
            let mut a = Kart::new(spawn.x + first, spawn.y, spawn.z, spawn.yaw);
            let mut b = Kart::new(spawn.x + second, spawn.y, spawn.z, spawn.yaw);
            collide_all(arena, &mut [&mut a, &mut b], |_, _| true);
            (a.x, b.x)
        };
        // The second meets the first where it stands by then, so it need not move.
        assert_eq!(pair(0.0, 1.0), (spawn.x - 1.5, spawn.x + 1.0));
        assert_eq!(pair(1.0, 0.0), (spawn.x + 2.5, spawn.x));
        let mut alone = Kart::new(spawn.x, spawn.y, spawn.z, spawn.yaw);
        let mut ghost = Kart::new(spawn.x + 1.0, spawn.y, spawn.z, spawn.yaw);
        collide_all(arena, &mut [&mut alone, &mut ghost], |_, _| false);
        assert_eq!((alone.x, ghost.x), (spawn.x, spawn.x + 1.0));
    }

    #[test]
    fn a_punch_sends_a_kart_flying_and_a_far_wall_costs_little() {
        let mut kart = Kart::new(0.0, 0.0, 0.0, 0.0);
        punch_kart(&mut kart, 0.0, 0.0, 1.0, 0.0);
        assert_eq!((kart.vx, kart.vz), (0.0, PUNCH_SPEED));
        assert!(!kart.grounded && kart.slide_t > 0.0);
        assert_eq!(crash_damage(PUNCH_SPEED, 0.0), 100.0);
        assert_eq!(crash_damage(PUNCH_SPEED, 40.0), 5.0);
        assert_eq!(crash_damage(5.0, 0.0), 0.0);
    }
}
