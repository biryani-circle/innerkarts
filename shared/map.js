// The server embeds its selection in index.html before the client imports physics.
import { stormspire } from './stormspire.js';
import { showdown } from './showdown.js';
import { surfaceQueries } from './surfaces.js';
export { KART_RADIUS, KART_HEIGHT, STEP, topAt } from './surfaces.js';

const selection =
  typeof document === 'undefined' ? globalThis.process?.env?.ARENA : document.documentElement.dataset.arena;
export const ARENA = selection === 'stormspire' ? 'stormspire' : 'showdown';
export const KILL_Y = -30;
export const TEAMS = ['red', 'blue'];
export const { platforms, walls, pads, flagBases, spawns, boxSpots, waypoints, wpEdges, BOUNDS } =
  ARENA === 'stormspire' ? stormspire() : showdown();
export const { groundAt, footing, surfaceHit, blocked, solidAt, separateKart, reverseLedge, slideOff } = surfaceQueries(platforms, walls);

// The rails around the outside have nothing behind them. They stop a kart at any height, so one
// thrown up by a blast cannot come down on top and drive off the map. Shots still fly over.
for (const p of walls) {
  if (!p.line) continue;
  const [[x, , z], [X, , Z]] = p.line, d = Math.hypot(X - x, Z - z), nx = (Z - z) / d * 4, nz = (x - X) / d * 4;
  p.fence = [0.1, 0.5, 0.9].some((t) => [-1, 1].some((side) => {
    for (let far = 1; far <= 3; far++) if (groundAt(x + (X - x) * t + nx * side * far, z + (Z - z) * t + nz * side * far, 200) > -Infinity) return false;
    return true;
  }));
}

export function padAt(x, z, y) {
  for (const p of pads) {
    if ((x - p.x) ** 2 + (z - p.z) ** 2 < p.r * p.r && Math.abs(y - p.y) < 0.6) return p;
  }
  return null;
}

// Can a kart drive straight from (x0,y0,z0) to (x1,z1) without falling or hitting walls?
export function lineClear(x0, y0, z0, x1, z1) {
  const dx = x1 - x0, dz = z1 - z0;
  const d = Math.hypot(dx, dz);
  if (d < 0.01) return true;
  const px = -dz / d, pz = dx / d;
  const n = Math.ceil(d);
  const drop = 1.35; // the lip between a home deck and its flag is 1.22
  let y = y0, lip = y0, since = 2; // samples since rolling off a lip, which the tail is still clearing
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const x = x0 + dx * t, z = z0 + dz * t;
    const g = groundAt(x, z, y);
    if (g === -Infinity || g < y - drop) return false;
    for (const o of [-1.1, 1.1]) {
      const go = groundAt(x + px * o, z + pz * o, y);
      if (go === -Infinity || go < y - drop) return false;
    }
    if (g < y - 0.7) { lip = y; since = 0; }
    if (blocked(x, z, since++ < 2 ? lip : g)) return false;
    y = g;
  }
  return true;
}
