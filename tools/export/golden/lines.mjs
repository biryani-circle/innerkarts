// Whether a kart can drive straight from one place to another, as tests/support/line-clear.js
// answers: the test the bots make before they leave the road, written out in JavaScript so
// that the map can be checked against it. line_clear in sim/src/bots/sight.rs is held to
// these answers (sim/tests/bots.rs).
import { lineClear } from '../../../tests/support/line-clear.js';
import { Recorder } from './recorder.mjs';
import { place, short } from './karts.mjs';

export default function linesSuite(arena) {
  const rec = new Recorder('lines', arena);
  // Somewhere a kart may stand, and somewhere else nearby or a good way off. Sums, products
  // and comparisons only, so exact.
  rec.record('lineClear', 'exact', 3000, (rng) => {
    const a = place(rng), angle = rng.between(0, 6.283), far = rng.pick([rng.between(0.5, 8), rng.between(0.5, 45)]);
    return [a.x, a.y, a.z, short(a.x + Math.sin(angle) * far), short(a.z + Math.cos(angle) * far)];
  }, lineClear);
  return rec;
}
