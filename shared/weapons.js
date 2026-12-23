// Shared by the equipment display, bots and authoritative simulation.
// count is the number of volleys, rounds, drops or seconds shown in the badge.
// Opponents cannot see a secret pickup on the kart until it is used.
// A single activation with multiple simultaneous projectiles has no badge.
import { groundAt, solidAt, blocked, surfaceHit, footing } from './map.js';
import { bodyDist2, KART_RADIUS, KART_REACH } from './surfaces.js';
import { groundTilt } from './physics.js';

export const WEAPONS = {
  heavy:   { family: 'shot', count: 1, label: 'Nuke', unit: 'Wide blast' },
  rocket:  { family: 'shot', count: 1, label: 'Rockets', unit: 'Spread out over distance' },
  frost:   { family: 'shot', count: 1, label: 'Snowball Blaster', unit: 'Freeze, then ram' },
  burst:   { family: 'seq', count: 9, label: 'Bullets', unit: 'Steer the burst' },
  minigun: { family: 'seq', count: 175, label: 'Machine Gun', unit: 'Auto-targets nearby karts' },
  mine:    { family: 'seq', secret: true, count: 3, label: 'Mines', unit: 'Drop behind you' },
  orbit:   { family: 'seq', secret: true, count: 6, label: 'Spiky-Go-Round', unit: 'Ram opponents' },
  sticky:  { family: 'lob', count: 1, label: 'Lob-Grenuke', unit: 'Hold to aim · auto at full power', autoAt: 0.88 },
  cannon:  { family: 'lob', count: 1, label: 'Cannonballs', unit: 'Hold for range · steer to spread' },
  shield:  { family: 'seq', secret: true, count: 5, label: 'Invincibility', unit: 'Ram opponents' },
  decoy:   { family: 'shot', secret: true, count: 1, label: 'Fake Loot Box', unit: 'Drop behind you' },
  sentry:  { family: 'lob', count: 1, label: 'Lob Sentry', unit: 'Hold for range · guards the spot' },
  airstrike: { family: 'lob', secret: true, count: 1, label: 'Airstrike', unit: 'Hold for range · rockets rain down' },
  slash:   { family: 'shot', count: 1, label: 'Sonic Slash', unit: 'Flash forward · kills in a line' },
  // Never in a loot box, only earned as a perk (see perks.js and portal.js)
  portal:  { family: 'warp', count: 1, label: 'Portal Gun', unit: 'One jump, straight through walls', weight: 0 },
};
// Every pickup in a tier is equally likely. weight is its share of the draw.
export const TIERS = [
  { name: 'Common', weight: 12, items: ['rocket', 'burst', 'minigun'] },
  { name: 'Uncommon', weight: 4, items: ['cannon', 'sticky', 'sentry', 'heavy', 'frost', 'mine', 'orbit', 'decoy', 'slash'] },
  { name: 'Rare', weight: 2.5, items: ['shield', 'airstrike'] },
];
TIERS.forEach(({ weight, items }, tier) => { for (const w of items) Object.assign(WEAPONS[w], { weight, tier }); });
export const WEAPON_LIST = Object.keys(WEAPONS);
export const BOX_ITEMS = WEAPON_LIST.filter((w) => WEAPONS[w].weight > 0);
export const MAX_HP = 100;
// Strong enough that a full throw still rises as high as it did when it flew 0.15 s longer.
export const LOB_GRAVITY = 84;
export const KART_LENGTH = 4.42;
// Blasts are measured from the kart's body. A cannonball's falls off in three rings of whole
// damage: lethal in the middle, about three quarters around it, under half out to the edge.
const RING_DAMAGE = [MAX_HP, 76, 44];
const blast = (...radii) => ({ blast: radii[2], rings: radii.map((r, i) => [r, RING_DAMAGE[i]]), fromBody: true });
// The Nuke has no steps. Its damage slides from one [distance, damage] point to the next, and
// height counts half, so it reaches karts on top of the platform whose wall it hits.
const NUKE_FALLOFF = [[3, MAX_HP], [7.7, 45], [13.02, 10]];
// The Lob-Grenuke's is the Nuke's at 69% of the size down to 50 damage, then drops faster.
const MINE_FALLOFF = [[2.07, MAX_HP], [5.01, 50], [6.44, 20], [8.98, 5]];

