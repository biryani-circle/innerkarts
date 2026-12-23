// Arcade kart physics shared by the client prediction and authoritative server.
import { groundAt, footing, blocked, separateKart, reverseLedge, slideOff, padAt } from './map.js';

// How much faster everything about driving happens than in the reference recording. Speeds scale with it,
// accelerations with its square, turning and grip with it too, so a kart takes the same lines, turning
// circles and stopping distances in less time. Change this one number to make all karts faster or slower.
export const PACE = 1.2;
export const MAX_SPEED = 24 * PACE;
export const ACCELERATION = 20 * PACE ** 2;
const COAST_DRAG = 16.5 * PACE ** 2;
const BRAKES = 40 * PACE ** 2, SCRUB = 30 * PACE ** 2, BOOST_PUSH = 60 * PACE ** 2;
// Below these speeds the wheels turn the kart less, driving and coasting
const TURN_SPEED = 7 * PACE, COAST_TURN_SPEED = 9 * PACE;
// Steering always slides. The recorded circle takes 2.25s per lap, here shorter by PACE, and the
// sideways slip at that rate keeps the centerline radius near 4.42.
const CORNER_SPEED = 17.4 * PACE;
const STEERING = 0.992; // how far the wheel turns the kart. A drift keeps its own rate.
const CORNER_RATE = 2.79 * STEERING * PACE, COAST_RATE = 2.45 * STEERING * PACE;
const GRIP = 6.5 * PACE;
const SLIDE_GRIP = 2.8 * PACE;
// Holding the drift key trades grip for a wide diagonal slide. The kart keeps
// most of its speed instead of scrubbing it off as in an ordinary tight turn.
const DRIFT_GRIP = 2.1 * PACE;
const DRIFT_RATE = 1.85 * PACE;
const DRIFT_KICK = 2.4 * PACE;
const DRIFT_WHEELSPIN = 1.17;
const DRIFT_MIN_SPEED = 8 * PACE;
export const BOOST_SPEED = MAX_SPEED * 1.5;
// Long enough to cover the distance the pads were placed for
const BOOST_TIME = 1.2 / PACE;
export const REVERSE_SPEED = MAX_SPEED;
export const SPIKY_MULTIPLIER = 1.3;
export const STAR_MULTIPLIER = 1.4;
// A flag carrier can be caught in a straight chase and turns a little wider.
export const CARRY_SPEED = 0.92;
const CARRY_TURN = 0.95;
export const GRAVITY = 34;
// Slopes: gravity pulls along them, and air and rolling drag balance it. A kart settles at
// MAX_SPEED + pull / DRAG, so it is slower uphill and faster downhill with no scripted boost.
const DRAG = 1.6;
// The motor digs in on a climb and always keeps this share of its push, so pulling away stays brisk.
const CLIMB_PUSH = 0.55;
// Above the speed the motor can hold, a kart rolls the extra off instead of braking.
const ROLL_OFF = 4 * PACE ** 2;
export const JUMP_VY = 15;
export const JUMP_SPEED = 30;

// A frozen kart keeps a little of its speed and slides to a stop on the ice.
const ICE_KEEP = 0.3;
const ICE_DRAG = 1.3;
// Where the wheels stand, and how deep a drop has to be for the kart to hang over it
const WHEEL_Z = 1.3, WHEEL_X = 1.15, HANG = 0.9;
// The weight sits low, so a kart stays balanced until its middle is this far past an edge.
export const BALANCE = 0.95;
const MAX_LEAN = 0.7;
// The body swings on a spring, so it rocks past its resting angle and settles.
const SWAY = 150, SWAY_DRAG = 16;
// Suspension between the wheels and the body, and how far it can move either way
const SPRING = 260, DAMPER = 15;
export const TRAVEL = 0.2;
// The springs keep the wheels down over a crest or curb smaller than this.
// Anything sharper leaves the ground with the climbing speed the kart had.
const HOP = 3.2, CURB = 0.25;
const MAX_CLIMB = 15;
// A hard landing unloads the tires for a moment
const LANDING_GRIP = 0.45, LANDING_TIME = 0.3;

