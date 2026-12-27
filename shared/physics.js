// Arcade kart physics shared by the client prediction and authoritative server.
import { groundAt, blocked, separateKart, touchPoint, reverseLedge, slideOff, padAt } from './map.js';
import { KART_RADIUS, KART_REACH } from './surfaces.js';

export const MAX_SPEED = 24;
// How much a kart keeps its motion. It is this much slower to give up or turn it, slides this much longer
// when nothing drives it, and knocks carry it this much harder. Top speed and picking up speed stay the same.
const MOMENTUM = 1.95;
// Speeding up and slowing down take this much of the time they would otherwise. Sliding sideways is not affected.
const PACE = 0.85;
export const ACCELERATION = 14.4 / PACE;
const COAST_DRAG = 16.5 / MOMENTUM / PACE;
// Steering always slides. The recorded circle takes 2.25s per lap. The kart holds a
// little more speed through it than in the recording, so its circle is a little wider.
const CORNER_SPEED = 19.2;
const CORNER_RATE = 2.51;
const BRAKE_STEER = 0.1; // how much of the steering is left while braking to change direction
const BITE = 0.9; // how fast the steering comes back after a change of direction, per second
const GRIP = 5.5 / MOMENTUM; // how fast it stops sliding sideways
const PULL = 4.68; // how fast the wheels pull a kart up to their own speed
const SLIDE_GRIP = 1.7; // not less, or a held turn would eat up the speed
export const BOOST_SPEED = MAX_SPEED * 1.5;
export const REVERSE_SPEED = MAX_SPEED;
export const SPIKY_MULTIPLIER = 1.5;
export const STAR_MULTIPLIER = 1.4625;
export const GRAVITY = 34;
export const JUMP_VY = 15;
export const JUMP_SPEED = 30;

// A frozen kart keeps a little of its speed and slides to a stop on the ice.
const ICE_KEEP = 0.3 * MOMENTUM;
const ICE_DRAG = 1.3 / MOMENTUM;
// A punched kart leaves the ground and then slides without grip or steering. Walls still stop it.
export const PUNCH_SPEED = 86.4;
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
  return { x, y, z, yaw, vx: 0, vy: 0, vz: 0, speed: 0, corner: 0, bite: 1, thrown: 0, grounded: true, boostT: 0, orbitT: 0, starT: 0, iceT: 0, coldT: 0, slideT: 0, spin: 0, padCd: 0, pitch: 0, roll: 0, pitchV: 0, rollV: 0, dip: 0, hops: 0, climb: 0, climbY: 0, climbX: 0, climbZ: 0, hop: 0, hopY: 0 };
}

export function freezeKart(k, seconds) {
  k.iceT = seconds;
  k.boostT = k.speed = k.corner = k.drift = 0;
  k.vx *= ICE_KEEP;
  k.vz *= ICE_KEEP;
}

