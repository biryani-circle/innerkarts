// The kart was tuned while the game made 60 steps a second. It makes more now, and has to
// drive the same: these are the same drives, measured back then.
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
// then: what the old kart did, as [seconds, x, z, heading, wheel speed, real speed].
const DRIVES = {
  accelerate: {
    from: COURT, input: () => [1, 0],
    then: [[0.5, 95, 36.53, 0, 10, 7.2], [1, 95, 42.68, 0, 20, 17.09], [2, 95, 65.31, 0, 24, 23.98]],
  },
  circle: {
    from: COURT, speed: 24, input: () => [1, 1],
    then: [[0.5, 93.55, 45.95, -1.05, 19.2, 19.56], [1, 87.24, 50.57, -2.45, 19.2, 14.46], [2, 86.57, 41.38, -5.24, 19.2, 13.53], [3, 90.2, 50.29, -8.03, 19.2, 13.61]],
  },
  weave: {
    from: COURT, speed: 24, input: (t) => [1, Math.sin(t * 4) > 0 ? 0.6 : -0.6],
    then: [[0.5, 93.46, 46.31, -0.68, 22.27, 21.94], [1, 85.73, 53.59, -1.15, 22.89, 22.6], [1.5, 77.08, 60.24, -0.31, 22.27, 21.61]],
  },
  coast: {
    from: COURT, speed: 24, input: () => [0, 0],
    then: [[0.5, 95, 45.53, 0, 15.75, 17.01], [1, 95, 51.73, 0, 7.5, 8.1], [2, 95, 53.5, 0, 0, 0]],
  },
  brake: {
    from: COURT, speed: 24, input: () => [-1, 0],
    then: [[0.3, 95, 41.32, 0, 12, 17], [0.6, 95, 44.66, 0, 0, 5.71], [1.5, 95, 39.44, 0, -18, 15.08]],
  },
  // Into the wall at a steep angle: held at the speed that still lets it steer away
  wallSlide: {
    from: [WALL, 0, QUARTER - 0.6], speed: 24, input: () => [1, 0],
    then: [[0.5, 227.1, 6.78, 0.97, 24, 24], [1, 228.03, 11.35, 0.97, 7.13, 5.63], [1.5, 228.03, 13.63, 0.97, 7, 4.2], [2, 228.03, 15.7, 0.97, 7, 4.14], [3, 228.03, 19.84, 0.97, 7, 4.14]],
  },
  // At a shallow angle it scrapes along and loses speed bit by bit
  wallScrape: {
    from: [WALL, 0, QUARTER - 1], speed: 24, input: () => [1, 0],
    then: [[0.5, 223.68, 10.1, 0.57, 24, 24], [1, 228.27, 20.1, 0.57, 20.41, 18.91], [1.5, 228.27, 28.56, 0.57, 16.84, 15.34]],
  },
  wallHeadOn: {
    from: [WALL, 0, QUARTER], speed: 24, input: () => [1, 0],
    then: [[0.5, 227.88, 0, 1.57, 7, 0], [1, 227.88, 0, 1.57, 7, 0], [2, 227.88, 0, 1.57, 7, 0]],
  },
  // Driving up to a parked kart and leaning on it
  push: {
    from: COURT, input: () => [1, 0], other: [0, 8],
    then: [[0.75, 95, 38.99, 0, 15, 12.11], [1, 95, 40.5, 0, 6.98, 0.14], [1.25, 95, 40.5, 0, 2.33, 0.05], [2, 95, 40.5, 0, 1.89, 0.04], [3, 95, 40.5, 0, 1.89, 0.04]],
  },
  // Into it at full speed
  ram: {
    from: COURT, speed: 24, input: () => [1, 0], other: [0, 8],
    then: [[0.5, 95, 40.5, 0, 3.86, 0.08], [1, 95, 40.5, 0, 1.9, 0.04], [2, 95, 40.5, 0, 1.89, 0.04]],
  },
  // Clipping its corner in passing
  glance: {
    from: COURT, speed: 24, input: () => [1, 0], other: [1.8, 8],
    then: [[0.3, 94.53, 41.76, 0, 21.07, 17.49], [0.5, 93.31, 45.29, 0, 24, 20.82], [1, 92.87, 56.81, 0, 24, 23.87]],
  },
};

// How far today's kart may be from the old one. Shorter steps run a little less far ahead of
// the smooth curve, which puts a kart at full speed about 0.2 units behind.
const CLOSE = { place: 0.4, heading: 0.03, speed: 0.4 };

function drive({ from: [x, z, yaw], speed = 0, input, other, then }) {
  const k = newKart(x, groundAt(x, z, 50), z, yaw);
  Object.assign(k, { speed, vx: Math.sin(yaw) * speed, vz: Math.cos(yaw) * speed });
  const others = other ? [{ x: x + other[0], y: k.y, z: z + other[1] }] : [];
  const now = [];
  for (let i = 1; now.length < then.length; i++) {
    const [throttle, steer] = input((i - 1) * STEP);
    stepKart(k, { throttle, steer }, STEP);
    collideKarts(k, others, STEP);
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
    for (let i = 0; i < Math.round(2 / dt); i++) { stepKart(k, { throttle: 1, steer: 0 }, dt); collideKarts(k, other, dt); }
    return k.speed;
  };
  assert.ok(Math.abs(lean(STEP) - lean(1 / 60)) < 0.15, `${lean(STEP)} and ${lean(1 / 60)}`);
  assert.ok(Math.abs(lean(STEP) - lean(STEP / 2)) < 0.05);
  // A single bump costs 15% at once, at any step
  for (const dt of [1 / 60, STEP, STEP / 2]) {
    const k = newKart(0, 0, 0, 0);
    k.vz = k.speed = 20;
    collideKarts(k, [{ x: 0, y: 0, z: 2 }], dt);
    assert.ok(Math.abs(k.speed - 17) < 1e-9);
  }
});
