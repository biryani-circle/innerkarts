import { LOB_GRAVITY, lobLaunch, advanceProjectile, hitsTerrain } from '../shared/weapons.js';

// Where a throw flies until it meets the ground
export function lobPath(k, power) {
  const s = lobLaunch(k, power), pts = [];
  for (let i = 0; i < 1600 && s.y > -20; i++) {
    pts.push([s.x, s.y, s.z]);
    const y = s.y;
    advanceProjectile(s, LOB_GRAVITY, 1 / 400);
    if (hitsTerrain(s, y)) break;
  }
  return pts;
}
