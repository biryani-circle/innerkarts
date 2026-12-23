// Writes sim/data/*.json: the arenas and the rule tables of shared/*.js, for the Rust
// simulation to embed. shared/ stays the only place a rule is written down.
//
//   node tools/export-rules.mjs           write the files
//   node tools/export-rules.mjs --check   fail if a file on disk is out of date
//
// tests/export.test.js runs the same check, so a change in shared/ that is not exported fails
// `npm test`.
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { ARENAS, inEachArena } from './export/arenas.mjs';
import { sameExport, stringify } from './export/json.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = 'sim/data';

// Every exported file as { 'sim/data/name.json': text }, and the functions that were left out.
export async function buildData() {
  const perArena = await inEachArena('data');
  const [first, ...rest] = ARENAS.map((arena) => perArena[arena].rules);
  // One rules.json serves both arenas. A rule that starts to depend on the arena has to be
  // moved to the arena's own file (ARENA_RULES in export/data.mjs) before this can pass.
  for (const other of rest) {
    for (const part of Object.keys(first)) {
      if (!isDeepStrictEqual(first[part], other[part])) throw new Error(`the rules of ${part} differ between arenas`);
    }
  }
  const files = { [`${DATA}/rules.json`]: stringify(first, 3) };
  for (const arena of ARENAS) files[`${DATA}/${arena}.json`] = stringify(perArena[arena].arena, 2);
  return { files, functions: perArena[ARENAS[0]].functions };
}

// The files that are missing on disk or no longer say what the export says.
export function staleFiles(files, root = ROOT) {
  return Object.keys(files).filter((name) => {
    const file = path.join(root, name);
    return !fs.existsSync(file) || !sameExport(fs.readFileSync(file, 'utf8'), files[name]);
  });
}

export function writeFiles(files, root = ROOT) {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

// Shared by the two export scripts: write, or with --check only compare.
export function finish(files, remedy) {
  const stale = staleFiles(files);
  if (process.argv.includes('--check')) {
    if (stale.length) {
      console.error(`Out of date: ${stale.join(', ')}. Run ${remedy}.`);
      process.exitCode = 1;
    }
    return;
  }
  // Only what is stale is written, so a file from another machine that differs in nothing
  // but a last digit is left alone and does not show up as a change.
  writeFiles(Object.fromEntries(stale.map((name) => [name, files[name]])));
  for (const [name, text] of Object.entries(files)) {
    console.log(`${stale.includes(name) ? 'wrote    ' : 'unchanged'} ${name} (${(text.length / 1024).toFixed(1)} KB)`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { files, functions } = await buildData();
  finish(files, 'node tools/export-rules.mjs');
  if (!process.argv.includes('--check')) console.log(`\nNot data, to port by hand:\n  ${functions.join('\n  ')}`);
}
