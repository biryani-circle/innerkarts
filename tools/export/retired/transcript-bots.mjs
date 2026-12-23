// Whole matches with the server's own bots in them, written down like the matches of
// transcript.mjs and replayed by the same test (sim/tests/transcript.rs). The format is
// described there. Two things are added to it here:
//
//   ["quiet", n, k, d]                  n times over: k ticks, then snapshots without events.
//                                       d is a checksum over the n checksums of "snaps" rows
//   ["game", options, seed, { grid }]   after every tick, each kart is put on a grid
//
// The recordings that are checked in have no grid: the Rust server plays the same two
// minutes as this one with nothing done to either. Much longer than that they cannot be.
// A match with bots is chaos in the mathematical sense: a sine is not the same to the last
// bit in V8 and in Rust (see sim/src/js.rs), a kart's position carries that bit along, a bot
// steers by that position, and sooner or later one bot decides differently and the two
// matches part for good. Of sixteen matches of ten minutes, five parted, the first after 76
// seconds. Of 56 matches of the length recorded here, none did.
//
// The grid is how to tell such a parting from a mistake in the port. With GRID=6 both sides
// round what feeds back, every kart's place, heading and speed, to six decimals after every
// tick: a millionth of a unit is a thousand million times more than the two languages
// differ by, so the bit is gone before a bot can steer by it, and ten thousand times less
// than a browser is told. Everything else is compared as before, with no tolerance added.
// Played so, all sixteen matches of ten minutes were the same match to the end.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ARENA } from '../../../shared/map.js';
import { WEAPON_LIST } from '../../../shared/weapons.js';
import { TICK_HZ } from '../../../shared/net.js';
import { stringify } from '../json.mjs';
import { Stage, Pilot, base } from './transcript.mjs';

// What of a kart comes out of a sine, a cosine or an arc tangent, directly or by way of
// the others. Its timers and counters are sums of exact steps and need no rounding.
const DRIFTING = ['x', 'y', 'z', 'yaw', 'vx', 'vy', 'vz', 'speed', 'corner', 'pitch', 'roll', 'pitchV', 'rollV', 'dip'];

class BotStage extends Stage {
  constructor(options, seed, { grid = 0 } = {}) {
    super(options, seed);
    this.grid = grid;
    if (grid) this.rows[0].push({ grid });
    this.flush(); // nothing yet: a game with bots sends nothing before its first socket
  }

  tick() {
    super.tick();
    if (!this.grid) return;
    const f = 10 ** this.grid;
    for (const p of this.game.players.values()) for (const k of DRIFTING) p.kart[k] = Math.round(p.kart[k] * f) / f;
  }

  // Runs of ticks that sent nothing but snapshots without events, as one row each.
  done() {
    const rows = super.done(), out = [];
    const sent = (row) => ['got', 'snaps', 'whole'].includes(row?.[0]);
    const quiet = (i) => rows[i]?.[0] === 'tick' && rows[i + 1]?.[0] === 'snaps' && rows[i + 1].length === 2 && !sent(rows[i + 2]);
    for (let i = 0; i < rows.length; i++) {
      if (!quiet(i) || !quiet(i + 2) || rows[i + 2][1] !== rows[i][1]) { out.push(rows[i]); continue; }
      const k = rows[i][1];
      let n = 0, hash = 2166136261;
      for (; quiet(i) && rows[i][1] === k; i += 2, n++) {
        for (const c of `${rows[i + 1][1]},`) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619) >>> 0;
      }
      out.push(['quiet', n, k, hash]);
      i--;
    }
    return out;
  }

  // Someone at a browser, played by a brain (see Pilot). Next to the server's own bots that
  // brain must keep to itself: what it sees is not for the bots of its team, who in the real
  // game hear nothing from a person, so it gets a notebook of its own. And when it gives up
  // on a wedged kart it presses R, as a person would.
  pilot(c, options) {
    const pilot = new Pilot(this, c, options);
    this.notes ??= { red: { sight: new Map() }, blue: { sight: new Map() } };
    const own = { plans: this.notes, kill: () => this.send(c, { t: 'reset' }) };
    pilot.brain.g = new Proxy(pilot.brain.g, { get: (hands, key) => own[key] ?? Reflect.get(hands, key) });
    return pilot;
  }

  watch(c) {
    this.connect(c);
    this.send(c, { t: 'spectate' });
  }
}

// The quick match as server/simtest.js plays it: four bots a side and nobody else, seen by
// one spectator. To the last capture, through the results and into the next match.
function skirmish(seed, { seconds = 150, rules = { capLimit: 2, matchSeconds: 100, overtimeSeconds: 15, flagReturnSeconds: 8 }, ...how } = {}) {
  const stage = new BotStage({ ...base, bots: true, botCount: null, botLevel: { red: 'normal', blue: 'normal' }, alwaysRun: true, ...rules }, seed, how);
  stage.seconds(0.25); // it runs with nobody there
  stage.watch(1);
  for (let i = 0, ended = Infinity; i < seconds * TICK_HZ && i < ended + 16 * TICK_HZ; i++) {
    stage.tick();
    if (ended === Infinity && stage.game.phase === 'ended') ended = i;
  }
  return stage;
}

