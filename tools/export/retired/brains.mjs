// A whole match of the Node server (server.mjs) with bots on both sides, written down think by think,
// for sim/src/bots to play again (sim/tests/bots_brain.rs).
//
// The one case, "match", is a log. Each row is one call into server/bots.js:
//   args  [what, who, tick, draws, world, karts, dt]
//   want  what came of it
// `what` is start, enlist (new BotBrain), reset (brain.reset), plan (TeamPlan.update) or
// think (BotBrain.update), and `who` is a driver's number or, for a plan, the team's.
// `draws` is how many random numbers the match had drawn before the call, so the Rust side
// can put its generator at the same place. `world` is what changed in the match since the
// row before and `karts` are the karts the call looked at, both as stage.mjs writes them.
// `dt` is the time a think was told has passed since the last, and nothing for other calls.
//
//   start   [t0, seed, red level, blue level, tick in milliseconds]
//   enlist  [style, lane, nerve]
//   reset   [lane]
//   plan    [draws after, [[bot, job, lane], ...]]
//   think   [draws after, throttle, steer, act, job, goalKey, chaseId]
//
// A plan that neither planned nor noticed any news is left out: nothing came of it.
//
// To keep the file small and the same on every machine, the match is played on a grid: after
// every tick each kart, flag and shot is rounded to the digits written here. It is still a
// real match of the real server, and the bots see exactly what is written. A last digit
// that differs between processors is rounded away before it can change a decision.
import { ARENA, boxSpots } from '../../../shared/map.js';
import { isLive } from '../../../shared/ctf.js';
import { Recorder } from '../golden/recorder.mjs';
import { chance, driverRow, kartRow, worldRows } from './stage.mjs';
import { serverFile } from './server.mjs';

const { Game } = await import(serverFile('game.js'));
const { BotBrain, TeamPlan } = await import(serverFile('bots.js'));
// The Node server ticks 30 times a second and its bots think on every tick. The Rust game
// has other rates (shared/net.js). A brain is told the time and how much of it has passed,
// so the test replays this match at this match's rate.
const TICK_MS = 1000 / 30;

const TEAMS = ['red', 'blue'];
const T0 = 2 ** 20;
const grid = (digits) => { const f = 10 ** digits; return (v) => Math.round(v * f) / f; };
const [fine, coarse, micro] = [grid(3), grid(2), grid(6)];
const snap = (o, fields, to) => { for (const f of fields) if (Number.isFinite(o[f])) o[f] = to(o[f]); };

function onGrid(game) {
  for (const p of game.players.values()) {
    snap(p.kart, ['x', 'y', 'z', 'yaw', 'pitch'], fine);
    snap(p.kart, ['vx', 'vz', 'speed'], coarse);
  }
  for (const t of TEAMS) snap(game.flags[t], ['x', 'y', 'z'], fine);
  for (const r of game.projectiles) snap(r, ['x', 'z', 'vx', 'vz'], coarse);
  for (const list of [game.mines, game.sentries, game.strikes, game.fires]) for (const h of list) snap(h, ['x', 'z'], coarse);
}

// What changed in the world since the last time this was asked and kept.
function changes() {
  const last = new Map();
  return (rows) => {
    const out = {}, seen = [];
    const differs = (key, value) => { const text = JSON.stringify(value); if (last.get(key) === text) return false; seen.push([key, text]); return true; };
    for (const [section, value] of Object.entries(rows)) {
      if (section === 'd') {
        const changed = value.filter((row) => differs(`d${row[0]}`, row));
        if (changed.length) out.d = changed;
      } else if (differs(section, value)) out[section] = value;
    }
    return { world: Object.keys(out).length ? out : null, keep: () => { for (const [key, text] of seen) last.set(key, text); } };
  };
}

