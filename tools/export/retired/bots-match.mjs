// Records a match of bots for sim/tests/bots_brain.rs to play again: longer, or with other
// dice, than the two that are checked in.
//
//   ARENA=stormspire node tools/export/retired/bots-match.mjs out.json [seconds] [seed] [red] [blue] [team size]
//   BOTS_MATCH=$PWD/out.json cargo test -j 3 -p innerkarts-sim --test bots_brain -- --nocapture
//
// The file is not meant to be kept. A minute of four against four is about 3 MB.
import fs from 'node:fs';
import { ARENA } from '../../../shared/map.js';
import { stringify } from '../json.mjs';
import { matchSuite } from './brains.mjs';

const [out, seconds = 60, seed = 1, red = 'hard', blue = 'normal', teamSize = 4] = process.argv.slice(2);
if (!out) throw new Error('usage: node tools/export/retired/bots-match.mjs out.json [seconds] [seed] [red] [blue] [team size]');
const rec = matchSuite(ARENA, { seed: Number(seed) >>> 0, seconds: Number(seconds), red, blue, teamSize: Number(teamSize), precise: true });
fs.writeFileSync(out, stringify(rec.file, 2));
console.log(`${out}: ${rec.file.cases.match.args.length} calls on ${ARENA}`);
