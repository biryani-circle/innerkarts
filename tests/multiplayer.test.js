// Driving, aiming and the Sonic Slash as the browser works them out from shared/. What the
// server makes of two drivers and their weapons is tested in sim/tests/game_multiplayer.rs.
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blocked, ARENA, groundAt, spawns } from '../shared/map.js';
import { newKart, stepKart, groundLift, MAX_SPEED, SPIKY_MULTIPLIER } from '../shared/physics.js';
import { WEAPONS, lobPreview, strikeSpot, lobTime, aimShare, chargePower, chargeFull, TIERS, lobLaunch, lobRange, volleyPower, shotLaunch, flyShot, lobPath, SLASH, slashPath, slashKart, slashHits } from '../shared/weapons.js';
import { STEP } from '../shared/net.js';
import { Prediction } from '../public/js/prediction.js';

// How many steps a kart makes in this many seconds
const stepsIn = (seconds) => Math.round(seconds / STEP);

test('local prediction replays only unacknowledged commands and converges after a delayed correction', () => {
  const [x, z] = ARENA === 'showdown' ? [80, 28] : [66, 0];
  // The server's side of it: one step for each command it was sent, and the last one it ran
  const server = { q: 1, ack: 0, owed: 0, frozen: 0, kart: newKart(x, 0, z, Math.PI / 2) };
  const receive = ({ s, n, throttle, steer }) => {
    for (let i = 0; i < n; i++) stepKart(server.kart, { throttle, steer }, STEP);
    server.ack = s;
    return { ...server, kart: { ...server.kart } };
  };
  const k = { ...server.kart };
  const mirror = { ...server.kart };
  const sent = [];
  const client = new Prediction(server.q, (cmd) => sent.push(cmd));
  // Eight frames of two steps each. A frame's commands leave as one message.
  for (let frame = 0; frame < 8; frame++) {
    const cmd = { throttle: 1, steer: frame < 4 ? 0 : 0.3 };
    for (let i = 0; i < 2; i++) {
      stepKart(mirror, cmd, STEP);
      client.advance(k, cmd, []);
    }
    client.flush();
  }
  assert.ok(sent.every((m) => m.n === 2));
  for (let i = 0; i < 8; i++) {
    const self = receive(sent[i]);
    if (i === 3) k.x += 1;
    client.reconcile(k, self, [], true);
    assert.deepEqual(k, mirror);
    assert.equal(client.pending.length, 14 - 2 * i);
  }
  assert.deepEqual(k, server.kart);
  assert.ok(Math.abs(client.pose(k, 1).x - server.kart.x) < 1e-6);
  assert.equal(sent.length, 8);
});

test('forward and reverse have matching acceleration, top speed and coasting in either direction', () => {
  for (const orbitT of [0, 6]) {
    const forward = newKart(ARENA === 'showdown' ? 81 : 64, 0, ARENA === 'showdown' ? 28 : 0, Math.PI / 2);
    const reverse = { ...forward, yaw: -Math.PI / 2 };
    forward.orbitT = reverse.orbitT = orbitT;
    // Full throttle is reached after 1.42 s. Let go a little later and coast.
    for (let i = 0; i < stepsIn(1.63); i++) {
      const throttle = i < stepsIn(1.5) ? 1 : 0;
      stepKart(forward, { throttle, steer: 0 }, STEP);
      stepKart(reverse, { throttle: -throttle, steer: 0 }, STEP);
      assert.equal(forward.speed, -reverse.speed);
      assert.equal(forward.x, reverse.x);
      if (i === stepsIn(1.47)) assert.equal(forward.speed, MAX_SPEED * (orbitT ? SPIKY_MULTIPLIER : 1));
    }
  }
});

