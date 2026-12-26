import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanSetup, describeSetup, pickupList } from '../shared/setup.js';

test('game rules are clamped to safe values', () => {
  assert.deepEqual(cleanSetup({ level: 'hard', bots: 500, captures: -3, minutes: 4.4 }),
    { level: 'hard', pickups: 'all', bots: 100, captures: 1, minutes: 4 });
  assert.deepEqual(cleanSetup({ level: '__proto__', bots: 'x', captures: NaN }),
    { level: 'normal', pickups: 'all', bots: 7, captures: 10, minutes: 0 });
  assert.deepEqual(cleanSetup(null), cleanSetup({}));
});

// What the server makes of these choices (which bots join, what the boxes hand out) is tested in Rust.
test('only known kinds of bots are kept, and no kind at all means no bots', () => {
  const setup = cleanSetup({ bots: 6, styles: ['hunter', 'camper', 'nope'] });
  assert.deepEqual(setup.styles, ['hunter', 'camper']);
  assert.match(describeSetup(setup), /6 normal bots \(Hunter, Camper\)/);
  assert.equal(cleanSetup({ bots: 6, styles: [] }).bots, 0);
  assert.match(describeSetup(cleanSetup({ bots: 6, styles: [] })), /^No bots/);
  assert.equal(cleanSetup({ bots: 11 }).styles, undefined, 'all kinds unless told otherwise');
  assert.deepEqual(cleanSetup({ bots: 6, styles: ['runner'] }).styles, ['runner']);
});

test('lobs, melee and custom games name every weapon of theirs and nothing else', () => {
  for (const [raw, items, title] of [
    [{ pickups: 'lobs' }, ['airstrike', 'cannon', 'molotov', 'sentry', 'sticky'], 'Lobs only'],
    [{ pickups: 'melee' }, ['orbit', 'powerpunch', 'shield', 'slash'], 'Melee only'],
    [{ pickups: 'custom', items: ['mine', 'heavy', 'nope'] }, ['heavy', 'mine'], '2 weapons'],
    [{ pickups: 'custom', items: ['slash'] }, ['slash'], 'Sonic Slash only'],
  ]) {
    const setup = cleanSetup({ ...raw, bots: 0 });
    assert.ok(describeSetup(setup).startsWith(title), describeSetup(setup));
    assert.deepEqual(pickupList(setup).toSorted(), items);
  }
  assert.equal(pickupList(cleanSetup({})), null, 'other games keep the server\'s pickups');
  assert.equal(pickupList(cleanSetup({ pickups: 'random' })), null);
  assert.ok(describeSetup(cleanSetup({ pickups: 'random' })).startsWith('Randomizer'));
  for (const raw of [{ pickups: 'nukes' }, { pickups: 'custom' }, { pickups: 'custom', items: [] }, { pickups: 'custom', items: 'slash' }]) assert.equal(cleanSetup(raw).pickups, 'all');
});
