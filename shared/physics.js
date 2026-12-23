// Arcade kart physics shared by the client prediction and authoritative server.
import { groundAt, blocked, separateKart, reverseLedge, slideOff, padAt } from './map.js';

export const MAX_SPEED = 24;
export const ACCELERATION = 20;
const COAST_DRAG = 16.5;
// Steering always slides. The recorded circle takes 2.25s per lap. The kart holds a
// little more speed through it than in the recording, so its circle is a little wider.
const CORNER_SPEED = 19.2;
const CORNER_RATE = 2.79;
const GRIP = 6.5;
const SLIDE_GRIP = 2.8;
export const BOOST_SPEED = MAX_SPEED * 1.5;
export const REVERSE_SPEED = MAX_SPEED;
export const SPIKY_MULTIPLIER = 1.1;
export const STAR_MULTIPLIER = 1.12;
export const GRAVITY = 34;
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
const SWAY = 95, SWAY_DRAG = 12;

// How fast a kart is moved out of a wall after falling or turning into it, in units per second
const EASE = 12;
// Running into another kart costs speed: this share is kept after a single bump, and again
// for every BUMP_TIME the two stay pressed together.
const BUMP_KEEP = 0.85, BUMP_TIME = 1 / 60;
// A kart bounces off another with this share of the speed it came in with.
const BOUNCE = 0.2;
// Two karts closer than this, middle to middle, move apart. A push shorter than BUMP_LEAST
// is the rounding of two that cancel, and has no direction worth bouncing off.
const BUMP_DISTANCE = 2.5, BUMP_LEAST = 1e-6;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const approach = (v, t, d) => (v < t ? Math.min(t, v + d) : Math.max(t, v - d));

export function newKart(x, y, z, yaw) {
  return { x, y, z, yaw, vx: 0, vy: 0, vz: 0, speed: 0, corner: 0, grounded: true, boostT: 0, orbitT: 0, starT: 0, iceT: 0, padCd: 0, clearT: BUMP_TIME, pitch: 0, roll: 0, pitchV: 0, rollV: 0, dip: 0, hops: 0 };
}

export function freezeKart(k, seconds) {
  k.iceT = seconds;
  k.boostT = k.speed = k.corner = k.drift = 0;
  k.vx *= ICE_KEEP;
  k.vz *= ICE_KEEP;
}

export function knockKart(k, vx, vy, vz) {
  k.vx += vx;
  k.vz += vz;
  k.vy = vy;
  k.grounded = false;
  k.speed *= 0.3;
}

// The surface that carries a kart: the ground below it, or an edge it balances on.
export function supportAt(x, y, z) {
  const under = groundAt(x, z, y);
  if (y - under < HANG) return under;
  for (const r of [BALANCE / 2, BALANCE]) {
    let best = -Infinity;
    for (let i = 0; i < 8; i++) {
      const g = groundAt(x + Math.sin(i * Math.PI / 4) * r, z + Math.cos(i * Math.PI / 4) * r, y);
      if (Math.abs(g - y) < 0.4 && Math.abs(g - y) < Math.abs(best - y)) best = g;
    }
    if (best > -Infinity) return best;
  }
  return under;
}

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

