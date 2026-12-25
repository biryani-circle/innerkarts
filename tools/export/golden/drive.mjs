// Whole drives through this thread's arena with shared/physics.js, a few seconds each, for
// sim/src/physics.rs to follow step by step. physics.mjs holds single calls to the exact
// same answer. This shows how far apart the two get when each step starts from the last.
//
// A case is one drive. Its rows are stretches of CHECK steps:
//   args  [steps, [[throttle, steer] for each kart], what happens first or null]
//   want  every kart after those steps, as rows (see karts.mjs)
// The first row makes no steps, so its answer is the karts as they start. What happens
// first is { knock: [kart, vx, vy, vz] }, { freeze: [kart, seconds] }, { cold: [kart, seconds] }
// or { punch: [kart, yaw, spin, power] }, which asks onRamp how much of a ramp the kart is on.
// A step is the server's: every kart moves, then collideAll, with the teams of physics.mjs.
import * as map from '../../../shared/map.js';
import * as physics from '../../../shared/physics.js';
import { STEP, TICK_HZ } from '../../../shared/net.js';
import { Recorder } from './recorder.mjs';
import { toRow, groundBelow, solids, slopes } from './karts.mjs';
import { bumps } from './physics.mjs';

// Karts are recorded after every so many steps: often enough to see where two drives part.
const CHECK = 4;
const stretches = (seconds) => Math.round(seconds * TICK_HZ / CHECK);
const top = (p) => p.top ?? p.y1;
const HALF_PI = Math.PI / 2;

// A kart standing on the ground at a point. A drive that starts in the void or in a wall
// is a mistake in this file, so it stops the export.
function parked(x, z, yaw, more = {}) {
  const y = groundBelow(x, z);
  if (!(y > -Infinity) || map.blocked(x, z, y, yaw)) throw new Error(`no room for a kart at ${x}, ${z}`);
  return { ...physics.newKart(x, y, z, yaw), ...more };
}
const ahead = (k, d, side = 0) => [k.x + Math.sin(k.yaw) * d + Math.cos(k.yaw) * side, k.z + Math.cos(k.yaw) * d - Math.sin(k.yaw) * side];
const free = (x, z, yaw) => { const y = groundBelow(x, z); return y > -Infinity && !map.blocked(x, z, y, yaw); };

// The four ways off a box, as [x step, z step, heading that way].
const WAYS = [[1, 0, HALF_PI], [-1, 0, -HALF_PI], [0, 1, 0], [0, -1, Math.PI]];
// The first place that passes: beside or on each piece in turn, looking each way.
function find(pieces, spot) {
  for (const p of pieces) for (const way of WAYS) { const found = spot(p, way); if (found) return found; }
  throw new Error('this arena has no place for one of the drives');
}
// Facing a tall side at an angle, a few lengths away from it.
const atWall = () => find(solids, (p, [dx, dz, heading]) => {
  const x = (p.x0 + p.x1) / 2 - dx * ((p.x1 - p.x0) / 2 + 7), z = (p.z0 + p.z1) / 2 - dz * ((p.z1 - p.z0) / 2 + 7);
  return free(x, z, heading) && top(p) - groundBelow(x, z) > 2 && map.blocked(x + dx * 6, z + dz * 6, groundBelow(x, z)) && parked(x, z, heading + 0.6);
});
// The same across level ground, with a side ahead that no kart drives up or around: this
// far off square to it.
const facingWall = (angle) => find(solids, (p, [dx, dz, heading]) => {
  const x = (p.x0 + p.x1) / 2 - dx * ((p.x1 - p.x0) / 2 + 7), z = (p.z0 + p.z1) / 2 - dz * ((p.z1 - p.z0) / 2 + 7), y = groundBelow(x, z);
  const wide = (dz ? p.x1 - p.x0 : p.z1 - p.z0) > 8, level = [1, 2.5, 4].every((d) => groundBelow(x + dx * d, z + dz * d) === y && free(x + dx * d, z + dz * d, heading));
  return free(x, z, heading) && wide && level && top(p) - y > 2.4 && (p.bottom ?? p.y0) <= y && !p.ramp && map.blocked(x + dx * 7, z + dz * 7, y) && parked(x, z, heading + angle);
});
// At the foot of a slope, looking up it.
const atSlope = () => find(slopes, (p, [dx, dz, heading]) => {
  const { axis, y0, y1 } = p.ramp;
  if ((axis === 'x' ? dx : dz) !== Math.sign(y1 - y0)) return null;
  const x = (p.x0 + p.x1) / 2 - dx * ((p.x1 - p.x0) / 2 - 1), z = (p.z0 + p.z1) / 2 - dz * ((p.z1 - p.z0) / 2 - 1);
  return free(x, z, heading) && parked(x, z, heading);
});
// On a flat top with its tail toward a drop. `landing` says whether what is below will do.
const atDrop = (landing) => find(map.platforms.filter((p) => !p.ramp), (p, [dx, dz, heading]) => {
  const x = (p.x0 + p.x1) / 2 + dx * ((p.x1 - p.x0) / 2 - 5), z = (p.z0 + p.z1) / 2 + dz * ((p.z1 - p.z0) / 2 - 5);
  const below = [6.5, 9, 12].map((d) => groundBelow(x + dx * d, z + dz * d));
  const clear = [2, 4, 6.5].every((d) => !map.blocked(x + dx * d, z + dz * d, top(p), heading + Math.PI));
  return free(x, z, heading + Math.PI) && groundBelow(x, z) === top(p) && clear && below.every((g) => top(p) - g > 1.5 && landing(g)) && parked(x, z, heading + Math.PI);
});
// Down to lower ground where the arena has such a ledge, else off into the void.
function atLedge() {
  try { return atDrop((g) => g > -Infinity); } catch { return atDrop(() => true); }
}
// A few lengths before a pad of this type, driving onto it.
const beforePad = (type) => {
  const p = map.pads.find((pad) => pad.type === type), heading = Math.atan2(p.dx, p.dz);
  return parked(p.x - p.dx * 8, p.z - p.dz * 8, heading);
};

