// Can a kart drive straight from (x0,y0,z0) to (x1,z1) without falling or hitting walls?
// This is the test the bots make before they leave the road, line_clear in
// sim/src/bots/sight.rs, written out here so the map can be checked against it.
// tests/bots.test.js holds it to the same recorded answers as the Rust one.
import { groundAt, blocked } from '../../shared/map.js';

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
