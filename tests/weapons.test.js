import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WEAPONS, SEQ, PROJ, ballLaunch, advanceProjectile, lobLaunch, flyShot, shownPower, ARROW, arrowBlocks, lobArrow, lobRange, volleyPower, chargeFull, CHARGE_FULL, chargePower } from '../shared/weapons.js';

test('every pickup has a family the server handles', () => {
  for (const [name, w] of Object.entries(WEAPONS)) {
    assert.ok(['shot', 'seq', 'lob', 'self'].includes(w.family), name);
    assert.ok(w.count >= 1 && w.weight > 0, name);
  }
});

test('all lobs share one full range, and only the Airstrike goes 20% further', () => {
  const far = (w) => lobRange(chargePower(9, w));
  for (const w of ['cannon', 'sentry', 'molotov']) assert.equal(far(w), 94.941, w);
  // The Lob-Grenuke goes 5% less far at every step
  [0, 0.25, 0.5, 0.75, 1].forEach((q) => assert.ok(Math.abs(lobRange(chargePower(q * chargeFull('sticky'), 'sticky')) - 0.95 * (8.775 + (94.941 - 8.775) * q)) < 1e-9, String(q)));
  assert.ok(Math.abs(far('airstrike') - 94.941 * 1.2) < 1e-9);
});

test('every lob aims out at an even pace, in 0.698 seconds or slower for the Lob-Grenuke, Molotov and Airstrike', () => {
  assert.equal(CHARGE_FULL, 0.698);
  for (const w of ['cannon', 'sentry']) assert.equal(chargeFull(w), CHARGE_FULL);
  assert.ok(Math.abs(chargeFull('molotov') * 0.85 - CHARGE_FULL) < 1e-9);
  assert.ok(Math.abs(chargeFull('sticky') * 0.85 * 0.9 - CHARGE_FULL) < 1e-9);
  for (const w of ['cannon', 'sticky', 'sentry', 'molotov']) {
    const start = chargePower(0, w), full = chargePower(9, w), at = (t) => (chargePower(t, w) - start) / (full - start);
    for (let t = 0; t <= 1; t += 0.01) assert.ok(Math.abs(at(t) - Math.min(1, t / chargeFull(w))) < 1e-9, `${w} ${t}`);
  }
});

test('the Lob-Grenuke arrow always shows the aim itself', () => {
  for (let t = 0; t <= 1; t += 0.01) {
    assert.equal(shownPower(t, 'sticky'), chargePower(t, 'sticky'));
    assert.ok(Math.abs(arrowBlocks(t, 'sticky') - (1 + 4 * Math.min(1, t / chargeFull('sticky')))) < 1e-9);
  }
});

test('the aiming arrow rests on each quarter and glides to the next', () => {
  for (const w of ['cannon', 'sentry', 'molotov']) {
    const start = chargePower(0, w), full = chargePower(9, w), share = (p) => (p - start) / (full - start);
    const rests = new Map();
    let last = 0;
    for (let ms = 0; ms <= 1100; ms++) {
      const shown = share(shownPower(ms / 1000, w)), real = share(chargePower(ms / 1000, w));
      assert.ok(shown >= last && shown - last < 0.006, `${w} jumps at ${ms} ms`);
      assert.ok(shown <= real + 0.02 && real - shown < 0.25, `${w} ${ms} ms`);
      if (Math.abs(shown * 4 - Math.round(shown * 4)) < 1e-9) rests.set(Math.round(shown * 100), (rests.get(Math.round(shown * 100)) ?? 0) + 1);
      last = shown;
    }
    assert.deepEqual([...rests.keys()], [0, 25, 50, 75, 100], w);
    for (const ms of rests.values()) assert.ok(ms > 55, `${w} rests ${ms} ms`);
    assert.equal(share(shownPower(chargeFull(w), w)), 1);
  }
});

test('an Airstrike is thrown like a Lob Sentry and keeps going to 20% more range', () => {
  const k = { x: 0, y: 0, z: 0, yaw: 0.4 };
  // The same pace, at 0.51 of the speed, until 60% of the way. From there it slows down steadily to a quarter of that.
  for (let t = 0; t <= CHARGE_FULL * 0.73; t += 0.02) assert.ok(Math.abs(chargePower(t / 0.51, 'airstrike') - chargePower(t, 'sentry')) < 1e-9, String(t));
  const pace = (t) => (chargePower(t + 0.001, 'airstrike') - chargePower(t, 'airstrike')) / 0.001, first = pace(0.5);
  for (let t = 0, last = Infinity; t < 2.06; t += 0.02) { const now = pace(t); assert.ok(now <= last + 1e-9 && now > first * 0.24, String(t)); last = now; }
  assert.ok(Math.abs(pace(0.99) / first - 1) < 1e-6 && pace(1.55) < first * 0.7 && pace(2.06) < first * 0.3);
  for (const power of [0, 0.5, 1]) assert.deepEqual(lobLaunch(k, power, 'airstrike'), lobLaunch(k, power, 'sentry'));
  const far = (w, t = 9) => lobRange(chargePower(t, w));
  assert.ok(Math.abs(far('airstrike') - far('sentry') * 1.2) < 1e-9);
  assert.ok(Math.abs(chargeFull('airstrike') - 2.07) < 0.001);
  assert.ok(far('airstrike', 2.05) < far('airstrike') && far('airstrike', 2.071) === far('airstrike'));
});