test('straight shots never leave the line of the nose, on ramps, over edges or while sliding', { skip: ARENA !== 'showdown' }, () => {
  const settle = (x, y, z, yaw) => { const k = newKart(x, y, z, yaw); for (let i = 0; i < stepsIn(1); i++) stepKart(k, { throttle: 0, steer: 0 }, STEP); return k; };
  const karts = [];
  for (const yaw of [Math.PI / 2, -Math.PI / 2, 0, 0.7]) for (let x = 30; x < 82; x += 3) karts.push(settle(x, groundAt(x, 24.5, 20), 24.5, yaw));
  let edge = 0;
  while (groundAt(163, edge + 0.05, 8.5) > 8) edge += 0.05;
  for (const past of [-0.6, 0, 0.5, 0.8]) karts.push(settle(163, groundAt(163, edge - 1, 20), edge + past, 0));
  assert.ok(karts.some((k) => k.pitch > 0.1) && karts.some((k) => k.pitch < -0.1));
  for (const k of karts) for (const slide of [0, 9]) for (const kind of ['heavy', 'rocket', 'frost', 'burst']) {
    k.vx = Math.cos(k.yaw) * slide; k.vz = -Math.sin(k.yaw) * slide; // sideways
    const shots = shotLaunch(k, kind === 'burst' ? 'bullet' : kind), s = shots[shots.length >> 1], from = { ...s };
    const nose = [Math.sin(k.yaw) * Math.cos(k.pitch), -Math.sin(k.pitch), Math.cos(k.yaw) * Math.cos(k.pitch)];
    for (let i = 0; i < 300; i++) flyShot(s, kind === 'burst' ? 'bullet' : kind, 1 / 150);
    const d = Math.hypot(s.x - from.x, s.y - from.y, s.z - from.z);
    [s.x - from.x, s.y - from.y, s.z - from.z].forEach((v, a) => assert.ok(Math.abs(v / d - nose[a]) < 1e-9, `${kind} bends`));
  }
});

test('the aim follows the start of the real throw, straight, and grows evenly whatever is ahead', () => {
  const free = { x: 95, y: 500, z: 35, yaw: Math.PI / 2, pitch: 0, roll: 0, vx: 0, vz: 0 }; // nothing up here to hit
  for (const pose of [{}, { pitch: -0.35 }, { pitch: 0.3 }, { roll: 0.3 }, { vx: 9, vz: -4 }]) for (const yaw of [0, 1, Math.PI / 2, -2.4]) {
    const k = { ...free, yaw, ...pose }, sizes = [];
    for (let i = 0; i <= 10; i++) {
      const pts = lobPreview(k, i / 10), real = lobPath(k, i / 10), end = pts.at(-1), slant = pts[0][0] * Math.cos(yaw) - pts[0][2] * Math.sin(yaw);
      for (const p of pts) {
        assert.ok(Math.abs(p[0] * Math.cos(yaw) - p[2] * Math.sin(yaw) - slant) < 1e-9, 'no bend to the side');
        assert.ok(real.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 0.35), 'on the real path');
      }
      if (!k.vx) { const share = Math.hypot(end[0] - k.x, end[2] - k.z) / lobRange(i / 10); assert.ok(share > 0.12 && share < 0.5, `well short of the landing: ${share}`); }
      sizes.push(Math.hypot(end[0] - k.x, end[2] - k.z));
    }
    assert.ok(sizes.every((v, i) => !i || v > sizes[i - 1]), 'always growing');
    for (const at of [{ x: 100, z: 12, y: 0 }, { x: 150, z: 0, y: 8 }]) { // under the platform's wall, and on top of it
      const here = lobPreview({ ...k, ...at }, 0.6), there = lobPreview(k, 0.6);
      here.forEach((p, i) => assert.ok(Math.abs(p[0] - at.x - there[i][0] + k.x) + Math.abs(p[1] - at.y - there[i][1] + k.y) < 1e-6));
    }
  }
});

