//! How a kart drives, falls, leans and bumps into others: `shared/physics.js`.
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
use crate::kart::{BUMP_TIME, Kart};

/// The fastest a kart drives forward without help.
pub const MAX_SPEED: f64 = 24.0;
/// How quickly the motor builds speed, in units per second each second.
pub const ACCELERATION: f64 = 20.0;
/// How quickly a kart slows down with no throttle.
const COAST_DRAG: f64 = 16.5;
/// The speed a kart holds at full lock. Steering always slides.
const CORNER_SPEED: f64 = 19.2;
/// How fast the heading turns at full lock, in radians per second.
const CORNER_RATE: f64 = 2.79;
/// How quickly the velocity follows the nose with the wheels straight.
const GRIP: f64 = 6.5;
/// The same at full lock, where the tail breaks loose.
const SLIDE_GRIP: f64 = 2.8;
/// The speed on a boost pad.
pub const BOOST_SPEED: f64 = MAX_SPEED * 1.5;
/// The fastest a kart drives backward.
pub const REVERSE_SPEED: f64 = MAX_SPEED;
/// How much faster a kart is with the Spiky-Go-Round.
pub const SPIKY_MULTIPLIER: f64 = 1.1;
/// How much faster a kart is with Invincibility.
pub const STAR_MULTIPLIER: f64 = 1.12;
/// How fast a kart in the air gains speed downward.
pub const GRAVITY: f64 = 34.0;
/// The upward speed a jump pad gives.
pub const JUMP_VY: f64 = 15.0;
/// The speed over the ground a jump pad gives.
pub const JUMP_SPEED: f64 = 30.0;

/// A frozen kart keeps this share of its speed and slides to a stop on the ice.
const ICE_KEEP: f64 = 0.3;
/// How quickly that slide dies away.
const ICE_DRAG: f64 = 1.3;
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

/// How fast a kart is moved out of a wall after falling or turning into it, in units per
/// second.
const EASE: f64 = 12.0;
/// Running into another kart costs speed: this share is kept after a single bump, and
/// again for every `BUMP_TIME` the two stay pressed together.
const BUMP_KEEP: f64 = 0.85;
/// A kart bounces off another with this share of the speed it came in with.
const BOUNCE: f64 = 0.2;
/// Two karts closer than this, middle to middle, move apart.
const BUMP_DISTANCE: f64 = 2.5;
/// A push shorter than this is the rounding of two that cancel, and has no direction worth
/// bouncing off.
const BUMP_LEAST: f64 = 1e-6;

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

/// `!v` for a number: nothing asked of this control.
fn released(v: f64) -> bool {
    v == 0.0 || v.is_nan()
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

/// Where a kart stands. That is all another kart needs to know to be pushed out of it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Stood {
    /// The middle of the kart.
    pub x: f64,
    /// The height of its wheels.
    pub y: f64,
    /// See [`Stood::x`].
    pub z: f64,
}

