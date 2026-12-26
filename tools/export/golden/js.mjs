// What JavaScript's own number functions answer, for sim/src/js.rs to match. No arena
// changes these, so this runs in the main thread.
import { Recorder } from './recorder.mjs';

const r2 = (v) => Math.round(v * 100) / 100; // as in server/game.js
const r3 = (v) => Math.round(v * 1000) / 1000;

// Numbers that sit on the edges of the rules: halves, zeros, the largest and the smallest.
const AWKWARD = [0, -0, 0.5, -0.5, 1.5, -1.5, 2.5, -2.5, 0.49999999999999994, -0.49999999999999994, 1e21, 1e-7,
  123456789012345680000, 0.000001, 0.0000012345, 1e-5, 1e16, 2 ** 53, -(2 ** 53), 4503599627370497.5, 5e-324, 1.7976931348623157e308, 100, 0.1, -12.34, 1 / 3,
  Infinity, -Infinity, NaN];

export default function js() {
  const rec = new Recorder('js');
  // The last digit of these depends on the machine: see recorder.mjs.
  const one = (fn, count, range) => (name) => rec.record(name, 'close', count, (rng) => [rng.precise(-range, range)], fn);
  // Headings stay within a few turns. A kart spun by a hit for a whole match gets further.
  one(Math.sin, 400, 12)('sin');
  one(Math.cos, 400, 12)('cos');
  one(Math.sin, 100, 5000)('sin far');
  one(Math.cos, 100, 5000)('cos far');
  one(Math.tan, 150, 1.5)('tan');
  one(Math.atan, 150, 50)('atan');
  one(Math.exp, 150, 6)('exp');
  rec.record('atan2', 'close', 300, (rng) => [rng.precise(-40, 40), rng.precise(-40, 40)], Math.atan2);
  rec.record('pow', 'close', 200, (rng) => [rng.precise(0, 1.5), rng.precise(0, 3)], (a, b) => a ** b);
  // The rest is the same on every machine.
  rec.record('square', 'exact', 300, (rng) => [rng.precise(-300, 300)], (a) => a ** 2);
  rec.record('hypot', 'exact', 400, (rng) => [rng.precise(-300, 300), rng.precise(-300, 300)], Math.hypot);
  rec.record('hypot3', 'exact', 300, (rng) => [rng.precise(-300, 300), rng.precise(-40, 40), rng.precise(-300, 300)], Math.hypot);

  const edge = (rng, i) => (i < AWKWARD.length ? AWKWARD[i] : rng.chance(0.5) ? rng.between(-300, 300) / 2 : rng.precise(-300, 300));
  const pair = (rng, i) => [edge(rng, i), rng.pick(AWKWARD.concat(rng.precise(-300, 300)))];
  rec.record('round', 'exact', 200, (rng, i) => [edge(rng, i)], Math.round);
  rec.record('sign', 'exact', 100, (rng, i) => [edge(rng, i)], Math.sign);
  rec.record('min', 'exact', 150, pair, Math.min);
  rec.record('max', 'exact', 150, pair, Math.max);
  rec.record('round2', 'exact', 200, (rng, i) => [edge(rng, i)], r2);
  rec.record('round3', 'exact', 200, (rng, i) => [edge(rng, i)], r3);
  // Sizes from the smallest to the largest: where the digits end and the exponent begins.
  // The power of ten is read from text, which is exact everywhere. 10 ** -5 is not: its last digit depends on the version of Node.
  const anySize = (rng, i) => (i < AWKWARD.length ? AWKWARD[i] : rng.precise(-1, 1) * Number(`1e${Math.floor(rng.precise(-9, 24))}`));
  rec.record('toString', 'exact', 300, (rng, i) => [anySize(rng, i)], String);
  rec.record('toJson', 'exact', 150, (rng, i) => [anySize(rng, i)], (v) => JSON.stringify(v));

  // Math.random as server/simtest.js replaces it: the numbers that follow each seed.
  rec.record('lcg', 'exact', 12, (rng, i) => [i < 2 ? i * 4294967295 : Math.floor(rng.random() * 4294967296)], (start) => {
    let seed = start >>> 0;
    return Array.from({ length: 8 }, () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296));
  });
  return rec;
}