// Most a kart is moved out of a wall per step after falling or turning into it
const EASE = 0.2;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const approach = (v, t, d) => (v < t ? Math.min(t, v + d) : Math.max(t, v - d));

// dx, dz: slope of the ground under the kart. sus: height of the body on its springs, 0 at rest.
// jolt: 0..1, how unsettled the last landing left the tires. impact: how hard that landing was.
export function newKart(x, y, z, yaw) {
  return { x, y, z, yaw, vx: 0, vy: 0, vz: 0, speed: 0, corner: 0, drift: 0, grounded: true, boostT: 0, orbitT: 0, starT: 0, iceT: 0, carry: 0, padCd: 0, pitch: 0, roll: 0, pitchV: 0, rollV: 0, dip: 0, dx: 0, dz: 0, sus: 0, susV: 0, jolt: 0, impact: 0, hops: 0 };
}

export function freezeKart(k, seconds) {
  k.iceT = seconds;
  k.boostT = k.speed = k.corner = k.drift = 0;
  k.vx *= ICE_KEEP;
  k.vz *= ICE_KEEP;
}

// The most sideways speed a chain of blasts can add up to
const MAX_KNOCK = 28;
export function knockKart(k, vx, vy, vz) {
  const cap = Math.max(MAX_KNOCK, Math.hypot(k.vx, k.vz));
  k.vx += vx;
  k.vz += vz;
  const f = Math.min(1, cap / (Math.hypot(k.vx, k.vz) || 1));
  k.vx *= f;
  k.vz *= f;
  k.vy = vy;
  k.grounded = false;
  k.speed *= 0.3;
}

// The surface that carries a kart: the ground below it, or an edge it balances on.
const foot = { y: 0, dx: 0, dz: 0 }, probe = { y: 0, dx: 0, dz: 0 };
function support(x, y, z) {
  footing(x, z, y, foot);
  if (y - foot.y < HANG) return foot;
  for (const r of [BALANCE / 2, BALANCE]) {
    let best = -Infinity, dx = 0, dz = 0;
    for (let i = 0; i < 8; i++) {
      const ox = Math.sin(i * Math.PI / 4) * r, oz = Math.cos(i * Math.PI / 4) * r;
      footing(x + ox, z + oz, y, probe);
      // Carry the edge's slope to the middle of the kart, so driving along a ramp's side stays smooth
      const g = probe.y - probe.dx * ox - probe.dz * oz;
      if (Math.abs(g - y) < 0.4 && Math.abs(g - y) < Math.abs(best - y)) { best = g; dx = probe.dx; dz = probe.dz; }
    }
    if (best > -Infinity) { foot.y = best; foot.dx = dx; foot.dz = dz; return foot; }
  }
  return foot;
}
export const supportAt = (x, y, z) => support(x, y, z).y;

// How the kart lies along one of its axes, d being that axis on the ground.
// lean > 0 tips toward +d. past: how far the middle is beyond the edge that carries it.
function restOn(x, y, z, dx, dz, half) {
  const at = (t) => groundAt(x + dx * t, z + dz * t, y), over = (t) => y - at(t) > HANG;
  const ahead = over(half), behind = over(-half);
  if (!ahead && !behind) return { lean: Math.atan2(at(-half) - at(half), half * 2), past: 0 };
  if (ahead && behind) return { lean: 0, past: 0 };
  const way = ahead ? 1 : -1;
  let on = -half, off = half;
  for (let i = 0; i < 7; i++) { const mid = (on + off) / 2; if (over(mid * way)) off = mid; else on = mid; }
  const drop = Math.min(4, y - at(half * way));
  return { lean: way * Math.min(MAX_LEAN * (half - on) / (half * 2), Math.atan2(drop, half * 2)), past: Math.max(0, -on) };
}