const [GO, BACK, COAST] = [[1, 0], [-1, 0], [0, 0]];
const [LEFT, RIGHT] = [[1, -1], [1, 1]];

// Every drive: the karts at the start, then [seconds, what each driver holds, what happens first].
function drives() {
  // From the spawn with the most open ground ahead of it.
  const runway = (k) => { let d = 0; while (d < 100 && free(...ahead(k, d), k.yaw)) d += 2; return d; };
  const spawn = map.spawns.red.reduce((best, k) => (runway(k) > runway(best) ? k : best));
  const start = (more) => parked(spawn.x, spawn.z, spawn.yaw, more);
  const facing = (k, d, side = 0, more = {}) => parked(...ahead(k, d, side), k.yaw + Math.PI, more);
  const beside = (k, d, side, more = {}) => parked(...ahead(k, d, side), k.yaw, more);
  const all = {
    'accelerate and brake': [[start()], [1.25, [GO]], [1, [BACK]], [0.75, [COAST]]],
    weave: [[start()], ...Array.from({ length: 8 }, (_, i) => [0.375, [i % 2 ? LEFT : RIGHT]])],
    circle: [[start()], [1, [GO]], [2.5, [RIGHT]]],
    'wall scrape': [[atWall()], [1.75, [GO]], [0.75, [BACK]]],
    slope: [[atSlope()], [0.75, [GO]], [0.75, [[1, 0.3]]], [1, [BACK]]],
    'boosted over a slope': [[{ ...atSlope(), boostT: 3, speed: 30 }], [3, [GO]]],
    'reverse off a ledge': [[atLedge()], [1.5, [BACK]], [0.75, [GO]]],
    'frozen in a turn': [[start()], [1.5, [RIGHT]], [1.5, [RIGHT], { freeze: [0, 1] }], [0.5, [GO]]],
    'knocked into the air': [[start()], [0.5, [GO]], [1.5, [[0, -1]], { knock: [0, 5, 14, -4] }], [1, [BACK]]],
    'spikes and a star': [[start({ orbitT: 1.2, starT: 0.6 })], [1, [GO]], [1.5, [RIGHT]]],
    'two karts head on': [[start(), facing(start(), 22)], [3, [GO, GO]]],
    'three karts in a heap': [[start(), facing(start(), 20, 0.8), beside(start(), 10, -0.6)], [1.5, [GO, GO, COAST]], [1.5, [RIGHT, LEFT, BACK]]],
    // The first has a star: it passes through the enemy ahead and bumps its teammate.
    'ramming through': [[start({ starT: 5 }), beside(start(), 9, 0.4), beside(start(), 18, -0.4)], [2.5, [GO, COAST, COAST]]],
    // Changing direction: the wheels brake first, and the steering comes back as the kart gets going.
    'brake and turn': [[start()], [1.25, [GO]], [1, [[-1, 1]]], [1, [[1, -1]]], [0.5, [[-1, -1]]]],
    // Square into a wall: the nose rides up it and the kart rolls back. Then held against it.
    'head on into a wall': [[facingWall(0)], [2, [GO]], [0.75, [BACK]], [0.75, [[1, 0.5]]]],
    'boosted into a wall': [[{ ...facingWall(0.25), boostT: 3, speed: 30 }], [2.5, [GO]]],
    'spiky over a slope': [[{ ...atSlope(), orbitT: 6 }], [3, [GO]]],
    frostbite: [[start()], [1, [GO]], [1.5, [RIGHT], { cold: [0, 1] }], [1, [GO]]],
    // Punches: across open ground, into a wall, up a slope and into another kart.
    'punched across the floor': [[start()], [0.5, [GO]], [1.5, [RIGHT], { punch: [0, spawn.yaw + 0.3, 3.5, 1] }], [1.5, [GO]]],
    'punched into a wall': [[facingWall(0.6)], [2, [GO], { punch: [0, facingWall(0.2).yaw, -3, 1] }], [1, [BACK]]],
    'punched along a wall': [[facingWall(-0.4)], [2, [COAST], { punch: [0, facingWall(1.1).yaw, 4.5, 0.7] }], [1, [GO]]],
    'punched up a slope': [[atSlope()], [0.25, [GO]], [2.5, [COAST], { punch: [0, atSlope().yaw, 2, 1] }], [0.75, [GO]]],
    'punched into another kart': [[start(), beside(start(), 9, 0.5), beside(start(), 14, -1)], [0.25, [COAST, GO, BACK]], [2.5, [GO, GO, COAST], { punch: [0, spawn.yaw, 0, 1] }]],
    // Bumps between karts that both move: from behind, and side by side into each other.
    'rear ended': [[start(), beside(start(), 8, 0.3)], [1, [GO, COAST]], [1.5, [GO, GO]], [0.75, [BACK, GO]]],
    'side by side': [[start(), beside(start(), 0, 3.4)], [2.5, [[1, 0.25], [1, -0.25]]], [1, [[1, -0.4], [1, 0.4]]]],
  };
  for (const type of ['boost', 'jump']) {
    if (map.pads.some((p) => p.type === type)) all[`${type} pad`] = [[beforePad(type)], [0.75, [GO]], [2, [BACK]]];
  }
  return all;
}

