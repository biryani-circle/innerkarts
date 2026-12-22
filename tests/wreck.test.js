import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newWreck, stepWreck, wreckOpacity, WRECK_SECONDS } from '../public/js/wreck.js';
import { spawns, waypoints, groundAt, blocked } from '../shared/map.js';

const DT = 1 / 60;
const run = (w, seconds, karts = () => []) => {
  let alive = true;
  for (let t = 0; t < seconds && alive; t += DT) alive = stepWreck(w, karts(t), DT);
  return alive;
};

test('a wreck jumps, lands on its side or roof, then fades out', () => {
  for (let seed = 0; seed < 10; seed++) {
    const at = spawns.blue[seed % spawns.blue.length], w = newWreck({ ...at, vx: 6, vz: 0 }, seed);
    let top = 0;
    for (let i = 0; i < 150; i++) { stepWreck(w, [], DT); top = Math.max(top, w.y - at.y); }
    assert.ok(top > 1.5, 'jumps ' + top);
    assert.ok(w.grounded);
    assert.ok(Math.cos(w.roll) < 0.1, 'not back on its wheels: ' + w.roll);
    assert.equal(wreckOpacity(w), 1);
    assert.equal(run(w, WRECK_SECONDS), false);
    assert.ok(wreckOpacity(w) <= 0.02);
  }
});

test('a kart shoves a wreck ahead of it', () => {
  const at = spawns.red[0], w = newWreck(at, 1);
  run(w, 2);
  const from = { x: w.x, z: w.z }, dx = Math.sin(at.yaw), dz = Math.cos(at.yaw);
  run(w, 0.8, (t) => [{ x: from.x - dx * (4 - t * 12), y: w.y, z: from.z - dz * (4 - t * 12), vx: dx * 12, vz: dz * 12 }]);
  assert.ok((w.x - from.x) * dx + (w.z - from.z) * dz > 2.5);
  // Someone passing overhead or far below does not touch it.
  const still = { x: w.x, z: w.z };
  w.vx = w.vz = 0;
  run(w, 0.2, () => [{ x: w.x - 1, y: w.y + 6, z: w.z, vx: 20, vz: 0 }]);
  assert.ok(Math.hypot(w.x - still.x, w.z - still.z) < 0.01);
});

test('wrecks never end up inside a wall or jump through the roof of a tunnel', () => {
  let seed = 7;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (const at of waypoints)
    for (let n = 0; n < 6; n++) {
      const a = random() * 6.28, w = newWreck({ ...at, yaw: a, vx: Math.sin(a) * 30, vz: Math.cos(a) * 30 }, n);
      const roof = groundAt(at.x, at.z, 100) - at.y > 4;
      for (let i = 0; i < 300; i++) {
        const b = random() * 6.28;
        if (!stepWreck(w, i % 40 ? [] : [{ x: w.x - Math.sin(b), y: w.y, z: w.z - Math.cos(b), vx: Math.sin(b) * 25, vz: Math.cos(b) * 25 }], DT)) break;
        assert.ok(!blocked(w.x, w.z, w.y), at.name + ' ' + JSON.stringify(w));
        if (roof && i < 60) assert.ok(w.y < at.y + 5.1, at.name);
      }
    }
});