impl From<&Kart> for Stood {
    fn from(k: &Kart) -> Self {
        Stood {
            x: k.x,
            y: k.y,
            z: k.z,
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
    k.vx += vx;
    k.vz += vz;
    k.vy = vy;
    k.grounded = false;
    k.speed *= 0.3;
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

/// One step of the spring that carries the body, for one of its two angles.
fn swing(angle: &mut f64, rate: &mut f64, to: f64, spring: f64, drag: f64, dt: f64) {
    *rate = or_zero(*rate) + ((to - *angle) * spring - or_zero(*rate) * drag) * dt;
    *angle = clamp(*angle + *rate * dt, -0.9, 0.9);
    if (to - *angle).abs() < 2e-4 && rate.abs() < 2e-3 {
        *angle = to;
        *rate = 0.0;
    }
}

/// Swings the body toward its resting angle. In the air the nose follows the arc instead,
/// and a kart that went over an edge keeps tipping the way it was going.
pub fn tilt_kart(arena: &Arena, s: &mut Kart, dt: f64) {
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
    swing(&mut s.pitch, &mut s.pitch_v, to.pitch, spring, drag, dt);
    swing(&mut s.roll, &mut s.roll_v, to.roll, spring, drag, dt);
    let dip = or_zero(s.dip);
    s.dip = if (to.dip - dip).abs() < 1e-4 {
        to.dip
    } else {
        dip + (to.dip - dip) * (1.0 - js::exp(-14.0 * dt))
    };
}

/// Runs down the timers a kart carries and says what they mean for this step: whether it
/// is boosting, and how much faster its pickups make it.
///
/// The timers travel with the kart so that the browser's prediction replays the same speed
/// cap. Spikes and the star still count in the step that uses them up. A boost does not.
fn run_timers(s: &mut Kart, dt: f64) -> (bool, f64) {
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
    let multiplier = if star {
        STAR_MULTIPLIER
    } else if spiky {
        SPIKY_MULTIPLIER
    } else {
        1.0
    };
    (boosting, multiplier)
}

/// A frozen kart has no motor. On the ground it slides to a stop.
fn slide_frozen(s: &mut Kart, dt: f64) {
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
    }
}

/// The motor, the steering and the grip of a kart on its wheels.
fn drive(s: &mut Kart, inp: Input, boosting: bool, multiplier: f64, dt: f64) {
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
    let unwinding = s.corner * inp.steer < 0.0 || inp.steer.abs() < s.corner.abs();
    s.corner = approach(
        s.corner,
        inp.steer,
        (if unwinding { 7.0 } else { 3.8 }) * dt,
    );
    let tightness = s.corner * s.corner;
    let limit = MAX_SPEED * multiplier;
    let corner_limit = limit - (limit - CORNER_SPEED * multiplier) * tightness;
    if !boosting {
        target = clamp(target, -corner_limit, corner_limit);
    }
    let rate = if boosting {
        60.0
    } else if released(inp.throttle) {
        COAST_DRAG
    } else if s.speed * target < 0.0 {
        40.0
    } else if s.speed.abs() > corner_limit {
        30.0 * multiplier
    } else {
        ACCELERATION * multiplier
    };
    s.speed = approach(s.speed, target, rate * dt);

    let coasting = !boosting && released(inp.throttle);
    let turn = if coasting { 2.45 } else { CORNER_RATE };
    s.yaw -= s.corner * turn * clamp(s.speed / (if coasting { 9.0 } else { 7.0 }), -1.0, 1.0) * dt;

    // The tail breaks loose as the wheels reach full lock, and grip returns as they
    // straighten. Small corrections stay precise and exits do not fishtail.
    let grip = GRIP - (GRIP - SLIDE_GRIP) * tightness;
    let k = 1.0 - js::exp(-grip * dt);
    let (fx, fz) = (js::sin(s.yaw), js::cos(s.yaw));
    s.vx += (fx * s.speed - s.vx) * k;
    s.vz += (fz * s.speed - s.vz) * k;
    // Allow sideways momentum through the turn, then roll to a definite stop.
    if coasting {
        let speed = js::hypot(s.vx, s.vz);
        let cap = s.speed.abs() * 1.08;
        if speed > cap {
            s.vx *= cap / speed;
            s.vz *= cap / speed;
        }
    }
}

/// Raises the rear of a reversing kart against the lip of a ledge. True while it is still
/// climbing, which is all it does in that step.
fn climbing(s: &mut Kart, ledge: Option<f64>, dt: f64) -> bool {
    let Some(top) = ledge else {
        return false;
    };
    if s.y >= top {
        return false;
    }
    s.vy = 0.0;
    s.y = js::min(top, s.y + 18.0 * dt);
    s.y < top
}

/// Moves the kart to `(nx, nz)` and resolves the whole displacement against the face it
/// meets, including diagonal walls. `speed_before` is what the motor held before this step.
fn travel(arena: &Arena, s: &mut Kart, nx: f64, nz: f64, speed_before: f64, dt: f64) {
    let ground = &arena.surfaces;
    let (old_x, old_z) = (s.x, s.z);
    let overlapping = ground.blocked(old_x, old_z, s.y, Some(s.yaw));
    s.x = nx;
    s.z = nz;
    if ground.blocked(nx, nz, s.y, Some(s.yaw)) {
        // What the motor added in this step.
        let pushed = s.speed.abs() - speed_before;
        let limit = if overlapping {
            EASE * dt
        } else {
            f64::INFINITY
        };
        ground.separate_kart(s, true, limit, pushed);
        if !overlapping && ground.blocked(s.x, s.z, s.y, Some(s.yaw)) {
            s.x = old_x;
            s.z = old_z;
        }
    }
}

/// Keeps the kart on what carries it, or lets it fall. True when it lands in this step.
fn settle(arena: &Arena, s: &mut Kart, ledge: Option<f64>, dt: f64) -> bool {
    let ground = &arena.surfaces;
    if s.grounded {
        // Up to the balance point an edge still carries the kart, driving or parked.
        // Whatever speed is left at that point takes it over.
        let g = ledge.unwrap_or_else(|| support_at(arena, s.x, s.y, s.z));
        if g > f64::NEG_INFINITY && s.y - g < 0.9 {
            s.vy = clamp((g - s.y) / dt, -4.0, 12.0);
            s.y = g;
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
    ground.slide_off(s, 13.0 * dt);
    let g = ground.ground_at(s.x, s.z, previous_y);
    let landed = g > f64::NEG_INFINITY && s.y <= g && s.vy <= 0.0;
    if landed {
        s.y = g;
        s.vy = 0.0;
        s.grounded = true;
        s.speed = s.vx * js::sin(s.yaw) + s.vz * js::cos(s.yaw);
    }
    landed
}

/// What the pad under a kart does to it, if it stands on one that is ready for it.
fn ride_pad(arena: &Arena, s: &mut Kart) -> Option<KartEvent> {
    if !s.grounded || s.pad_cd > 0.0 {
        return None;
    }
    let pad = arena.pad_at(s.x, s.z, s.y)?;
    Some(match pad.kind {
        PadKind::Jump => {
            s.vy = JUMP_VY;
            s.vx = pad.dx * JUMP_SPEED;
            s.vz = pad.dz * JUMP_SPEED;
            s.yaw = js::atan2(pad.dx, pad.dz);
            s.speed = JUMP_SPEED;
            s.grounded = false;
            s.pad_cd = 0.6;
            KartEvent::Jump
        }
        PadKind::Boost => {
            s.boost_t = js::max(s.boost_t, 1.2);
            s.pad_cd = 0.4;
            KartEvent::BoostPad
        }
    })
}

/// Moves a kart by one step of `dt` seconds: `stepKart`.
///
/// Returns what the driver should hear about. A pad the kart lands on counts over the
/// landing itself.
pub fn step_kart(arena: &Arena, s: &mut Kart, inp: Input, dt: f64) -> Option<KartEvent> {
    let (boosting, multiplier) = run_timers(s, dt);
    let speed_before = s.speed.abs();
    if s.ice_t > 0.0 {
        slide_frozen(s, dt);
    } else if s.grounded {
        drive(s, inp, boosting, multiplier, dt);
    } else {
        s.yaw -= inp.steer * 1.4 * dt;
    }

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
    travel(arena, s, nx, nz, speed_before, dt);
    let landed = settle(arena, s, ledge, dt);
    if arena.surfaces.blocked(s.x, s.z, s.y, Some(s.yaw)) {
        arena.surfaces.separate_kart(s, false, EASE * dt, 0.0);
    }
    tilt_kart(arena, s, dt);
    ride_pad(arena, s).or(landed.then_some(KartEvent::Land))
}

/// A kart with spikes or a star runs enemies over instead of bumping into them.
pub fn ramming(k: &Kart) -> bool {
    k.orbit_t > 0.0 || k.star_t > 0.0
}

/// Kart `s` gives way to the others, as they stood after their own steps. `dt` is the step
/// `s` just made.
///
/// Two karts closer than `BUMP_DISTANCE` each move back half of what is missing, so the pair
/// ends exactly that far apart once both have done so: nobody is thrown clear, and a parked
/// kart yields as much as the one driving into it. Touching several, `s` moves by all its
/// shares at once and bounces off the way they add up to, so the order of the others means
/// nothing. A browser only moves its own kart, and gets this answer for it from this alone.
///
/// [`Kart::clear_t`] is how long `s` has gone without bumping into anyone, counted up to
/// `BUMP_TIME`: a bump after that long costs the full share of speed, and staying pressed
/// against someone costs the same share again for every `BUMP_TIME` it lasts.
///
/// The JavaScript is also handed lists that hold `s` itself and skips it. Here the others
/// are places, not karts, so the caller leaves `s` out.
pub fn collide_karts(
    arena: &Arena,
    s: &mut Kart,
    others: impl IntoIterator<Item = Stood>,
    dt: f64,
) {
    s.clear_t = js::min(BUMP_TIME, s.clear_t + dt);
    let (mut px, mut pz) = (0.0, 0.0);
    for o in others {
        if (s.y - o.y).abs() > 1.6 {
            continue;
        }
        let (dx, dz) = (s.x - o.x, s.z - o.z);
        let d2 = dx * dx + dz * dz;
        // Two tests, as the JavaScript has them. A range would also turn away what is not
        // a number, and that is not the same.
        #[allow(clippy::manual_range_contains)]
        if d2 >= BUMP_DISTANCE * BUMP_DISTANCE || d2 < 1e-6 {
            continue;
        }
        let d = d2.sqrt();
        let share = (BUMP_DISTANCE - d) / 2.0;
        px += dx / d * share;
        pz += dz / d * share;
    }
    // Pushed evenly from two sides, or not at all: nothing to give way to or bounce off.
    // Written as the JavaScript's `if (p < BUMP_LEAST) return`, which lets a push that is
    // not a number through.
    let p = js::hypot(px, pz);
    if p < BUMP_LEAST {
        return;
    }
    let (tx, tz) = (s.x + px, s.z + pz);
    if !arena.surfaces.blocked(tx, tz, s.y, Some(s.yaw)) {
        s.x = tx;
        s.z = tz;
    }
    let (nx, nz) = (px / p, pz / p);
    let vn = s.vx * nx + s.vz * nz;
    if vn < 0.0 {
        s.vx -= vn * nx * (1.0 + BOUNCE);
        s.vz -= vn * nz * (1.0 + BOUNCE);
        s.speed *= js::pow(BUMP_KEEP, s.clear_t / BUMP_TIME);
        s.clear_t = 0.0;
    }
}

/// All karts at once, after each has made its step of `dt`.
///
/// Each gives way to the others as they stood before anyone was moved, so the outcome does
/// not depend on the order of the karts, and a browser that only moves its own kart gets
/// the same answer for it as the server.
///
/// `bumps(a, b)` says whether the karts at these two places in `karts` touch at all, and
/// both ways must give the same answer. The JavaScript hands its predicate the karts
/// themselves. The server's asks for their teams and whether either is [`ramming`], which
/// nothing in here changes, so it can be answered from what was true before the call.
pub fn collide_all(
    arena: &Arena,
    karts: &mut [&mut Kart],
    bumps: impl Fn(usize, usize) -> bool,
    dt: f64,
) {
    let stood: Vec<Stood> = karts.iter().map(|k| Stood::from(&**k)).collect();
    for (i, s) in karts.iter_mut().enumerate() {
        let others = stood
            .iter()
            .enumerate()
            .filter(|&(j, _)| j != i && bumps(i, j))
            .map(|(_, o)| *o);
        collide_karts(arena, s, others, dt);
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
                assert_eq!(step_kart(arena, &mut kart, Input::STILL, 1.0 / 128.0), None);
            }
            assert_eq!((kart.x, kart.y, kart.z), (spawn.x, spawn.y, spawn.z));
            assert!(kart.grounded);
        }
    }

    #[test]
    fn karts_are_pushed_apart_whatever_their_order() {
        let arena = Arena::showdown();
        let spawn = arena.spawns.red[0];
        let pair = |first: f64, second: f64| {
            let mut a = Kart::new(spawn.x + first, spawn.y, spawn.z, spawn.yaw);
            let mut b = Kart::new(spawn.x + second, spawn.y, spawn.z, spawn.yaw);
            collide_all(arena, &mut [&mut a, &mut b], |_, _| true, 1.0 / 128.0);
            (a.x, b.x)
        };
        let (left, right) = pair(0.0, 1.0);
        assert_eq!(pair(1.0, 0.0), (right, left));
        // Half the missing 1.5 each: exactly apart, and no further
        assert_eq!((left, right), (spawn.x - 0.75, spawn.x + 1.75));
        let mut alone = Kart::new(spawn.x, spawn.y, spawn.z, spawn.yaw);
        let mut ghost = Kart::new(spawn.x + 1.0, spawn.y, spawn.z, spawn.yaw);
        collide_all(
            arena,
            &mut [&mut alone, &mut ghost],
            |_, _| false,
            1.0 / 128.0,
        );
        assert_eq!((alone.x, ghost.x), (spawn.x, spawn.x + 1.0));
    }
}
