// Shared by the equipment display, bots and authoritative simulation.
// count is the number of volleys, rounds, drops or seconds shown in the badge.
// A single activation with multiple simultaneous projectiles has no badge.
import { groundAt, solidAt } from './map.js';

export const WEAPONS = {
  heavy:   { family: 'shot', count: 1, weight: 2, label: 'Nuke', unit: 'Wide blast' },
  rocket:  { family: 'shot', count: 1, weight: 3, label: 'Rockets', unit: 'Three in parallel' },
  frost:   { family: 'shot', count: 1, weight: 2, label: 'Snowball Blaster', unit: 'Freeze, then ram' },
  burst:   { family: 'seq', count: 9, weight: 3, label: 'Bullets', unit: 'Steer the burst' },
  minigun: { family: 'seq', count: 175, weight: 2, label: 'Machine Gun', unit: 'Auto-targets nearby karts' },
  mine:    { family: 'seq', count: 3, weight: 2, label: 'Mines', unit: 'Drop behind you' },
  orbit:   { family: 'seq', count: 6, weight: 2, label: 'Spiky-Go-Round', unit: 'Ram opponents' },
  sticky:  { family: 'lob', count: 1, weight: 2, label: 'Lob-Grenuke', unit: 'Hold to aim · auto at full power', autoAt: 0.8 },
  cannon:  { family: 'lob', count: 1, weight: 2, label: 'Cannonballs', unit: 'Hold for range · steer to spread' },
  shield:  { family: 'seq', count: 5, weight: 1, label: 'Invincibility', unit: 'Ram opponents' },
};
export const WEAPON_LIST = Object.keys(WEAPONS);
export const MAX_HP = 100;
export const LOB_GRAVITY = 36;

// Direct hits and area damage are separate. Speeds and distances use arena units.
export const PROJ = {
  bullet: { speed: 100, grav: 0, life: 1.25, r: 1.5, dmg: 7, blast: 0 },
  rocket: { speed: 82, grav: 0, life: 5, r: 1.7, dmg: 50, splash: 25, blast: 4.5 },
  heavy:  { speed: 55, grav: 0, life: 7, r: 2.1, dmg: MAX_HP, splash: 50, blast: 10 },
  frost:  { speed: 66, grav: 0, life: 0.55, r: 1.9, dmg: 10, blast: 0, freeze: 3000 },
  shell:  { grav: LOB_GRAVITY, life: 4, r: 1.8, dmg: 40, splash: 40, blast: 7.6 },
  sticky: { grav: LOB_GRAVITY, life: 4, r: 1.6, dmg: MAX_HP, splash: MAX_HP, blast: 12, stick: true },
};
export const MINE = { dmg: MAX_HP, splash: 50, blast: 5 };
export const PROJ_KINDS = Object.keys(PROJ);

export const CHARGE_FULL = 1.2;
export const chargePower = (heldS, weapon) => Math.min(1, Math.max(0, heldS / (WEAPONS[weapon]?.autoAt ?? CHARGE_FULL)));

// Same range from a moving or stationary kart. A tap drops the volley close
// to the muzzle. Each subsequent ball uses the kart's current pose.
export function lobLaunch(k, power) {
  const fx = Math.sin(k.yaw), fz = Math.cos(k.yaw);
  const h = 12 + 40 * power;
  return {
    x: k.x + fx * 1.9, y: k.y + 2.15, z: k.z + fz * 1.9,
    vx: fx * h, vy: 9 + 16 * power, vz: fz * h,
  };
}

export function lobRange(power) {
  const { y, z, vy, vz } = lobLaunch({ x: 0, y: 0, z: 0, yaw: 0 }, power);
  return z + vz * (vy + Math.sqrt(vy * vy + 2 * LOB_GRAVITY * y)) / LOB_GRAVITY;
}

export function advanceProjectile(s, gravity, dt) {
  s.x += s.vx * dt;
  s.y += (s.vy - gravity * dt / 2) * dt;
  s.z += s.vz * dt;
  s.vy -= gravity * dt;
}

export function hitsTerrain(s, previousY) {
  return solidAt(s.x, s.y, s.z) || s.y <= groundAt(s.x, s.z, previousY);
}

export function lobPath(k, power) {
  const s = lobLaunch(k, power);
  const pts = [];
  for (let i = 0; i < 360; i++) {
    const y = s.y;
    advanceProjectile(s, LOB_GRAVITY, 1 / 90);
    pts.push([s.x, s.y, s.z]);
    if (hitsTerrain(s, y) || s.y < -20) break;
  }
  return pts;
}

export const SEQ = {
  burstGap: 200,
  minigunRate: 50,
  minigunStartup: 150,
  minigunRange: 35,
  mineGap: 200,
  orbitMs: WEAPONS.orbit.count * 1000,
  orbitBalls: 5,
  orbitRadius: 2.7,
  orbitSpin: 4.2,
  cannonBalls: 4,
  cannonGap: 150,
};

export function orbitBall(x, y, z, elapsedMs, i) {
  const a = (elapsedMs / 1000) * SEQ.orbitSpin + (i * Math.PI * 2) / SEQ.orbitBalls;
  return { x: x + Math.sin(a) * SEQ.orbitRadius, y: y + 0.8, z: z + Math.cos(a) * SEQ.orbitRadius };
}
