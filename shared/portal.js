// The Portal Gun: a single jump straight ahead, through whatever is in the way. The browser marks the
// exit with the same search the server uses, so the marker is where the kart comes out.
import { BOUNDS, KILL_Y, flagBases, spawns, waypoints, groundAt, blocked, lineClear } from './map.js';
import { TAKE_RADIUS } from './ctf.js';

export const PORTAL = {
  range: 46, near: 17, step: 1.5,
  base: TAKE_RADIUS + 12, // no exit this close to either flag's home: stealing and scoring need driving
  spawn: 10, // or on top of a spawn point
  flag: 9, // or beside a flag that is lying around or being carried
  kart: 4.5,
  showMs: 1500,
};
const ROOM = 2.6, ROAD = 26;
const HOMES = Object.values(flagBases), STARTS = Object.values(spawns).flat();
const RIM = Array.from({ length: 8 }, (_, i) => [Math.sin(i * Math.PI / 4) * ROOM, Math.cos(i * Math.PI / 4) * ROOM]);
const within = (p, x, z, r) => (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;

// Room for a whole kart on ground without an edge right next to it
function roomy(x, y, z) {
  if (blocked(x, z, y)) return false;
  return RIM.every(([dx, dz]) => Math.abs(groundAt(x + dx, z + dz, y + 0.6) - y) < 1.1 && !blocked(x + dx * 0.5, z + dz * 0.5, y));
}

// Ground at x, z that is part of the road network in both directions, closest in height to y
function landing(x, y, z) {
  let best = null, off = Infinity;
  for (const w of waypoints) {
    if (!within(w, x, z, ROAD)) continue;
    const g = groundAt(x, z, w.y + 1);
    if (g < KILL_Y || Math.abs(g - y) >= off || Math.abs(g - w.y) > 7 || !roomy(x, g, z)) continue;
    if (lineClear(x, g, z, w.x, w.z) && lineClear(w.x, w.y, w.z, x, z)) { best = g; off = Math.abs(g - y); }
  }
  return best;
}

// flags: positions of flags that are away from home. karts: everyone else's. Returns null if nowhere is safe.
export function portalExit(k, flags = [], karts = []) {
  const dx = Math.sin(k.yaw), dz = Math.cos(k.yaw);
  for (let d = PORTAL.range; d >= PORTAL.near; d -= PORTAL.step) {
    const x = k.x + dx * d, z = k.z + dz * d;
    if (x < BOUNDS.x0 + 2 || x > BOUNDS.x1 - 2 || z < BOUNDS.z0 + 2 || z > BOUNDS.z1 - 2) continue;
    if (HOMES.some((f) => within(f, x, z, PORTAL.base)) || STARTS.some((s) => within(s, x, z, PORTAL.spawn))) continue;
    if (flags.some((f) => within(f, x, z, PORTAL.flag)) || karts.some((o) => within(o, x, z, PORTAL.kart))) continue;
    const y = landing(x, k.y, z);
    if (y !== null) return { x, y, z };
  }
  return null;
}
