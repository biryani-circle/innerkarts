// Shared by the equipment display, bots and authoritative simulation.
// count is the number of volleys, rounds, drops or seconds shown in the badge.
// Opponents cannot see a secret pickup on the kart until it is used.
// A single activation with multiple simultaneous projectiles has no badge.
import { groundAt, solidAt } from './map.js';

export const WEAPONS = {
  heavy:   { family: 'shot', count: 1, label: 'Nuke', unit: 'Wide blast' },
  rocket:  { family: 'shot', count: 1, label: 'Rockets', unit: 'Spread out over distance' },
  frost:   { family: 'shot', count: 1, label: 'Snowball Blaster', unit: 'Freeze, then ram' },
  burst:   { family: 'seq', count: 9, label: 'Bullets', unit: 'Steer the burst' },
  minigun: { family: 'seq', count: 175, label: 'Machine Gun', unit: 'Auto-targets nearby karts' },
  mine:    { family: 'seq', secret: true, count: 3, label: 'Mines', unit: 'Drop behind you' },
  orbit:   { family: 'seq', secret: true, count: 6, label: 'Spiky-Go-Round', unit: 'Ram opponents' },
  sticky:  { family: 'lob', count: 1, label: 'Lob-Grenuke', unit: 'Hold to aim · auto at full power', autoAt: 1.3 },
  cannon:  { family: 'lob', count: 1, label: 'Cannonballs', unit: 'Hold for range · steer to spread' },
  shield:  { family: 'seq', secret: true, count: 5, label: 'Invincibility', unit: 'Ram opponents' },
  decoy:   { family: 'shot', secret: true, count: 1, label: 'Fake Loot Box', unit: 'Drop behind you' },
  sentry:  { family: 'lob', count: 1, label: 'Lob Sentry', unit: 'Hold for range · guards the spot' },
  airstrike: { family: 'lob', secret: true, count: 1, label: 'Airstrike', unit: 'Hold for range · rockets rain down' },
};
// Every pickup in a tier is equally likely. weight is its share of the draw.
export const TIERS = [
  { name: 'Common', weight: 12, items: ['rocket', 'burst', 'minigun'] },
  { name: 'Uncommon', weight: 4, items: ['cannon', 'sticky', 'sentry', 'heavy', 'frost', 'mine', 'orbit', 'decoy'] },
  { name: 'Rare', weight: 2.5, items: ['shield', 'airstrike'] },
];
TIERS.forEach(({ weight, items }, tier) => { for (const w of items) Object.assign(WEAPONS[w], { weight, tier }); });
export const WEAPON_LIST = Object.keys(WEAPONS);
export const MAX_HP = 100;
// Lobs fly the same arc 35% faster: velocity scales by the pace, gravity by its square.
export const LOB_PACE = 1.35;
export const LOB_GRAVITY = 36 * LOB_PACE ** 2;
export const KART_LENGTH = 4.42;
// Blasts are measured from the kart's body and fall off in three rings of whole
// damage: lethal in the middle, about two thirds around it, a fifth out to the edge.
const RING_DAMAGE = [MAX_HP, 65, 20];
const blast = (...radii) => ({ blast: radii[2], rings: radii.map((r, i) => [r, RING_DAMAGE[i]]), fromBody: true });

