// Shared by the equipment display, bots and authoritative simulation.
// count is the number of volleys, rounds, drops or seconds shown in the badge.
// Opponents cannot see a secret pickup on the kart until it is used.
// A single activation with multiple simultaneous projectiles has no badge.
import { groundAt, solidAt, wayOut, blocked } from './map.js';
import { bodyDist2, KART_RADIUS, KART_REACH, STEP } from './surfaces.js';
import { groundTilt, MAX_SPEED } from './physics.js';
import { SNAPSHOT_MS } from './net.js';

export const WEAPONS = {
  heavy:   { family: 'shot', count: 1, label: 'Nuke', unit: 'Wide blast' },
  rocket:  { family: 'shot', count: 1, label: 'Rockets', unit: 'Spread out over distance' },
  frost:   { family: 'shot', count: 1, label: 'Snowball Blaster', unit: 'Freeze, then ram' },
  burst:   { family: 'seq', count: 9, label: 'Bullets', unit: 'Steer the burst' },
  minigun: { family: 'seq', count: 175, label: 'Machine Gun', unit: 'Auto-targets nearby karts' },
  mine:    { family: 'seq', secret: true, count: 3, label: 'Mines', unit: 'Drop behind you' },
  orbit:   { family: 'seq', secret: true, count: 5, label: 'Spiky-Go-Round', unit: 'Ram opponents' },
  sticky:  { family: 'lob', count: 1, label: 'Lob-Grenuke', unit: 'Hold for range · sticks and waits' },
  cannon:  { family: 'lob', count: 1, label: 'Cannonballs', unit: 'Hold for range · steer to spread' },
  shield:  { family: 'seq', secret: true, count: 5, label: 'Invincibility', unit: 'Ram opponents' },
  decoy:   { family: 'shot', secret: true, count: 1, label: 'Fake Loot Box', unit: 'Drop behind you' },
  sentry:  { family: 'lob', count: 1, label: 'Lob Sentry', unit: 'Hold for range · guards the spot' },
  airstrike: { family: 'lob', secret: true, count: 1, label: 'Airstrike', unit: 'Hold for range · rockets rain down' },
  slash:   { family: 'shot', count: 1, label: 'Sonic Slash', unit: 'Flash forward · kills in a line' },
  molotov: { family: 'lob', count: 1, label: 'Molotov', unit: 'Hold for range · sets the ground on fire' },
  powerpunch: { family: 'shot', count: 1, label: 'Power Punch', unit: 'Punch karts into walls and each other' },
};
// Every pickup in a tier is equally likely, except the Power Punch. weight is its share of the draw.
export const TIERS = [
  { name: 'Common', weight: 12, items: ['rocket', 'burst', 'minigun'] },
  { name: 'Uncommon', weight: 4, items: ['cannon', 'sticky', 'sentry', 'heavy', 'frost', 'mine', 'orbit', 'decoy', 'slash', 'molotov', 'powerpunch'] },
  { name: 'Rare', weight: 2.5, items: ['shield', 'airstrike'] },
];
TIERS.forEach(({ weight, items }, tier) => { for (const w of items) Object.assign(WEAPONS[w], { weight, tier }); });
WEAPONS.powerpunch.weight *= 2; // shows up twice as often as the rest of its tier
export const WEAPON_LIST = Object.keys(WEAPONS);
export const LOB_LIST = WEAPON_LIST.filter((w) => WEAPONS[w].family === 'lob');
export const MELEE_LIST = ['orbit', 'shield', 'slash', 'powerpunch'];
export const MAX_HP = 100;
// Strong enough that a full throw still rises as high as it did when it flew 0.15 s longer.
export const LOB_GRAVITY = 84;
// Cannonballs rise about 20% higher than other lobs, to get onto ledges from below. They are thrown up
// harder and fall harder, so they land in the same spot after the same time.
const BALL_GRAVITY = LOB_GRAVITY * 1.22;
// A Lob-Grenuke is in the air 20% shorter. It falls harder to match, so it flies the same arc.
const STICKY_TIME = 0.8, STICKY_GRAVITY = LOB_GRAVITY / STICKY_TIME ** 2;
export const KART_LENGTH = 4.42;
// Blasts are measured from the kart's body. Their damage is calculated from the distance: it slides
// from one [distance, damage] point to the next, without steps. Inside the first point it kills.
const SHELL_FALLOFF = [[1.75, MAX_HP], [2.87, 81], [5.53, 55], [6.99, 41]];
// The Nuke's height counts half, so it reaches karts on top of the platform whose wall it hits.
const NUKE_FALLOFF = [[3, MAX_HP], [7.7, 45], [13.02, 10]];
// The Lob-Grenuke kills up to core. Outside it one formula gives the damage at any distance d:
//   far + (near - far) * ((blast - d) / (blast - core)) ** curve
// so it leaves a full kart 30 health right outside the core, and more and more toward the edge.
const STICKY_FADE = { core: 2.71, near: 70, far: 5, curve: 0.75 }, STICKY_BLAST = 9.66;

