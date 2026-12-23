import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WEAPONS, chargeTime, lobRange, CHARGE_FULL, chargePower } from '../shared/weapons.js';

test('every pickup has a family the server handles', () => {
  for (const [name, w] of Object.entries(WEAPONS)) {
    assert.ok(['shot', 'seq', 'lob', 'self'].includes(w.family), name);
    assert.ok(w.count >= 1 && w.weight > 0, name);
  }
});

test('a full Lob-Grenuke throw goes 5% less far than the other lobs', () => {
  const far = (w) => lobRange(chargePower(9, w));
  assert.ok(Math.abs(far('sticky') - far('cannon') * 0.95) < 1e-9 && far('sentry') === far('cannon'));
  assert.equal(chargePower(0, 'sticky'), 0);
});

test('the Airstrike aim moves out 10% slower to the same maximum', () => {
  assert.ok(Math.abs(CHARGE_FULL / chargeTime('airstrike') - 0.9) < 1e-9);
  assert.equal(chargeTime('cannon'), CHARGE_FULL);
  assert.ok(chargePower(0.5, 'airstrike') < chargePower(0.5, 'cannon'));
  assert.equal(chargePower(9, 'airstrike'), chargePower(9, 'cannon'));
});
