// The kart is tuned while the game makes 60 steps a second (upstream's server still does). Here it
// makes more, and has to drive the same: these are the same drives, measured with 60 steps a second.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARENA, groundAt } from '../shared/map.js';
import { newKart, stepKart, collideKarts } from '../shared/physics.js';
import { STEP } from '../shared/net.js';

const skip = ARENA !== 'showdown' && 'measured on Showdown';
const COURT = [95, 35, 0]; // open ground: x, z and heading
const WALL = 85 * 2.72 - 14; // 14 units short of the outer wall behind the blue base
const QUARTER = Math.PI / 2;

// from: x, z, heading. speed: already driving this fast. input: throttle and steering at a time.
// other: a parked kart this far to the side and ahead.
// then: what the kart does at 60 steps a second, as [seconds, x, z, heading, wheel speed, real speed].
const DRIVES = {
  accelerate: {
    from: COURT, input: () => [1, 0],
    then: [[0.5, 95, 36.2, 0, 8.47, 5.72], [1, 95, 41.18, 0, 16.94, 14.02], [2, 95, 62.06, 0, 24, 23.88]],
  },
  circle: {
    from: COURT, speed: 24, input: () => [1, 1],
    then: [[0.5, 94.15, 46.39, -0.95, 19.2, 20.89], [1, 89.48, 53.6, -2.2, 19.2, 14.45], [2, 83.73, 48.89, -4.71, 19.2, 9.93], [3, 91.29, 51.81, -7.22, 19.2, 10.9]],
  },
  weave: {
    from: COURT, speed: 24, input: (t) => [1, Math.sin(t * 4) > 0 ? 0.6 : -0.6],
    then: [[0.5, 94.17, 46.62, -0.61, 22.27, 22.55], [1, 88.62, 56.08, -1.03, 22.89, 22.75], [1.5, 80.71, 64.04, -0.28, 22.27, 22.22]],
  },
  coast: {
    from: COURT, speed: 24, input: () => [0, 0],
    then: [[0.5, 95, 46.37, 0, 19.02, 20.54], [1, 95, 55.25, 0, 14.05, 15.17], [2, 95, 64.95, 0, 4.09, 4.42]],
  },
  brake: {
    from: COURT, speed: 24, input: () => [-1, 0],
    then: [[0.3, 95, 41.87, 0, 16.76, 21.22], [0.6, 95, 47.39, 0, 9.52, 15.63], [1.5, 95, 52.34, 0, -8.6, 4.61]],
  },
  // Into the wall at a steep angle: held at the speed that still lets it steer away
  wallSlide: {
    from: [WALL, 0, QUARTER - 0.6], speed: 24, input: () => [1, 0],
    then: [[0.5, 227.1, 6.78, 0.97, 24, 24], [1, 227.71, 13.35, 0.97, 6.1, 10.86], [1.5, 228.03, 17.75, 0.97, 10.03, 8.48], [2, 228.03, 22.05, 0.97, 10.26, 8.71], [3, 228.03, 30.92, 0.97, 10.55, 9]],
  },
  // At a shallow angle it scrapes along and loses speed bit by bit
  wallScrape: {
    from: [WALL, 0, QUARTER - 1], speed: 24, input: () => [1, 0],
    then: [[0.5, 223.68, 10.1, 0.57, 24, 24], [1, 228.24, 20.19, 0.57, 15.91, 19.99], [1.5, 228.27, 29.76, 0.57, 21.76, 20.21]],
  },
  // Head on it rides up the wall, drops, rolls back and comes to lean on it. Its second, soft touch
  // at about 2 s comes a few hundredths of a second apart at the two rates, so that is not looked at.
  wallHeadOn: {
    from: [WALL, 0, QUARTER], speed: 24, input: () => [1, 0],
    then: [[0.5, 227.88, 0, 1.57, 7.33, 0], [1, 227.7, 0, 1.57, -4.56, 5.3], [1.5, 226.42, 0, 1.57, 5.35, 1.25], [3, 227.88, 0, 1.57, 7.05, 0.01]],
  },
  // Driving up to a parked kart and leaning on it
  push: {
    from: COURT, input: () => [1, 0], other: [0, 8],
    then: [[0.75, 95, 38.17, 0, 12.71, 9.82], [1, 95, 40.5, 0, 2.93, 0], [1.25, 95, 40.5, 0, 2.93, 0], [2, 95, 40.5, 0, 2.94, 0], [3, 95, 40.5, 0, 2.94, 0]],
  },
  // Into it at full speed
  ram: {
    from: COURT, speed: 24, input: () => [1, 0], other: [0, 8],
    then: [[0.5, 95, 40.5, 0, 2.26, 0], [1, 95, 40.5, 0, 2.89, 0], [2, 95, 40.5, 0, 2.94, 0]],
  },
  // Clipping the corner of a kart that does not give way is left out: against one that stands like a
  // post, every step in touch takes speed, and more steps take more of it (see the two real karts in
  // tests/jitter.test.js, which bump the same at any rate).
};

