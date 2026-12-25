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
export const { wayOut, groundAt, blocked, solidAt, separateKart, touchPoint, reverseLedge, slideOff } = surfaceQueries(platforms, walls);

export function padAt(x, z, y) {
  for (const p of pads) {
    if ((x - p.x) ** 2 + (z - p.z) ** 2 < p.r * p.r && Math.abs(y - p.y) < 0.6) return p;
  }
  return null;
}