// Direct hits and area damage are separate. splash is [close, at the blast edge].
// Speeds and distances use arena units. wall and floor: how much of its speed into the surface
// a thrown object bounces back with. Without them it goes off, or lands, on contact.
export const PROJ = {
  bullet: { speed: 90, grav: 0, life: 1.39, r: 1.5, dmg: 13, blast: 0 },
  rocket: { speed: 55.5, grav: 0, life: 5, r: 1.7, dmg: MAX_HP, splash: [25, 10], blast: 4.5 },
  heavy:  { speed: 40.5, grav: 0, life: 7, r: 2.1, dmg: MAX_HP, blast: 13.02, falloff: NUKE_FALLOFF, tall: 2, fromBody: true, wreck: true },
  frost:  { speed: 52, grav: 0, life: 1.19, r: 1.9, dmg: 7, blast: 0, freeze: 3000 },
  shell:  { grav: LOB_GRAVITY, life: 4, r: 1.8, dmg: MAX_HP, ...blast(1.1, 3.52, 6.82) },
  sticky: { grav: LOB_GRAVITY, life: 4, r: 1.69, dmg: MAX_HP, blast: 8.98, falloff: MINE_FALLOFF, fromBody: true, stick: true, wreck: true }, // r: 3% of leeway on a direct hit
  sentry: { grav: LOB_GRAVITY, life: 4, r: 0, dmg: 0, blast: 0, wall: 0.25 },
  airstrike: { grav: LOB_GRAVITY, life: 4, r: 0, dmg: 0, blast: 0, through: true }, // the flare. Nothing stops it: rockets come from the sky
};
// Browsers draw other karts this far in the past, so there is always a later
// position to move them toward. Shots are judged against what the shooter saw.
export const VIEW_DELAY_MS = 66;
export const MAX_VIEW_DELAY_MS = 200; // on an uneven connection. The browser says how much it uses with each shot.
// A shot starts in the shooter's browser at once. The server catches it up by the
// time the message took, up to this limit, so both agree on where it is.
export const MAX_CATCH_UP_MS = 300;
// The mine is 0.38 of a kart wide, as recorded. It goes off when a kart touches it.
export const MINE = { dmg: MAX_HP, splash: [40, 20], blast: 5, r: 0.5 };
export const DECOY = { dmg: MAX_HP, splash: [5, 2], blast: 5 };
// A kart wrecked by a Nuke or Lob-Grenuke explodes and takes nearby teammates with it.
export const WRECK = { dmg: MAX_HP, splash: [MAX_HP, MAX_HP], blast: 4.5, wreck: true };
// It lies there like a proximity mine, counted from the landing. An enemy whose body comes within
// near sets it off, which is inside the lethal core. One getting away from it within reach sets it
// off as well, and takes less the further it got. With nobody near, it lies silent for quietMs and
// then ticks for fuseMs until it goes off by itself.
export const STICKY = { quietMs: 3000, fuseMs: 2500, armMs: 150, near: 1.43, reach: 4.84 };
export const TRAP_ARM_MS = 200;
// The Machine Gun and the sentry are the same gun. power is damage per hundred rounds,
// carried over between ticks so every hit takes whole health points.
export const GUN = { rate: 50, range: 32, power: 84.3 };
// Hovers where the ball lands and tracks the nearest visible enemy.
export const SENTRY = { lifeMs: 10000, startMs: 500, height: 2.6 };
// Rockets rain on a circle with twice the area of the marked ring around a flag (radius 9).
// Three hits wreck a kart.
export const STRIKE = { radius: 9 * Math.SQRT2, delayMs: 350, ms: 1500, rockets: 30, fallMs: 350, dmg: 37, blast: 4.5, rings: [[4.5, 37]], fromBody: true, kick: 4, silent: true };
export const PROJ_KINDS = Object.keys(PROJ);

// Aiming sweeps the whole range in this time. It starts gently, so short throws are easy to place.
export const CHARGE_FULL = 0.88;
// Seconds from a tap to full range. The Airstrike's aim moves out 10% slower, so it is easier to place.
export const chargeTime = (weapon) => WEAPONS[weapon]?.autoAt ?? (weapon === 'airstrike' ? CHARGE_FULL / 0.9 : CHARGE_FULL);
export const chargeFraction = (heldS, weapon) => Math.min(1, Math.max(0, heldS / chargeTime(weapon)));
export const chargePower = (heldS, weapon) => { const p = chargeFraction(heldS, weapon); return p * (0.6 + 0.4 * p) * (weapon === 'sticky' ? STICKY_POWER : 1); };

// Landing distance from the middle of a standing kart. The longest throw carries from the
// tip of a flag platform to the first purple diamond in the middle of Showdown.
const LOB_NEAR = 8.9, LOB_FAR = 100;
// At full charge the Lob-Grenuke flies 95 units, 5% less far than the other lobs.
const STICKY_POWER = (LOB_FAR * 0.95 - LOB_NEAR) / (LOB_FAR - LOB_NEAR);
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
export const lobTime = (power) => 0.35 + 0.78 * power;

