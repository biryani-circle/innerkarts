// The Randomizer: weapons from its loot boxes do something else than usual. Here is what shared/ and
// the browser know about the mixes. What the server makes of them in a match is tested in Rust.
import test from 'node:test';
import assert from 'node:assert/strict';
import { newKart, stepKart } from '../shared/physics.js';
import { ARENA } from '../shared/map.js';
import { WEAPONS, WEAPON_LIST, PROJ } from '../shared/weapons.js';
import { MIXES, HITS } from '../shared/mixes.js';
import { Shots } from '../public/js/shots.js';
import { STEP } from '../shared/net.js';

// How many steps a kart makes in this many seconds
const stepsIn = (seconds) => Math.round(seconds / STEP);

const [X, Z] = ARENA === 'showdown' ? [60, 48] : [44, -48], EAST = Math.PI / 2;

test('every weapon has its mixes, and the game knows how to play them', () => {
  assert.deepEqual(Object.keys(MIXES).sort(), [...WEAPON_LIST].sort());
  for (const [w, list] of Object.entries(MIXES)) {
    assert.equal(new Set(list.map((m) => m.key)).size, list.length, w);
    assert.ok(list.length >= 1, w);
    for (const m of list) {
      assert.ok(m.label && m.unit && m.label !== WEAPONS[w].label, w);
      for (const fx of [m.hit, m.touch, m.punch, m.trail]) if (fx) assert.ok(HITS.includes(fx), `${w} ${fx}`);
      if (m.shoot) assert.ok(PROJ[m.shoot] && m.gap > 0);
    }
  }
});

test('frostbite slows a kart down', () => {
  const go = (coldT) => {
    const k = Object.assign(newKart(X, 0, Z, EAST), { coldT });
    for (let i = 0; i < stepsIn(1.5); i++) { if (k.x > X + 20) k.x = X; stepKart(k, { throttle: 1, steer: 0 }, STEP); }
    return k.speed;
  };
  assert.ok(go(9) < 0.65 * go(0), `${go(9)} ${go(0)}`);
});

test('a browser never draws the usual blast of a mixed shot', () => {
  const shots = new Shots(), row = (bits) => [[7, 1, 0, 50, 0, 40, 0, 0, 0, 1, 2, 65, bits]];
  shots.sync(row(2 * (HITS.indexOf('fire') + 1)), 0, 1, 0);
  assert.equal(shots.live.get(7).fx, 'fire');
  assert.equal(shots.live.get(7).arm, 0);
  shots.clear();
  shots.sync(row(1), 0, 1, 0);
  assert.deepEqual([shots.live.get(7).fx, shots.live.get(7).arm], [null, 1]);
});