// Direct hits and area damage are separate. splash is [close, at the blast edge].
// Speeds and distances use arena units.
export const PROJ = {
  bullet: { speed: 90, grav: 0, life: 1.39, r: 1.5, dmg: 13, blast: 0 },
  rocket: { speed: 55.5, grav: 0, life: 5, r: 1.7, dmg: MAX_HP, splash: [25, 10], blast: 4.5 },
  heavy:  { speed: 40.5, grav: 0, life: 7, r: 2.1, dmg: MAX_HP, blast: 13.02, falloff: NUKE_FALLOFF, tall: 2, fromBody: true, wreck: true },
  frost:  { speed: 52, grav: 0, life: 1.13, r: 1.9, dmg: 7, blast: 0, freeze: 2000 },
  shell:  { grav: BALL_GRAVITY, life: 4, r: 1.94, dmg: MAX_HP, blast: 6.99, falloff: SHELL_FALLOFF, fromBody: true },
  sticky: { grav: STICKY_GRAVITY, life: 4, r: 1.82, dmg: MAX_HP, blast: STICKY_BLAST, fade: STICKY_FADE, fromBody: true, round: true, stick: true, wreck: true }, // r: 3% of leeway on a direct hit
  sentry: { grav: LOB_GRAVITY, life: 4, r: 0, dmg: 0, blast: 0 },
  airstrike: { grav: LOB_GRAVITY, life: 4, r: 0, dmg: 0, blast: 0, through: true }, // the radio call. Nobody sees it and nothing stops it: rockets come from the sky
  molotov: { grav: LOB_GRAVITY, life: 4, r: 1.86, dmg: 17.6, blast: 0 },
};
// Browsers draw other karts this far in the past, two updates' worth, so there is always
// a later position to move them toward. Shots are judged against what the shooter saw.
export const VIEW_DELAY_MS = Math.ceil(2 * SNAPSHOT_MS);
export const MAX_VIEW_DELAY_MS = 200; // on an uneven connection. The browser says how much it uses with each shot.
// A shot starts in the shooter's browser at once. The server catches it up by the
// time the message took, up to this limit, so both agree on where it is.
export const MAX_CATCH_UP_MS = 300;
// The mine is 0.38 of a kart wide, as recorded. It goes off when a kart touches it.
export const MINE = { dmg: MAX_HP, splash: [40, 20], blast: 5, r: 0.5 };
export const DECOY = { dmg: MAX_HP, splash: [5, 2], blast: 5 };
// A kart wrecked by a Nuke or Lob-Grenuke explodes and takes nearby teammates with it.
export const WRECK = { dmg: MAX_HP, splash: [MAX_HP, MAX_HP], blast: 4.5, wreck: true };
// It lies there like a proximity mine, counted from the landing. An enemy inside its lethal core sets it
// off and dies at once. Any other enemy it would cost half their health or more makes it beep and go
// off tripMs later, hurt by how far away they are by then. Further out nobody does. With nobody near, it lies silent for
// quietMs and then ticks for fuseMs until it goes off by itself.
// Both circles are spheres around it.
export const STICKY = { quietMs: 3000, fuseMs: 2500, tripMs: 150 };
export const LETHAL = STICKY_FADE.core;
export const TRIP = STICKY_BLAST - (STICKY_BLAST - LETHAL) * ((50 - STICKY_FADE.far) / (STICKY_FADE.near - STICKY_FADE.far)) ** (1 / STICKY_FADE.curve); // where it deals 50
// A Molotov's fire lasts 43% longer than a Lob-Grenuke lies there. Every dmg comes sooner than the one
// before: first after gap seconds, then each wait is quicken times the last, down to min.
// after: whoever gets out keeps burning at a steady pace, one hit of dmg every gap seconds. Just touching
// the fire gives one, and every per seconds inside add one more, up to hits.
// outer: a kart that stays out of the middle three quarters has taken this much after each hit. Whoever
// survives has more left than further in, and from the sixth hit on it is as deadly as further in.
// Damage adds up in fractions and is dealt in whole points.
export const FIRE = { radius: 12.375, ms: Math.round((STICKY.quietMs + STICKY.fuseMs) * 1.43), dmg: 20, gap: 0.727, quicken: 0.8, min: 0.1615, tall: 3.2, outer: { from: 0.75, taken: [7, 26, 50, 73, 95] }, after: { hits: 3, dmg: 6.5, gap: 0.5, per: 0.4 } };
export const fireRadius = (f) => FIRE.radius * (f.size || 1); // the Randomizer has small ones
// Is a kart (or a spot at that height) in the fire? Walls keep it out, and a jump clears it.
export function inFire(f, k) {
  const d = Math.hypot(k.x - f.x, k.z - f.z), y = f.y + 1, rise = k.y + 0.8 - y;
  if (d > fireRadius(f) + 0.5 || Math.abs(k.y - f.y) > FIRE.tall || k.y - groundAt(k.x, k.z, k.y) > 1.2) return false;
  for (let i = 1, n = Math.ceil(d / 0.5); i < n; i++) if (solidAt(f.x + (k.x - f.x) * i / n, y + rise * i / n, f.z + (k.z - f.z) * i / n)) return false;
  return true;
}
// How fast a kart in the fire burns. Every unit driven through it costs the same, wherever and in
// whichever direction, so only the length of the way through counts. Standing still burns at 1.
// A kart that was already there when the fire broke out (caught) gets off lighter while it heads out.
export function burnRate(f, k, caught = false) {
  const leaving = caught && k.vx * (k.x - f.x) + k.vz * (k.z - f.z) >= 0;
  return Math.max(1, (leaving ? 2.5 : 4.4) * Math.hypot(k.vx, k.vz) / MAX_SPEED);
}
export const TRAP_ARM_MS = 200;
// The Machine Gun kills in 2.1 seconds of firing. The sentry is the same gun with 5% less damage and 2.6% less range. power is damage per hundred rounds,
// carried over between ticks so every hit takes whole health points.
export const GUN = { rate: 50, range: 33.6, power: 95.24 };
// Hovers where the ball lands and tracks the nearest visible enemy.
export const SENTRY = { lifeMs: 10000, startMs: 500, height: 2.6, r: 1.25, range: GUN.range * 0.95 * 1.025, power: GUN.power * 0.95 };
// Rockets rain on a circle with twice the area of the marked ring around a flag (radius 9).
// Three hits wreck a kart.
// spread: 0.5 covers the circle evenly, more gathers the rockets toward its middle.
export const STRIKE = { radius: 9 * Math.SQRT2, spread: 0.7, delayMs: 150, ms: 1500, rockets: 30, fallMs: 350, dmg: 37, blast: 4.5, rings: [[4.5, 37]], fromBody: true, kick: 4, silent: true };
export const PROJ_KINDS = Object.keys(PROJ);

