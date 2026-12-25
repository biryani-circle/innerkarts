// Arcade kart physics shared by the client prediction and authoritative server.
import { groundAt, blocked, separateKart, touchPoint, reverseLedge, slideOff, padAt } from './map.js';
import { KART_RADIUS, KART_REACH } from './surfaces.js';

export const MAX_SPEED = 24;
// How much a kart keeps its motion. It is this much slower to pick up, give up or turn it, slides this
// much longer when nothing drives it, and knocks carry it this much harder. Top speed stays the same.
const MOMENTUM = 1.39;
export const ACCELERATION = 20 / MOMENTUM;
const COAST_DRAG = 16.5 / MOMENTUM;
// Steering always slides. The recorded circle takes 2.25s per lap. The kart holds a
// little more speed through it than in the recording, so its circle is a little wider.
const CORNER_SPEED = 19.2;
const CORNER_RATE = 2.79;
const GRIP = 6.5 / MOMENTUM;
const SLIDE_GRIP = 2.8 / MOMENTUM;
export const BOOST_SPEED = MAX_SPEED * 1.5;
export const REVERSE_SPEED = MAX_SPEED;
export const SPIKY_MULTIPLIER = 1.2;
export const STAR_MULTIPLIER = 1.17;
export const GRAVITY = 34;
export const JUMP_VY = 15;
export const JUMP_SPEED = 30;

// A frozen kart keeps a little of its speed and slides to a stop on the ice.
const ICE_KEEP = 0.3 * MOMENTUM;
const ICE_DRAG = 1.3 / MOMENTUM;
// A punched kart leaves the ground and then slides without grip or steering. Walls still stop it.
export const PUNCH_SPEED = 68 * MOMENTUM;
const PUNCH_UP = 13.53; // about half a kart length high
const PUNCH_SLIDE = 1.5; // seconds
const SLIDE_DRAG = 0.9 / MOMENTUM;
const PUNCH_TURN = Math.PI / 3, EDGE_TURN = Math.PI / 4; // every punch turns a kart 60 degrees, and up to 45 more toward its ends
const HALF = KART_RADIUS + KART_REACH; // from the middle of a kart to its nose or tail
const HARD_BUMP = 45; // hitting a wall this fast turns a punched kart as much as a punch does
const SPIN_DRAG = 2.5; // most of the turn happens in the first second of the flight
// Where the wheels stand, and how deep a drop has to be for the kart to hang over it
const WHEEL_Z = 1.3, WHEEL_X = 1.15, HANG = 0.9;
// The weight sits low, so a kart stays balanced until its middle is this far past an edge.
export const BALANCE = 0.95;
const MAX_LEAN = 0.7;
// The body swings on a spring, so it rocks past its resting angle and settles.
const SWAY = 95, SWAY_DRAG = 12;

// Most a kart is moved out of a wall per step after falling or turning into it
const EASE = 0.2;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const approach = (v, t, d) => (v < t ? Math.min(t, v + d) : Math.max(t, v - d));

export function newKart(x, y, z, yaw) {
  return { x, y, z, yaw, vx: 0, vy: 0, vz: 0, speed: 0, corner: 0, grounded: true, boostT: 0, orbitT: 0, starT: 0, iceT: 0, slideT: 0, spin: 0, padCd: 0, pitch: 0, roll: 0, pitchV: 0, rollV: 0, dip: 0, hops: 0 };
}

export function freezeKart(k, seconds) {
  k.iceT = seconds;
  k.boostT = k.speed = k.corner = k.drift = 0;
  k.vx *= ICE_KEEP;
  k.vz *= ICE_KEEP;
}

export function knockKart(k, vx, vy, vz) {
  k.vx += vx * MOMENTUM;
  k.vz += vz * MOMENTUM;
  k.vy = vy;
  k.grounded = false;
  k.speed *= 0.3;
}