// Plays a match and returns its log as [args, want] rows.
// `precise` writes the controls with every digit, to measure how far the two languages are apart.
export function recordMatch({ seed, seconds, red, blue, teamSize, precise = false }) {
  const real = { now: Date.now, random: Math.random, reset: BotBrain.prototype.reset, think: BotBrain.prototype.update, plan: TeamPlan.prototype.update };
  const dice = chance(seed), rows = [], changed = changes();
  let now = T0, tick = 0, game = null;
  // The karts a call looks at, each as it was when first looked at.
  let looking = null;
  const watch = (p) => {
    let kart = p.kart;
    Object.defineProperty(p, 'kart', {
      get() { if (looking && !looking.karts.has(p.id)) looking.karts.set(p.id, kartRow(p.id, kart, p.id === looking.own)); return kart; },
      set(k) { kart = k; },
    });
  };
  const call = (own, fn) => {
    const mine = (looking = { own, karts: new Map() });
    try { fn(); } finally { looking = null; }
    return [...mine.karts.values()];
  };
  const lane = (brain) => brain.lane ?? null;
  const brains = new Set();

  Date.now = () => now;
  Math.random = dice.random;
  BotBrain.prototype.reset = function reset() {
    const draws = dice.drawn();
    real.reset.call(this);
    if (brains.has(this)) { rows.push([['reset', this.p.id, tick, draws, null, [], null], [lane(this)]]); return; }
    // The constructor: a style and a nerve were drawn before this first reset.
    brains.add(this);
    watch(this.p);
    const { world, keep } = changed({ d: [driverRow(this.p)] });
    keep();
    rows.push([['enlist', this.p.id, tick, draws - 2, world, [], null], [this.style.name, lane(this), this.nerve]]);
  };
  BotBrain.prototype.update = function update(dt, at) {
    const g = this.g, draws = dice.drawn(), { world, keep } = changed(worldRows(g));
    keep();
    let act = null, out;
    // Only what the bot asks for itself: a press can end in somebody else's kill.
    const asked = (name, as) => { const fn = g[name]; g[name] = (...args) => { if (args[0] === this.p) act ??= as; return fn.apply(g, args); }; return () => { delete g[name]; }; };
    const undo = [asked('press', 'press'), asked('release', 'release'), asked('kill', 'giveup')];
    const karts = call(this.p.id, () => { try { out = real.think.call(this, dt, at); } finally { undo.forEach((u) => u()); } });
    if (at !== now) throw new Error('a think at another time than its tick');
    rows.push([['think', this.p.id, tick, draws, world, karts, dt], [dice.drawn(), ...[out.throttle, out.steer].map(precise ? Number : micro), act, this.job, this.goalKey, this.chaseId]]);
    return out;
  };
  TeamPlan.prototype.update = function update(at) {
    const g = this.g, draws = dice.drawn(), before = [this.key, this.next].join(), { world, keep } = changed(worldRows(g));
    const karts = call(0, () => real.plan.call(this, at));
    if (before === [this.key, this.next].join() && draws === dice.drawn()) return;
    keep();
    const jobs = [...g.players.values()].filter((p) => p.bot && p.team === this.team).map((p) => [p.id, p.brain.job, lane(p.brain)]);
    rows.push([['plan', TEAMS.indexOf(this.team), tick, draws, world, karts, null], [dice.drawn(), jobs]]);
  };

  try {
    rows.push([['start', 0, 0, 0, null, [], null], [T0, seed, red, blue, TICK_MS]]);
    game = new Game({ alwaysRun: true, capLimit: 99, matchSeconds: 9999, teamSize, botLevel: { red, blue } });
    game.broadcastSnapshot = () => { game.events = []; };
    if (game.boxes.some((b, i) => b.x !== boxSpots[i].x || b.z !== boxSpots[i].z)) throw new Error('loot boxes are no longer at the box spots');
    onGrid(game);
    for (const end = Math.round(seconds * 1000 / TICK_MS); tick < end;) {
      tick++;
      now = T0 + tick * TICK_MS; // as the test works it out
      game.tick();
      // The Rust side takes it that both teams plan on every tick.
      if (!isLive(game.phase)) throw new Error(`the recorded match stopped being live at tick ${tick}`);
      onGrid(game);
    }
  } finally {
    Date.now = real.now;
    Math.random = real.random;
    Object.assign(BotBrain.prototype, { reset: real.reset, update: real.think });
    TeamPlan.prototype.update = real.plan;
  }
  return rows;
}

// The match that is checked in for each arena, about as long as half a megabyte allows.
// Between them the two play every level. Stormspire Isles is small and its match is all
// fights and flags. Showdown is large: in the time there is, its bots find their way, arm
// themselves, take up their posts and fire a few shots. bots-match.mjs records as long a
// match as you like.
const MATCHES = {
  showdown: { seed: 3, seconds: 24, red: 'normal', blue: 'hard', teamSize: 3 },
  stormspire: { seed: 14, seconds: 17, red: 'easy', blue: 'hard', teamSize: 3 },
};

export function matchSuite(arena, options) {
  const rec = new Recorder('brains', arena), rows = recordMatch(options);
  rec.file.cases.match = { compare: 'close', args: rows.map((row) => row[0]), want: rows.map((row) => row[1]) };
  return rec;
}

export default function brainsSuite(arena) {
  if (arena !== ARENA) throw new Error(`asked for ${arena} in a thread that plays ${ARENA}`);
  return matchSuite(arena, MATCHES[arena]);
}
