// Karts for the golden suites: how one is written in a file, and where the samples stand.
import * as map from '../../../shared/map.js';
import { newKart } from '../../../shared/physics.js';
import { topAt, KART_RADIUS, KART_REACH } from '../../../shared/surfaces.js';

// A kart in a golden file is the values of newKart's fields in that order, without their
// names: a file holds thousands. Anything else a function hangs on a kart is not part of
// its state and is left behind here (freezeKart sets a drift that nothing reads).
export const FIELDS = Object.keys(newKart(0, 0, 0, 0));
export const toRow = (k) => FIELDS.map((f) => k[f]);
export const fromRow = (row) => Object.fromEntries(FIELDS.map((f, i) => [f, row[i]]));

export const solids = [...map.platforms, ...map.walls];
export const slopes = map.platforms.filter((p) => p.ramp);
// How far a kart's nose reaches, and a little more: the band around a piece where things happen.
const BAND = KART_RADIUS + KART_REACH + 0.6;
const HALF_TURN = 3.142;
export const short = (v) => Math.round(v * 1000) / 1000;
export const yaw = (rng) => rng.between(-HALF_TURN, HALF_TURN);
// The highest ground at a point, or -Infinity over the void.
export const groundBelow = (x, z) => map.groundAt(x, z, 1000);

// Somewhere over one piece: on top of it if that is ground, else level with its top.
function over(rng, p, margin) {
  const x = rng.between(p.x0 - margin, p.x1 + margin), z = rng.between(p.z0 - margin, p.z1 + margin);
  const ground = groundBelow(x, z);
  return { x, z, y: ground > -Infinity ? ground : short(topAt(p, x, z) - rng.between(0, 2)) };
}
const onPad = (rng, p = rng.pick(map.pads)) => ({ x: short(p.x + rng.between(-1.3, 1.3) * p.r), z: short(p.z + rng.between(-1.3, 1.3) * p.r), y: p.y });

// Where a kart may be: on a platform, on a slope, against the side of something or hanging
// over its edge, and on a pad where the arena has any.
export function place(rng) {
  const r = rng.random();
  if (r < 0.1 && map.pads.length) return onPad(rng);
  if (r < 0.4) return over(rng, rng.pick(map.platforms), 0);
  if (r < 0.55) return over(rng, rng.pick(slopes), 0.5);
  return over(rng, rng.pick(solids), BAND);
}

// A kart in the middle of something: at speed, sliding, turning, with timers running.
// Most fields of most karts stay at rest, as in a match.
export function kartAt(rng, at, heading = yaw(rng)) {
  const k = newKart(at.x, at.y, at.z, heading);
  k.speed = rng.pick([0, rng.between(0, 24), rng.between(-24, 36)]);
  const slip = rng.between(-0.5, 0.5); // the tail does not follow the nose at once
  k.vx = short(Math.sin(heading + slip) * k.speed);
  k.vz = short(Math.cos(heading + slip) * k.speed);
  k.corner = rng.pick([0, rng.between(-1, 1)]);
  if (rng.chance(0.25)) {
    // In the air, or about to come down in this very step.
    k.grounded = false;
    k.y = short(k.y + rng.pick([rng.between(0.05, 5), rng.between(0.05, 5), rng.between(0, 0.06)]));
    k.vy = rng.between(-20, 15);
  } else if (rng.chance(0.3)) k.y = short(k.y + rng.between(-0.05, 0.3)); // a little off the ground it stands on
  if (rng.chance(0.15)) k.boostT = rng.between(0, 1.2);
  if (rng.chance(0.1)) k.orbitT = rng.pick([rng.between(0, 6), 0.004]);
  if (rng.chance(0.1)) k.starT = rng.pick([rng.between(0, 5), 0.004]);
  if (rng.chance(0.12)) k.iceT = rng.pick([rng.between(0, 3), 0.004]);
  if (rng.chance(0.15)) k.padCd = rng.between(0, 0.6);
  k.clearT = rng.pick([k.clearT, 0, rng.between(0, 0.016)]);
  if (rng.chance(0.5)) {
    Object.assign(k, { pitch: rng.between(-0.4, 0.4), roll: rng.between(-0.4, 0.4), pitchV: rng.between(-2, 2), rollV: rng.between(-2, 2) });
    k.dip = rng.pick([0, rng.between(0, 0.3)]);
  }
  k.hops = rng.pick([0, 0, 3]);
  return k;
}
export const kart = (rng) => kartAt(rng, place(rng));

// What a driver may hold: every corner of the stick, and anywhere in between.
export const input = (rng) => [rng.pick([-1, 0, 1, 1, rng.between(-1, 1)]), rng.pick([-1, 0, 1, rng.between(-1, 1)])];