// How a punch turns the kart: away from the side the glove caught, always by PUNCH_TURN, and the further
// from its middle it lands the more.
export function punchSpin(from, k) {
  const off = (k.x - from.x) * Math.cos(from.yaw) - (k.z - from.z) * Math.sin(from.yaw);
  const turn = clamp(off / HALF, -1, 1);
  return SPIN_DRAG * (turn < 0 ? -1 : 1) * (PUNCH_TURN + EDGE_TURN * Math.abs(turn));
}
// A punched kart hits a wall or pillar at [ahead, beside] of its middle, which pushes it along (px, pz)
// and takes away lost units of speed. That end stays behind while the rest flies on: whatever turned it
// into the wall is reversed, and the push turns it further, both the more the further out it touches.
function bumpSpin(k, [ahead, beside], px, pz, lost) {
  const sy = Math.sin(k.yaw), cy = Math.cos(k.yaw), d = Math.hypot(px, pz) || 1;
  // How far ahead or behind the line across its middle counts in full, how far to the side half
  const out = clamp((ahead * (px * cy - pz * sy) - 0.5 * beside * (px * sy + pz * cy)) / d / HALF, -1, 1);
  const arm = Math.sign(out) * Math.abs(out) ** 0.7, most = (PUNCH_TURN + EDGE_TURN) * SPIN_DRAG;
  if (k.spin * arm < 0) k.spin *= 1 - 2 * Math.abs(arm);
  k.spin = clamp(k.spin + arm * EDGE_TURN * SPIN_DRAG * Math.min(1, lost / HARD_BUMP), -most, most);
}
// How much of a ramp a kart stands on: 0 on level ground or in the air, 1 on any real ramp. Edges and
// steps are no ramps. With yaw it is how much a punch that way goes upward: straight up the ramp UPHILL
// of the full lift, because the slope is in the way and the kart is dragged along it.
const UPHILL = 0.4;
export function onRamp(k, yaw = null) {
  const y = groundAt(k.x, k.z, k.y);
  if (k.y - y > 0.6) return 0;
  const lean = [[1, 0], [0, 1]].map(([x, z]) => {
    const up = groundAt(k.x + x, k.z + z, k.y + 0.5) - y, down = y - groundAt(k.x - x, k.z - z, k.y + 0.5);
    return Math.abs(up - down) < 0.1 ? up : 0;
  });
  const steep = Math.hypot(...lean), up = yaw === null || !steep ? 0 : Math.max(0, (Math.sin(yaw) * lean[0] + Math.cos(yaw) * lean[1]) / steep);
  return Math.min(1, steep / 0.25) * (1 - (1 - UPHILL) * up);
}
// Sent flying toward yaw, however it was moving before. power: 1 for the glove itself, less for a
// kart that another one was knocked into. ramp: a punch on a ramp goes upward, so the kart flies about
// 2.5 kart lengths high instead of half of one, and slower ahead to land about as far away.
export function punchKart(k, yaw, spin = 0, power = 1, ramp = 0) {
  const ahead = PUNCH_SPEED * power * (1 - 0.35 * ramp);
  k.spin = spin;
  k.vx = Math.sin(yaw) * ahead;
  k.vz = Math.cos(yaw) * ahead;
  k.vy = PUNCH_UP * power * (1 + ramp);
  k.grounded = false;
  k.speed = k.corner = k.boostT = 0;
  k.slideT = PUNCH_SLIDE * (1 + 0.4 * ramp);
}

// What it costs a punched kart to slam into something. into: the speed it loses there, so a glancing hit
// costs less. way: how far it has come, which takes the force out of it. Right after the punch a hard
// hit kills. From 40 units on hardly anything is left.
const CRASH = { min: 12, kills: 0.85 * PUNCH_SPEED, near: 6, far: 40, rest: 0.05 };
export function crashDamage(into, way) {
  if (into < CRASH.min) return 0;
  const left = clamp((CRASH.far - way) / (CRASH.far - CRASH.near), 0, 1) ** 1.5;
  return Math.round(100 * Math.min(1, into / CRASH.kills) * Math.max(CRASH.rest, left));
}

