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
import { buildShowdown, railChains } from '../public/js/showdown.js';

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

arena('rails join into continuous barriers', () => {
  const rails = walls.filter((w) => w.kind === 'rail');
  assert.ok(rails.every((w) => w.line));
  const chains = railChains(walls);
  assert.equal(chains.reduce((n, c) => n + c.length - 1, 0), rails.length);
  const ends = chains.flatMap((c) => [c[0], c.at(-1)]).map((v) => v.map((n) => n.toFixed(2)).join());
  assert.equal(new Set(ends).size, ends.length, 'no two chains stop at the same corner');
});

arena('floor markings never overlap at the same height', () => {
  const scene = new Scene();
  buildShowdown(scene, platforms, walls);
  const { position, normal, color } = scene.getObjectByName('Markings').geometry.attributes;
  const tris = [];
  for (let i = 0; i < position.count; i += 3) {
    if (normal.getY(i) < 0.99) continue;
    const pts = [0, 1, 2].map((j) => [position.getX(i + j), position.getZ(i + j)]);
    tris.push({
      pts,
      y: position.getY(i),
      tint: [color.getX(i), color.getY(i), color.getZ(i)].join(),
      x0: Math.min(...pts.map((p) => p[0])),
      x1: Math.max(...pts.map((p) => p[0])),
    });
  }
  // Separating axis test with a small tolerance for shared edges
  const apart = (a, b) =>
    [a, b].some(({ pts }) =>
      pts.some((p, i) => {
        const q = pts[(i + 1) % 3],
          d = Math.hypot(q[0] - p[0], q[1] - p[1]);
        const n = [(q[1] - p[1]) / d, (p[0] - q[0]) / d];
        const span = (t) => t.pts.map((v) => v[0] * n[0] + v[1] * n[1]);
        const A = span(a),
          B = span(b);
        return Math.max(...A) < Math.min(...B) + 0.01 || Math.max(...B) < Math.min(...A) + 0.01;
      }),
    );
  tris.sort((a, b) => a.x0 - b.x0);
  const hits = [];
  tris.forEach((a, i) => {
    for (let j = i + 1; j < tris.length && tris[j].x0 < a.x1; j++) {
      const b = tris[j];
      if (a.tint !== b.tint && Math.abs(a.y - b.y) < 0.02 && !apart(a, b)) hits.push([a, b].map((t) => t.pts.map((p) => p.map((n) => +(n / W).toFixed(2)))));
    }
  });
  assert.ok(tris.length > 1000);
  assert.deepEqual(hits.slice(0, 12), []);
});

arena('sliding off either side of a ramp and reversing never puts a kart inside the wall', () => {
  for (const s of [-1, 1]) for (const d of [-1, 1]) {
    for (const [x,z,yaw] of [[19,13.95,0], [23,13.95,0], [65.05,22,-Math.PI/2], [79.95,24,Math.PI/2]]) {
      const k = newKart(s*x*W,groundAt(s*x*W,d*z*W,100),d*z*W,Math.atan2(s*Math.sin(yaw),d*Math.cos(yaw)));
      for (let i=0; i<125; i++) {
        stepKart(k,{throttle:i<9?1:-1,steer:0},1/60);
        assert.ok(!blocked(k.x,k.z,k.y),JSON.stringify(k));
        assert.ok(!solidAt(k.x,k.y+1,k.z));
      }
      assert.equal(k.y,0);
    }
  }
});

arena('lower side passages have clearance below the podium and solid ramp flanks', () => {
  for (const d of [-1,1]) {
    assert.ok(lineClear(-22*W,0,d*18*W,22*W,d*18*W));
    assert.equal(groundAt(0,d*18*W,100),3*W);
    for (const s of [-1,1]) {
      const k = newKart(s*18*W,0,d*20*W,d>0 ? Math.PI : 0);
      for (let i=0;i<120;i++) stepKart(k,{throttle:1,steer:0},1/60);
      assert.ok(d*k.z > 14*W+1.29);
      assert.equal(k.y,0);
    }
  }
});