// Direct hits and area damage are separate. splash is [close, at the blast edge].
// Speeds and distances use arena units.
export const PROJ = {
  bullet: { speed: 100, grav: 0, life: 1.25, r: 1.5, dmg: 12, blast: 0 },
  rocket: { speed: 82, grav: 0, life: 5, r: 1.7, dmg: 50, splash: [25, 10], blast: 4.5 },
  heavy:  { speed: 45, grav: 0, life: 7, r: 2.1, dmg: MAX_HP, ...blast(2.5, 5.5, 12.4), wreck: true },
  frost:  { speed: 52, grav: 0, life: 1.4, r: 1.9, dmg: 7, blast: 0, freeze: 3000 },
  shell:  { grav: LOB_GRAVITY, life: 4, r: 1.8, dmg: MAX_HP, ...blast(1, 3.2, 6.2) },
  sticky: { grav: LOB_GRAVITY, life: 4, r: 1.6, dmg: MAX_HP, ...blast(1.5, 4.6, 9.3), stick: true, wreck: true },
  sentry: { grav: LOB_GRAVITY, life: 4, r: 0, dmg: 0, blast: 0 },
  airstrike: { grav: LOB_GRAVITY, life: 4, r: 0, dmg: 0, blast: 0 }, // the flare that marks the spot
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
// Counted from the landing. An enemy whose body comes within near of it sets it off at once,
// which is inside the lethal ring.
export const STICKY = { fuseMs: 2500, armMs: 150, near: 1.3 };
export const TRAP_ARM_MS = 200;
// The Machine Gun and the sentry are the same gun. power is damage per hundred rounds,
// carried over between ticks so every hit takes whole health points.
export const GUN = { rate: 50, range: 32, power: 76.5 };
// Hovers where the ball lands and tracks the nearest visible enemy.
export const SENTRY = { lifeMs: 10000, startMs: 500, height: 2.6 };
// Rockets rain on a circle with twice the area of the marked ring around a flag (radius 9).
// Three hits wreck a kart.
export const STRIKE = { radius: 9 * Math.SQRT2, delayMs: 700, ms: 2000, rockets: 20, fallMs: 550, dmg: 34, blast: 4.5, rings: [[4.5, 34]], fromBody: true, kick: 4, silent: true };
export const PROJ_KINDS = Object.keys(PROJ);

// Aiming sweeps the whole range in this time. It starts gently, so short throws are easy to place.
export const CHARGE_FULL = 1.3;
export const chargeFraction = (heldS, weapon) => Math.min(1, Math.max(0, heldS / (WEAPONS[weapon]?.autoAt ?? CHARGE_FULL)));
export const chargePower = (heldS, weapon) => { const p = chargeFraction(heldS, weapon); return p * (0.6 + 0.4 * p); };

// Landing distance from the middle of a standing kart. The longest throw carries from the
// tip of a flag platform to the first purple diamond in the middle of Showdown.
const LOB_NEAR = 8, LOB_FAR = 100;
const LOB_AHEAD = 1.9, LOB_UP = 2.15;
// A ball passes over anyone closer than this, so a tap kills from about 1.5 kart lengths
// away without wrecking the kart right in front.
const LOB_CLEAR = 7.1;
export const lobRange = (power) => LOB_NEAR + (LOB_FAR - LOB_NEAR) * power;
// The balls of a cannon volley walk outward and end at the aimed range. Close throws
// start at the nearest spot instead.
const VOLLEY_BALLS = 4;
export function volleyPower(power, i) {
  const far = lobRange(power), step = 2.5 + 0.055 * far;
  return (Math.max(LOB_NEAR, far - step * (VOLLEY_BALLS - 1)) + step * i - LOB_NEAR) / (LOB_FAR - LOB_NEAR);
}
export const lobTime = (power) => 0.5 + 0.78 * power;

// The kart's own axes in the world: forward, side (+x when facing +z) and up.
export function kartFrame(k) {
  const sy = Math.sin(k.yaw), cy = Math.cos(k.yaw);
  const sp = Math.sin(k.pitch || 0), cp = Math.cos(k.pitch || 0), sr = Math.sin(k.roll || 0), cr = Math.cos(k.roll || 0);
  const turn = (x, y, z) => ({ x: x * cy + z * sy, y, z: z * cy - x * sy });
  return { f: turn(0, -sp, cp), s: turn(cr, sr * cp, sr * sp), u: turn(-sr, cr * cp, cr * sp) };
}

// The throw follows the kart's tilt and keeps its velocity, so a moving kart cannot
// outrun its shot. Each ball of a volley uses the kart's pose at that moment.
// arm: seconds until the ball can hit a kart.
export function lobLaunch(k, power) {
  const { f, u } = kartFrame(k), t = lobTime(power);
  const h = (lobRange(power) - LOB_AHEAD) / t, v = LOB_GRAVITY * t / 2 - LOB_UP / t;
  return {
    x: k.x + f.x * LOB_AHEAD + u.x * LOB_UP, y: k.y - (k.dip || 0) + f.y * LOB_AHEAD + u.y * LOB_UP, z: k.z + f.z * LOB_AHEAD + u.z * LOB_UP,
    vx: f.x * h + u.x * v + (k.vx || 0), vy: f.y * h + u.y * v, vz: f.z * h + u.z * v + (k.vz || 0),
    arm: (LOB_CLEAR - LOB_AHEAD) / h,
  };
}

// Every projectile of one straight shot: muzzle position and velocity.
// Shared so the browser can draw it before the server answers.
export function shotLaunch(k, kind) {
  const { f, s, u } = kartFrame(k);
  const at = (ahead, side, angle, up) => {
    const c = Math.cos(angle), n = Math.sin(angle), d = {}, from = {};
    for (const a of ['x', 'y', 'z']) {
      d[a] = f[a] * c + s[a] * n;
      from[a] = k[a] + f[a] * ahead + s[a] * side + u[a] * up;
    }
    from.y -= k.dip || 0;
    // The kart's forward speed carries over, never its reverse speed
    const speed = PROJ[kind].speed + Math.max(0, (k.vx || 0) * d.x + (k.vz || 0) * d.z);
    return { ...from, vx: d.x * speed, vy: d.y * speed, vz: d.z * speed };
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

// Straight shots ride over the floor instead of burying themselves in it when the kart
// that fired them was nose down. A Nuke near the ground also settles at kart height, so
// it does not sail over everyone past the top of a ramp.
const HOVER = 0.95, SETTLE = 4.5;
export function flyShot(s, kind, dt) {
  const { grav } = PROJ[kind];
  advanceProjectile(s, grav, dt);
  if (grav) return;
  const floor = groundAt(s.x, s.z, s.y - HOVER), gap = s.y - floor - HOVER;
  if (kind === 'heavy' && gap > 0 && gap < SETTLE) {
    const want = -gap * 5, step = 120 * dt;
    s.vy += Math.max(-step, Math.min(step, want - s.vy));
  }
  if (gap >= 0) return;
  s.vy = Math.max(0, s.vy);
  s.y += Math.max(floor + 0.45 - s.y, Math.min(-gap, 14 * dt));
}
// A ball that meets a wall drops to the floor below. True once it lies there.
export function settleSticky(s, x, y, z) {
  Object.assign(s, { x, y, z, vx: 0, vz: 0, vy: Math.min(0, s.vy) });
  return y - groundAt(x, z, y) < 0.6;
}
export function hitsTerrain(s, previousY) {
  return solidAt(s.x, s.y, s.z) || s.y <= groundAt(s.x, s.z, previousY);
}

// Ends exactly where the ball meets the surface, so the aim line grows without steps.
export function lobPath(k, power, drops = false) {
  const s = lobLaunch(k, power), pts = [[s.x, s.y, s.z]];
  for (let i = 0; i < 360; i++) {
    const old = { ...s };
    advanceProjectile(s, LOB_GRAVITY, 1 / 90);
    if (hitsTerrain(s, old.y)) {
      let lo = 0, hi = 1 / 90;
      for (let n = 0; n < 7; n++) {
        const mid = (lo + hi) / 2;
        Object.assign(s, old);
        advanceProjectile(s, LOB_GRAVITY, mid);
        if (hitsTerrain(s, old.y)) hi = mid; else lo = mid;
      }
      Object.assign(s, old);
      advanceProjectile(s, LOB_GRAVITY, lo);
      pts.push([s.x, s.y, s.z]);
      break;
    }
    pts.push([s.x, s.y, s.z]);
    if (s.y < -20) break;
  }
  // The Lob-Grenuke falls to the foot of a wall
  const [x, y, z] = pts.at(-1), floor = drops ? groundAt(x, z, y) : -Infinity;
  if (y - floor > 0.6 && floor > -Infinity) pts.push([x, floor + 0.1, z]);
  return pts;
}

export const SEQ = {
  burstGap: 200,
  minigunStartup: 150,
  mineGap: 200,
  orbitMs: WEAPONS.orbit.count * 1000,
  orbitBalls: 5,
  orbitRadius: 2.7,
  orbitSpin: 4.2,
  cannonBalls: VOLLEY_BALLS,
  cannonGap: 150,
};

export function orbitBall(x, y, z, elapsedMs, i) {
  const a = (elapsedMs / 1000) * SEQ.orbitSpin + (i * Math.PI * 2) / SEQ.orbitBalls;
  return { x: x + Math.sin(a) * SEQ.orbitRadius, y: y + 0.8, z: z + Math.cos(a) * SEQ.orbitRadius };
}