test('each quarter adds a block to the arrow, which follows the throw', () => {
  assert.deepEqual([0, 0.2, 0.38, 0.55, 0.8].map((t) => Math.round(arrowBlocks(t) * 100) / 100), [1, 2, 3, 4, 5]);
  const k = { x: 3, y: 1, z: 2, yaw: 0.7 };
  for (const w of ['cannon', 'sticky', 'sentry', 'molotov']) for (const held of [0, 0.38, 0.8]) {
    const blocks = arrowBlocks(held, w);
    const power = shownPower(held, w), length = blocks * ARROW.block + ARROW.head, pts = lobArrow(k, power, w, length), s = lobLaunch(k, power, w);
    assert.equal(pts.length, 49);
    let run = 0;
    for (let i = 1; i < pts.length; i++) run += Math.hypot(...pts[i].map((v, a) => v - pts[i - 1][a]));
    assert.ok(Math.abs(run - length) < 0.05, `${w} ${run} ${length}`);
    const [x, y, z] = pts.at(-1), t = Math.hypot(x - s.x, z - s.z) / Math.hypot(s.vx, s.vz), g = 2 * (s.y + s.vy * s.time - k.y) / s.time ** 2;
    assert.ok(t < s.time && Math.abs(s.y + s.vy * t - g * t * t / 2 - y) < 0.05, `${w} on its path`);
  }
});

test('cannonballs rise higher than other lobs but land in the same spot at the same time', () => {
  const fly = (power, weapon, kind) => {
    const s = lobLaunch({ x: 0, y: 0, z: 0, yaw: 0 }, power, weapon);
    let peak = 0, time = 0;
    while (s.y > 0) { flyShot(s, kind, 1 / 480); peak = Math.max(peak, s.y); time += 1 / 480; }
    return { peak, time, z: s.z };
  };
  for (const power of [0.2, 0.5, 1]) {
    const ball = fly(power, 'cannon', 'shell'), other = fly(power, 'sentry', 'sentry');
    assert.ok(Math.abs(ball.z - other.z) < 0.3 && Math.abs(ball.time - other.time) < 0.01, `${ball.z} ${other.z}`);
    assert.ok(ball.peak > other.peak * 1.12 && ball.peak < other.peak * 1.22, `${ball.peak} ${other.peak}`);
  }
});

test('cannonballs land as far apart from a driving kart as from a standing one', () => {
  const lands = (speed, power) => Array.from({ length: SEQ.cannonBalls }, (_, i) => {
    const s = ballLaunch({ x: 0, y: 0, z: speed * i * SEQ.cannonGap / 1000, yaw: 0, vx: 0, vz: speed }, power, i);
    advanceProjectile(s, PROJ.shell.grav, s.time);
    assert.ok(Math.abs(s.y) < 1e-6);
    return s.z;
  });
  for (const power of [0, 0.25, 0.5, 1]) {
    const still = lands(0, power);
    assert.ok(still[0] - still[3] > 9);
    for (const speed of [-10, 12, 24, 40]) lands(speed, power).forEach((z, i, all) => {
      assert.ok(Math.abs(all[0] - z - (still[0] - still[i])) < 1e-6, `${speed} ${power} ${i}`);
    });
    assert.ok(lands(24, power)[3] > 24 * 3 * SEQ.cannonGap / 1000 + 4, 'still in front of the kart that threw it');
  }
});

// What the server makes of a volley in a match is tested in Rust
test('the balls of a cannon volley are aimed apart from the outside in, the first at the aimed range', () => {
  for (const power of [0, 0.2, 0.5, 1]) {
    const at = [3, 2, 1, 0].map((i) => lobRange(volleyPower(power, i)));
    for (let i = 1; i < 4; i++) assert.ok(at[i] - at[i - 1] > 2.5, String(at));
    assert.ok(at[0] >= 14.927 - 1e-9 && at[3] <= 94.941 + 1e-9);
    // The aim starts further out than other lobs' and ends at the same maximum
    if (!power) assert.ok(Math.abs(at[0] - 14.927) < 1e-9);
    if (power >= 0.2) assert.ok(Math.abs(at[3] - (14.927 + (94.941 - 14.927) * power)) < 1e-9);
  }
});
