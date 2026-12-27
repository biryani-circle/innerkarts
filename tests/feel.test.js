// The kart drives the way it was tuned: these drives were measured with the physics of commit c9640e8, whose
// feel was asked back, at 60 steps a second.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARENA, groundAt } from '../shared/map.js';
import { newKart, stepKart, collideKarts } from '../shared/physics.js';
import { STEP } from '../shared/net.js';

const skip = ARENA !== 'showdown' && 'measured on Showdown';
const COURT = [95, 35, 0]; // open ground: x, z and heading
const WALL = 80 * 2.72 - 14; // 14 units short of the outer wall behind the blue base
const QUARTER = Math.PI / 2;

// from: x, z, heading. speed: already driving this fast. input: throttle and steering at a time.
// other: a parked kart this far to the side and ahead.
// then: what the kart does at 60 steps a second, as [seconds, x, z, heading, wheel speed, real speed].
const DRIVES = {
  accelerate: {
    from: COURT, input: () => [1, 0],
    then: [[0.5, 95, 36.1963, 0, 8.4706, 5.7199], [1, 95, 41.1813, 0, 16.9412, 14.0152], [2, 95, 62.0585, 0, 24, 23.8817]],
  },
  circle: {
    from: COURT, speed: 24, input: () => [1, 1],
    then: [[0.5, 94.1492, 46.3875, -0.9454, 19.2, 20.8895], [1, 89.4843, 53.5985, -2.2004, 19.2, 14.4488], [2, 83.7334, 48.8926, -4.7104, 19.2, 9.9346], [3, 91.2923, 51.806, -7.2204, 19.2, 10.9027]],
  },
  weave: { // from a little further back, to have room on its left as well
    from: [95, 25, 0], speed: 24, input: (t) => [1, Math.sin(t * 4) > 0 ? 0.6 : -0.6],
    then: [[0.5, 94.1686, 36.6197, -0.6148, 22.272, 22.5519], [1, 88.6181, 46.0819, -1.034, 22.8941, 22.7542], [1.5, 80.7121, 54.0353, -0.2834, 22.272, 22.2232]],
  },
  coast: {
    from: COURT, speed: 24, input: () => [0, 0],
    then: [[0.5, 95, 46.3652, 0, 19.0226, 20.5444], [1, 95, 55.2487, 0, 14.0452, 15.1689], [2, 95, 64.9524, 0, 4.0905, 4.4177]],
  },
  brake: {
    from: COURT, speed: 24, input: () => [-1, 0],
    then: [[0.3, 95, 41.8686, 0, 16.7602, 21.2197], [0.6, 95, 47.3894, 0, 9.5204, 15.6278], [1.5, 95, 52.3362, 0, -8.6033, 4.6107]],
  },
  // Into the wall at a steep angle: held at the speed that still lets it steer away
  wallSlide: {
    from: [WALL, 0, QUARTER - 0.6], speed: 24, input: () => [1, 0],
    then: [[0.5, 213.504, 6.7757, 0.9708, 24, 24], [1, 214.1051, 13.349, 0.9708, 6.1038, 10.8587], [1.5, 214.4279, 17.7433, 0.9708, 9.9501, 8.4501], [2, 214.4279, 22.0132, 0.9708, 10.1161, 8.6161], [3, 214.4279, 30.7499, 0.9708, 10.3327, 8.8327]],
  },
  // At a shallow angle it scrapes along and loses speed bit by bit
  wallScrape: {
    from: [WALL, 0, QUARTER - 1], speed: 24, input: () => [1, 0],
    then: [[0.5, 210.0836, 10.0977, 0.5708, 24, 24], [1, 214.6366, 20.1903, 0.5708, 15.9109, 19.9939], [1.5, 214.6701, 29.7492, 0.5708, 21.6588, 20.1588]],
  },
  // Head on it rides up the wall, drops, rolls back and comes to lean on it.
  wallHeadOn: {
    from: [WALL, 0, QUARTER], speed: 24, input: () => [1, 0],
    then: [[0.5, 214.2794, 0, 1.5708, 7, 0], [1, 214.1021, 0, 1.5708, -4.5583, 5.299], [1.5, 212.8227, 0, 1.5708, 5.3506, 1.255], [3, 214.2794, 0, 1.5708, 7, 0.0074]],
  },
  // Driving up to a parked kart and leaning on it
  push: {
    from: COURT, input: () => [1, 0], other: [0, 8],
    then: [[0.75, 95, 38.1684, 0, 12.7059, 9.8153], [1, 95, 40.5, 0, 2.926, 0], [1.25, 95, 40.5, 0, 2.9349, 0], [2, 95, 40.5, 0, 2.9379, 0], [3, 95, 40.5, 0, 2.9379, 0]],
  },
  // Into it at full speed
  ram: {
    from: COURT, speed: 24, input: () => [1, 0], other: [0, 8],
    then: [[0.5, 95, 40.5, 0, 2.2612, 0], [1, 95, 40.5, 0, 2.8948, 0], [2, 95, 40.5, 0, 2.9377, 0]],
  },
  // Clipping the corner of a kart that does not give way is left out: against one that stands like a
  // post, every step in touch takes speed, and more steps take more of it (see the two real karts in
  // tests/jitter.test.js, which bump the same at any rate).
};

// The same to the last digit written down here.
const CLOSE = { place: 2e-4, heading: 1e-4, speed: 1e-4 };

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

for (const [name, d] of Object.entries(DRIVES)) test(`${name}: the kart drives as it was tuned`, { skip }, () => {
  drive(d).forEach(([, x, z, yaw, wheels, speed], i) => {
    const [t, X, Z, YAW, WHEELS, SPEED] = d.then[i], at = ` after ${t} s`;
    assert.ok(Math.hypot(x - X, z - Z) < CLOSE.place, `${Math.hypot(x - X, z - Z).toFixed(2)} away` + at);
    assert.ok(Math.abs(yaw - YAW) < CLOSE.heading, `heading ${yaw.toFixed(3)}, was ${YAW}` + at);
    assert.ok(Math.abs(wheels - WHEELS) < CLOSE.speed, `wheel speed ${wheels.toFixed(2)}, was ${WHEELS}` + at);
    assert.ok(Math.abs(speed - SPEED) < CLOSE.speed, `speed ${speed.toFixed(2)}, was ${SPEED}` + at);
  });
});

test('leaning on another kart costs the same speed however short the steps are', { skip }, () => {
  const lean = (dt) => {
    const k = newKart(COURT[0], 0, COURT[1], 0), other = [{ x: k.x, y: k.y, z: k.z + 3 }];
    for (let i = 0; i < Math.round(2 / dt); i++) { stepKart(k, { throttle: 1, steer: 0 }, dt); collideKarts(k, other); }
    return k.speed;
  };
  assert.ok(Math.abs(lean(STEP) - lean(STEP / 2)) < 0.2, `${lean(STEP)} and ${lean(STEP / 2)}`);
  // A hard bump passes on three quarters of the speed at once, however long a step is
  const k = newKart(0, 0, 0, 0);
  k.vz = k.speed = 20;
  collideKarts(k, [{ x: 0, y: 0, z: 2 }]);
  assert.ok(Math.abs(k.speed - 5) < 1e-9 && Math.abs(k.vz - 5) < 1e-9);
});
