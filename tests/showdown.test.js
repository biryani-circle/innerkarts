import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Scene } from 'three';
import {
  ARENA,
  walls,
  platforms,
  flagBases,
  spawns,
  boxSpots,
  waypoints,
  wpEdges,
  blocked,
  groundAt,
  solidAt,
} from '../shared/map.js';
import { W } from '../shared/showdown.js';
import { newKart, stepKart } from '../shared/physics.js';
import { lineClear } from '../server/bots.js';
import { buildShowdown } from '../public/js/showdown.js';

const arena = ARENA === 'showdown' ? test : test.skip;

arena('all spawn points, objectives, pickups and bot waypoints are on playable surfaces', () => {
  for (const p of [...spawns.red, ...spawns.blue, ...Object.values(flagBases), ...boxSpots, ...waypoints]) {
    assert.ok(Number.isFinite(p.y));
    assert.equal(groundAt(p.x, p.z, p.y), p.y);
    assert.equal(blocked(p.x, p.z, p.y), false, JSON.stringify(p));
    assert.equal(solidAt(p.x, p.y + 1, p.z), false);
  }
  assert.equal(flagBases.red.x, -flagBases.blue.x);
  assert.equal(flagBases.red.y, flagBases.blue.y);
});

arena('every bot route is connected and safe in both directions', () => {
  const adj = waypoints.map(() => []);
  for (const [a, b] of wpEdges) {
    for (const [u, v] of [
      [a, b],
      [b, a],
    ]) {
      const p = waypoints[u],
        q = waypoints[v];
      assert.ok(lineClear(p.x, p.y, p.z, q.x, q.z), p.name + ' to ' + q.name);
      adj[u].push(v);
    }
  }
  const visited = new Set([0]);
  for (const id of visited) for (const next of adj[id]) visited.add(next);
  assert.equal(visited.size, waypoints.length);
});

arena('drive both ways across every ramp, through each cut and between the front pillars', () => {
  for (const s of [-1, 1])
    for (const d of [-1, 1]) {
      for (const pair of [
        [
          [74, 29.5],
          [74, 12],
        ],
        [
          [56, 30],
          [56, 47],
        ],
        [
          [32, 8],
          [5, 8],
        ],
        [
          [62, 19.5],
          [45, 2.5],
        ],
        [
          [75, 0],
          [52, 0],
        ],
      ]) {
        for (const [[x, z], [X, Z]] of [pair, pair.slice().reverse()]) {
          const k = newKart(x * s * W, 100, z * d * W, Math.atan2((X - x) * s, (Z - z) * d));
          k.y = groundAt(k.x, k.z, 100);
          let reached = false;
          for (let i = 0; i < 360; i++) {
            stepKart(k, { throttle: 1, steer: 0, drift: false }, 1 / 60);
            assert.ok(k.grounded, JSON.stringify({ pair, k }));
            if (Math.hypot(X * s * W - k.x, Z * d * W - k.z) < 0.45) {
              reached = true;
              break;
            }
          }
          assert.ok(reached, JSON.stringify({ pair, k }));
        }
      }
    }
});

arena('cover, rails and angled lane boundaries have matching collision and render data', () => {
  assert.equal(solidAt(48 * W, 1, 16 * W), true);
  assert.equal(solidAt(48 * W, 1, 6 * W), false);
  assert.equal(blocked(68 * W, 0, 2.35 * W), false);
  assert.ok(blocked(68 * W, 5 * W, 2.35 * W));
  assert.ok(blocked(34 * W, 51 * W, 3 * W));
  const mesh = buildShowdown(new Scene(), platforms, walls);
  const { position, color } = mesh.geometry.attributes;
  assert.ok(position.count > 0 && position.count % 3 === 0);
  assert.equal(position.count, color.count);
  assert.ok(position.array.every(Number.isFinite));
  assert.ok(color.array.every(Number.isFinite));
});

arena('the lower flag platform meets the deck through a smooth incline on both sides', () => {
  for (const sign of [-1, 1]) {
    const height = (x) => groundAt(sign * x * W, 0, 100) / W;
    assert.ok(Math.abs(height(55) - 1.75) < 1e-6);
    assert.equal(height(64) > height(62), true);
    assert.ok(Math.abs(height(66) - 2.35) < 1e-6);
    for (let x = 60; x <= 66; x += 0.05) assert.ok(Math.abs(height(x) - height(x + 0.05)) < 0.01);
  }
});