// How far the kart may be from where 60 steps a second take it. Shorter steps run a little less far
// ahead of the smooth curve, which puts a kart at full speed about 0.2 units behind, and one that slides
// round a circle up to 0.41 off it.
const CLOSE = { place: 0.45, heading: 0.03, speed: 0.4 };

function drive({ from: [x, z, yaw], speed = 0, input, other, then }) {
  const k = newKart(x, groundAt(x, z, 50), z, yaw);
  Object.assign(k, { speed, vx: Math.sin(yaw) * speed, vz: Math.cos(yaw) * speed });
  const others = other ? [{ x: x + other[0], y: k.y, z: z + other[1] }] : [];
  const now = [];
  for (let i = 1; now.length < then.length; i++) {
    const [throttle, steer] = input((i - 1) * STEP);
    stepKart(k, { throttle, steer }, STEP);
    collideKarts(k, others);
    if (i === Math.round(then[now.length][0] / STEP)) now.push([i * STEP, k.x, k.z, k.yaw, k.speed, Math.hypot(k.vx, k.vz)]);
  }
  return now;
}

for (const [name, d] of Object.entries(DRIVES)) test(`${name}: the kart drives as it did at 60 steps a second`, { skip }, () => {
  drive(d).forEach(([, x, z, yaw, wheels, speed], i) => {
    const [t, X, Z, YAW, WHEELS, SPEED] = d.then[i], at = ` after ${t} s`;
    assert.ok(Math.hypot(x - X, z - Z) < CLOSE.place, `${Math.hypot(x - X, z - Z).toFixed(2)} away` + at);
    assert.ok(Math.abs(yaw - YAW) < CLOSE.heading, `heading ${yaw.toFixed(3)}, was ${YAW}` + at);
    assert.ok(Math.abs(wheels - WHEELS) < CLOSE.speed, `wheel speed ${wheels.toFixed(2)}, was ${WHEELS}` + at);
    assert.ok(Math.abs(speed - SPEED) < CLOSE.speed, `speed ${speed.toFixed(2)}, was ${SPEED}` + at);
  });
});

test('one long step and many short ones take a kart to the same place', { skip }, () => {
  // The rules themselves do not depend on the length of a step, only how finely they are followed
  const run = (dt) => {
    const k = newKart(COURT[0], 0, COURT[1], 0);
    for (let i = 0; i < Math.round(2 / dt); i++) stepKart(k, { throttle: 1, steer: i * dt > 1 ? 0.5 : 0 }, dt);
    return k;
  };
  const coarse = run(1 / 60), fine = run(STEP), finer = run(STEP / 4);
  assert.ok(Math.hypot(fine.x - finer.x, fine.z - finer.z) < Math.hypot(coarse.x - finer.x, coarse.z - finer.z));
  assert.ok(Math.hypot(fine.x - finer.x, fine.z - finer.z) < 0.3);
});

test('leaning on another kart costs the same speed however short the steps are', { skip }, () => {
  const lean = (dt) => {
    const k = newKart(COURT[0], 0, COURT[1], 0), other = [{ x: k.x, y: k.y, z: k.z + 3 }];
    for (let i = 0; i < Math.round(2 / dt); i++) { stepKart(k, { throttle: 1, steer: 0 }, dt); collideKarts(k, other); }
    return k.speed;
  };
  assert.ok(Math.abs(lean(STEP) - lean(1 / 60)) < 0.15, `${lean(STEP)} and ${lean(1 / 60)}`);
  assert.ok(Math.abs(lean(STEP) - lean(STEP / 2)) < 0.05);
  // A hard bump passes on three quarters of the speed at once, however long a step is
  const k = newKart(0, 0, 0, 0);
  k.vz = k.speed = 20;
  collideKarts(k, [{ x: 0, y: 0, z: 2 }]);
  assert.ok(Math.abs(k.speed - 5) < 1e-9 && Math.abs(k.vz - 5) < 1e-9);
});
