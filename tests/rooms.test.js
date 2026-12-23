import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanSetup } from '../shared/setup.js';

test('game rules are clamped to safe values', () => {
  assert.deepEqual(cleanSetup({ level: 'hard', bots: 500, captures: -3, minutes: 4.4 }),
    { level: 'hard', bots: 11, captures: 1, minutes: 4 });
  assert.deepEqual(cleanSetup({ level: '__proto__', bots: 'x', captures: NaN }),
    { level: 'normal', bots: 7, captures: 3, minutes: 8 });
  assert.deepEqual(cleanSetup(null), cleanSetup({}));
});