// How a kart rests on the ground here. pitch > 0 is nose down, roll > 0 lifts its left side
// (+x when facing +z). The further it hangs over an edge, the more it leans out.
// dip: how far the middle sinks as the kart pivots on that edge.
export function groundTilt(x, y, z, yaw) {
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  const nose = restOn(x, y, z, fx, fz, WHEEL_Z), side = restOn(x, y, z, fz, -fx, WHEEL_X);
  return { pitch: nose.lean, roll: -side.lean || 0, dip: Math.max(nose.past * Math.sin(Math.abs(nose.lean)), side.past * Math.sin(Math.abs(side.lean))) };
}

// Low points of the body: the four wheels, the bumpers and the belly, as [side, up, ahead]
const LOW = [[1.15, 0, 1.15], [-1.15, 0, 1.15], [1.15, 0, -1.1], [-1.15, 0, -1.1], [0, 0.3, 1.95], [0, 0.35, -1.75], [0, 0.23, 0]];
// How far a leaning kart has to be drawn higher, so that no part of it is under the ground.
// It leans on a spring, so for a moment it does not match the slope below it.
export function groundLift(k) {
  const sy = Math.sin(k.yaw), cy = Math.cos(k.yaw), cp = Math.cos(k.pitch), sp = Math.sin(k.pitch), cr = Math.cos(k.roll), sr = Math.sin(k.roll);
  let lift = 0;
  for (const [a, b, c] of LOW) {
    const side = a * cr - b * sr, h = a * sr + b * cr, up = h * cp - c * sp, ahead = h * sp + c * cp;
    const g = groundAt(k.x + side * cy + ahead * sy, k.z + ahead * cy - side * sy, k.y);
    lift = Math.max(lift, g - (k.y - (k.dip || 0) + up));
  }
  return Math.min(1.2, lift);
}

// Swing the body toward its resting angle. In the air the nose follows the arc instead,
// and a kart that went over an edge keeps tipping the way it was going.
export function tiltKart(s, dt) {
  const to = s.grounded ? groundTilt(s.x, s.y, s.z, s.yaw) : { pitch: clamp(-s.vy / 60, -0.3, 0.3), roll: 0, dip: 0 };
  const spring = s.grounded ? SWAY : 7, drag = s.grounded ? SWAY_DRAG : 3.5;
  for (const [a, w] of [['pitch', 'pitchV'], ['roll', 'rollV']]) {
    s[w] = (s[w] || 0) + ((to[a] - s[a]) * spring - (s[w] || 0) * drag) * dt;
    s[a] = clamp(s[a] + s[w] * dt, -0.9, 0.9);
    if (Math.abs(to[a] - s[a]) < 2e-4 && Math.abs(s[w]) < 2e-3) { s[a] = to[a]; s[w] = 0; }
  }
  const dip = s.dip || 0;
  s.dip = Math.abs(to.dip - dip) < 1e-4 ? to.dip : dip + (to.dip - dip) * (1 - Math.exp(-14 * dt));
}

// The body rides on its springs. push: how much faster the wheels are now moving down than the body.
export function ride(s, push, dt) {
  s.susV += push;
  s.susV -= (s.sus * SPRING + s.susV * DAMPER) * dt;
  s.sus += s.susV * dt;
  if (Math.abs(s.sus) > TRAVEL) { s.sus = Math.sign(s.sus) * TRAVEL; s.susV = 0; }
  if (Math.abs(s.sus) < 1e-4 && Math.abs(s.susV) < 2e-3) s.sus = s.susV = 0;
}

