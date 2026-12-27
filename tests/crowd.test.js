// Which karts of a huge game are drawn in full
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../public/js/crowd.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '').split('function simpleKart')[0];
const { farOnes, CROWD, NEAR } = await import('data:text/javascript,' + encodeURIComponent(source));
const karts = (n) => Array.from({ length: n }, (_, i) => ({ d: n - i, must: false }));

test('every kart is drawn in full until the game is huge', () => {
  assert.ok(farOnes(karts(CROWD)).every((far) => !far));
  const far = farOnes(karts(1000));
  assert.equal(far.filter((f) => !f).length, NEAR);
  assert.ok(!far[999] && far[0], 'the nearest ones are the full ones');
});

test('a flag carrier is drawn in full however far away it is', () => {
  const list = karts(1000);
  list[0].must = true;
  const far = farOnes(list);
  assert.ok(!far[0]);
  assert.equal(far.filter((f) => !f).length, NEAR);
});
