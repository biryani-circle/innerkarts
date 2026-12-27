import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gunTarget } from '../public/js/gun-aim.js';
import { GUN } from '../shared/weapons.js';

const open = () => false, me = { x: 0, y: 0, z: 0 };
const enemy = (id, x, z, y = 0) => ({ id, at: { x, y, z } });

test('a resting Machine Gun points at the nearest enemy, in any direction', () => {
  assert.equal(gunTarget(me, [enemy(1, 20, 0), enemy(2, 0, -9), enemy(3, 12, 12)], open).id, 2);
});

test('a resting Machine Gun ignores everyone out of range', () => {
  assert.equal(gunTarget(me, [], open), null);
  assert.equal(gunTarget(me, [enemy(1, GUN.range + 0.1, 0)], open), null);
  assert.equal(gunTarget(me, [enemy(1, GUN.range - 0.1, 0)], open).id, 1);
  assert.equal(gunTarget(me, [enemy(1, 25, 0, 25)], open), null, 'height counts');
});

test('a resting Machine Gun does not point through a wall', () => {
  const wall = (x, y) => x > 4 && x < 6 && y < 5;
  assert.equal(gunTarget(me, [enemy(1, 10, 0), enemy(2, 0, 20)], wall).id, 2, 'one further off is in sight');
  assert.equal(gunTarget(me, [enemy(1, 10, 0)], wall), null);
});