// Landing distance from the middle of a standing kart. The longest throw carries from the
// tip of a flag platform to just past the first purple diamond in the middle of Showdown.
const LOB_NEAR = 8.449, LOB_FAR = 94.941;
// The Airstrike reaches 20% further. Its aim simply keeps going past the others' full range.
const STRIKE_POWER = (LOB_FAR * 1.2 - LOB_NEAR) / (LOB_FAR - LOB_NEAR);

// Holding moves the aim out from the moment of the press at an even pace. It reaches full range
// at CHARGE_FULL. chargeFull has the time for each lob: some aim slower, and the Airstrike goes further and slows down on the way.
export const CHARGE_FULL = 0.698;
const topPower = (weapon) => weapon === 'airstrike' ? STRIKE_POWER : 1;
// How fast the aim moves next to the Cannonballs' and the Lob Sentry's, and the seconds it takes to full range.
const AIM_PACE = { sticky: 0.9 * 0.85, molotov: 0.85, airstrike: 0.85 * 0.6 };
const sweep = (weapon) => CHARGE_FULL / (AIM_PACE[weapon] ?? 1);
// The Airstrike's aim brakes evenly over the last part of its way, from full pace down to a quarter of it.
const BRAKE = { from: 0.6, end: 0.25 };
const BRAKE_TIME = (1 - BRAKE.from) / ((1 + BRAKE.end) / 2), BRAKE_RATE = (1 - BRAKE.end) / 2 / BRAKE_TIME;
const eased = (u) => u <= BRAKE.from ? u : BRAKE.from + (u - BRAKE.from) - BRAKE_RATE * (u - BRAKE.from) ** 2;
export const chargeFull = (weapon) => sweep(weapon) * topPower(weapon) * (weapon === 'airstrike' ? BRAKE.from + BRAKE_TIME : 1);
// How much of the way to full range the aim has come
export function chargeFraction(heldS, weapon) {
  if (heldS >= chargeFull(weapon)) return 1;
  const u = Math.max(0, heldS / (sweep(weapon) * topPower(weapon)));
  return Math.min(1, weapon === 'airstrike' ? eased(u) : u);
}
// The arrow's stops: a tap and each quarter of the range. An Airstrike has no arrow, only its circle. It rests
// on each one and glides to the next in GLIDE seconds, arriving at the moment the aim itself gets there.
const GLIDE = 0.09, STOPS = [0, 0.25, 0.5, 0.75, 1];
function atStop(heldS, weapon) {
  const time = sweep(weapon);
  // The Lob-Grenuke has to land close, so its arrow shows the aim itself and grows without resting
  if (weapon === 'sticky') { const power = chargeFraction(heldS, weapon); return { count: 4 * power, power }; }
  let i = STOPS.length - 1;
  while (i && heldS + GLIDE < time * STOPS[i] - 1e-6) i--;
  const u = i ? Math.min(1, Math.max(0, 1 - (time * STOPS[i] - heldS) / GLIDE)) : 0, ease = u * u * (3 - 2 * u);
  return i ? { count: i - 1 + ease, power: STOPS[i - 1] + (STOPS[i] - STOPS[i - 1]) * ease } : { count: 0, power: 0 };
}
// The Lob-Grenuke has its own range, from a tap to a full hold. At full it stays 5% short of the others.
const powerAt = (power, weapon) => weapon === 'sticky' ? STICKY_START + (STICKY_END - STICKY_START) * power : power;
// How far a throw goes: exactly as far as it was held for.
export const chargePower = (heldS, weapon) => powerAt(topPower(weapon) * chargeFraction(heldS, weapon), weapon);
// What the aiming arrow shows.
export const shownPower = (heldS, weapon) => powerAt(atStop(heldS, weapon).power, weapon);
// It is built from blocks: one for a tap and one more for each stop, pushing the head out.
export const ARROW = { block: 1.75, gap: 0.4, head: 2.3 };
export const arrowBlocks = (heldS, weapon) => 1 + atStop(heldS, weapon).count;

