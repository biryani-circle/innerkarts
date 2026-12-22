// Arcade kart physics shared by the client prediction and authoritative server.
import { ARENA, groundAt, blocked, separateKart, padAt } from './map.js';

export const MAX_SPEED = ARENA === 'showdown' ? 32 : 24;
const PACE = MAX_SPEED / 24;
export const BOOST_SPEED = MAX_SPEED * 1.5;
export const REVERSE_SPEED = MAX_SPEED;
export const SPIKY_MULTIPLIER = 1.25;
export const GRAVITY = 34;
export const JUMP_VY = 15;
export const JUMP_SPEED = 30;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const approach = (v, t, d) => (v < t ? Math.min(t, v + d) : Math.max(t, v - d));

export function newKart(x, y, z, yaw) {
  return { x, y, z, yaw, vx: 0, vy: 0, vz: 0, speed: 0, grounded: true, boostT: 0, orbitT: 0, padCd: 0 };
}

// inp: { throttle: -1..1, steer: -1..1 (positive = right), drift: bool }
// Returns 'jump' / 'boostpad' / 'land' when something notable happens, else null.
export function stepKart(s, inp, dt) {
  let ev = null;
  if (s.boostT > 0) s.boostT = Math.max(0, s.boostT - dt);
  if (s.padCd > 0) s.padCd -= dt;
  const boosting = s.boostT > 0;
  // This timer travels with the authoritative kart so prediction replays the same speed cap.
  const spiky = s.orbitT > 0;
  if (spiky) s.orbitT = Math.max(0, s.orbitT - dt);
  const multiplier = spiky ? SPIKY_MULTIPLIER : 1;

  if (s.grounded) {
    let target = 0;
    if (boosting) target = BOOST_SPEED;
    else target = (inp.throttle < 0 ? REVERSE_SPEED : MAX_SPEED) * multiplier * inp.throttle;
    let rate;
    if (boosting) rate = 60;
    else if (inp.throttle === 0) rate = 14;
    else if (s.speed * target < 0) rate = 50;
    else rate = Math.abs(s.speed) > MAX_SPEED * multiplier ? 20 : 30 * multiplier;
    s.speed = approach(s.speed, target, rate * PACE * dt);

    const tf = clamp(s.speed / 7, -1, 1);
    const turn = (inp.drift ? 3.0 : 2.3) * (1 - 0.25 * Math.min(1, Math.abs(s.speed) / BOOST_SPEED));
    s.yaw -= inp.steer * turn * tf * dt;

    const grip = inp.drift ? 2.5 : 9;
    const k = 1 - Math.exp(-grip * dt);
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
    s.vx += (fx * s.speed - s.vx) * k;
    s.vz += (fz * s.speed - s.vz) * k;
  } else {
    s.yaw -= inp.steer * 1.4 * dt;
  }

  // Horizontal move, axis-separated so karts slide along walls
  const nx = s.x + s.vx * dt, nz = s.z + s.vz * dt;
  if (!blocked(nx, s.z, s.y)) s.x = nx; else { s.vx *= -0.2; s.speed *= 0.6; }
  if (!blocked(s.x, nz, s.y)) s.z = nz; else { s.vz *= -0.2; s.speed *= 0.6; }

  // Vertical
  if (s.grounded) {
    const g = groundAt(s.x, s.z, s.y);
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
    const g = groundAt(s.x, s.z, prevY);
    if (g > -Infinity && s.y <= g && s.vy <= 0) {
      s.y = g;
      s.vy = 0;
      s.grounded = true;
      s.speed = s.vx * Math.sin(s.yaw) + s.vz * Math.cos(s.yaw);
      ev = 'land';
    }
  }

  if (blocked(s.x, s.z, s.y)) separateKart(s);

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
    const tx = s.x + nx * push, tz = s.z + nz * push;
    if (!blocked(tx, tz, s.y)) { s.x = tx; s.z = tz; }
    const vn = s.vx * nx + s.vz * nz;
    if (vn < 0) {
      s.vx -= vn * nx * 1.2;
      s.vz -= vn * nz * 1.2;
      s.speed *= 0.85;
    }
  }
}
