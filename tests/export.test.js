// The Rust simulation does not read shared/*.js. It embeds an export of the arenas and the
// rule tables (sim/data), and its tests replay recordings of what the JavaScript answers
// (sim/tests/golden). Both are checked in, so both can fall behind. These tests export
// again in memory and fail when a file on disk no longer says the same.
//
// Some recordings were made from the Node server, which is gone (tools/export/frozen.mjs).
// Those cannot be made again, so they are only checked to be there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildData, staleFiles, ROOT } from '../tools/export-rules.mjs';
import { buildGolden, frozenFiles } from '../tools/export-golden.mjs';
import { ARENAS } from '../tools/export/arenas.mjs';
import { FROZEN } from '../tools/export/frozen.mjs';
import { sameExport, stringify } from '../tools/export/json.mjs';

test('sim/data is what shared/ says now', async () => {
  const { files } = await buildData();
  assert.deepEqual(Object.keys(files).sort(), ['sim/data/rules.json', 'sim/data/showdown.json', 'sim/data/stormspire.json']);
  assert.deepEqual(staleFiles(files), [], 'shared/ changed: run `node tools/export-rules.mjs`, then `cargo test -j 3`');
});

test('sim/tests/golden is what shared/ answers now', async () => {
  const { files } = await buildGolden();
  assert.deepEqual(staleFiles(files), [], 'shared/ changed: run `node tools/export-golden.mjs`, then `cargo test -j 3`');
});

test('every export on disk is one that is written, or a recording that is frozen', async () => {
  const written = Object.keys({ ...(await buildData()).files, ...(await buildGolden()).files });
  const frozen = frozenFiles();
  assert.deepEqual(frozen.filter((f) => written.includes(f)), [], 'frozen, and yet still recorded');
  for (const dir of ['sim/data', 'sim/tests/golden']) {
    const onDisk = fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.json')).map((f) => `${dir}/${f}`);
    assert.deepEqual(onDisk.filter((f) => !written.includes(f) && !frozen.includes(f)), [],
      'a file nothing writes: delete it, or if the Node server recorded it, name its suite in tools/export/frozen.mjs');
  }
});

test('every frozen recording is there for each arena, with the recorder that made it', () => {
  assert.equal(new Set(FROZEN).size, FROZEN.length);
  for (const suite of FROZEN) {
    assert.ok(fs.existsSync(path.join(ROOT, `tools/export/retired/${suite}.mjs`)), `tools/export/retired/${suite}.mjs is missing`);
    for (const arena of ARENAS) {
      const name = `sim/tests/golden/${suite}-${arena}.json`;
      assert.ok(fs.existsSync(path.join(ROOT, name)), `${name} is missing and cannot be recorded again: get it back from git`);
      // The file says which suite and arena it is, and that is what the Rust tests go by.
      const { suite: s, arena: a } = JSON.parse(fs.readFileSync(path.join(ROOT, name), 'utf8'));
      assert.deepEqual([s, a], [suite, arena], name);
    }
  }
});

test('an export keeps what JSON alone would lose', () => {
  const text = stringify({ none: -Infinity, zero: -0, list: [1, 0.1, NaN] }, 1);
  assert.equal(text, '{\n  "none": "-Infinity",\n  "zero": -0,\n  "list": [1,0.1,"NaN"]\n}\n');
  assert.ok(Object.is(JSON.parse(text).zero, -0));
});

test('a last digit from another processor is not a stale file, a real change is', () => {
  const file = (x) => stringify({ a: [x, 'red'], b: true }, 1);
  assert.ok(sameExport(file(0.30000000000000004), file(0.3)));
  assert.ok(!sameExport(file(0.3001), file(0.3)));
  assert.ok(!sameExport(stringify({ b: true, a: [0.3, 'red'] }, 1), file(0.3)));
  assert.ok(!sameExport('', file(0.3)));
});
