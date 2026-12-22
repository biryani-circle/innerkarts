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
  sticky:  { family: 'lob', count: 1, weight: 4, label: 'Lob-Grenuke', unit: 'Hold to aim · auto at full power', autoAt: 0.56, reach: 0.52 },
  cannon:  { family: 'lob', count: 1, weight: 6, label: 'Cannonballs', unit: 'Hold for range · steer to spread' },
  shield:  { family: 'seq', secret: true, count: 5, weight: 1, label: 'Invincibility', unit: 'Ram opponents' },
  decoy:   { family: 'shot', secret: true, count: 1, weight: 1, label: 'Fake Loot Box', unit: 'Drop behind you' },
  sentry:  { family: 'lob', count: 1, weight: 2, label: 'Lob Sentry', unit: 'Hold for range · guards the spot' },
};
export const WEAPON_LIST = Object.keys(WEAPONS);
export const MAX_HP = 100;
// Lobs fly the same arc 35% faster: velocity scales by the pace, gravity by its square.
export const LOB_PACE = 1.35;
export const LOB_GRAVITY = 36 * LOB_PACE ** 2;
// Lob-Grenuke and cannon share one blast, 1.4 kart lengths from the body.
// Anything within core dies, then damage falls to a fifth of a kart's health at the edge.
export const KART_LENGTH = 4.42;
export const BLAST_RADIUS = Math.round(KART_LENGTH * 1.4 * 10) / 10;
const BLAST = { blast: BLAST_RADIUS, core: 1, splash: [MAX_HP, MAX_HP * 0.2], fromBody: true };
// The Nuke reaches twice as far. falloff bends the drop: 1 is even, higher loses most of it early.
const NUKE_BLAST = { ...BLAST, blast: BLAST_RADIUS * 2, falloff: 3 };

// Direct hits and area damage are separate. splash is [close, at the blast edge].
// Speeds and distances use arena units.
export const PROJ = {
  bullet: { speed: 100, grav: 0, life: 1.25, r: 1.5, dmg: 7, blast: 0 },
  rocket: { speed: 82, grav: 0, life: 5, r: 1.7, dmg: 50, splash: [25, 10], blast: 4.5 },
  heavy:  { speed: 45, grav: 0, life: 7, r: 2.1, dmg: MAX_HP, ...NUKE_BLAST, wreck: true },
  frost:  { speed: 52, grav: 0, life: 1.4, r: 1.9, dmg: 7, blast: 0, freeze: 3000 },
  shell:  { grav: LOB_GRAVITY, life: 4, r: 1.8, dmg: MAX_HP, ...BLAST },
  sticky: { grav: LOB_GRAVITY, life: 4, r: 1.6, dmg: MAX_HP, ...BLAST, stick: true, wreck: true },
  sentry: { grav: LOB_GRAVITY, life: 4, r: 0, dmg: 0, blast: 0 },
};
// Browsers draw other karts this far in the past, so there is always a later
// position to move them toward. Shots are judged against what the shooter saw.
export const VIEW_DELAY_MS = 66;
// A shot starts in the shooter's browser at once. The server catches it up by the
// time the message took, up to this limit, so both agree on where it is.
export const MAX_CATCH_UP_MS = 300;
// The mine is 0.38 of a kart wide, as recorded. It goes off when a kart touches it.
export const MINE = { dmg: MAX_HP, splash: [40, 20], blast: 5, r: 0.5 };
export const DECOY = { dmg: MAX_HP, splash: [5, 2], blast: 5 };
// A kart wrecked by a Nuke or Lob-Grenuke explodes and takes nearby teammates with it.
export const WRECK = { dmg: MAX_HP, splash: [MAX_HP, MAX_HP], blast: 4.5, wreck: true };
export const STICKY = { fuseMs: 1200 }; // counted from the landing
export const TRAP_ARM_MS = 200;
// Hovers where the ball lands and tracks the nearest visible enemy.
export const SENTRY = { lifeMs: 10000, startMs: 500, rate: 30, range: 30, height: 2.6 };
export const PROJ_KINDS = Object.keys(PROJ);

export const CHARGE_FULL = 0.84;
export const chargeFraction = (heldS, weapon) => Math.min(1, Math.max(0, heldS / (WEAPONS[weapon]?.autoAt ?? CHARGE_FULL)));
// The Lob-Grenuke has the shortest reach, a little under half the cannon's.
export const chargePower = (heldS, weapon) => chargeFraction(heldS, weapon) * (WEAPONS[weapon]?.reach ?? 1);

// The throw keeps the kart's own velocity, so a moving kart cannot outrun its shot.
// A tap drops the volley close to the muzzle. Each subsequent ball uses the kart's current pose.
export function lobLaunch(k, power) {
  const fx = Math.sin(k.yaw), fz = Math.cos(k.yaw);
  const h = (12 + 40 * power) * LOB_PACE;
  return {
    x: k.x + fx * 1.9, y: k.y + 2.15, z: k.z + fz * 1.9,
    vx: fx * h + (k.vx || 0), vy: (9 + 16 * power) * LOB_PACE, vz: fz * h + (k.vz || 0),
  };
}

export function lobTime(power) {
  const { y, vy } = lobLaunch({ x: 0, y: 0, z: 0, yaw: 0 }, power);
  return (vy + Math.sqrt(vy * vy + 2 * LOB_GRAVITY * y)) / LOB_GRAVITY;
}

// From a standing kart
export function lobRange(power) {
  const { z, vz } = lobLaunch({ x: 0, y: 0, z: 0, yaw: 0 }, power);
  return z + vz * lobTime(power);
}

// Every projectile of one straight shot: muzzle position and velocity.
// Shared so the browser can draw it before the server answers.
export function shotLaunch(k, kind) {
  const fx = Math.sin(k.yaw), fz = Math.cos(k.yaw);
  const at = (ahead, side, angle, up) => {
    const dx = Math.sin(k.yaw + angle), dz = Math.cos(k.yaw + angle);
    // The kart's forward speed carries over, never its reverse speed
    const speed = PROJ[kind].speed + Math.max(0, (k.vx || 0) * dx + (k.vz || 0) * dz);
    return { x: k.x + fx * ahead + fz * side, y: k.y + up, z: k.z + fz * ahead - fx * side, vx: dx * speed, vy: 0, vz: dz * speed };
  };
  if (kind === 'heavy') return [at(2.4, 0, 0, 1)];
  if (kind === 'rocket') return [-1.4, 0, 1.4].map((side) => at(2.2, side, side * 0.016, 0.9)); // drift apart
  if (kind === 'frost') return [-0.07, 0, 0.07].map((a) => at(2.2, 0, a, 0.9));
  return [-0.55, 0, 0.55].map((side) => at(2, side, side * 0.025, 0.9)); // bullet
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
  minigunRange: 40,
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
