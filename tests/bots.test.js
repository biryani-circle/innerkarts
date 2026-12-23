import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../server/game.js';
import { hideouts, pickStyle, lineClear, BOT_LEVELS } from '../server/bots.js';
import { LEVELS, DEFAULT_LEVEL } from '../shared/setup.js';
import { flagBases, spawns, groundAt, blocked } from '../shared/map.js';

function match(t, options) {
  let now = 1e9, seed = 7;
  const real = Date.now, random = Math.random;
  Date.now = () => now;
  Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  t.after(() => { Date.now = real; Math.random = random; });
  const game = new Game({ alwaysRun: true, capLimit: 99, matchSeconds: 9999, ...options });
  game.broadcastSnapshot = () => { game.events = []; };
  return { game, now: () => now, tick: () => { now += 1000 / 30; game.tick(); } };
}

test('every team gets a runner, a guard and a hunter before styles repeat', () => {
  for (let n = 0; n < 20; n++) {
    const team = [];
    while (team.length < 5) team.push(pickStyle(team));
    assert.deepEqual(team.slice(0, 3), ['runner', 'guard', 'hunter']);
    assert.equal(new Set(team).size, 5);
  }
});

test('hiding places are safe to park on and some cover the home flag', () => {
  for (const team of ['red', 'blue']) {
    const spots = hideouts(team);
    assert.ok(spots.some((s) => s.home) && spots.length >= 4, team);
    for (const s of spots) {
      assert.ok(Math.abs(groundAt(s.x, s.z, s.y) - s.y) < 0.1 && !blocked(s.x, s.z, s.y));
      assert.ok(Number.isFinite(s.face));
    }
  }
});

test('the way from a spawn to its own flag is open to bots', () => {
  for (const team of ['red', 'blue']) {
    const s = spawns[team].reduce((a, b) => (Math.abs(b.z) < Math.abs(a.z) ? b : a)), f = flagBases[team];
    assert.ok(lineClear(f.x + (s.x - f.x) * 0.9, s.y, 0, f.x + Math.sign(s.x) * 4, 0), team);
  }
});

test('bots do not drive in circles', (t) => {
  const { game, tick } = match(t, { botLevel: 'hard' });
  const past = new Map();
  let laps = 0, total = 0;
  for (let i = 0; i < 180 * 30; i++) {
    tick();
    for (const p of game.players.values()) {
      if (!p.alive) { past.delete(p.id); continue; }
      const h = past.get(p.id) || [], last = h[h.length - 1], { x, z, yaw } = p.kart;
      past.set(p.id, h);
      h.push({ x, z, yaw, turned: last ? last.turned + Math.atan2(Math.sin(yaw - last.yaw), Math.cos(yaw - last.yaw)) : 0 });
      if (h.length > 120) h.shift();
      total++;
      if (h.length > 90 && Math.abs(h[h.length - 1].turned - h[0].turned) > 2 * Math.PI && Math.hypot(x - h[0].x, z - h[0].z) < 14) laps++;
    }
  }
  assert.ok(laps / total < 0.04, `${(100 * laps / total).toFixed(1)}% of the time`);
});

test('a hunter goes after whoever killed it', (t) => {
  const { game, now } = match(t, {});
  const all = [...game.players.values()];
  const hunter = all.find((p) => p.brain.style.name === 'hunter');
  const foe = all.filter((p) => p.team !== hunter.team)[2];
  hunter.brain.pickMark(now());
  game.kill(hunter, foe, 'rocket');
  game.spawn(hunter);
  assert.equal(hunter.brain.pickMark(now()), foe);
  assert.equal(hunter.brain.mark, foe.id);
});

test('every level on offer exists, Hard is the default, and Extreme plays by the same rules', (t) => {
  assert.deepEqual(Object.keys(BOT_LEVELS), LEVELS);
  const { game } = match(t, {});
  assert.equal(game.levels.red, BOT_LEVELS[DEFAULT_LEVEL]);
  assert.equal(DEFAULT_LEVEL, 'hard');
  const { extreme, hard } = BOT_LEVELS;
  assert.equal(extreme.pace, 1);
  assert.ok(extreme.react >= 120 && extreme.aim > 0 && extreme.dodge < 1, 'still a driver, not a machine');
  assert.ok(extreme.sight <= hard.sight + 10);
});

test('Extreme bots rush the flag together and then escort it home', (t) => {
  const { game, tick } = match(t, { botLevel: { red: 'extreme', blue: 'hard' } });
  const red = [...game.players.values()].filter((p) => p.team === 'red');
  for (let i = 0; i < 30; i++) tick();
  const jobs = () => red.filter((p) => p.alive && !p.carrying).map((p) => p.brain.job);
  assert.ok(jobs().filter((j) => j === 'attack').length >= 2, jobs().join());
  game.flags.take(red[0], 'blue');
  for (let i = 0; i < 12; i++) tick();
  if (red[0].carrying) assert.ok(jobs().filter((j) => j === 'escort').length >= 2, jobs().join());
});
