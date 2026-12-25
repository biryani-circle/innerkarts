// What the parts of server/bots.js that need no match answer in this thread's arena, for
// sim/src/bots to match: its tables, its straight lines, its road map and how a team shares
// out the work. Whole matches, think by think, are in brains.mjs.
import * as map from '../../../shared/map.js';
import { WEAPON_LIST } from '../../../shared/weapons.js';
import { Recorder, seeded } from '../golden/recorder.mjs';
import { place, short } from '../golden/karts.mjs';
import { staged, withChance } from './stage.mjs';
import * as bots from './bots-private.mjs';

const { waypoints, flagBases, boxSpots } = map;
const { BOT_LEVELS, BOT_STYLES, LANES } = bots;
const TEAMS = ['red', 'blue'];
const JOBS = ['attack', 'defend', 'escort', 'return', 'hunt', 'kill', 'camp'];
const LEVEL_FIELDS = ['think', 'react', 'aim', 'pace', 'slew', 'lead', 'dodge', 'box', 'sight', 'plan'];
const LOBS = ['sticky', 'cannon', 'sentry', 'airstrike', 'molotov'];
const any = (rng, n) => Math.floor(rng.random() * n);
// Somewhere a kart may stand, and somewhere else within `far` of it at any height nearby.
const from = (rng) => place(rng);
const around = (rng, at, far) => {
  const a = rng.between(0, 6.283), d = rng.pick([rng.between(0.5, 8), rng.between(0.5, far)]);
  return { x: short(at.x + Math.sin(a) * d), z: short(at.z + Math.cos(a) * d) };
};
// A point near a waypoint, a flag or a box, on the ground where there is any: where bots
// ask their map about.
function nearRoad(rng) {
  const at = around(rng, rng.pick([...waypoints, ...boxSpots, flagBases.red, flagBases.blue]), 30);
  const ground = map.groundAt(at.x, at.z, 1000);
  return { ...at, y: ground > -Infinity ? ground : rng.between(0, 12) };
}
// A cost for arriving at each waypoint, the same in both languages: see tests/bots.rs.
const danger = (salt) => waypoints.map((_, i) => ((i * 7 + salt) % 13) * 3);

