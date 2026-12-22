// Stormspire Isles: an original floating-island Capture the Flag arena.
// Red base sits on -x, Blue base on +x. Everything mirrors across x = 0.
// Shared by the server (bots, projectiles) and the client (physics + rendering).

import { surfaceQueries } from './surfaces.js';

export function stormspire() {
  const platforms = [];
  const walls = [];
  const pads = [];

  // ramp: { axis: 'x' | 'z', y0, y1 } top goes from y0 at the min edge to y1 at the max edge
  function plat(x0, x1, z0, z1, top, th, kind, ramp = null) {
    platforms.push({ x0, x1, z0, z1, top, bottom: top - th, kind, ramp });
  }
  function wall(x0, x1, z0, z1, y0, y1, kind = 'stone') {
    walls.push({ x0, x1, z0, z1, y0, y1, kind });
  }
  function pad(x, z, type, dx = 0, dz = 0) {
    pads.push({ x, z, y: 0, type, dx, dz, r: 2.2 });
  }

  // Define geometry on the blue (+x) side once; s = 1 for blue, -1 for red.
  const mx = (s, a, b) => (s > 0 ? [a, b] : [-b, -a]);
  function bothSides(fn) { fn(1); fn(-1); }

  bothSides((s) => {
    // Home island
    plat(...mx(s, 60, 104), -24, 24, 0, 7, 'grass');
    wall(...mx(s, 103, 105), -24, 24, -1, 3.2);              // back wall behind flag
    wall(...mx(s, 82, 104), -24, -23, 0, 2);                 // side walls near flag
    wall(...mx(s, 82, 104), 23, 24, 0, 2);
    wall(...mx(s, 78, 80), -7, -4, 0, 2.5);                  // cover blocks in front of flag
    wall(...mx(s, 78, 80), 4, 7, 0, 2.5);

    // Middle lane bridge
    plat(...mx(s, 20, 60), -8, 8, 0, 1.2, 'wood');
    pad(40 * s, 0, 'boost', -s, 0);

    // Side lane connectors + corner junctions + long bridges
    for (const zs of [-1, 1]) {
      const zr = (a, b) => (zs < 0 ? [-b, -a] : [a, b]);
      plat(...mx(s, 62, 78), ...zr(24, 42), 0, 1.2, 'wood');
      plat(...mx(s, 60, 80), ...zr(40, 60), 0, 4, 'stone');
      plat(...mx(s, 14, 60), ...zr(42, 58), 0, 1.2, 'wood');
      wall(...mx(s, 14, 60), ...zr(57.4, 58), 0, 1.1, 'wood');  // outer rail on long bridge
      wall(...mx(s, 60, 80), ...zr(59.4, 60), 0, 1.1, 'wood');  // junction outer rails
      wall(...mx(s, 79.4, 80), ...zr(40, 60), 0, 1.1, 'wood');
      pad(37 * s, 50 * zs, 'boost', -s, 0);
    }

    // Centre island corner pillars
    for (const zs of [-1, 1]) {
      wall(...mx(s, 15, 18), ...(zs < 0 ? [-18, -15] : [15, 18]), 0, 4);
    }
  });

  // Centre island with a raised plateau and four ramps
  plat(-20, 20, -20, 20, 0, 9, 'grass');
  plat(-8, 8, -8, 8, 3, 3, 'stone');
  plat(-15, -8, -3.5, 3.5, 3, 3, 'stone', { axis: 'x', y0: 0, y1: 3 });
  plat(8, 15, -3.5, 3.5, 3, 3, 'stone', { axis: 'x', y0: 3, y1: 0 });
  plat(-3.5, 3.5, -15, -8, 3, 3, 'stone', { axis: 'z', y0: 0, y1: 3 });
  plat(-3.5, 3.5, 8, 15, 3, 3, 'stone', { axis: 'z', y0: 3, y1: 0 });

  // North / south mid islands with crates
  for (const zs of [-1, 1]) {
    plat(-14, 14, ...(zs < 0 ? [-60, -40] : [40, 60]), 0, 7, 'grass');
    for (const [x0, x1, za, zb] of [[3, 5, 43, 45], [-5, -3, 43, 45], [10, 12, 55, 57], [-12, -10, 55, 57]]) {
      wall(x0, x1, ...(zs < 0 ? [-zb, -za] : [za, zb]), 0, 1.8, 'crate');
    }
  }

  // Jump pads: centre <-> side islands across the void
  pad(0, -17.5, 'jump', 0, -1);
  pad(0, 17.5, 'jump', 0, 1);
  pad(9, -42.5, 'jump', 0, 1);
  pad(-9, -42.5, 'jump', 0, 1);
  pad(9, 42.5, 'jump', 0, -1);
  pad(-9, 42.5, 'jump', 0, -1);


  const { groundAt } = surfaceQueries(platforms, walls);
  const surf = (x, z) => groundAt(x, z, 50);
  for (const p of pads) p.y = surf(p.x, p.z);

  // ---------- gameplay points ----------

  const flagBases = {
    red: { x: -94, z: 0, y: 0 },
    blue: { x: 94, z: 0, y: 0 },
  };
  for (const t of Object.keys(flagBases)) flagBases[t].y = surf(flagBases[t].x, flagBases[t].z);

  // Far enough from the back wall for the chase camera to start over the island
  const blueSpawns = [[84, -17], [84, 17], [84, -11], [84, 11], [75, -16], [75, 16], [75, -10], [75, 10]];
  const spawns = {
    blue: blueSpawns.map(([x, z]) => ({ x, z, y: surf(x, z), yaw: -Math.PI / 2 })),
    red: blueSpawns.map(([x, z]) => ({ x: -x, z, y: surf(-x, z), yaw: Math.PI / 2 })),
  };

  const boxSpots = [
    [-72, 0], [72, 0], [-30, 0], [30, 0], [-4, 0], [4, 0],
    [-70, -50], [70, -50], [-70, 50], [70, 50], [0, -50], [0, 50],
    [-30, -5], [30, 5], [-12, 12], [12, -12], [-40, -54], [40, 54], [-40, 46], [40, -46],
    [-84, -18], [84, 18], [-8, -50], [8, 50],
  ].map(([x, z]) => ({ x, z, y: surf(x, z) }));

  // ---------- bot navigation graph ----------

  const wpIndex = {};
  const waypoints = [];
  function wp(name, x, z) {
    wpIndex[name] = waypoints.length;
    waypoints.push({ name, x, z, y: surf(x, z) });
  }
  bothSides((s) => {
    const T = s > 0 ? 'B' : 'R';
    wp(T + '0', 90 * s, 0);
    wp(T + '1', 70 * s, 0);
    wp(T + 'N', 70 * s, -18);
    wp(T + 'S', 70 * s, 18);
    wp(T + 'M', 40 * s, 0);
    wp(T + 'C', 17 * s, 0);
    wp(T + 'NJ', 70 * s, -50);
    wp(T + 'N2', 37 * s, -50);
    wp(T + 'SJ', 70 * s, 50);
    wp(T + 'S2', 37 * s, 50);
  });
  wp('C', 0, 0);
  wp('N3', 0, -50);
  wp('S3', 0, 50);

  // [a, b, lane]: lane lets each bot prefer a route so teams spread out
  const wpEdges = [];
  for (const T of ['R', 'B']) {
    const e = (a, b, lane = '') => wpEdges.push([wpIndex[a], wpIndex[b], lane]);
    e(T + '0', T + '1'); e(T + '0', T + 'N'); e(T + '0', T + 'S');
    e(T + '1', T + 'N'); e(T + '1', T + 'S');
    e(T + '1', T + 'M', 'M'); e(T + 'M', T + 'C', 'M'); e(T + 'C', 'C', 'M');
    e(T + 'N', T + 'NJ', 'N'); e(T + 'NJ', T + 'N2', 'N'); e(T + 'N2', 'N3', 'N');
    e(T + 'S', T + 'SJ', 'S'); e(T + 'SJ', T + 'S2', 'S'); e(T + 'S2', 'S3', 'S');
  }

  const BOUNDS = { x0: -108, x1: 108, z0: -64, z1: 64 };

  return { platforms, walls, pads, flagBases, spawns, boxSpots, waypoints, wpEdges, BOUNDS };
}