// A punched kart (s) slams into another (o): it passes on most of its speed and flies on with the rest.
// Returns what punchKart needs for the other one, or null if it only brushes past.
const PASS_ON = 0.9, PASS_KEEP = 0.55, PASS_MIN = 15;
export function passPunch(s, o) {
  const dx = o.x - s.x, dz = o.z - s.z, d = Math.hypot(dx, dz) || 1, v = Math.hypot(s.vx, s.vz) || 1;
  const nx = dx / d, nz = dz / d, into = (s.vx - o.vx) * nx + (s.vz - o.vz) * nz;
  if (into < PASS_MIN) return null;
  // Between where the first was heading and straight away from it
  const yaw = Math.atan2(s.vx / v + nx, s.vz / v + nz), power = Math.min(1, PASS_ON * into / PUNCH_SPEED);
  const spin = punchSpin({ x: s.x, z: s.z, yaw }, o) * power;
  s.vx -= into * nx * (1 - PASS_KEEP);
  s.vz -= into * nz * (1 - PASS_KEEP);
  return { yaw, spin, power, into };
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
// crashed is told how much speed a punched kart loses against a wall.
export function stepKart(s, inp, dt, crashed = null) {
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

  const sliding = s.slideT > 0;
  if (sliding) {
    s.slideT = Math.max(0, s.slideT - dt);
    if (Math.hypot(s.vx, s.vz) < 6) s.slideT = 0; // a wall stopped it
  }
  if (s.spin) {
    s.yaw += s.spin * dt;
    s.spin *= Math.exp(-SPIN_DRAG * dt);
    if (Math.abs(s.spin) < 0.02) s.spin = 0;
  }
  const frozen = s.iceT > 0;
  if (frozen) {
    s.iceT = Math.max(0, s.iceT - dt);
    s.speed = 0;
    if (s.grounded) {
      const keep = Math.hypot(s.vx, s.vz) < 0.3 ? 0 : Math.exp(-ICE_DRAG * dt);
      s.vx *= keep;
      s.vz *= keep;
    }
  } else if (sliding && s.grounded) {
    const keep = Math.exp(-SLIDE_DRAG * dt);
    s.vx *= keep;
    s.vz *= keep;
    s.corner = 0;
    s.speed = s.vx * Math.sin(s.yaw) + s.vz * Math.cos(s.yaw); // drives on from here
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
    if (boosting) rate = 60 / MOMENTUM;
    else if (!inp.throttle) rate = COAST_DRAG;
    else if (s.speed * target < 0) rate = 40 / MOMENTUM;
    else if (Math.abs(s.speed) > cornerLimit) rate = 30 / MOMENTUM * multiplier;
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
  } else if (!sliding) { // after a punch the driver cannot steer against the turn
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
  // A punched kart can cross a rising ramp faster than it climbs. The slope carries it up,
  // or it would sink in and be pushed out through the side.
  if (sliding && !s.grounded) {
    const rise = groundAt(nx, nz, s.y) - s.y;
    if (rise > 0 && rise < 0.9) {
      s.y += rise;
      // It keeps half of that climb, for a hop off the top
      const climb = (s.y - groundAt(oldX, oldZ, s.y)) / dt;
      if (onRamp(s)) s.vy = Math.max(s.vy, Math.min(14, 0.5 * climb));
    }
  }
  if (blocked(nx, nz, s.y, s.yaw)) {
    const touch = sliding && touchPoint(s), { vx, vz } = s;
    separateKart(s, true, overlapping ? EASE : Infinity);
    if (touch) {
      const lost = Math.hypot(s.vx - vx, s.vz - vz);
      if (lost > 0.5) { bumpSpin(s, touch, s.vx - vx, s.vz - vz, lost); crashed?.(lost); }
      else bumpSpin(s, touch, s.x - nx, s.z - nz, 0);
    }
    // A punched kart that clips a corner waits there for a step instead of hopping around it
    const hop = sliding && Math.hypot(s.x - oldX, s.z - oldZ) > Math.hypot(nx - oldX, nz - oldZ) + 0.3;
    if (!overlapping && (hop || blocked(s.x, s.z, s.y, s.yaw))) { s.x = oldX; s.z = oldZ; }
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

// Push kart s out of the others (each others[i] has x, y, z).
export function collideKarts(s, others) {
  const min = 2.5;
  for (const o of others) {
    if (o === s) continue;
    if (Math.abs(s.y - o.y) > 1.6) continue;
    const dx = s.x - o.x, dz = s.z - o.z;
    const d2 = dx * dx + dz * dz;
    if (d2 >= min * min || d2 < 1e-6) continue;
    const d = Math.sqrt(d2);
    const nx = dx / d, nz = dz / d;
    const push = min - d;
    // Straight apart, or along a wall that is in the way
    for (const [tx, tz] of [[s.x + nx * push, s.z + nz * push], [s.x + nx * push, s.z], [s.x, s.z + nz * push]]) {
      if (blocked(tx, tz, s.y, s.yaw)) continue;
      s.x = tx;
      s.z = tz;
      break;
    }
    const vn = s.vx * nx + s.vz * nz;
    if (vn < 0) {
      s.vx -= vn * nx * 1.2;
      s.vz -= vn * nz * 1.2;
      s.speed *= 0.85;
    }
  }
}
