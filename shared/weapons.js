// Shared item registry: the server runs the behaviour, the client uses the same table for
// HUD text and for the lob preview, so the dotted arc matches the real flight.
import { groundAt, solidAt } from './map.js';

// family: how one pickup is spent
//   shot    : one press fires immediately
//   seq     : one press starts a timed sequence that finishes on its own
//   lob     : press starts aiming, release (or the charge cap) throws
//   self    : one press applies an effect to the kart
// count is the HUD counter for the pickup (rockets in the salvo, groups, rounds, seconds ...)
export const WEAPONS = {
  heavy:   { family: 'shot', count: 1,   weight: 2, icon: '☢️', label: 'Thunderhead',  unit: 'heavy missile · big blast' },
  rocket:  { family: 'shot', count: 3,   weight: 3, icon: '🚀', label: 'Hornet Salvo', unit: 'rockets fire together' },
  frost:   { family: 'shot', count: 3,   weight: 2, icon: '❄️', label: 'Frost Fan',    unit: 'ice shots · freeze then ram' },
  burst:   { family: 'seq',  count: 9,   weight: 3, icon: '🔸', label: 'Pepper Burst', unit: 'volleys · tap once' },
  minigun: { family: 'seq',  count: 175, weight: 2, icon: '🔫', label: 'Gatling',      unit: 'rounds · auto-aims' },
  mine:    { family: 'seq',  count: 3,   weight: 2, icon: '💣', label: 'Mine Trio',    unit: 'mines · drop behind' },
  orbit:   { family: 'seq',  count: 6,   weight: 2, icon: '⚙️', label: 'Spiky',       unit: 's · +25% speed' },
  sticky:  { family: 'lob',  count: 1,   weight: 2, icon: '🧨', label: 'Sticky Bomb',  unit: 'hold to aim · sticks to walls' },
  cannon:  { family: 'lob',  count: 4,   weight: 2, icon: '🎯', label: 'Mortar Volley', unit: 'hold to aim · 4 shells' },
  sentry:  { family: 'lob',  count: 1,   weight: 1, icon: '🛸', label: 'Drone Turret', unit: 'hold to aim · hovers and shoots' },
  boost:   { family: 'self', count: 1,   weight: 2, icon: '⚡', label: 'Boost',        unit: 'burst of speed' },
  shield:  { family: 'self', count: 1,   weight: 1, icon: '🛡️', label: 'Shield',       unit: '6s invulnerable' },
};
export const WEAPON_LIST = Object.keys(WEAPONS);

export const LOB_GRAVITY = 30;

// Projectile kinds. r = hit radius against karts, blast = splash radius (0 = direct hit only).
export const PROJ = {
  bullet: { speed: 90, grav: 0,  life: 0.45, r: 1.5, dmg: 5,  blast: 0 },
  rocket: { speed: 56, grav: 0,  life: 1.7,  r: 2.0, dmg: 40, blast: 4.5 },
  heavy:  { speed: 40, grav: 0,  life: 3.0,  r: 2.4, dmg: 95, blast: 9 },
  frost:  { speed: 62, grav: 0,  life: 0.75, r: 1.9, dmg: 8,  blast: 0, freeze: 3000 },
  shell:  { grav: LOB_GRAVITY, life: 4, r: 1.6, dmg: 45, blast: 4.5 },
  sticky: { grav: LOB_GRAVITY, life: 4, r: 1.4, dmg: 85, blast: 7, stick: true },
  drone:  { grav: LOB_GRAVITY, life: 4, r: 0,   dmg: 0,  blast: 0, deploy: true },
};
export const PROJ_KINDS = Object.keys(PROJ);

export const CHARGE_MAX = 1.5;        // seconds; the throw goes automatically at the cap
export const CHARGE_FULL = 1.2;       // seconds of hold for full power
export const chargePower = (heldS) => Math.min(1, Math.max(0.15, heldS / CHARGE_FULL));

// Launch state for a lobbed payload from a kart pose. Shared by the server and the aim preview.
export function lobLaunch(k, power, yawOff = 0) {
  const yaw = k.yaw + yawOff;
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  const h = 14 + 26 * power, vy = 9 + 7 * power;
  return {
    x: k.x + fx * 1.8, y: k.y + 1.6, z: k.z + fz * 1.8,
    vx: fx * h + (k.vx || 0) * 0.5, vy, vz: fz * h + (k.vz || 0) * 0.5,
  };
}

// Sample the arc until it meets geometry. Returns points for the preview dots.
export function lobPath(k, power, step = 1 / 30, maxT = 3) {
  const s = lobLaunch(k, power);
  const pts = [];
  let { x, y, z, vx, vy, vz } = s;
  for (let t = 0; t < maxT; t += step) {
    vy -= LOB_GRAVITY * step;
    x += vx * step; y += vy * step; z += vz * step;
    pts.push([x, y, z]);
    if (solidAt(x, y, z) || (groundAt(x, z, y + 0.5) > -Infinity && y <= groundAt(x, z, y + 0.5))) break;
    if (y < -20) break;
  }
  return pts;
}

// Sequence timings (ms)
export const SEQ = {
  burstGap: 200,          // nine volleys of three pellets
  minigunRate: 50,        // HUD counts per second
  minigunTick: 100,       // one damage trace every 100 ms
  minigunStartup: 150,
  mineGap: 200,
  orbitMs: 6000,
  orbitBalls: 5,
  orbitRadius: 2.7,
  orbitSpin: 4.2,         // rad/s
  mortarGap: 115,         // four shells over ~0.35 s
};

export const SENTRY = { hover: 2.2, life: 10000, gap: 350, range: 30, dmg: 5 };

// Position of orbit ball i for a kart at (x, y, z) and elapsed ms since activation.
export function orbitBall(x, y, z, elapsedMs, i) {
  const a = (elapsedMs / 1000) * SEQ.orbitSpin + (i * Math.PI * 2) / SEQ.orbitBalls;
  return { x: x + Math.sin(a) * SEQ.orbitRadius, y: y + 0.8, z: z + Math.cos(a) * SEQ.orbitRadius };
}
