// Writes sim/tests/golden/*.json: what the JavaScript in shared/ answers to a fixed set of
// questions. The Rust tests ask the port the same questions and compare, which is what
// keeps the server's simulation and the browser's prediction the same game.
//
//   node tools/export-golden.mjs           write the files
//   node tools/export-golden.mjs --check   fail if a file on disk is out of date
//
// To record more, write a suite next to export/golden/surfaces.mjs, name it in
// export/arena-worker.mjs and add it to SUITES below. The file format is described in
// export/golden/recorder.mjs.
import { fileURLToPath } from 'node:url';
import { ARENAS, inArena } from './export/arenas.mjs';
import { stringify } from './export/json.mjs';
import { finish } from './export-rules.mjs';
import js from './export/golden/js.mjs';
import rules from './export/golden/rules.mjs';

const GOLDEN = 'sim/tests/golden';
// Suites that are recorded once for each arena.
const SUITES = ['surfaces', 'physics', 'drive', 'weapons', 'bots', 'brains', 'transcript-match', 'transcript-arsenal', 'transcript-lobby', 'transcript-solo'];

// Every golden file as { 'sim/tests/golden/name.json': text }, and a line about each.
export async function buildGolden() {
  const files = {}, summaries = {};
  const add = (name, { file, summary }) => {
    // One line per case, so a change to one function shows up as a change to one line.
    files[`${GOLDEN}/${name}.json`] = stringify(file, 2);
    summaries[name] = summary;
  };
  // Suites that no arena changes.
  for (const suite of [js, rules]) {
    const general = suite();
    add(general.file.suite, { file: general.file, summary: general.summary() });
  }
  for (const suite of SUITES) {
    const recorded = await Promise.all(ARENAS.map((arena) => inArena(arena, `golden/${suite}`)));
    ARENAS.forEach((arena, i) => add(`${suite}-${arena}`, recorded[i]));
  }
  return { files, summaries };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { files, summaries } = await buildGolden();
  finish(files, 'node tools/export-golden.mjs');
  if (!process.argv.includes('--check')) {
    console.log('\nRows that gave more than "nothing", of all rows:');
    for (const [name, line] of Object.entries(summaries)) console.log(`  ${name}: ${line}`);
  }
}