test('the game world only calls methods it has', () => {
  const code = readFileSync(new URL('../public/js/world.js', import.meta.url), 'utf8'), body = code.slice(code.indexOf('export class World {'));
  const has = new Set([...body.matchAll(/^  (?:async |get |set )?(\w+)\(.*\{/gm)].map((m) => m[1])), set = new Set([...body.matchAll(/this\.(\w+)\s*=[^=]/g)].map((m) => m[1]));
  const missing = [...body.matchAll(/this\.(\w+)\(/g)].map((m) => m[1]).filter((n) => !has.has(n) && !set.has(n));
  assert.deepEqual([...new Set(missing)], []);
  const main = readFileSync(new URL('../public/js/main.js', import.meta.url), 'utf8');
  const asked = [...main.matchAll(/\bworld\.(\w+)\(/g)].map((m) => m[1]).filter((n) => !has.has(n) && !set.has(n));
  assert.deepEqual([...new Set(asked)], []);
});

test('a full lob from the tip of the flag platform reaches the low triangle at the top of the ramp', { skip: ARENA !== 'showdown' }, () => {
  for (const s of [-1, 1]) {
    const x = s * 46 * 2.72, k = newKart(x, groundAt(x, 0, 20), 0, -s * Math.PI / 2);
    const [ex, ey] = lobPath(k, 1).at(-1);
    assert.ok(s * ex > 13 * 2.72 && s * ex < 16.8 * 2.72 && ey > 8, `lands at ${ex}, ${ey}`);
  }
});

test('a tilted kart throws exactly like a level one', () => {
  const k = newKart(3, 5, 7, 0.8), flat = lobLaunch(k, 0.5);
  for (const tilt of [{ pitch: -0.27 }, { pitch: 0.3 }, { roll: 0.27 }, { pitch: 0.2, roll: -0.3, dip: 0.4 }]) assert.deepEqual(lobLaunch({ ...k, ...tilt }, 0.5), flat);
});

// Ground, ramps, edges and platforms all over the map, each kart settled into its tilt there
function* places(count) {
  let seed = 11;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  while (count) {
    const x = (rnd() - 0.5) * 440, z = (rnd() - 0.5) * 180, yaw = rnd() * 6.28, y = groundAt(x, z, 30);
    if (!(y > -5 && y < 12) || blocked(x, z, y, yaw)) continue;
    const k = newKart(x, y, z, yaw);
    for (let i = 0; i < stepsIn(0.5); i++) stepKart(k, { throttle: 0, steer: 0 }, STEP);
    if (k.y < -5 || !k.grounded) continue;
    count--;
    yield k;
  }
}

test('anywhere on the map, the arrow of every lob lies on the path of the throw', () => {
  let tilted = 0, thrown = 0;
  for (const place of places(60)) for (const w of ['cannon', 'sticky', 'sentry', 'airstrike', 'molotov']) for (const held of [0.25, 0.6, 1]) {
    const power = chargePower(held * chargeFull(w), w), from = { ...place };
    const first = w === 'cannon' ? volleyPower(power, 0) : power, seen = lobPreview(from, first, w);
    // What is thrown: the server launches it as lobLaunch says
    const shot = lobLaunch(from, first, w);
    thrown++;
    if (Math.abs(place.pitch) + Math.abs(place.roll) > 0.05) tilted++;
    // The arrow is the shot's own path
    const tip = seen.at(-1), f = { ...shot };
    for (let i = 0; i < 200; i++) flyShot(f, w === 'cannon' ? 'shell' : w, lobTime(first, w) * aimShare(first) / 200);
    assert.ok(Math.hypot(f.x - tip[0], f.y - tip[1], f.z - tip[2]) < 0.01, `${w}: arrow off the path`);
  }
  assert.ok(tilted > 20 && thrown === 900, `${tilted} of ${thrown} from a tilt`);
});

test('driving over ramps, lips and platforms never swings the aim', () => {
  let steps = 0;
  for (const k of places(80)) {
    let was = null;
    for (let i = 0; i < stepsIn(3.33); i++) {
      const { vx, vz } = k;
      stepKart(k, { throttle: 1, steer: i % stepsIn(1.33) < stepsIn(0.67) ? 0.2 : -0.1 }, STEP);
      if (k.y < -5) break;
      const sy = Math.sin(k.yaw), cy = Math.cos(k.yaw), tip = lobPreview(k, 0.6).at(-1), spot = strikeSpot(k, 0.6);
      for (const p of [tip, spot]) assert.ok(Math.abs((p[0] - k.x) * cy - (p[2] - k.z) * sy) < 1e-9, 'dead ahead');
      const now = [(tip[0] - k.x) * sy + (tip[2] - k.z) * cy, tip[1] - k.y, (spot[0] - k.x) * sy + (spot[2] - k.z) * cy];
      const push = Math.hypot(k.vx - vx, k.vz - vz);
      // Only the kart's own change of speed may move them
      if (was) { now.forEach((v, a) => assert.ok(Math.abs(v - was[a]) < push * 1.5 + Math.abs(was[3]) * 0.1 + 0.05, `${v} after ${was[a]}`)); steps++; }
      was = [...now, Math.hypot(k.vx, k.vz) * 12 * STEP]; // a little more than it moves in a step
    }
  }
  assert.ok(steps > 10000);
});

test('a Sonic Slash cuts up and down a slope, off its edges, and never through the floor', { skip: ARENA !== 'showdown' && 'measured on Showdown' }, () => {
  const [x, z] = [17.5 * 2.72, 9 * 2.72], at = (X, Z, yaw, y = groundAt(X, Z, 20)) => newKart(X, y, Z, yaw); // the ramp climbs toward the middle
  assert.ok(groundAt(x - 8, z, 20) - groundAt(x + 8, z, 20) > 3);
  for (const [from, to] of [[8, -8], [-8, 8], [3, -7], [-5, 6]]) {
    const yaw = Math.PI / 2 * Math.sign(to - from), me = at(x + from, z, yaw);
    for (const turn of [0, 1, 2]) assert.ok(slashHits(slashPath(me), at(x + to, z, turn)), `${from} to ${to}`);
    assert.ok(!slashHits(slashPath(me), at(x + to, z + 1.8, yaw)), 'still only on the line');
    // In the air over the slope, looking down it
    assert.ok(slashHits(slashPath({ ...me, y: me.y + 1.5, grounded: false }), at(x + to, z, 0)), 'from a jump');
    const k = { ...me };
    slashKart(k);
    if (k.grounded) assert.ok(groundLift(k) < 0.15, `lies on the ground: ${groundLift(k)}`);
  }
  // Up on the flag platform and right below it: the floor is in the way
  assert.ok(!slashHits(slashPath(at(160, 0, Math.PI / 2)), newKart(170, 0, 0, 0)));
});

test('a Sonic Slash follows the ground, stops at walls and never ends inside one', () => {
  let far = 0, short = 0;
  for (const s of [...spawns.red, ...spawns.blue]) for (let i = 0; i < 72; i++) {
    const k = newKart(s.x, s.y, s.z, i * Math.PI / 36), path = slashPath(k);
    path.forEach(([x, y, z], j) => {
      assert.ok(!j || !blocked(x, z, y, k.yaw));
      assert.ok(y >= groundAt(x, z, y) - 1e-9);
      if (j) assert.ok(y - path[j - 1][1] <= 0.7 + 1e-9);
    });
    const d = Math.hypot(path.at(-1)[0] - s.x, path.at(-1)[2] - s.z);
    assert.ok(d < SLASH.range + 1e-6);
    if (d > SLASH.range - 0.1) far++; else short++;
  }
  assert.ok(far > 0 && short > 0, `${far} full, ${short} stopped by a wall`);
});

test('pickups come in three tiers, with Invincibility and the Airstrike the rarest', () => {
  assert.deepEqual(TIERS[0].items.toSorted(), ['burst', 'minigun', 'rocket']);
  assert.deepEqual(TIERS[2].items.toSorted(), ['airstrike', 'shield']);
  for (const w of ['sentry', 'cannon', 'sticky']) assert.equal(WEAPONS[w].tier, 1);
  assert.deepEqual(TIERS.flatMap((x) => x.items).toSorted(), Object.keys(WEAPONS).toSorted());
  const total = Object.values(WEAPONS).reduce((s, w) => s + w.weight, 0);
  assert.ok(WEAPONS.shield.weight / total < 0.04 && WEAPONS.shield.weight < WEAPONS.sentry.weight && WEAPONS.rocket.weight / total > 0.13);
});

test('a kart pinned against a wall can still steer itself free at the full rate', () => {
  const [x, z] = ARENA === 'showdown' ? [80 * 2.72 - 3.6, 0] : [102 - 2.3, 10];
  const k = newKart(x, groundAt(x, z, 20), z, Math.PI / 2);
  for (let i = 0; i < stepsIn(1); i++) stepKart(k, { throttle: 1, steer: 0 }, STEP);
  const yaw = k.yaw;
  for (let i = 0; i < stepsIn(0.75); i++) stepKart(k, { throttle: 1, steer: 1 }, STEP);
  assert.ok(yaw - k.yaw > 1.3, String(yaw - k.yaw));
});

for (const hz of [60, 72, 75, 144, 165]) test(`a kart is drawn moving evenly on a ${hz} Hz screen`, () => {
  const k = newKart(ARENA === 'showdown' ? 80 : 66, 0, ARENA === 'showdown' ? 28 : 0, Math.PI / 2);
  k.y = groundAt(k.x, k.z, 50);
  k.speed = k.vx = MAX_SPEED;
  const client = new Prediction(1, () => {}), dt = 1 / hz, moves = [];
  let acc = 0, x = null;
  for (let i = 0; i < hz / 3; i++) {
    for (acc += dt; acc >= STEP; acc -= STEP) client.advance(k, { throttle: 1, steer: 0 }, []);
    client.flush();
    const pose = client.pose(k, dt, acc / STEP);
    if (x !== null && i > 4) moves.push(pose.x - x);
    x = pose.x;
  }
  const even = MAX_SPEED * dt;
  for (const m of moves) assert.ok(Math.abs(m - even) < even * 0.02, `moved ${m}, expected ${even}`);
});

