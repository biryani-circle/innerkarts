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
import { W, FLAG_HEIGHT, DECK_HEIGHT } from '../shared/showdown.js';
import { newKart, stepKart } from '../shared/physics.js';
import { lineClear, perched } from '../server/bots.js';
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

arena('all bot waypoints are reachable and one-way drops land on playable ground', () => {
  const adj = waypoints.map(() => []);
  for (const [a, b, lane, transition] of wpEdges) {
    if (transition === 'drop') {
      const p = waypoints[a], q = waypoints[b];
      const k = newKart(p.x, p.y, p.z, Math.atan2(q.x - p.x, q.z - p.z));
      assert.ok(p.y > q.y);
      for (let i = 0; i < 210 && k.y !== q.y; i++) {
        stepKart(k, { throttle: 1, steer: 0 }, 1 / 60);
        assert.ok(!blocked(k.x, k.z, k.y));
      }
      assert.equal(k.y, q.y);
      assert.ok(k.grounded);
      adj[a].push(b);
      continue;
    }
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
  for (const start of adj.keys()) {
    const visited = new Set([start]);
    for (const id of visited) for (const next of adj[id]) visited.add(next);
    assert.equal(visited.size, waypoints.length);
  }
});

arena('drive both ways across every ramp and through both cuts', () => {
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
      ]) {
        if (s === d && pair[0][1] > 28) continue;
        for (const [[x, z], [X, Z]] of [pair, pair.slice().reverse()]) {
          const k = newKart(x * s * W, 100, z * d * W, Math.atan2((X - x) * s, (Z - z) * d));
          k.y = groundAt(k.x, k.z, 100);
          let reached = false, air = 0;
          for (let i = 0; i < 360; i++) {
            stepKart(k, { throttle: 1, steer: 0 }, 1 / 60);
            // A crest taken at speed makes a short hop, low enough to stay between the rails
            air = k.grounded ? 0 : air + 1;
            assert.ok(air < 45 && k.y - groundAt(k.x, k.z, k.y) < 1.5, JSON.stringify({ pair, k }));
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
  assert.equal(blocked(68 * W, 0, DECK_HEIGHT * W), false);
  assert.ok(blocked(68 * W, 5 * W, DECK_HEIGHT * W));
  assert.ok(blocked(-34 * W, 51 * W, 3 * W));
  const mesh = buildShowdown(new Scene(), platforms, walls);
  const { position, color } = mesh.geometry.attributes;
  assert.ok(position.count > 0 && position.count % 3 === 0);
  assert.equal(position.count, color.count);
  assert.ok(position.array.every(Number.isFinite));
  assert.ok(color.array.every(Number.isFinite));
});

arena('one bank and purple bridge per base, on opposite sides with the unused openings closed', () => {
  for (const kind of ['bridge', 'bank', 'access']) assert.equal(platforms.filter(p => p.kind === kind).length, 2);
  for (const s of [-1, 1]) {
    assert.equal(groundAt(35*s*W, -47*s*W, 100), 3*W);
    assert.equal(groundAt(35*s*W, 47*s*W, 100), -Infinity);
    assert.equal(groundAt(74*s*W, 23*s*W, 100), 0);
    assert.ok(blocked(56*s*W, 34*s*W, 0));
    assert.ok(blocked(-4*s*W, -47*s*W, 3*W));
  }
});

arena('the flat flag triangle meets a reverse-climbable lip at the pillars', () => {
  for (const s of [-1, 1]) {
    for (const x of [48, 55, 61, 64.9]) assert.equal(groundAt(s*x*W, 0, 100), groundAt(0, 0, 100));
    assert.equal(groundAt(66*s*W, 0, 100), DECK_HEIGHT*W);
    for (const z of [0, -10, 10]) for (const throttle of [1,-1]) {
      const k = newKart(62*s*W, FLAG_HEIGHT*W, z*W, s*throttle*Math.PI/2);
      for (let i=0; i<110; i++) {
        stepKart(k, {throttle, steer:0}, 1/60);
        assert.ok(!blocked(k.x, k.z, k.y));
      }
      if (throttle === 1) {
        assert.equal(k.y, FLAG_HEIGHT*W);
        assert.ok(s*k.x < 65*W);
      } else {
        assert.equal(k.y, DECK_HEIGHT*W);
        assert.ok(s*k.x > 68*W);
      }
    }
  }
});

arena('glancing hits slide along the diagonal flag wall and head-on hits stop at the wing', () => {
  const k = newKart(53*W, 0, 10*W, Math.PI * 0.35);
  for (let i = 0; i < 95; i++) {
    stepKart(k, {throttle:1, steer:0}, 1/60);
    assert.ok(!blocked(k.x, k.z, k.y));
    assert.equal(k.y, 0);
  }
  assert.ok(k.x > 58*W && k.vx > 6 && k.vz > 6);
  const nose = newKart(48*W,0,26*W,Math.PI);
  for (let i=0; i<100; i++) stepKart(nose, {throttle:1,steer:0},1/60);
  assert.ok(nose.z > 21.5*W && Math.abs(nose.vz) < 0.1);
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
      if (x > 65 && s === d) continue;
      const k = newKart(s*x*W,groundAt(s*x*W,d*z*W,100),d*z*W,Math.atan2(s*Math.sin(yaw),d*Math.cos(yaw)));
      for (let i=0; i<150; i++) {
        stepKart(k,{throttle:i<30?1:-1,steer:0},1/60);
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

arena('a tunnel under the crossing joins both courts and both sides', () => {
  const at = (name) => waypoints.find((w) => w.name === name);
  for (const name of ['tunnel', 'N tunnel hall', 'S tunnel hall']) assert.equal(at(name).y, 0);
  assert.equal(groundAt(0, 0, 100), 3 * W);
  assert.ok(boxSpots.filter((b) => b.y === 0 && Math.abs(b.x) < 14 * W && Math.abs(b.z) < 20 * W).length >= 4);
  // Drive every leg both ways at full throttle. The kart must stay on the court.
  const legs = wpEdges.filter((e) => e[2] === 'T');
  assert.equal(legs.length, 14);
  for (const [from, to] of legs.flatMap(([a, b]) => [[a, b], [b, a]])) {
    const a = waypoints[from], b = waypoints[to];
    const k = newKart(a.x, a.y, a.z, Math.atan2(b.x - a.x, b.z - a.z));
    let near = Infinity;
    for (let i = 0; i < 400 && near > 2; i++) {
      stepKart(k, { throttle: 1, steer: 0 }, 1 / 60);
      near = Math.hypot(k.x - b.x, k.z - b.z);
      assert.equal(k.y, 0);
    }
    assert.ok(near <= 2, a.name + ' to ' + b.name);
  }
  // A blast below cannot throw a kart up through the roof.
  const k = newKart(0, 0, 0, 0);
  Object.assign(k, { vy: 12, grounded: false });
  for (let i = 0; i < 120; i++) stepKart(k, { throttle: 0, steer: 0 }, 1 / 60);
  assert.equal(k.y, 0);
});

arena('from the lower court, only the small side triangles can be climbed in reverse', () => {
  for (const s of [-1, 1])
    for (const d of [-1, 1]) {
      for (const [x, z, X, Z, top] of [
        [38, 14, 46, 14, 0.5],
        [41.52, 14, 46, 14, 0.5], // From rest against the edge.
        [53, 11, 49, 15, 0.5], // Diagonal approach.
        [43, 0, 49, 0, 0], // Rounded tip of the flag platform.
        [48, 25, 48, 18, 0.5],
        [55, 12, 55, 5, 0],
      ]) {
        for (const throttle of [-1, 1]) {
          const yaw = Math.atan2((X - x) * s * throttle, (Z - z) * d * throttle);
          const k = newKart(x * s * W, 0, z * d * W, yaw);
          for (let i = 0; i < 125; i++) {
            stepKart(k, { throttle, steer: 0 }, 1 / 60);
            assert.ok(!blocked(k.x, k.z, k.y), JSON.stringify(k));
            if (Math.hypot(k.x - X * s * W, k.z - Z * d * W) < 0.35) break;
          }
          if (throttle === 1 || top === 0) assert.equal(k.y, 0);
          else {
            assert.ok(Math.hypot(k.x - X * s * W, k.z - Z * d * W) < 0.35, JSON.stringify(k));
            assert.equal(k.y, top * W);
            assert.equal(k.grounded, true);
          }
        }
      }
    }
});

arena('the nose stops at the flag platform and rolling off its edge never jerks the kart', () => {
  const nose = (k) => [k.x + Math.sin(k.yaw) * 2.1, k.z + Math.cos(k.yaw) * 2.1];
  for (const [x, z, yaw] of [[41, 0, Math.PI / 2], [53, 14, Math.PI * 0.75], [62, 3, Math.PI / 2]]) {
    const k = newKart(x * W, x === 62 ? FLAG_HEIGHT * W : 0, z * W, yaw);
    for (let i = 0; i < 120; i++) stepKart(k, { throttle: 1, steer: 0 }, 1 / 60);
    const [nx, nz] = nose(k);
    assert.equal(solidAt(nx, k.y + 1.1, nz), false, `${x},${z}`);
  }
  for (let coast = 8; coast < 60; coast += 2) for (let a = 0; a < 6.28; a += 0.3) {
    const k = newKart(55 * W, FLAG_HEIGHT * W, 0, a);
    for (let i = 0; i < 150; i++) {
      const { x, z, vx, vz } = k;
      stepKart(k, { throttle: i < coast ? 1 : 0, steer: 0 }, 1 / 60);
      assert.ok(Math.hypot(k.x - x, k.z - z) < Math.max(Math.hypot(vx, vz), Math.hypot(k.vx, k.vz)) / 60 + 0.45);
    }
  }
});

arena('each corner triangle has one box in its middle, reached from the flag platform or in reverse', () => {
  const wings = platforms.filter((p) => p.kind === 'wing');
  assert.equal(wings.length, 4);
  for (const p of wings) {
    const on = boxSpots.filter((b) => b.y === p.top && b.x > p.x0 && b.x < p.x1 && b.z > p.z0 && b.z < p.z1);
    assert.equal(on.length, 1);
    const b = on[0], s = Math.sign(b.x), d = Math.sign(b.z);
    assert.ok(perched[boxSpots.indexOf(b)], 'bots on the ground leave it alone');
    const reaches = (x, z, throttle) => {
      const y = groundAt(x, z, 20), yaw = Math.atan2(b.x - x, b.z - z) + (throttle < 0 ? Math.PI : 0), k = newKart(x, y, z, yaw);
      for (let i = 0; i < 180; i++) {
        stepKart(k, { throttle, steer: 0 }, 1 / 60);
        if (Math.hypot(k.x - b.x, k.z - b.z) < 2.7 && Math.abs(k.y - b.y) < 2.5) return true;
      }
      return false;
    };
    assert.ok(reaches(s * 55 * W, 0, 1), 'off the flag platform');
    assert.ok(reaches(b.x - s * 20, b.z, -1), 'in reverse from the middle');
    assert.ok(reaches(b.x, b.z + d * 20, -1), 'in reverse from the outside');
  }
  assert.equal(perched.filter(Boolean).length, 4, 'every other box is on a road');
});

arena('the outer rails stop a kart at any height, and shots still fly over them', () => {
  const outer = walls.filter((w) => w.fence);
  assert.ok(outer.length > 40, String(outer.length));
  for (const w of outer) {
    const [[x, , z], [X, , Z]] = w.line, mx = (x + X) / 2, mz = (z + Z) / 2;
    const roof = platforms.some((p) => p.top > w.top + 0.1 && mx > p.x0 && mx < p.x1 && mz > p.z0 && mz < p.z1);
    if (roof) continue; // the hub's roof carries traffic over these
    assert.ok(blocked(mx, mz, w.top + 0.5) && blocked(mx, mz, w.top + 12));
    assert.equal(solidAt(mx, w.top + 3, mz), false);
  }
});