// The kart's own axes in the world: forward, side (+x when facing +z) and up.
export function kartFrame(k) {
  const sy = Math.sin(k.yaw), cy = Math.cos(k.yaw);
  const sp = Math.sin(k.pitch || 0), cp = Math.cos(k.pitch || 0), sr = Math.sin(k.roll || 0), cr = Math.cos(k.roll || 0);
  const turn = (x, y, z) => ({ x: x * cy + z * sy, y, z: z * cy - x * sy });
  return { f: turn(0, -sp, cp), s: turn(cr, sr * cp, sr * sp), u: turn(-sr, cr * cp, cr * sp) };
}

// Only the heading and the charge aim a throw. The kart's tilt is left out on purpose: crossing the
// lip of a ramp would swing the landing by the length of the arena, and a lean to the side would
// start the throw beside the kart. The kart's own forward speed carries over, so it cannot outrun
// its shot. Each ball of a volley uses the kart's pose at that moment.
// arm: seconds until the ball can hit a kart. time: seconds until it is back at the kart's level.
export function lobLaunch(k, power) {
  const time = lobTime(power), sy = Math.sin(k.yaw), cy = Math.cos(k.yaw);
  const h = (lobRange(power) - LOB_AHEAD) / time, own = (k.vx || 0) * sy + (k.vz || 0) * cy;
  return {
    x: k.x + sy * LOB_AHEAD, y: k.y + LOB_UP, z: k.z + cy * LOB_AHEAD,
    vx: sy * (h + own), vy: LOB_GRAVITY * time / 2 - LOB_UP / time, vz: cy * (h + own),
    arm: (LOB_CLEAR - LOB_AHEAD) / h, time,
  };
}

// Where an Airstrike comes down: the aimed distance ahead, whatever stands in between.
export function strikeSpot(k, power) {
  const s = lobLaunch(k, power);
  return [s.x + s.vx * s.time, k.y, s.z + s.vz * s.time];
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

// Rockets, the Nuke, bullets and snowballs keep the line they were fired on: along the nose of the kart.
// They never climb or dip with the ground, so a ramp in the way stops them like a wall. Only lobs feel gravity.
export const flyShot = (s, kind, dt) => advanceProjectile(s, PROJ[kind].grav, dt);

const FLAT = 0.6; // a face pointing up at least this much is a floor
const WALL_GRIP = 0.6; // speed along a wall that is left after a bounce
// A thrown object met something solid on the way from old to s. Puts it at the exact point of contact
// and says what happened: 'end' where it goes off, sticks or lands, else 'bounce'.
export function meetSurface(s, kind, old) {
  const bounce = PROJ[kind].wall, hit = surfaceHit(old, s), n = hit?.n ?? { x: 0, y: 1, z: 0 }, f = hit?.f ?? 0;
  // A hair off the surface, so the next step starts in the open
  for (const a of ['x', 'y', 'z']) s[a] = old[a] + (s[a] - old[a]) * f + n[a] * 0.02;
  if (solidAt(s.x, s.y, s.z)) Object.assign(s, { x: old.x, y: old.y, z: old.z });
  if (n.y > FLAT || bounce === undefined) return 'end';
  const into = Math.min(0, s.vx * n.x + s.vy * n.y + s.vz * n.z), out = -into * bounce;
  s.vx = (s.vx - into * n.x) * WALL_GRIP + out * n.x;
  s.vy = (s.vy - into * n.y) * WALL_GRIP + out * n.y;
  s.vz = (s.vz - into * n.z) * WALL_GRIP + out * n.z;
  return 'bounce';
}
export function hitsTerrain(s, previousY) {
  return solidAt(s.x, s.y, s.z) || s.y <= groundAt(s.x, s.z, previousY);
}

// Damage of a blast to a kart at distance d, always a whole number.
export function blastDamage(spec, d) {
  if (spec.rings) return spec.rings.find(([r]) => d <= r)?.[1] ?? 0;
  const [near, far] = spec.splash || [], points = spec.falloff || [[2.5, near], [spec.blast, far]];
  if (d > spec.blast) return 0;
  const i = points.findIndex(([r]) => d <= r);
  if (i <= 0) return points[0][1];
  const [a, A] = points[i - 1], [b, B] = points[i];
  const damage = Math.round(A + (B - A) * (d - a) / (b - a));
  return damage === MAX_HP && B < A ? MAX_HP - 1 : damage; // only the lethal core kills outright
}

// The path a throw takes, with its bounces, up to where it goes off or lands.
export function lobPath(k, power, kind = 'shell') {
  const s = lobLaunch(k, power), pts = [[s.x, s.y, s.z]];
  for (let i = 0; i < 1000; i++) {
    const old = { x: s.x, y: s.y, z: s.z };
    advanceProjectile(s, LOB_GRAVITY, 1 / 240);
    const met = hitsTerrain(s, old.y) && meetSurface(s, kind, old);
    pts.push([s.x, s.y, s.z]);
    if ((met && met !== 'bounce') || s.y < -20) break;
  }
  return pts;
}

// The guide shown while aiming: the start of the real throw. The ground ahead never cuts it, so it
// grows at an even pace whatever the throw is aimed at. Long throws show a smaller share, because
// they rise toward the camera's horizon and would otherwise run up behind the score.
export const aimShare = (power) => 0.33 - 0.2 * Math.max(0, power) ** 0.6;
export function lobPreview(k, power, steps = 48) {
  const s = lobLaunch(k, power), pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = s.time * aimShare(power) * i / steps;
    pts.push([s.x + s.vx * t, s.y + s.vy * t - LOB_GRAVITY * t * t / 2, s.z + s.vz * t]);
  }
  return pts;
}

