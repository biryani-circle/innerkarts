// What is left of a smashed kart. It pops into the air, tumbles onto its side or
// roof, and can be shoved around until it fades. Every client runs its own copy:
// wrecks never block a shot or slow a driver, so they need no server state.
import { groundAt, blocked, separateKart, KILL_Y } from '../../shared/map.js';

export const WRECK_SECONDS = 6;
const FADE = 1,
  GRAVITY = 30,
  REACH = 2.4; // how close a kart gets before it pushes

// Height of the middle of the kart above the ground when it rests at this roll
export const restHeight = (roll) => {
  const c = Math.cos(roll);
  return Math.abs(Math.sin(roll)) * 1.3 + (c > 0 ? c * 0.75 : -c * 1.45);
};
// Settle on a side or on the roof. Landing back on the wheels tips it over again.
function restingRoll(roll, spin) {
  const quarter = Math.PI / 2, n = Math.round(roll / quarter);
  return (n % 4 === 0 ? n + (Math.sign(spin) || 1) : n) * quarter;
}

// up: how fast it is thrown into the air
export function newWreck({ x, y, z, yaw, vx = 0, vz = 0, up = 13 }, seed = 0) {
  const side = seed % 2 ? 1 : -1;
  return { x, y, z, yaw, vx: vx * 0.55, vz: vz * 0.55, vy: up, roll: 0, spin: side * (4.4 + (seed % 5) * 0.45), turn: side * 1.3,
    pitch: 0, age: 0, grounded: false };
}

export function stepWreck(w, karts, dt) {
  w.age += dt;
  const before = { x: w.x, y: w.y, z: w.z };
  for (const k of karts) {
    const dx = w.x - k.x, dz = w.z - k.z, d = Math.hypot(dx, dz);
    if (d >= REACH || d < 1e-3 || Math.abs(w.y - k.y) > 1.8) continue;
    const nx = dx / d, nz = dz / d, out = REACH - d;
    if (!blocked(w.x + nx * out, w.z + nz * out, w.y)) { w.x += nx * out; w.z += nz * out; }
    const into = (k.vx - w.vx) * nx + (k.vz - w.vz) * nz;
    if (into <= 0.5) continue;
    w.vx += nx * into * 1.1;
    w.vz += nz * into * 1.1;
    w.turn += (k.vx * nz - k.vz * nx) * 0.12;
    if (into > 9 && w.grounded) { // a hard ram knocks it over once more
      w.vy = Math.min(8, into * 0.35);
      w.spin = Math.sign(w.spin || 1) * 4.5;
      w.grounded = false;
    }
  }
  for (const [axis, v] of [['x', 'vx'], ['z', 'vz']]) {
    const next = { x: w.x, z: w.z };
    next[axis] += w[v] * dt;
    if (blocked(next.x, next.z, w.y)) w[v] *= -0.45;
    else w[axis] = next[axis];
  }
  const floor = groundAt(w.x, w.z, w.y);
  w.vy -= GRAVITY * dt;
  // A roof above stops the jump, so a wreck in the tunnel stays in the tunnel.
  if (w.vy > 0 && blocked(w.x, w.z, w.y + w.vy * dt)) w.vy = 0;
  w.y += w.vy * dt;
  if (w.y <= floor) {
    w.y = floor;
    if (!w.grounded && w.vy < -7) w.vy *= -0.28;
    else { w.vy = 0; w.grounded = true; }
  } else if (w.y > floor + 0.7) w.grounded = false;
  // Falling past the top of a wall can leave it half inside. Ease it out of the nearest side.
  if (blocked(w.x, w.z, w.y)) {
    separateKart(w);
    if (blocked(w.x, w.z, w.y)) Object.assign(w, before, { vx: 0, vz: 0 });
  }
  w.yaw += w.turn * dt;
  if (w.grounded) {
    const drag = Math.exp(-2.4 * dt), rest = restingRoll(w.roll, w.spin);
    w.vx *= drag; w.vz *= drag; w.turn *= drag;
    w.roll += (rest - w.roll) * Math.min(1, dt * 9);
  } else w.roll += w.spin * dt;
  return w.age < WRECK_SECONDS && w.y > KILL_Y;
}

export const wreckOpacity = (w) => Math.min(1, (WRECK_SECONDS - w.age) / FADE);