// inp: { throttle: -1..1, steer: -1..1 (positive = right), drift: truthy while held }
// Returns 'jump' / 'boostpad' / 'land' when something notable happens, else null.
export function stepKart(s, inp, dt) {
  let ev = null, push = 0;
  if (s.jolt > 0) s.jolt = Math.max(0, s.jolt - dt / LANDING_TIME);
  if (s.boostT > 0) s.boostT = Math.max(0, s.boostT - dt);
  if (s.padCd > 0) s.padCd -= dt;
  const boosting = s.boostT > 0;
  // These timers travel with the authoritative kart so prediction replays the same speed cap.
  const spiky = s.orbitT > 0;
  if (spiky) s.orbitT = Math.max(0, s.orbitT - dt);
  const star = s.starT > 0;
  if (star) s.starT = Math.max(0, s.starT - dt);
  const multiplier = (star ? STAR_MULTIPLIER : spiky ? SPIKY_MULTIPLIER : 1) * (s.carry ? CARRY_SPEED : 1);

  const frozen = s.iceT > 0;
  if (frozen) {
    s.iceT = Math.max(0, s.iceT - dt);
    s.speed = 0;
    if (s.grounded) {
      const keep = Math.hypot(s.vx, s.vz) < 0.3 ? 0 : Math.exp(-ICE_DRAG * dt);
      s.vx *= keep;
      s.vz *= keep;
    }
  } else if (s.grounded) {
    let target = 0;
    if (boosting) target = BOOST_SPEED;
    else target = (inp.throttle < 0 ? REVERSE_SPEED : MAX_SPEED) * multiplier * inp.throttle;
    // Gravity along the slope, split into the part along the kart and the part across it
    const steep = GRAVITY / (1 + s.dx * s.dx + s.dz * s.dz), hx = Math.sin(s.yaw), hz = Math.cos(s.yaw);
    const pull = -steep * (s.dx * hx + s.dz * hz), sidePull = -steep * (s.dx * hz - s.dz * hx);
    const shift = target ? pull / DRAG : 0;
    // Let the front wheels load up and unwind. The signed steering state is
    // replayed with the kart, including when the driver switches from A to D.
    // At low speed the wheels turn in faster.
    const unwinding = s.corner * inp.steer < 0 || Math.abs(inp.steer) < Math.abs(s.corner);
    s.corner = approach(s.corner, inp.steer, (unwinding ? 7 : 3.8 + 2.7 * Math.max(0, 1 - Math.abs(s.speed) / (14 * PACE))) * PACE * dt);
    const tightness = s.corner * s.corner;
    const limit = MAX_SPEED * multiplier;
    let cornerLimit = limit - (limit - CORNER_SPEED * multiplier) * tightness;
    const sliding = inp.drift && inp.steer && inp.throttle > 0 && s.speed > DRIFT_MIN_SPEED;
    s.drift = approach(s.drift, sliding ? 1 : 0, (sliding ? 7 : 5) * PACE * dt);
    const drift = s.drift * Math.abs(s.corner);
    cornerLimit += (limit * DRIFT_WHEELSPIN - cornerLimit) * drift;
    if (drift > 0 && target > 0) target *= DRIFT_WHEELSPIN;
    if (!boosting) target = clamp(target, -cornerLimit, cornerLimit);
    target += shift;
    // Wheels that were spinning against a wall do not have to slow down first when backing off
    if (s.speed * target < 0) {
      const rolling = s.vx * hx + s.vz * hz;
      if (Math.abs(rolling) < Math.abs(s.speed) * 0.5) s.speed = rolling;
    }
    let rate;
    if (boosting) rate = BOOST_PUSH;
    else if (!inp.throttle) rate = COAST_DRAG;
    else if (s.speed * target < 0) rate = BRAKES;
    else if (Math.abs(s.speed) > Math.abs(target)) {
      // Too fast to turn this tightly: scrub it off. On a straight, let it roll off.
      const roll = ROLL_OFF + DRAG * Math.abs(s.speed - target);
      rate = roll + Math.max(0, SCRUB * multiplier - roll) * Math.min(1, tightness * 4);
    } else rate = ACCELERATION * multiplier;
    // The slope helps or hinders every change of speed. Brakes and a coasting motor still hold a parked kart.
    if (!(Math.abs(s.speed) > Math.abs(target)) || !inp.throttle || s.speed * target < 0) rate = Math.max(inp.throttle ? rate * CLIMB_PUSH : 4, rate + pull * Math.sign(target - s.speed));
    s.speed = approach(s.speed, target, rate * dt);

    const coasting = !boosting && !inp.throttle;
    // The tail kicks out quickly, then the slide holds its angle
    const side = Math.abs(s.vx * Math.cos(s.yaw) - s.vz * Math.sin(s.yaw));
    const kick = DRIFT_KICK * Math.max(0, 1 - side / (0.5 * Math.abs(s.speed) + 0.1));
    const turn = coasting ? COAST_RATE : CORNER_RATE + (DRIFT_RATE + kick - CORNER_RATE) * s.drift;
    s.yaw -= s.corner * turn * (s.carry ? CARRY_TURN : 1) * clamp(s.speed / (coasting ? COAST_TURN_SPEED : TURN_SPEED), -1, 1) * dt;

    // The tail breaks loose as the wheels reach full lock, and grip returns as
    // they straighten. Small corrections stay precise and exits do not fishtail.
    const steady = GRIP - (GRIP - SLIDE_GRIP) * tightness;
    const grip = (steady + (DRIFT_GRIP - steady) * drift) * (1 - LANDING_GRIP * s.jolt);
    const k = 1 - Math.exp(-grip * dt);
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
    s.vx += (fx * s.speed - s.vx) * k;
    s.vz += (fz * s.speed - s.vz) * k;
    // Tires that grip hold the kart across a slope. The more they slide, the more it drifts downhill.
    const slack = clamp((GRIP - grip) / (GRIP - DRIFT_GRIP), 0, 1) * Math.min(1, Math.abs(s.speed) / DRIFT_MIN_SPEED) * sidePull * dt;
    s.vx += fz * slack;
    s.vz -= fx * slack;
    // Allow sideways momentum through the turn, then roll to a definite stop.
    if (coasting) {
      const speed = Math.hypot(s.vx, s.vz);
      const cap = Math.abs(s.speed) * 1.08;
      if (speed > cap) {
        s.vx *= cap / speed;
        s.vz *= cap / speed;
      }
    }
  } else {
    s.yaw -= inp.steer * 1.4 * dt;
  }

  // Resolve the whole displacement against the contacted face, including diagonal walls.
  const nx = s.x + s.vx * dt, nz = s.z + s.vz * dt;
  // Raise the rear against the lip first. Horizontal collision still runs
  // against every solid at the new elevation, including the ramp sides.
  const ledge = s.grounded && inp.throttle < 0 && s.speed < 0 ? reverseLedge(s, nx, nz) : null;
  if (ledge !== null && s.y < ledge) {
    s.vy = 0;
    s.y = Math.min(ledge, s.y + 18 * dt);
    if (s.y < ledge) return ev;
  }
  const oldX = s.x, oldZ = s.z;
  const overlapping = blocked(oldX, oldZ, s.y, s.yaw);
  s.x = nx;
  s.z = nz;
  if (blocked(nx, nz, s.y, s.yaw)) {
    separateKart(s, true, overlapping ? EASE : Infinity);
    if (!overlapping && blocked(s.x, s.z, s.y, s.yaw)) { s.x = oldX; s.z = oldZ; }
  }

  // Vertical
  if (s.grounded) {
    // Up to the balance point an edge still carries the kart, driving or parked.
    // Whatever speed is left at that point takes it over.
    const at = support(s.x, s.y, s.z);
    if (ledge !== null) { at.y = ledge; at.dx = at.dz = 0; }
    const climb = clamp(s.vx * at.dx + s.vz * at.dz, -MAX_CLIMB, MAX_CLIMB), gap = s.y - at.y;
    // How much faster the ground falls away than the wheels are moving, and any drop besides the slope
    const lift = s.vy - climb, drop = gap + Math.min(0, climb) * dt;
    if (gap < HANG && lift < HOP && drop < CURB) {
      push = lift;
      // A curb lifts the wheels at once. The body follows on its springs.
      const curb = -gap - Math.max(0, climb) * dt;
      if (curb > 0.05) s.sus = Math.max(-TRAVEL, s.sus - curb);
      s.vy = climb;
      s.y = at.y;
      s.dx = at.dx;
      s.dz = at.dz;
    } else s.grounded = false;
  }
  if (!s.grounded) {
    const prevY = s.y;
    s.vy -= GRAVITY * dt;
    s.y += s.vy * dt;
    slideOff(s, 13 * dt);
    const at = footing(s.x, s.z, prevY, foot), climb = s.vx * at.dx + s.vz * at.dz;
    if (at.y > -Infinity && s.y <= at.y) {
      s.y = at.y;
      if (s.vy <= climb) {
        // Touching down keeps the speed along the slope. The rest goes into the springs.
        push = s.vy - climb;
        s.impact = -push;
        s.jolt = Math.max(s.jolt, clamp((s.impact - 5) / 15, 0, 1));
        s.vy = clamp(climb, -MAX_CLIMB, MAX_CLIMB);
        s.dx = at.dx;
        s.dz = at.dz;
        s.grounded = true;
        s.speed = s.vx * Math.sin(s.yaw) + s.vz * Math.cos(s.yaw);
        ev = 'land';
      }
    }
  }
  ride(s, push, dt);

  if (blocked(s.x, s.z, s.y, s.yaw)) separateKart(s, false, EASE);

  tiltKart(s, dt);

  // Pads
  if (s.grounded && s.padCd <= 0) {
    const p = padAt(s.x, s.z, s.y);
    if (p) {
      if (p.type === 'jump') {
        s.vy = JUMP_VY;
        s.vx = p.dx * JUMP_SPEED;
        s.vz = p.dz * JUMP_SPEED;
        s.yaw = Math.atan2(p.dx, p.dz);
        s.speed = JUMP_SPEED;
        s.grounded = false;
        s.padCd = 0.6;
        ev = 'jump';
      } else {
        s.boostT = Math.max(s.boostT, BOOST_TIME);
        s.padCd = 0.4;
        ev = 'boostpad';
      }
    }
  }
  return ev;
}