const [STICKY_START, STICKY_END] = [8.775, LOB_FAR].map((d) => (d * 0.95 - LOB_NEAR) / (LOB_FAR - LOB_NEAR));
const LOB_AHEAD = 1.9, LOB_UP = 2.15;
// A ball passes over anyone closer than this, so a tap kills from about 1.5 kart lengths
// away without wrecking the kart right in front.
const LOB_CLEAR = 7.1;
export const lobRange = (power) => LOB_NEAR + (LOB_FAR - LOB_NEAR) * power;
// The first ball of a cannon volley goes to the aimed range and the others walk back in from there,
// so the outer ones also land first. i is the ball in firing order. No ball lands closer than
// VOLLEY_NEAR. The furthest throw is the same as the other lobs'. The further the throw, the further
// apart they land: at full range there is a small gap between their blasts.
const VOLLEY_BALLS = 4, VOLLEY_NEAR = 14.927;
export function volleyPower(power, i) {
  const near = VOLLEY_NEAR, far = near + (LOB_FAR - near) * power;
  const step = Math.min(3.5 + 0.14 * far, Math.max(3.5, (far - near) / (VOLLEY_BALLS - 1)));
  return (Math.max(near, far - step * (VOLLEY_BALLS - 1)) + step * (VOLLEY_BALLS - 1 - i) - LOB_NEAR) / (LOB_FAR - LOB_NEAR);
}
export const lobTime = (power, weapon) => (0.35 + 0.78 * power) * (weapon === 'sticky' ? STICKY_TIME : 1);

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
const lobGravity = (weapon) => weapon === 'cannon' ? BALL_GRAVITY : weapon === 'sticky' ? STICKY_GRAVITY : LOB_GRAVITY;
export function lobLaunch(k, power, weapon) {
  const time = lobTime(power, weapon), sy = Math.sin(k.yaw), cy = Math.cos(k.yaw);
  const h = (lobRange(power) - LOB_AHEAD) / time, own = (k.vx || 0) * sy + (k.vz || 0) * cy;
  return {
    x: k.x + sy * LOB_AHEAD, y: k.y + LOB_UP, z: k.z + cy * LOB_AHEAD,
    vx: sy * (h + own), vy: lobGravity(weapon) * time / 2 - LOB_UP / time, vz: cy * (h + own),
    arm: (LOB_CLEAR - LOB_AHEAD) / h, time,
  };
}