export default function botsSuite(arena) {
  const rec = new Recorder('bots', arena);

  rec.record('BOT_LEVELS', 'exact', 3, (_, i) => [Object.keys(BOT_LEVELS)[i]],
    (name) => [...LEVEL_FIELDS.map((f) => BOT_LEVELS[name][f]), BOT_LEVELS[name].tactics ? 1 : 0]);
  rec.record('BOT_STYLES', 'exact', 5, (_, i) => [Object.keys(BOT_STYLES)[i]], (name) => {
    const s = BOT_STYLES[name];
    return [[s.label, s.free], [...JOBS.map((j) => s.cost[j] || 0), s.reach, s.box, s.fear, s.reckless ? 1 : 0]];
  });
  rec.record('pickStyle', 'exact', 200, (rng, i) => [i * 2654435761 >>> 0, Array.from({ length: any(rng, 7) }, () => rng.pick(Object.keys(BOT_STYLES)))],
    (seed, used) => withChance(seed, () => bots.pickStyle(used)));

  // Straight lines: a drive and a shot. Sums, products and comparisons only, so exact.
  rec.record('lineClear', 'exact', 3000, (rng) => { const a = from(rng), b = around(rng, a, 45); return [a.x, a.y, a.z, b.x, b.z]; }, bots.lineClear);
  rec.record('clearShot', 'exact', 2000, (rng) => {
    const a = from(rng), b = around(rng, a, 90);
    const ground = map.groundAt(b.x, b.z, 1000);
    return [a.x, a.y, a.z, b.x, ground > -Infinity ? ground : a.y, b.z];
  }, (ax, ay, az, bx, by, bz) => bots.clearShot({ x: ax, y: ay, z: az }, { x: bx, y: by, z: bz }));

  // The road map.
  rec.record('LANES', 'exact', 1, () => [], () => LANES);
  rec.record('ROUTE', 'exact', 600, (rng) => [any(rng, waypoints.length), any(rng, waypoints.length)], (i, j) => bots.ROUTE[i][j]);
  rec.record('closest', 'exact', 400, (rng) => { const p = nearRoad(rng); return [p.x, p.y, p.z]; }, (x, y, z) => bots.closest({ x, y, z }));
  rec.record('travel', 'exact', 500, (rng) => { const a = nearRoad(rng), b = nearRoad(rng); return [a.x, a.y, a.z, b.x, b.y, b.z]; },
    (ax, ay, az, bx, by, bz) => bots.travel({ x: ax, y: ay, z: az }, { x: bx, y: by, z: bz }));
  rec.record('nearestWp', 'exact', 600, (rng) => { const p = nearRoad(rng); return [p.x, p.y, p.z, rng.chance(0.6)]; }, bots.nearestWp);
  rec.record('findPath', 'exact', 500, (rng) => [any(rng, waypoints.length), any(rng, waypoints.length), rng.pick([null, ...LANES]), rng.pick([null, null, any(rng, 13)])],
    (a, b, lane, salt) => bots.findPath(a, b, lane, salt === null ? null : danger(salt)));

  // Where each team lies in wait. A spot is placed with a sine and a cosine, hence close.
  for (const team of TEAMS) {
    const spots = bots.hideouts(team);
    rec.record(`hideouts ${team}`, 'close', spots.length, (_, i) => [i], (i) => {
      const s = spots[i];
      return [s.x, s.y, s.z, s.face, s.score, s.home ? 1 : 0];
    });
  }

  rec.record('lobHold', 'exact', 300, (rng) => [rng.pick([rng.between(0, 110), rng.between(7, 60)]), rng.pick([0, rng.between(-10, 30)]), rng.pick(LOBS)], bots.lobHold);

  // How a team shares out the work: a match frozen in some situation, planned twice.
  rec.record('TeamPlan', 'exact', 160, (rng, i) => [i * 40503 + 11 >>> 0, rng.pick(Object.keys(BOT_LEVELS)), situation(rng)], (seed, level, scene) => withChance(seed, () => {
    const game = staged(scene, bots, BOT_LEVELS[level]);
    const jobs = (team) => [...game.players.values()].filter((p) => p.bot && p.team === team).map((p) => [p.id, p.brain.job, p.brain.lane ?? null]);
    const out = [];
    for (const now of scene.at) for (const team of TEAMS) { game.plans[team].update(now); out.push(jobs(team)); }
    return out;
  }));
  return rec;
}

// A match frozen at some moment: who stands where with what, where the flags are, the
// score and the clock. Written as the world patch of stage.mjs.
function situation(rng) {
  const T0 = 1000000, drivers = [], karts = [];
  const size = { red: 1 + any(rng, 5), blue: 1 + any(rng, 5) };
  let id = 1;
  for (const [t, team] of TEAMS.entries()) {
    for (let n = 0; n < size[team]; n++, id++) {
      const at = nearRoad(rng), alive = rng.chance(0.9) ? 1 : 0;
      drivers.push([id, t, alive, 100, rng.chance(0.4) ? rng.pick(WEAPON_LIST) : null, null, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, rng.chance(0.85) ? 1 : 0]);
      karts.push([id, at.x, Number.isFinite(at.y) ? at.y : 0, at.z, rng.between(-3.142, 3.142), 0, 0]);
    }
  }
  // A flag is at home, or lies somewhere, or is with a living enemy.
  const flags = TEAMS.map((team, t) => {
    const thieves = drivers.filter((d) => d[1] !== t && d[2]);
    const state = rng.pick(['home', 'home', 'dropped', 'carried', 'returning']);
    if (state === 'carried' && thieves.length) {
      const thief = rng.pick(thieves), k = karts.find((row) => row[0] === thief[0]);
      thief[7] = 1;
      return ['carried', thief[0], k[1], k[2], k[3]];
    }
    const at = state === 'dropped' ? nearRoad(rng) : flagBases[team];
    return [state === 'carried' ? 'home' : state, 0, at.x, Number.isFinite(at.y) ? at.y : 0, at.z];
  });
  const late = rng.chance(0.4), plan = 4000;
  return {
    d: drivers, k: karts, f: flags, s: [any(rng, 3), any(rng, 3)],
    m: [rng.pick(['playing', 'playing', 'overtime', 'waiting']), 480000, late ? T0 - 400000 : T0 - 1000],
    at: [T0, T0 + plan + 1],
  };
}