// inp: { throttle: -1..1, steer: -1..1 (positive = right) }
// Returns 'jump' / 'boostpad' / 'land' when something notable happens, else null.
export function stepKart(s, inp, dt) {
  let ev = null;
  if (s.boostT > 0) s.boostT = Math.max(0, s.boostT - dt);
  if (s.padCd > 0) s.padCd -= dt;
  const boosting = s.boostT > 0;
  // These timers travel with the authoritative kart so prediction replays the same speed cap.
  const spiky = s.orbitT > 0;
  if (spiky) s.orbitT = Math.max(0, s.orbitT - dt);
  const star = s.starT > 0;
  if (star) s.starT = Math.max(0, s.starT - dt);
  const multiplier = star ? STAR_MULTIPLIER : spiky ? SPIKY_MULTIPLIER : 1;

  const speedBefore = Math.abs(s.speed);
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
    // Let the front wheels load up and unwind. The signed steering state is
    // replayed with the kart, including when the driver switches from A to D.
    const unwinding = s.corner * inp.steer < 0 || Math.abs(inp.steer) < Math.abs(s.corner);
    s.corner = approach(s.corner, inp.steer, (unwinding ? 7 : 3.8) * dt);
    const tightness = s.corner * s.corner;
    const limit = MAX_SPEED * multiplier;
    const cornerLimit = limit - (limit - CORNER_SPEED * multiplier) * tightness;
    if (!boosting) target = clamp(target, -cornerLimit, cornerLimit);
    let rate;
    if (boosting) rate = 60;
    else if (!inp.throttle) rate = COAST_DRAG;
    else if (s.speed * target < 0) rate = 40;
    else if (Math.abs(s.speed) > cornerLimit) rate = 30 * multiplier;
    else rate = ACCELERATION * multiplier;
    s.speed = approach(s.speed, target, rate * dt);

    const coasting = !boosting && !inp.throttle;
    const turn = coasting ? 2.45 : CORNER_RATE;
    s.yaw -= s.corner * turn * clamp(s.speed / (coasting ? 9 : 7), -1, 1) * dt;

    // The tail breaks loose as the wheels reach full lock, and grip returns as
    // they straighten. Small corrections stay precise and exits do not fishtail.
    const grip = GRIP - (GRIP - SLIDE_GRIP) * tightness;
    const k = 1 - Math.exp(-grip * dt);
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
    s.vx += (fx * s.speed - s.vx) * k;
    s.vz += (fz * s.speed - s.vz) * k;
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
    const pushed = Math.abs(s.speed) - speedBefore; // what the motor added in this step
    separateKart(s, true, overlapping ? EASE * dt : Infinity, pushed);
    if (!overlapping && blocked(s.x, s.z, s.y, s.yaw)) { s.x = oldX; s.z = oldZ; }
  }

  // Vertical
  if (s.grounded) {
    // Up to the balance point an edge still carries the kart, driving or parked.
    // Whatever speed is left at that point takes it over.
    const g = ledge ?? supportAt(s.x, s.y, s.z);
    if (g > -Infinity && s.y - g < 0.9) {
      s.vy = clamp((g - s.y) / dt, -4, 12);
      s.y = g;
    } else {
      s.grounded = false;
    }
  }
  if (!s.grounded) {
    const prevY = s.y;
    s.vy -= GRAVITY * dt;
    s.y += s.vy * dt;
    slideOff(s, 13 * dt);
    const g = groundAt(s.x, s.z, prevY);
    if (g > -Infinity && s.y <= g && s.vy <= 0) {
      s.y = g;
      s.vy = 0;
      s.grounded = true;
      s.speed = s.vx * Math.sin(s.yaw) + s.vz * Math.cos(s.yaw);
      ev = 'land';
    }
  }

  if (blocked(s.x, s.z, s.y, s.yaw)) separateKart(s, false, EASE * dt);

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
        s.boostT = Math.max(s.boostT, 1.2);
        s.padCd = 0.4;
        ev = 'boostpad';
      }
    }
  }
  return ev;
}

// A kart with spikes or a star runs enemies over instead of bumping into them.
export const ramming = (k) => k.orbitT > 0 || k.starT > 0;

// Kart s gives way to the others (each has x, y, z, as it stood after its own step).
// dt: the step s just made.
// Two karts closer than BUMP_DISTANCE each move back half of what is missing, so the pair ends
// exactly that far apart once both have done so: nobody is thrown clear, and a parked kart
// yields as much as the one driving into it. Touching several, s moves by all its shares at
// once and bounces off the way they add up to, so the order of the others means nothing.
// A browser only moves its own kart, and gets the server's answer for it from this alone.
// clearT: how long s has gone without bumping into anyone, counted up to BUMP_TIME.
export function collideKarts(s, others, dt) {
  s.clearT = Math.min(BUMP_TIME, s.clearT + dt);
  let px = 0, pz = 0;
  for (const o of others) {
    if (o === s) continue;
    if (Math.abs(s.y - o.y) > 1.6) continue;
    const dx = s.x - o.x, dz = s.z - o.z;
    const d2 = dx * dx + dz * dz;
    if (d2 >= BUMP_DISTANCE * BUMP_DISTANCE || d2 < 1e-6) continue;
    const d = Math.sqrt(d2);
    const share = (BUMP_DISTANCE - d) / 2;
    px += dx / d * share;
    pz += dz / d * share;
  }
  // Pushed evenly from two sides, or not at all: nothing to give way to or bounce off
  const p = Math.hypot(px, pz);
  if (p < BUMP_LEAST) return;
  const tx = s.x + px, tz = s.z + pz;
  if (!blocked(tx, tz, s.y, s.yaw)) { s.x = tx; s.z = tz; }
  const nx = px / p, nz = pz / p;
  const vn = s.vx * nx + s.vz * nz;
  if (vn < 0) {
    s.vx -= vn * nx * (1 + BOUNCE);
    s.vz -= vn * nz * (1 + BOUNCE);
    s.speed *= BUMP_KEEP ** (s.clearT / BUMP_TIME);
    s.clearT = 0;
  }
}

// All karts at once. Each gives way to the others as they stood before anyone was moved,
// so the outcome does not depend on the order of the karts, and a browser that only moves its
// own kart gets the same answer for it as the server.
// bumps(a, b): do these two karts touch at all? Both ways give the same answer.
export function collideAll(karts, bumps, dt) {
  const stood = karts.map(({ x, y, z }) => ({ x, y, z }));
  karts.forEach((s, i) => collideKarts(s, stood.filter((_, j) => j !== i && bumps(s, karts[j])), dt));
}