// Ball i of a cannon volley. The kart drives on between the balls and would carry the later, shorter
// throws up to the first one. They leave slower by that much, so they land as far apart as from a standing kart.
// weapon: 'sticky' when the cannon fires Lob-Grenukes, which fly their own arc.
export function ballLaunch(k, power, i, weapon = 'cannon') {
  const s = lobLaunch(k, volleyPower(power, i), weapon), sy = Math.sin(k.yaw), cy = Math.cos(k.yaw);
  const own = (k.vx || 0) * sy + (k.vz || 0) * cy;
  const lag = own * (i * SEQ.cannonGap / 1000 + s.time - lobTime(volleyPower(power, 0), weapon)) / s.time;
  s.vx -= sy * lag;
  s.vz -= cy * lag;
  return s;
}

// Where an Airstrike comes down: the aimed distance ahead, whatever stands in between.
export function strikeSpot(k, power) {
  const s = lobLaunch(k, power, 'airstrike');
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
  if (kind === 'rocket') return [-1.4, 0, 1.4].map((side) => at(2.2, side, side * 0.03, 0.9)); // drift apart
  if (kind === 'frost') return [-0.105, 0, 0.105].map((a) => at(2.2, 0, a, 0.9));
  return [-0.55, 0, 0.55].map((side) => at(2, side, side * 0.05, 0.9)); // bullet
}

export function advanceProjectile(s, gravity, dt) {
  s.x += s.vx * dt;
  s.y += (s.vy - gravity * dt / 2) * dt;
  s.z += s.vz * dt;
  s.vy -= gravity * dt;
}

// Shots without gravity fly in a straight line along the nose of the kart that fired them.
export const flyShot = (s, kind, dt) => advanceProjectile(s, PROJ[kind].grav, dt);
export function hitsTerrain(s, previousY) {
  return solidAt(s.x, s.y, s.z) || s.y <= groundAt(s.x, s.z, previousY);
}

