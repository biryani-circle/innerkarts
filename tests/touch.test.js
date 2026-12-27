import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stickInput } from '../public/js/touch.js';

test('a resting thumb does nothing, any other direction drives', () => {
  assert.deepEqual(stickInput(0.1, -0.1), { throttle: 0, steer: 0 });
  assert.deepEqual(stickInput(0, -1), { throttle: 1, steer: 0 });
  assert.deepEqual(stickInput(1, 0), { throttle: 1, steer: 1 });
  assert.deepEqual(stickInput(-1, 0), { throttle: 1, steer: -1 });
  assert.deepEqual(stickInput(-3, 0.5), { throttle: 1, steer: -1 }, 'a hard turn that sags a little still drives');
});

test('only the lower part of the stick reverses, and it can still steer', () => {
  assert.deepEqual(stickInput(0, 1), { throttle: -1, steer: 0 });
  assert.equal(stickInput(0.6, 0.8).throttle, -1);
  assert.ok(stickInput(0.6, 0.8).steer > 0.5);
});

test('steering grows with the angle, the same on both sides, in few steps', () => {
  const seen = new Set();
  let last = 0;
  for (let a = 0; a <= 90; a++) {
    const x = Math.sin(a * Math.PI / 180), y = -Math.cos(a * Math.PI / 180);
    const { steer } = stickInput(x, y);
    assert.ok(steer >= last && steer <= 1);
    assert.equal(stickInput(-x, y).steer, steer ? -steer : 0);
    seen.add(last = steer);
  }
  assert.equal(last, 1);
  assert.ok(seen.size <= 9);
});