// A kart with spikes or a star runs enemies over instead of bumping into them.
export const ramming = (k) => k.orbitT > 0 || k.starT > 0;

const KART_GAP = 2.5; // between the middles of two touching karts
const BOUNCE = 0.2;

// Where two karts overlap: the direction from o to s and by how much.
function overlap(s, o) {
  if (Math.abs(s.y - o.y) > 1.6) return null;
  const dx = s.x - o.x, dz = s.z - o.z, d2 = dx * dx + dz * dz;
  if (d2 >= KART_GAP * KART_GAP || d2 < 1e-6) return null;
  const d = Math.sqrt(d2);
  return { nx: dx / d, nz: dz / d, push: KART_GAP - d };
}
function shift(s, x, z) {
  if (blocked(s.x + x, s.z + z, s.y, s.yaw)) return false;
  s.x += x;
  s.z += z;
  return true;
}
// Both karts weigh the same, so each takes half of the impact. vn: closing speed, negative while approaching.
function bump(s, nx, nz, vn) {
  if (vn >= 0) return;
  const j = -vn * (1 + BOUNCE) / 2;
  s.vx += nx * j;
  s.vz += nz * j;
  s.speed += (nx * Math.sin(s.yaw) + nz * Math.cos(s.yaw)) * j;
}

// Separate two karts and trade momentum. Neither comes first, so join order gives no advantage.
export function collidePair(a, b) {
  const hit = overlap(a, b);
  if (!hit) return;
  const { nx, nz, push } = hit, h = push / 2;
  const vn = (a.vx - b.vx) * nx + (a.vz - b.vz) * nz;
  // Whoever is against a wall stays, and the other makes all the room
  const moved = shift(a, nx * h, nz * h), rest = moved ? h : push;
  if (!shift(b, -nx * rest, -nz * rest) && moved) shift(a, nx * h, nz * h);
  bump(a, nx, nz, vn);
  bump(b, -nx, -nz, vn);
}

// The browser's view of the same contact: only its own kart s moves. others[i] has x, y, z and maybe vx, vz.
export function collideKarts(s, others) {
  for (const o of others) {
    const hit = o !== s && overlap(s, o);
    if (!hit) continue;
    const { nx, nz, push } = hit;
    shift(s, nx * push / 2, nz * push / 2);
    bump(s, nx, nz, (s.vx - (o.vx || 0)) * nx + (s.vz - (o.vz || 0)) * nz);
  }
}
