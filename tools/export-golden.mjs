// Writes sim/tests/golden/*.json: what the JavaScript in shared/ answers to a fixed set of
// questions. The Rust tests ask the port the same questions and compare, which is what
// keeps the server's simulation and the browser's prediction the same game.
//
//   node tools/export-golden.mjs           write the files
//   node tools/export-golden.mjs --check   fail if a file on disk is out of date
//
// To record more, write a suite next to export/golden/surfaces.mjs and add it to SUITES
// below. The file format is described in export/golden/recorder.mjs.
//
// Not every file in sim/tests/golden is written here: shared/ alone cannot play a match or
// think for a bot. Those recordings are listed in export/recordings.mjs, with who writes
// them: the Rust tests (`npm run bless`) and the Node server in git (`npm run reference`).
import { fileURLToPath } from 'node:url';
import { ARENAS, inArena } from './export/arenas.mjs';
import { BLESSED, REFERENCE } from './export/recordings.mjs';
import { stringify } from './export/json.mjs';
import { finish } from './export-rules.mjs';
import js from './export/golden/js.mjs';
import rules from './export/golden/rules.mjs';

const GOLDEN = 'sim/tests/golden';
// Suites that are recorded once for each arena.
const SUITES = ['surfaces', 'physics', 'drive', 'weapons', 'lines'];

const goldenFile = (name) => `${GOLDEN}/${name}.json`;
// One line per case, so a change to one function shows up as a change to one line.
const golden = ({ file, summary }) => ({ text: stringify(file, 2), summary });

// The recorders export/<dir>/<suite>.mjs, each run in every arena:
// { 'surfaces-showdown': { text, summary }, ... }.
export async function recordInArenas(dir, suites) {
  const recorded = {};
  for (const suite of suites) {
    const perArena = await Promise.all(ARENAS.map((arena) => inArena(arena, `${dir}/${suite}`)));
    ARENAS.forEach((arena, i) => { recorded[`${suite}-${arena}`] = golden(perArena[i]); });
  }
  return recorded;
}

// What recordings come to: their files as { 'sim/tests/golden/name.json': text }, and a line
// about each.
export function asFiles(recorded) {
  const names = Object.keys(recorded);
  return {
    files: Object.fromEntries(names.map((name) => [goldenFile(name), recorded[name].text])),
    summaries: Object.fromEntries(names.map((name) => [name, recorded[name].summary])),
  };
}

// Every golden file that shared/ can answer.
export async function buildGolden() {
  const recorded = {};
  // Suites that no arena changes.
  for (const suite of [js, rules]) {
    const general = suite();
    recorded[general.file.suite] = golden({ file: general.file, summary: general.summary() });
  }
  return asFiles({ ...recorded, ...(await recordInArenas('golden', SUITES)) });
}

// The files that something else writes: one for each suite of export/recordings.mjs and arena.
export const otherFiles = () => [...REFERENCE, ...BLESSED].flatMap((suite) => ARENAS.map((arena) => goldenFile(`${suite}-${arena}`)));

// Shared with export/retired/record.mjs: write or check, then say what was in each file.
export function report({ files, summaries }, remedy) {
  finish(files, remedy);
  if (process.argv.includes('--check')) return;
  console.log('\nRows that gave more than "nothing", of all rows:');
  for (const [name, line] of Object.entries(summaries)) console.log(`  ${name}: ${line}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) report(await buildGolden(), 'node tools/export-golden.mjs');