const ACTS = {
  knock: (karts, [i, vx, vy, vz]) => physics.knockKart(karts[i], vx, vy, vz),
  freeze: (karts, [i, seconds]) => physics.freezeKart(karts[i], seconds),
  // Frostbite is only a timer on the kart.
  cold: (karts, [i, seconds]) => { karts[i].coldT = seconds; },
  punch: (karts, [i, yaw, spin, power]) => physics.punchKart(karts[i], yaw, spin, power, physics.onRamp(karts[i], yaw)),
};

export default function drive(arena) {
  const rec = new Recorder('drive', arena);
  for (const [name, [karts, ...plan]] of Object.entries(drives())) {
    const rows = [[0, karts.map(() => COAST), null]];
    for (const [seconds, held, first = null] of plan) {
      for (let i = 0; i < stretches(seconds); i++) rows.push([CHECK, held, i === 0 ? first : null]);
    }
    rec.record(name, 'close', rows.length, (_, i) => rows[i], (steps, held, first) => {
      if (first) for (const [act, how] of Object.entries(first)) ACTS[act](karts, how);
      for (let s = 0; s < steps; s++) {
        karts.forEach((k, i) => physics.stepKart(k, { throttle: held[i][0], steer: held[i][1] }, STEP));
        physics.collideAll(karts, bumps(karts));
      }
      return karts.map(toRow);
    });
  }
  return rec;
}