// A Lob Sentry's ball needs ground to stand on. s has just entered something, from the free point
// from. It settles on the ground, or on top of a ledge up to 0.15 kart lengths above it. Off anything
// taller it bounces and drops down in front. Returns true once it has settled.
const LEDGE = 0.15 * KART_LENGTH;
export function settle(s, from) {
  const top = groundAt(s.x, s.z, from.y + LEDGE - STEP);
  if (top > -Infinity && s.y <= top) { s.y = top; return true; }
  const out = wayOut(s.x, s.y, s.z);
  Object.assign(s, from);
  if (!out) return true;
  if (out.y) { s.vy = -0.3 * Math.abs(s.vy); return false; }
  const into = s.vx * out.x + s.vz * out.z;
  s.vx = 0.4 * (s.vx - into * out.x) + 0.12 * Math.abs(into) * out.x;
  s.vz = 0.4 * (s.vz - into * out.z) + 0.12 * Math.abs(into) * out.z;
  if (s.vy > 0) s.vy *= 0.4;
  return false;
}
// Where the sentry unfolds: the closest spot to its ball with room for the whole gun, hovering at
// full height, or lower under a roof. A ledge too thin for it sends it to the ground beside.
export function sentrySpot(s) {
  const fits = (x, y, z) => {
    if (solidAt(x, y, z)) return false;
    for (let a = 0; a < 12; a++) for (const h of [-0.9, 0, 0.9, 1.2]) if (solidAt(x + Math.cos(a * Math.PI / 6) * SENTRY.r, y + h, z + Math.sin(a * Math.PI / 6) * SENTRY.r)) return false;
    return true;
  };
  // Further out only when nothing closer has room, as in the crack between a pillar and a rail
  for (const [near, far] of [[0, 4.5], [4.8, 9]]) for (const drop of [1, Infinity]) for (const height of [SENTRY.height, 1.9, 1.3]) for (let r = near; r <= far; r += 0.3) for (let a = 0; a < (r ? 16 : 1); a++) {
    const x = s.x + Math.cos(a * Math.PI / 8) * r, z = s.z + Math.sin(a * Math.PI / 8) * r, g = groundAt(x, z, s.y);
    if (g > -Infinity && s.y - g <= drop && fits(x, g + height, z)) return { x, y: g + height, z, g };
  }
  const g = groundAt(s.x, s.z, s.y + 0.5);
  return g > -Infinity ? { x: s.x, y: g + SENTRY.height, z: s.z, g } : null;
}

// Damage of a blast to a kart at distance d, always a whole number.
export function blastDamage(spec, d) {
  if (spec.rings) return spec.rings.find(([r]) => d <= r)?.[1] ?? 0;
  if (spec.fade) {
    const { core, near, far, curve } = spec.fade;
    if (d <= core) return MAX_HP;
    return d > spec.blast ? 0 : Math.round(far + (near - far) * ((spec.blast - d) / (spec.blast - core)) ** curve);
  }
  const [near, far] = spec.splash || [], points = spec.falloff || [[2.5, near], [spec.blast, far]];
  if (d > spec.blast) return 0;
  const i = points.findIndex(([r]) => d <= r);
  if (i <= 0) return points[0][1];
  const [a, A] = points[i - 1], [b, B] = points[i];
  const damage = Math.round(A + (B - A) * (d - a) / (b - a));
  return damage === MAX_HP && B < A ? MAX_HP - 1 : damage; // only the lethal core kills outright
}

// Where a throw flies until it meets the ground.
export function lobPath(k, power, weapon) {
  const s = lobLaunch(k, power, weapon), pts = [];
  for (let i = 0; i < 1000 && s.y > -20; i++) {
    pts.push([s.x, s.y, s.z]);
    const y = s.y;
    advanceProjectile(s, lobGravity(weapon), 1 / 240);
    if (hitsTerrain(s, y)) break;
  }
  return pts;
}

