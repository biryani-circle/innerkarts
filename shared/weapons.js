// Shared by the equipment display, bots and authoritative simulation.
// count is the number of volleys, rounds, drops or seconds shown in the badge.
// Opponents cannot see a secret pickup on the kart until it is used.
// weight follows the wiki's rarity: common 6, uncommon 4, rare 2, very rare 1.
// A single activation with multiple simultaneous projectiles has no badge.
import { groundAt, solidAt } from './map.js';

export const WEAPONS = {
  heavy:   { family: 'shot', count: 1, weight: 4, label: 'Nuke', unit: 'Wide blast' },
  rocket:  { family: 'shot', count: 1, weight: 6, label: 'Rockets', unit: 'Spread out over distance' },
  frost:   { family: 'shot', count: 1, weight: 4, label: 'Snowball Blaster', unit: 'Freeze, then ram' },
  burst:   { family: 'seq', count: 9, weight: 6, label: 'Bullets', unit: 'Steer the burst' },
  minigun: { family: 'seq', count: 175, weight: 6, label: 'Machine Gun', unit: 'Auto-targets nearby karts' },
  mine:    { family: 'seq', secret: true, count: 3, weight: 4, label: 'Mines', unit: 'Drop behind you' },
  orbit:   { family: 'seq', secret: true, count: 6, weight: 2, label: 'Spiky-Go-Round', unit: 'Ram opponents' },
  sticky:  { family: 'lob', count: 1, weight: 4, label: 'Lob-Grenuke', unit: 'Hold to aim · auto at full power', autoAt: 0.8, reach: 0.52 },
  cannon:  { family: 'lob', count: 1, weight: 6, label: 'Cannonballs', unit: 'Hold for range · steer to spread' },
  shield:  { family: 'seq', secret: true, count: 5, weight: 1, label: 'Invincibility', unit: 'Ram opponents' },
  decoy:   { family: 'shot', secret: true, count: 1, weight: 1, label: 'Fake Loot Box', unit: 'Drop behind you' },
  sentry:  { family: 'lob', count: 1, weight: 2, label: 'Lob Sentry', unit: 'Hold for range · guards the spot' },
};
export const WEAPON_LIST = Object.keys(WEAPONS);
export const MAX_HP = 100;
export const LOB_GRAVITY = 36;

// Direct hits and area damage are separate. splash is [close, at the blast edge].
// Speeds and distances use arena units.
export const PROJ = {
  bullet: { speed: 100, grav: 0, life: 1.25, r: 1.5, dmg: 7, blast: 0 },
  rocket: { speed: 82, grav: 0, life: 5, r: 1.7, dmg: 50, splash: [25, 10], blast: 4.5 },
  heavy:  { speed: 45, grav: 0, life: 7, r: 2.1, dmg: MAX_HP, splash: [50, 10], blast: 10, wreck: true },
  frost:  { speed: 52, grav: 0, life: 1.4, r: 1.9, dmg: 7, blast: 0, freeze: 3000 },
  shell:  { grav: LOB_GRAVITY, life: 4, r: 1.8, dmg: MAX_HP, splash: [45, 9], blast: 7.6 },
  sticky: { grav: LOB_GRAVITY, life: 4, r: 1.6, dmg: MAX_HP, splash: [80, 16], blast: 10, stick: true, core: 2.5, wreck: true },
  sentry: { grav: LOB_GRAVITY, life: 4, r: 0, dmg: 0, blast: 0 },
};
// Browsers draw other karts this far in the past, so there is always a later
// position to move them toward. Shots are judged against what the shooter saw.
export const VIEW_DELAY_MS = 80;
// The mine is 0.38 of a kart wide, as recorded. It goes off when a kart touches it.
export const MINE = { dmg: MAX_HP, splash: [40, 20], blast: 5, r: 0.5 };
export const DECOY = { dmg: MAX_HP, splash: [5, 2], blast: 5 };
// A kart wrecked by a Nuke or Lob-Grenuke explodes and takes nearby teammates with it.
export const WRECK = { dmg: MAX_HP, splash: [MAX_HP, MAX_HP], blast: 4.5, wreck: true };
export const STICKY = { armMs: 400, fuseMs: 3000, alarmMs: 250, trigger: 4.5 };
export const TRAP_ARM_MS = 200;
// Hovers where the ball lands and tracks the nearest visible enemy.
export const SENTRY = { lifeMs: 10000, startMs: 500, rate: 30, range: 30, height: 2.6 };
export const PROJ_KINDS = Object.keys(PROJ);

export const CHARGE_FULL = 1.2;
export const chargeFraction = (heldS, weapon) => Math.min(1, Math.max(0, heldS / (WEAPONS[weapon]?.autoAt ?? CHARGE_FULL)));
// The Lob-Grenuke has the shortest reach, a little under half the cannon's.
export const chargePower = (heldS, weapon) => chargeFraction(heldS, weapon) * (WEAPONS[weapon]?.reach ?? 1);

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