export function knockKart(k, vx, vy, vz) {
  k.climb = k.hop = 0;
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
// of the full lift, because the slope is in the way and the kart is dragged along it. Down the ramp there is
// no lift at all: the result is minus the slope, and the kart is thrown straight back along it.
const UPHILL = 0.4;
// How steeply the ground rises along x and along z where a kart stands at height y. Edges and steps do not count.
function slopeAt(k, y) {
  return [[1, 0], [0, 1]].map(([x, z]) => {
    const up = groundAt(k.x + x, k.z + z, k.y + 0.5) - y, down = y - groundAt(k.x - x, k.z - z, k.y + 0.5);
    return Math.abs(up - down) < 0.1 ? up : 0;
  });
}
export function onRamp(k, yaw = null) {
  const y = groundAt(k.x, k.z, k.y);
  if (k.y - y > 0.6) return 0;
  const lean = slopeAt(k, y);
  const steep = Math.hypot(...lean), along = yaw === null || !steep ? 0 : (Math.sin(yaw) * lean[0] + Math.cos(yaw) * lean[1]) / steep, up = Math.max(0, along);
  if (along < -0.5) return along * steep;
  return Math.min(1, steep / 0.25) * (1 - (1 - UPHILL) * up);
}
// Sent flying toward yaw, however it was moving before. power: 1 for the glove itself, less for a
// kart that another one was knocked into. ramp: a punch on a ramp goes upward, so the kart flies about
// 2.5 kart lengths high instead of half of one, and slower ahead to land about as far away. Below 0 it is
// a punch down a ramp, see onRamp.
export function punchKart(k, yaw, spin = 0, power = 1, ramp = 0) {
  const down = ramp < 0 ? -ramp : 0;
  if (down) ramp = 0;
  const ahead = PUNCH_SPEED * power * (1 - 0.35 * ramp);
  k.spin = spin;
  k.climb = k.hop = 0;
  k.vx = Math.sin(yaw) * ahead;
  k.vz = Math.cos(yaw) * ahead;
  k.vy = down ? -down * ahead : PUNCH_UP * power * (1 + ramp);
  k.grounded = down > 0; // it slides down on its wheels
  k.speed = k.corner = k.boostT = 0;
  k.slideT = PUNCH_SLIDE * (1 + 0.4 * ramp);
}

// What it costs a punched kart to slam into something. into: the speed it loses there, so a glancing hit
// costs less, but up to 37 degrees off square a wall counts in full. way: how far it has come, which takes the force out of it. Right after the punch a hard
// hit kills. From 40 units on hardly anything is left.
const CRASH = { square: 1.25, min: 12, kills: 0.85 * PUNCH_SPEED, near: 6, far: 40, rest: 0.05 };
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
  if (s.climb > 0) {
    // The end that hit the wall rides up it
    const lean = Math.min(0.85, Math.max(0, s.y - s.climbY) * 0.65), sy = Math.sin(s.yaw), cy = Math.cos(s.yaw);
    const to = { pitch: -lean * (s.climbX * sy + s.climbZ * cy), roll: 0.7 * lean * (s.climbX * cy - s.climbZ * sy) };
    for (const [a, w] of [['pitch', 'pitchV'], ['roll', 'rollV']]) {
      s[w] = (s[w] || 0) + ((to[a] - s[a]) * 260 - (s[w] || 0) * 28) * dt;
      s[a] = clamp(s[a] + s[w] * dt, -0.9, 0.9);
    }
    s.dip = (s.dip || 0) * Math.exp(-14 * dt);
    return;
  }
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
// Every hit follows one formula. What counts is the speed straight into the surface, whatever the angle: the
// tyres soak up most of a soft hit and little of a hard one, so its force grows from nothing without a
// threshold. The force lifts the wheels at that end, sends the kart up the wall and rolls it back.
// force: speed^2 / (speed + soak). tip: how fast the body tips. lift: how fast it goes up, high: at most this
// far, back: how fast it rolls off again
const HIT = { soak: 5, tip: 0.8, slope: 2.2, lift: 0.46, high: 2.5, back: 0.27 };
const hitForce = (speed) => speed * speed / (speed + HIT.soak);
// The same for a kart that is only seen from outside: v is how much its speed changed, up whether upward by a slope
export const seenHit = (tilt, x, z, v, up) => jolt(tilt, x, z, (up ? HIT.slope : HIT.tip) * hitForce(v));
// Tips the end of the body that hit something up. The springs bring it back down. (x, z) points at the thing.
function jolt(s, x, z, force) {
  const sy = Math.sin(s.yaw), cy = Math.cos(s.yaw);
  s.pitchV = (s.pitchV || 0) - force * (x * sy + z * cy);
  s.rollV = (s.rollV || 0) + 0.7 * force * (x * cy - z * sy);
}
// (x, z) is the speed the wall took and going the speed it came with. Along the wall it just keeps going, so a
// glancing hit carries it up less.
function hitWall(s, x, z, going) {
  const lost = Math.hypot(x, z);
  if (lost < 1e-6) return;
  const force = hitForce(lost), dx = x / lost, dz = z / lost, up = HIT.lift * force * Math.min(1, lost / going);
  jolt(s, dx, dz, HIT.tip * force);
  s.thrown = 1;
  const hit = { climb: force, climbX: dx, climbZ: dz };
  if (up < 1) { // not even a hand's breadth off the ground
    if (s.grounded) { // it only rolls off. The wheels keep turning, so a kart held against the wall still steers
      s.vx -= dx * HIT.back * force;
      s.vz -= dz * HIT.back * force;
    }
    return;
  }
  const most = Math.sqrt(2 * GRAVITY * Math.max(0, HIT.high - (s.y - groundAt(s.x, s.z, s.y))));
  Object.assign(s, hit, { climbY: s.y, grounded: false, vy: Math.max(s.vy, Math.min(most, up)) });
}
// A Spiky that drives up a ramp flies off its top with a part of the speed it climbed at. (x, z) is where it
// was a step ago. Returns that speed, or 0 when it is not leaving a ramp. A single step or lip is no ramp.
// A Spiky gets high, others that only go fast get low
const HOP = { min: 2.5, low: { keep: 0.6, most: 7 }, high: { keep: 1.1, most: 12.1 } };
const hopUp = (climb, { keep, most }) => (keep * climb < HOP.min ? 0 : Math.min(most, keep * climb));
function rampHop(s, x, z, ground) {
  const way = Math.hypot(s.x - x, s.z - z), v = Math.hypot(s.vx, s.vz);
  if (way < 1e-3) return 0;
  const dx = (s.x - x) / way, dz = (s.z - z) / way, at = (d) => groundAt(x - dx * d, z - dz * d, s.y);
  const from = at(0), slope = (from - at(2)) / 2;
  if (!(slope > 0.1) || Math.abs(from - at(1) - slope) > 0.03 || (ground - from) / way > slope * 0.98) return 0;
  return hopUp(slope * v, HOP.high);
}
// Anything faster than a kart drives by itself also flies when flat ground turns into a slope down. It leaves
// that slope as fast as it would leave the top of a ramp as steep, so it is in the air for as long.
function dropHop(s, x, z, ground) {
  const way = Math.hypot(s.x - x, s.z - z), v = Math.hypot(s.vx, s.vz);
  if (way < 1e-3) return 0;
  const dx = (s.x - x) / way, dz = (s.z - z) / way, at = (d) => groundAt(s.x + dx * d, s.z + dz * d, s.y);
  const slope = (ground - at(2)) / 2, from = groundAt(x, z, s.y);
  if (!(slope > 0.1 && slope < 1) || Math.abs(ground - at(1) - slope) > 0.03) return 0;
  if (Math.abs(from - groundAt(x - dx, z - dz, s.y)) > 0.03 || from - ground > slope * way + 0.03) return 0;
  const up = hopUp(slope * v, s.orbitT > 0 ? HOP.high : HOP.low);
  return up && up - slope * v;
}
// Back at the foot of the wall, it rolls away from it with a part of what it came with
function rollBack(s) {
  const back = Math.min(8, HIT.back * s.climb);
  s.vx -= s.climbX * back;
  s.vz -= s.climbZ * back;
  s.speed = s.vx * Math.sin(s.yaw) + s.vz * Math.cos(s.yaw);
  s.climb = 0;
}

// A kart on a slope is pulled down it. It rolls freely the way its wheels point and slips a little sideways.
// The motor is stronger than that, so it only takes longer to get going uphill.
const ROLL = 0.9, SLIP = 0.35, ROLL_DRAG = 2.5;
const FROSTBITE = 0.55; // how fast a kart still goes with it. Only the Randomizer has it.
// inp: { throttle: -1..1, steer: -1..1 (positive = right) }
// Returns 'jump' / 'boostpad' / 'land' when something notable happens, else null.
// crashed is told how hard a punched kart hits a wall.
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
  const cold = s.coldT > 0;
  if (cold) s.coldT = Math.max(0, s.coldT - dt);
  const multiplier = (star ? STAR_MULTIPLIER : spiky ? SPIKY_MULTIPLIER : 1) * (cold ? FROSTBITE : 1);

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
  const [leanX, leanZ] = s.grounded && !sliding ? slopeAt(s, s.y) : [0, 0], sloped = Math.hypot(leanX, leanZ) > 0.05;
  if (frozen) {
    s.iceT = Math.max(0, s.iceT - dt);
    s.speed = 0;
    if (s.grounded) {
      const keep = Math.hypot(s.vx, s.vz) < 0.3 ? 0 : Math.exp(-ICE_DRAG * dt);
      s.vx *= keep;
      s.vz *= keep;
      if (sloped) { s.vx -= leanX * GRAVITY * dt; s.vz -= leanZ * GRAVITY * dt; }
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
    // Driven against the way it still rolls, forward or back, the wheels are busy braking and steer less.
    // Not when a wall threw it back: the driver did not ask for that and needs the wheel to get away.
    const against = inp.throttle * (s.vx * Math.sin(s.yaw) + s.vz * Math.cos(s.yaw));
    if (against >= 0) s.thrown = 0;
    const braking = !s.thrown && against < -0.5 * Math.abs(inp.throttle);
    const wheel = inp.steer * (braking ? BRAKE_STEER : 1);
    const unwinding = s.corner * wheel < 0 || Math.abs(wheel) < Math.abs(s.corner);
    s.corner = approach(s.corner, wheel, (unwinding ? 7 : 3.8) * dt);
    const tightness = s.corner * s.corner;
    const limit = MAX_SPEED * multiplier;
    const cornerLimit = limit - (limit - CORNER_SPEED * multiplier) * tightness;
    if (!boosting) target = clamp(target, -cornerLimit, cornerLimit);
    let rate;
    if (boosting) rate = 43;
    else if (!inp.throttle) rate = sloped ? ROLL_DRAG : COAST_DRAG;
    else if (s.speed * target < 0) rate = 40 / MOMENTUM / PACE;
    else if (Math.abs(s.speed) > cornerLimit) rate = 30 / MOMENTUM / PACE * multiplier;
    else rate = ACCELERATION * multiplier;
    if (sloped && !boosting) s.speed -= (leanX * Math.sin(s.yaw) + leanZ * Math.cos(s.yaw)) * GRAVITY * ROLL * dt;
    s.speed = approach(s.speed, target, rate * dt);

    const coasting = !boosting && !inp.throttle;
    const turn = coasting ? 2.2 : CORNER_RATE;
    const full = coasting ? 9 : 7; // the speed from which it turns at the full rate
    // When the driver changes direction the wheels do so first and the kart rolls on for a while. It keeps
    // steering the way it rolls, and then turns the other way only as fast as it gets going.
    const rolling = s.vx * Math.sin(s.yaw) + s.vz * Math.cos(s.yaw), turning = Math.abs(rolling) > 0.5 && (s.speed * rolling < 0 || inp.throttle * rolling < 0);
    s.bite = s.thrown ? 1 : turning ? Math.min(1, Math.abs(rolling) / full) : Math.min(1, s.bite + BITE * dt);
    s.yaw -= s.corner * turn * clamp((turning ? rolling : s.speed) / full, -s.bite, s.bite) * dt;

    // The tail breaks loose as the wheels reach full lock, and grip returns as
    // they straighten. Small corrections stay precise and exits do not fishtail.
    const grip = GRIP - (GRIP - SLIDE_GRIP) * tightness;
    const k = 1 - Math.exp(-grip * dt);
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
    // Forward it follows the wheels at once. Sideways, and when they slow down, it keeps sliding.
    const along = s.vx * fx + s.vz * fz, pull = inp.throttle && Math.abs(s.speed) > Math.abs(along) && s.speed * along >= 0;
    // At full lock this is no quicker than the slide, or a held turn would get faster and wider.
    const ahead = (pull ? PULL : GRIP) / PACE;
    const gain = (s.speed - along) * (1 - Math.exp(-(ahead - (ahead - SLIDE_GRIP) * tightness) * dt));
    s.vx += fx * gain - (s.vx - fx * along) * k;
    s.vz += fz * gain - (s.vz - fz * along) * k;
    // Allow sideways momentum through the turn, then roll to a definite stop.
    if (coasting && !sloped) {
      const speed = Math.hypot(s.vx, s.vz);
      const cap = Math.abs(s.speed) * 1.08;
      if (speed > cap) {
        s.vx *= cap / speed;
        s.vz *= cap / speed;
      }
    }
    if (sloped) {
      const side = (leanX * fz - leanZ * fx) * GRAVITY * SLIP * dt;
      s.vx -= fz * side;
      s.vz += fx * side;
    }
  } else if (!sliding) { // after a punch the driver cannot steer against the turn
    s.yaw -= inp.steer * (s.speed < 0 ? -1.4 : 1.4) * dt; // the same way round as when it left the ground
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
  // On its way up a wall and back down, a kart collides as if it was still at the wall's foot, and off
  // a ramp as if it was still at the ramp's top, so neither takes it over a rail
  const height = s.y;
  if (s.climb) s.y = Math.min(s.y, s.climbY);
  else if (s.hop) s.y = Math.min(s.y, s.hopY);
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
    const touch = sliding && touchPoint(s), { vx, vz } = s, speed = Math.hypot(vx, vz) || 1;
    separateKart(s, true, overlapping ? EASE : Infinity);
    // A punched kart slams into it and drops, or skids along it, also later on while it is still faster than any kart drives
    if (!frozen && !sliding && !s.climb && speed < BOOST_SPEED * 1.1) hitWall(s, vx - s.vx, vz - s.vz, speed);
    if (touch) {
      const lost = Math.hypot(s.vx - vx, s.vz - vz);
      if (lost > 0.5) { bumpSpin(s, touch, s.vx - vx, s.vz - vz, lost); crashed?.(Math.min(speed, CRASH.square * lost)); }
      else bumpSpin(s, touch, s.x - nx, s.z - nz, 0);
    }
    // A punched kart that clips a corner waits there for a step instead of hopping around it
    const hop = sliding && Math.hypot(s.x - oldX, s.z - oldZ) > Math.hypot(nx - oldX, nz - oldZ) + 0.3;
    if (!overlapping && (hop || blocked(s.x, s.z, s.y, s.yaw))) { s.x = oldX; s.z = oldZ; }
  }

  if (s.climb) {
    // The ground may rise along the wall. Past its end the kart simply falls.
    s.climbY = Math.max(s.climbY, groundAt(s.x, s.z, s.y));
    s.y = Math.max(height, s.y);
  } else if (s.hop) {
    s.hopY = Math.max(s.hopY, groundAt(s.x, s.z, s.y));
    s.y = Math.max(height, s.y);
  }

  // Vertical
  if (s.grounded) {
    // Up to the balance point an edge still carries the kart, driving or parked.
    // Whatever speed is left at that point takes it over.
    const g = ledge ?? supportAt(s.x, s.y, s.z);
    if (g > -Infinity && s.y - g < 0.9) {
      const free = !frozen && !sliding, fast = Math.hypot(s.vx, s.vz) > MAX_SPEED * 1.1;
      const hop = (free && spiky && rampHop(s, oldX, oldZ, g)) || (free && (spiky || fast) && dropHop(s, oldX, oldZ, g)) || 0;
      const vy = hop || clamp((g - s.y) / dt, -4, 12);
      if (free && !hop && ledge === null && vy > s.vy) { // the ground turned up under the nose
        const v = Math.hypot(s.vx, s.vz);
        if (v > 1e-3) jolt(s, s.vx / v, s.vz / v, HIT.slope * hitForce(Math.min(vy - s.vy, v * 0.6)));
      }
      s.vy = vy;
      s.y = g;
      if (hop) Object.assign(s, { grounded: false, hop: 1, hopY: g });
      if (hop) s.y += Math.max(0, (GRAVITY * dt - hop) * dt + 0.02); // onto a slope down it is already this far along the slope, so it must not land in this very step
    } else {
      s.grounded = false;
    }
  }
  if (!s.grounded) {
    const prevY = s.y;
    s.vy -= GRAVITY * dt;
    s.y += s.vy * dt;
    if (!s.hop) slideOff(s, 13 * dt);
    const g = groundAt(s.x, s.z, prevY);
    if (g > -Infinity && s.y <= g && s.vy <= 0) {
      s.y = g;
      s.vy = 0;
      s.grounded = true;
      s.speed = s.vx * Math.sin(s.yaw) + s.vz * Math.cos(s.yaw);
      ev = 'land';
      s.hop = 0;
      if (s.climb) rollBack(s);
    }
  }

  if (!s.climb && blocked(s.x, s.z, s.y, s.yaw)) separateKart(s, false, EASE);

  tiltKart(s, dt);

  // Pads
  if ((s.grounded || s.hop) && s.padCd <= 0) {
    // A jump pad also catches a kart that flies over it from a ramp, or it would miss the jump and fall
    const low = s.hop ? groundAt(s.x, s.z, s.y) : s.y, p = s.y - low < 4 ? padAt(s.x, s.z, low) : null;
    if (p && (s.grounded || p.type === 'jump')) {
      if (p.type === 'jump') {
        s.vy = JUMP_VY;
        s.vx = p.dx * JUMP_SPEED;
        s.vz = p.dz * JUMP_SPEED;
        s.yaw = Math.atan2(p.dx, p.dz);
        s.speed = JUMP_SPEED;
        s.grounded = false;
        s.hop = 0;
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

// Push kart s out of the others (each others[i] has x, y, z and, when it moves, vx and vz). They weigh the
// same, so in a bump the speed between them is shared: whoever drives into someone shoves them away and is
// held back. That takes an impact: below BUMP.soft the other kart is just in the way, and only from BUMP.full on
// is the speed shared evenly. Each kart works out its own part, with the speeds from before the bump.
const BUMP = { soft: 4, full: 16, bounce: 0.5 };
export function collideKarts(s, others) {
  const min = 2.5, near = min + 0.05; // still a bump when the other kart already made room
  for (const o of others) {
    if (o === s) continue;
    if (Math.abs(s.y - o.y) > 1.6) continue;
    const dx = s.x - o.x, dz = s.z - o.z;
    const d2 = dx * dx + dz * dz;
    if (d2 >= near * near || d2 < 1e-6) continue;
    const d = Math.sqrt(d2);
    const nx = dx / d, nz = dz / d;
    const vn = (s.vx - (o.vx || 0)) * nx + (s.vz - (o.vz || 0)) * nz;
    // How hard they meet, and s's part of it: whoever drives into the other takes what is not passed on
    const force = clamp((-vn - BUMP.soft) / (BUMP.full - BUMP.soft), 0, 1);
    const drives = -(s.vx * nx + s.vz * nz), driven = (o.vx || 0) * nx + (o.vz || 0) * nz;
    const part = vn < 0 ? 0.5 + 0.5 * (1 - force) * clamp((drives - driven) / -vn, -1, 1) : 0.5;
    const push = Math.max(0, min - d) * Math.min(1, 2 * part);
    // Straight apart, or along a wall that is in the way
    for (const [tx, tz] of [[s.x + nx * push, s.z + nz * push], [s.x + nx * push, s.z], [s.x, s.z + nz * push]]) {
      if (blocked(tx, tz, s.y, s.yaw)) continue;
      s.x = tx;
      s.z = tz;
      break;
    }
    if (vn < 0) {
      const shove = -vn * (1 + BUMP.bounce * force) * part;
      s.vx += shove * nx;
      s.vz += shove * nz;
      s.speed += shove * (nx * Math.sin(s.yaw) + nz * Math.cos(s.yaw));
    }
  }
}

// All karts at once, one after the other. Each meets the others where they stand by then, with
// the speeds everyone had before the first bump. bumps(a, b): do these two karts touch at all?
export function collideAll(karts, bumps) {
  const before = karts.map(({ vx, vz }) => ({ vx, vz }));
  karts.forEach((s, i) => collideKarts(s, karts.map(({ x, y, z }, j) => ({ x, y, z, ...before[j] }))
    .filter((_, j) => j !== i && bumps(s, karts[j]))));
}