// The guide shown while aiming: the start of the real throw. The ground ahead never cuts it, so it
// grows at an even pace whatever the throw is aimed at. Long throws show a smaller share, because
// they rise toward the camera's horizon and would otherwise run up behind the score.
export const aimShare = (power) => 0.33 - 0.2 * Math.max(0, power) ** 0.6;
export function lobPreview(k, power, weapon, steps = 48) {
  const s = lobLaunch(k, power, weapon), pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = s.time * aimShare(power) * i / steps;
    pts.push([s.x + s.vx * t, s.y + s.vy * t - lobGravity(weapon) * t * t / 2, s.z + s.vz * t]);
  }
  return pts;
}
// The start of the throw again, this long along its path, in even steps.
export function lobArrow(k, power, weapon, length, steps = 48) {
  const s = lobLaunch(k, power, weapon), g = lobGravity(weapon), pts = [[s.x, s.y, s.z]], h = s.time / 600;
  for (let t = h, run = 0, last = pts[0]; pts.length <= steps; t += h) {
    const at = [s.x + s.vx * t, s.y + s.vy * t - g * t * t / 2, s.z + s.vz * t];
    const way = Math.hypot(at[0] - last[0], at[1] - last[1], at[2] - last[2]);
    for (let f; pts.length <= steps && (f = (pts.length * length / steps - run) / way) <= 1;) pts.push(at.map((v, a) => last[a] + (v - last[a]) * f));
    run += way;
    last = at;
  }
  return pts;
}

// The Sonic Slash moves a kart this far ahead in an instant and cuts everyone on the way. Nothing
// can hit the kart while it is away. half: how far from the line a kart's body may be, which is
// half a kart's width and 5% of leeway.
// guardMs: for this long after it is back, a Spiky whose spikes touch the kart is cut instead of killing it.
export const SLASH = { range: 4 * KART_LENGTH, awayMs: 140, guardMs: 300, steps: 40, half: KART_RADIUS * 1.05 };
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
  if (k.grounded && k.y - groundAt(k.x, k.z, k.y) < 0.1) Object.assign(k, groundTilt(k.x, k.y, k.z, k.yaw), { pitchV: 0, rollV: 0 });
  k.climb = k.hop = 0;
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

// The Power Punch: a glove on a spring that reaches 2.1 kart lengths past the nose.
// size: the glove's radius. It moves karts and does no damage. The glove shoots out, stays out for a
// moment and snaps back, turning with the kart all the while. It hits whatever it touches on the way,
// so the browser draws it from the same numbers.
export const PUNCH = { reach: 3.53 * KART_LENGTH, size: 1.475, spring: 0.3, outMs: 70, holdMs: 90, backMs: 120 };
const NOSE = KART_REACH + KART_RADIUS, GLOVE_FAR = NOSE + PUNCH.reach - PUNCH.size;
// How far the middle of the glove is from the middle of the kart, or null once it is back
export function gloveAt(ms) {
  const { outMs, holdMs, backMs } = PUNCH, back = ms - outMs - holdMs;
  if (back >= backMs) return null;
  return NOSE + (GLOVE_FAR - NOSE) * (ms < outMs ? Math.max(0, ms) / outMs : back < 0 ? 1 : 1 - back / backMs);
}
// Does the glove touch e while it moves from one distance to another? Without them: anywhere on its way out.
export function punchHits(k, e, from = NOSE, to = GLOVE_FAR) {
  const sx = Math.sin(k.yaw), sz = Math.cos(k.yaw), slope = -Math.tan(k.pitch || 0);
  // A wall between the two karts stops the glove
  const dx = e.x - k.x, dy = e.y - k.y, dz = e.z - k.z, n = Math.ceil(Math.hypot(dx, dy, dz) * 2);
  if (n > 2 * (GLOVE_FAR + 4)) return false;
  for (let i = 1; i < n - 1; i++) if (solidAt(k.x + dx * i / n, k.y + 0.9 + dy * i / n, k.z + dz * i / n)) return false;
  const touches = (d, size) => bodyDist2(e, { x: k.x + sx * d, z: k.z + sz * d }) < (KART_RADIUS + size) ** 2 && Math.abs(e.y - k.y - slope * d) < 1.8;
  const near = Math.min(from, to), far = Math.max(from, to);
  for (let d = NOSE; ; d = Math.min(far, d + 0.4)) { // from the nose, so a kart alongside is safe
    if (touches(d, d >= near ? PUNCH.size : PUNCH.spring)) return true;
    if (d >= far) return false;
  }
}

export const SEQ = {
  burstGap: 200,
  minigunStartup: 150,
  mineGap: 300,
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