// The match of server/simtest.js itself, which no capture ends, for as long as is asked.
// Not checked in: it is for finding out how long two languages stay together.
const marathon = (seed, how) => skirmish(seed, { seconds: 300, rules: { capLimit: 99, matchSeconds: 99999 }, ...how });

// A private room: five bots, easy ones for red and hard ones for blue, and people who come
// and go. Each arrival and each departure moves bots between the sides or sends one home.
function room(seed, { seconds = 80, ...how } = {}) {
  const stage = new BotStage({ ...base, bots: true, botCount: 5, botLevel: { red: 'easy', blue: 'hard' }, alwaysRun: false,
    capLimit: 2, matchSeconds: 70, countdownSeconds: 2, overtimeSeconds: 10, flagReturnSeconds: 6 }, seed, how);
  const pilots = new Map();
  const join = (c, options) => pilots.set(c, stage.pilot(c, options));
  const leave = (c) => { stage.close(c); pilots.delete(c); };
  const at = (s) => Math.round(s * TICK_HZ);
  const script = new Map([
    [at(0), () => join(1, { name: 'Ada', team: 'red', lag: 70, view: 48 })],
    [at(6), () => stage.watch(9)],
    [at(9), () => join(2, { name: 'Bo', team: 'red', level: 'normal', job: 'defend' })],
    [at(16), () => join(3, { name: 'Cy', team: 'blue', lag: 120, job: 'kill', login: { name: 'superuser', password: 'super user' }, arsenal: WEAPON_LIST })],
    [at(27), () => leave(2)],
    [at(38), () => join(4, { name: 'Di' })],
    [at(47), () => leave(1)],
    [at(55), () => stage.send(3, { t: 'spectate' })],
    [at(62), () => leave(4)],
  ]);
  for (let i = 0, ended = Infinity; i < seconds * TICK_HZ && i < ended + 14 * TICK_HZ; i++) {
    script.get(i)?.();
    for (const pilot of pilots.values()) pilot.act();
    stage.tick();
    if (ended === Infinity && stage.game.phase === 'ended') ended = i;
  }
  return stage;
}

// Each scenario with the seed it is played from in each arena, as in transcript.mjs.
export const SCENARIOS = {
  skirmish: { play: skirmish, seeds: { showdown: 6, stormspire: 10 } },
  room: { play: room, seeds: { showdown: 8, stormspire: 9 } },
  marathon: { play: marathon, seeds: { showdown: 1, stormspire: 1 } },
};

// One recording. `how` may hold another seed, a length in seconds and a grid.
export function record(arena, name, { seed = SCENARIOS[name].seeds[arena], ...how } = {}) {
  const stage = SCENARIOS[name].play(seed, how), rows = stage.done();
  const counts = Object.entries(stage.counts).sort().map(([k, n]) => `${k} ${n}`).join(', ');
  return { file: { suite: `transcript-${name}`, arena, script: rows }, summary: () => `${rows.length} rows: ${counts}` };
}

// Run by itself, it writes recordings of one arena, by default the two that are checked in:
//
//   ARENA=stormspire node tools/export/retired/transcript-bots.mjs [directory] [scenario] [first seed] [last seed]
//
// Given seeds, each recording is named for its seed: transcript-<scenario>-s<seed>-<arena>.json.
// SECONDS sets the length and GRID the decimals of the grid. To play them on the Rust side:
//
//   TRANSCRIPTS=<directory> NAMES=marathon-s1,marathon-s2 cargo test -p innerkarts-sim --test transcript -- --ignored --nocapture
//
// Like everything in this folder it needs the JavaScript server it records.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [out = 'sim/tests/golden', scenario, first, last = first] = process.argv.slice(2);
  const how = {};
  if (process.env.SECONDS) how.seconds = Number(process.env.SECONDS);
  if (process.env.GRID) how.grid = Number(process.env.GRID);
  const seeds = first ? Array.from({ length: last - first + 1 }, (_, i) => Number(first) + i) : [undefined];
  for (const name of scenario ? [scenario] : ['skirmish', 'room']) {
    for (const seed of seeds) {
      const { file, summary } = record(ARENA, name, { seed, ...how });
      if (seed !== undefined) file.suite += `-s${seed}`;
      const path = `${out}/${file.suite}-${ARENA}.json`, text = stringify(file, 2);
      writeFileSync(path, text);
      console.log(`${path} (${Math.round(text.length / 1024)} KB): ${summary()}`);
    }
  }
}
