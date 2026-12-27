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
import { W, FLAG_HEIGHT, DECK_HEIGHT, DECK, BANK, BRIDGE, onBridge, turned } from '../shared/showdown.js';
import { newKart, stepKart } from '../shared/physics.js';
import { STEP } from '../shared/net.js';
import { lineClear } from './support/line-clear.js';
import { buildShowdown, railChains } from '../public/js/showdown.js';

const arena = ARENA === 'showdown' ? test : test.skip;
// How many steps a kart makes in this many seconds
const stepsIn = (seconds) => Math.round(seconds / STEP);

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
      for (let i = 0; i < stepsIn(3.5) && k.y !== q.y; i++) {
        stepKart(k, { throttle: 1, steer: 0 }, STEP);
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

// On the way down from the bridge, v across it, for the side where z is above 0
const WAY_DOWN = (v) => { const [x, z] = onBridge((BRIDGE.access + BRIDGE.length) / 2, v); return [x, -z]; };
arena('drive both ways across every ramp and through both cuts', () => {
  for (const s of [-1, 1])
    for (const d of [-1, 1]) {
      for (const pair of [
        [
          [71, 24],
          [71, 9],
        ],
        [WAY_DOWN(BRIDGE.run + 2), WAY_DOWN(-2)],
        [
          [29, 7.5],
          [11, 7.6],
        ],
        [
          [58.2, 17.6],
          [43, 1.7],
        ],
      ]) {
        if (s === d && pair[0][1] > 20) continue; // only on the side of the bank and the bridge
        for (const [[x, z], [X, Z]] of [pair, pair.slice().reverse()]) {
          const k = newKart(x * s * W, 100, z * d * W, Math.atan2((X - x) * s, (Z - z) * d));
          k.y = groundAt(k.x, k.z, 100);
          let reached = false;
          for (let i = 0; i < stepsIn(6); i++) {
            stepKart(k, { throttle: 1, steer: 0 }, STEP);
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
  assert.equal(solidAt(43 * W, 1, 9 * W), true);
  assert.equal(solidAt(50 * W, 1, 9 * W), false);
  assert.equal(blocked(68 * W, 0, DECK_HEIGHT * W), false);
  assert.ok(blocked(64.65 * W, 2.8 * W, DECK_HEIGHT * W));
  const [bx, bz] = onBridge(20, -BRIDGE.width);
  assert.ok(blocked(bx * W, bz * W, 3 * W) && blocked(-bx * W, -bz * W, 3 * W));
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
    const at = (p) => turned(s)(p).map((v) => v * W), height = (p) => groundAt(...at(p), 100);
    const mid = onBridge(20, -BRIDGE.width / 2);
    assert.equal(height(mid), 3*W);
    assert.equal(height([mid[0], -mid[1]]), -Infinity);
    assert.equal(height([73, BANK.z0 - 1]), 0);
    // The bank reaches the outer rail, with no pocket behind it, and nothing drives off its back
    for (const z of [-12.5, -16, -21]) for (const x of [66.5, 73, 79.4]) assert.ok(Math.abs(height([x, z]) - DECK_HEIGHT*W*(z-BANK.z0)/(BANK.z1-BANK.z0)) < 0.01, `${x} ${z}`);
    for (const z of [-13, -15, -17, -19, -21]) {
      const [x, Z] = at([75, z]), k = newKart(x, groundAt(x, Z, 100), Z, s*Math.PI/2);
      for (let i=0; i<stepsIn(2); i++) stepKart(k, {throttle:1, steer:0}, STEP);
      assert.ok(s*k.x < DECK.x1*W && k.y >= 0, JSON.stringify(k));
    }
    // Rails: the outer edge of the court, both sides of it, and the closed side of the deck
    for (const [p, y] of [[[45, 26.2], 0], [[64, -43.8], 0], [[70, DECK.z1], DECK_HEIGHT*W]]) assert.ok(blocked(...at(p), y), String(p));
  }
});

arena('the flat flag triangle meets a reverse-climbable lip at the pillars', () => {
  for (const s of [-1, 1]) {
    for (const x of [46, 50, 55, 60.9]) assert.equal(groundAt(s*x*W, 0, 100), groundAt(0, 0, 100));
    assert.equal(groundAt(62*s*W, 0, 100), DECK_HEIGHT*W);
    for (const z of [-2.7, 8.35]) for (const throttle of [1,-1]) {
      const k = newKart(58*s*W, FLAG_HEIGHT*W, s*z*W, s*throttle*Math.PI/2);
      for (let i=0; i<stepsIn(1.83); i++) {
        stepKart(k, {throttle, steer:0}, STEP);
        assert.ok(!blocked(k.x, k.z, k.y));
      }
      if (throttle === 1) {
        assert.equal(k.y, FLAG_HEIGHT*W);
        assert.ok(s*k.x < DECK.x0*W);
      } else {
        assert.equal(k.y, DECK_HEIGHT*W);
        assert.ok(s*k.x > 64*W);
      }
    }
  }
});

arena('glancing hits slide along the diagonal flag wall and head-on hits stop at the wing, whose edge is a little slanted', () => {
  const k = newKart(47*W, 0, 5.5*W, Math.PI * 0.35);
  for (let i = 0; i < stepsIn(1.75); i++) {
    stepKart(k, {throttle:1, steer:0}, STEP);
    assert.ok(!blocked(k.x, k.z, k.y));
    assert.equal(k.y, 0);
  }
  assert.ok(k.x > 50.5*W && k.vx > 6 && k.vz > 6);
  const nose = newKart(48*W,0,22*W,Math.PI);
  for (let i=0; i<stepsIn(3.33); i++) stepKart(nose, {throttle:1,steer:0}, STEP);
  assert.ok(nose.z > 16.7*W && Math.abs(nose.vz) < 1);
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
    for (const [x,z,yaw] of [[16,11.3,0], [20,11.3,0], [66.5,18,-Math.PI/2]]) {
      if (x > 65 && s === d) continue;
      const k = newKart(s*x*W,groundAt(s*x*W,d*z*W,100),d*z*W,Math.atan2(s*Math.sin(yaw),d*Math.cos(yaw)));
      for (let i=0; i<stepsIn(2.5); i++) {
        stepKart(k,{throttle:i<stepsIn(0.5)?1:-1,steer:0}, STEP);
        assert.ok(!blocked(k.x,k.z,k.y),JSON.stringify(k));
        assert.ok(!solidAt(k.x,k.y+1,k.z));
      }
      for (let i=0; i<stepsIn(1); i++) stepKart(k,{throttle:0,steer:0}, STEP); // back down from the last wall it hit
      assert.equal(k.y,0);
    }
  }
});

arena('lower side passages have clearance below the podium and solid ramp flanks', () => {
  for (const d of [-1,1]) {
    assert.ok(lineClear(-22*W,0,d*14.6*W,22*W,d*14.6*W));
    assert.equal(groundAt(0,d*14.6*W,100),3*W);
    for (const s of [-1,1]) {
      const k = newKart(s*18*W,0,d*17.5*W,d>0 ? Math.PI : 0);
      for (let i=0;i<stepsIn(2);i++) stepKart(k,{throttle:1,steer:0}, STEP);
      for (let i=0;i<stepsIn(1);i++) stepKart(k,{throttle:0,steer:0}, STEP); // back down from the wall
      assert.ok(d*k.z > 11.8*W+1.29);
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
    for (let i = 0; i < stepsIn(6.67) && near > 2; i++) {
      stepKart(k, { throttle: 1, steer: 0 }, STEP);
      near = Math.hypot(k.x - b.x, k.z - b.z);
      assert.equal(k.y, 0);
    }
    assert.ok(near <= 2, a.name + ' to ' + b.name);
  }
  // A blast below cannot throw a kart up through the roof.
  const k = newKart(0, 0, 0, 0);
  Object.assign(k, { vy: 12, grounded: false });
  for (let i = 0; i < stepsIn(2); i++) stepKart(k, { throttle: 0, steer: 0 }, STEP);
  assert.equal(k.y, 0);
});

arena('from the lower court, only the small side triangles can be climbed in reverse', () => {
  for (const s of [-1, 1])
    for (const d of [-1, 1]) {
      for (const [x, z, X, Z, top] of [
        [37, 9, 44, 9, 0.87],
        [39, 9, 44, 9, 0.87], // From rest against the edge.
        [48.4, 8.8, 45, 11.8, 0.87], // Diagonal approach.
        [42, 0, 48, 0, 0], // Rounded tip of the flag platform.
        [47, 21, 47, 13.5, 0.87],
        [53, 12.8, 53, 6, 0],
      ]) {
        for (const throttle of [-1, 1]) {
          const yaw = Math.atan2((X - x) * s * throttle, (Z - z) * d * throttle);
          const k = newKart(x * s * W, 0, z * d * W, yaw);
          for (let i = 0; i < stepsIn(2.08); i++) {
            stepKart(k, { throttle, steer: 0 }, STEP);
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
  for (const [x, z, yaw] of [[41, 0, Math.PI / 2], [51, 10, Math.PI * 0.75], [58, -2.7, Math.PI / 2]]) {
    const k = newKart(x * W, x === 58 ? FLAG_HEIGHT * W : 0, z * W, yaw);
    for (let i = 0; i < stepsIn(2); i++) stepKart(k, { throttle: 1, steer: 0 }, STEP);
    const [nx, nz] = nose(k);
    assert.equal(solidAt(nx, k.y + 1.1, nz), false, `${x},${z}`);
  }
  // Let go of the throttle after anything up to a second, in every direction
  for (let coast = 8; coast < 60; coast += 2) for (let a = 0; a < 6.28; a += 0.3) {
    const k = newKart(55 * W, FLAG_HEIGHT * W, 0, a);
    for (let i = 0; i < stepsIn(2.5); i++) {
      const { x, z, vx, vz } = k;
      stepKart(k, { throttle: i < stepsIn(coast / 60) ? 1 : 0, steer: 0 }, STEP);
      // Its own speed, plus being eased off the edge at 27 units a second
      assert.ok(Math.hypot(k.x - x, k.z - z) < (Math.max(Math.hypot(vx, vz), Math.hypot(k.vx, k.vz)) + 27) * STEP);
    }
  }
});
