// The bots themselves are tested in Rust (sim/src/bots, sim/tests/bots*.rs). What is left
// here is their test for a straight drive, which the map tests in this directory use: a
// copy of the one in the Node server's bots, held to what that one answered.
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARENA } from '../shared/map.js';
import { lineClear } from './support/line-clear.js';

test('the straight-line test the map is checked with is the one the bots have', () => {
  // What server/bots.js answers (`npm run reference`), which the Rust line_clear is held to
  // as well (sim/tests/bots.rs), for this arena. Should that recording ever go, the copy is
  // still recorded by `npm run golden` (lines-<arena>.json) and Rust still held to it.
  const golden = JSON.parse(readFileSync(new URL(`../sim/tests/golden/bots-${ARENA}.json`, import.meta.url), 'utf8'));
  const { args, want } = golden.cases.lineClear;
  assert.ok(args.length >= 3000 && want.includes(true) && want.includes(false));
  args.forEach((row, i) => assert.equal(lineClear(...row), want[i], `lineClear(${row})`));
});
