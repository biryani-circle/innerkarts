import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARENA, TEAMS, flagBases, spawns, groundAt, blocked, boxSpots, waypoints, wpEdges } from '../shared/map.js';
import { newKart, stepKart, collideKarts, collideAll, knockKart } from '../shared/physics.js';
import { STEP } from '../shared/net.js';

// How many steps a kart makes in this many seconds
const stepsIn = (seconds) => Math.round(seconds / STEP);

// An empty stretch of ground away from both bases
const FIELD = ARENA === 'showdown' ? { x: 95, z: 35 } : { x: 66, z: 0 };

test('a kart that drives into another shoves it along and is held back', () => {
  const y = groundAt(FIELD.x, FIELD.z, 50), pair = () => [{ ...newKart(FIELD.x, y, FIELD.z, 0), vz: 20, speed: 20 }, newKart(FIELD.x, y, FIELD.z + 2, 0)];
  const [a, b] = pair();
  collideAll([a, b], () => true);
  // Three quarters of the speed go to the kart that was hit
  assert.ok(Math.abs(a.vz - 5) < 1e-9 && Math.abs(b.vz - 15) < 1e-9, `${a.vz} ${b.vz}`);
  assert.ok(Math.abs(a.speed - 5) < 1e-9 && Math.abs(b.speed - 15) < 1e-9, 'and the wheels go along');
  // The first one makes all the room, and the other then need not move: they end exactly apart
  assert.ok(Math.abs(a.z - (FIELD.z - 0.5)) < 1e-9 && b.z === FIELD.z + 2, `${a.z} ${b.z}`);
  // The order of the karts makes no difference to their speeds, and a browser that moves only its own kart agrees
  const [c, d] = pair();
  collideAll([d, c], () => true);
  assert.deepEqual([c.vz, d.vz], [a.vz, b.vz]);
  const [mine, other] = pair();
  collideKarts(mine, [{ ...other }]);
  assert.deepEqual(mine, a);
  assert.deepEqual(other, pair()[1], 'each kart moves only itself');
  // Still touching, but already moving apart
  Object.assign(b, { z: a.z + 2.5 });
  const same = [{ ...a }, { ...b }];
  collideAll([a, b], () => true);
  assert.deepEqual([a, b], same, 'karts that move apart are left alone');
});

// ---------- arena ----------

test('both teams have the same way to go, from the flag, the spawns and the pickups', () => {
  const links = waypoints.map(() => []);
  for (const [a, b, lane, kind] of wpEdges) {
    const d = Math.hypot(waypoints[a].x - waypoints[b].x, waypoints[a].z - waypoints[b].z);
    links[a].push([b, d]);
    if (kind !== 'drop') links[b].push([a, d]);
  }
  const at = (p) => waypoints.reduce((best, w, i) => {
    const d = (w.x - p.x) ** 2 + (w.z - p.z) ** 2 + ((w.y - p.y) * 4) ** 2;
    return d < best[1] ? [i, d] : best;
  }, [0, Infinity])[0];
  const road = (from, to, avoid = new Set()) => {
    const dist = waypoints.map(() => Infinity), prev = [], open = new Set([from]);
    dist[from] = 0;
    for (const u of open) {
      open.delete(u);
      for (const [v, d] of links[u]) if (!avoid.has(v) && dist[u] + d < dist[v] - 1e-9) { dist[v] = dist[u] + d; prev[v] = u; open.add(v); }
    }
    const via = [];
    for (let u = prev[to]; u !== undefined && u !== from; u = prev[u]) via.push(u);
    return { d: dist[to], via };
  };
  const base = { red: at(flagBases.red), blue: at(flagBases.blue) };
  const out = road(base.red, base.blue), back = road(base.blue, base.red);
  assert.ok(Number.isFinite(out.d) && Math.abs(out.d - back.d) < 0.01, `${out.d} and ${back.d}`);
  // Close the middle of the best road and there is still another way
  assert.ok(Number.isFinite(road(base.red, base.blue, new Set([out.via[out.via.length >> 1]])).d));
  const near = (team) => boxSpots.map((b) => Math.hypot(b.x - flagBases[team].x, b.z - flagBases[team].z)).sort((a, b) => a - b);
  near('red').forEach((d, i) => assert.ok(Math.abs(d - near('blue')[i]) < 0.01));
  for (const team of TEAMS) for (const s of [...spawns[team], flagBases[team]]) assert.equal(blocked(s.x, s.z, s.y, s.yaw ?? 0), false);
});

test('reckless driving rarely leaves Showdown and never gets a kart stuck in a wall', { skip: ARENA !== 'showdown' }, () => {
  let seed = 5;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  let fell = 0; // a kart at full speed off a high deck can clear a rail
  for (let run = 0; run < 24; run++) {
    const s = [...spawns.red, ...spawns.blue][run % 18], k = newKart(s.x, s.y, s.z, s.yaw);
    let inp = { throttle: 1, steer: 0 };
    // A minute of driving: new controls every two thirds of a second, and a knock now and then
    for (let i = 0; i < stepsIn(60); i++) {
      if (i % stepsIn(2 / 3) === 0) inp = { throttle: rnd() < 0.8 ? 1 : -1, steer: Math.round(rnd() * 2 - 1) };
      if (i % stepsIn(11.7) === stepsIn(11.7) - 1) knockKart(k, (rnd() - 0.5) * 30, 10, (rnd() - 0.5) * 30);
      stepKart(k, inp, STEP);
      assert.ok([k.x, k.y, k.z, k.vx, k.vz].every(Number.isFinite), `run ${run}`);
      if (k.y < -6) { fell++; break; }
    }
    assert.equal(blocked(k.x, k.z, k.y), false);
  }
  // Over 600 such minutes it is about one in fifteen, so a few more in 24 are chance
  assert.ok(fell <= 4, `${fell} of 24 minutes ended in a fall`);
});