// The Sonic Slash moves a kart this far ahead in an instant and cuts everyone on the way. Nothing
// can hit the kart while it is away. half: how far from the line a kart's body may be, which is
// half a kart's width and 5% of leeway.
export const SLASH = { range: 4 * KART_LENGTH, awayMs: 140, steps: 40, half: KART_RADIUS * 1.05 };
// The way it takes: straight along the nose, over ramps and curbs, until a wall stops it.
// Past an edge it stays level, and the kart falls from where it comes out.
export function slashPath(k) {
  const n = SLASH.steps, dx = Math.sin(k.yaw) * SLASH.range / n, dz = Math.cos(k.yaw) * SLASH.range / n;
  let { x, y, z, grounded } = k;
  const path = Object.assign([[x, y, z]], { yaw: k.yaw });
  for (let i = 0; i < n && !blocked(x + dx, z + dz, y, k.yaw); i++) {
    x += dx;
    z += dz;
    const g = groundAt(x, z, y);
    grounded = g > y || (grounded && y - g < 0.9);
    if (grounded) y = g;
    path.push([x, y, z]);
  }
  return path;
}
// Used by the server and by the driver's own browser. hops counts them, so the two can tell
// whether a position from the server already includes the latest one.
export function slashKart(k) {
  const path = slashPath(k);
  [k.x, k.y, k.z] = path.at(-1);
  // It comes out already lying on the slope there, instead of digging in until it has swung over
  if (k.grounded && k.y - groundAt(k.x, k.z, k.y) < 0.1) {
    const { dx, dz } = footing(k.x, k.z, k.y, {});
    Object.assign(k, groundTilt(k.x, k.y, k.z, k.yaw), { pitchV: 0, rollV: 0, dx, dz, vy: k.vx * dx + k.vz * dz });
  }
  k.hops = (k.hops || 0) + 1;
  return path;
}
// The line has to pass close to the middle of a kart. It cuts at the height the kart travels, and
// also up or down a slope to anyone standing in plain sight of where it started, even if a lip
// stopped the kart on the way or it left the ground. A kart that jumps over the line is safe.
export function slashHits(path, k) {
  const [x, y, z] = path[0], yaw = path.yaw, sx = Math.sin(yaw), sz = Math.cos(yaw);
  const along = Math.min(SLASH.range + KART_REACH, Math.max(0, (k.x - x) * sx + (k.z - z) * sz));
  const near = [-1, -0.5, 0, 0.5, 1].map((f) => along + f * KART_REACH).filter((d) => d >= 0 && d <= SLASH.range + KART_REACH);
  const d = near.find((v) => bodyDist2(k, { x: x + sx * v, z: z + sz * v }) < SLASH.half ** 2);
  if (d === undefined) return false;
  const step = SLASH.range / SLASH.steps, travelled = (path.length - 1) * step;
  if (d <= travelled + KART_REACH && Math.abs(k.y - path[Math.min(path.length - 1, Math.round(d / step))][1]) < 1.6) return true;
  if (Math.abs(k.y - y) > 1.6 + d * 0.4 || k.y - groundAt(k.x, k.z, k.y) > 1) return false;
  for (let i = 1, n = Math.ceil(d / 0.3); i < n; i++) {
    if (solidAt(x + (k.x - x) * i / n, y + 0.9 + (k.y - y) * i / n, z + (k.z - z) * i / n)) return false;
  }
  return true;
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
