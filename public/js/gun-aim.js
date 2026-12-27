// Where a Machine Gun points while nobody is being shot at. The server picks who it fires at
// by the same rule, gun_target in sim/src/game/combat.rs, so it already points the right way.
import { GUN } from '../../shared/weapons.js';

const MUZZLE_Y = 1.7, CHEST_Y = 0.9;

// Nothing solid between two points, sampled about once per unit
function inSight(a, b, far, solidAt) {
  const n = Math.ceil(far);
  for (let i = 1; i < n; i++) {
    const t = i / n;
    if (solidAt(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t)) return false;
  }
  return true;
}

// The closest of these enemies that is in range and in sight of a kart, or null.
// Each has an `at`, the position of its kart.
export function gunTarget(from, enemies, solidAt) {
  const muzzle = { x: from.x, y: from.y + MUZZLE_Y, z: from.z };
  let best = null, near = GUN.range;
  for (const enemy of enemies) {
    const chest = { x: enemy.at.x, y: enemy.at.y + CHEST_Y, z: enemy.at.z };
    const far = Math.hypot(chest.x - muzzle.x, chest.y - muzzle.y, chest.z - muzzle.z);
    if (far > near || !inSight(muzzle, chest, far, solidAt)) continue;
    best = enemy;
    near = far;
  }
  return best;
}
