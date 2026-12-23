import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../server/game.js';
import { ARENA, TEAMS, flagBases, spawns, groundAt, blocked, boxSpots, waypoints, wpEdges } from '../shared/map.js';
import { FLAG_MOVES, FLAG_STATES, RETURN_MS } from '../shared/ctf.js';
import { newKart, stepKart, collideAll, knockKart } from '../shared/physics.js';
import { STEP, TICK_MS, ticksIn } from '../shared/net.js';

// How many steps a kart makes in this many seconds
const stepsIn = (seconds) => Math.round(seconds / STEP);

// An empty stretch of ground away from both bases, and one place with nothing below
const FIELD = ARENA === 'showdown' ? { x: 95, z: 35 } : { x: 66, z: 0 };
const VOID = { x: 0, z: 1000 };

function match(t, options = {}) {
  let now = 1e9;
  t.mock.method(Date, 'now', () => now);
  const log = [];
  const game = new Game({ bots: false, ...options });
  game.broadcastSnapshot = () => { log.push(...game.events); game.events = []; };
  const join = (team, name = team) => {
    const p = game.addHuman(null, name, team);
    p.shieldUntil = 0;
    return p;
  };
  const put = (p, at, y = groundAt(at.x, at.z, 50)) => { p.kart = newKart(at.x, y, at.z, 0); };
  const tick = (n = 1) => { for (let i = 0; i < n; i++) { now += TICK_MS; game.tick(); } };
  const wait = (ms) => tick(ticksIn(ms));
  const flagLog = () => log.filter((e) => e.k === 'flag').map((e) => e.a);
  const steal = (p) => { put(p, flagBases[p.team === 'red' ? 'blue' : 'red']); tick(); };
  // home: ms after which a flag on its way back has surely landed
  return { game, join, put, tick, wait, steal, log, flagLog, now: () => now, home: RETURN_MS + 2 * TICK_MS };
}

test('flags only make the transitions in the table', (t) => {
  const { game } = match(t);
  for (const from of FLAG_STATES) for (const to of FLAG_STATES) {
    game.flags.red.state = from;
    assert.equal(game.flags.move('red', to), FLAG_MOVES[from].includes(to), `${from} to ${to}`);
  }
});

test('a full steal and capture scores once, sends the flag home and credits the driver', (t) => {
  const { game, join, put, tick, wait, steal, flagLog, home } = match(t);
  const red = join('red'), blue = join('blue');
  put(blue, FIELD);
  steal(red);
  assert.equal(game.flags.blue.state, 'carried');
  put(red, flagBases.red);
  wait(670);
  assert.deepEqual(game.score, { red: 1, blue: 0 });
  assert.equal(red.caps, 1);
  assert.equal(game.flags.blue.state, 'resetting');
  wait(home);
  assert.equal(game.flags.blue.state, 'home');
  assert.deepEqual(flagLog(), ['taken', 'captured']);
});

test('of two drivers in reach on the same tick, only the closest gets the flag', (t) => {
  const { game, join, put, tick, wait, flagLog } = match(t);
  const far = join('red', 'first'), blue = join('blue'), near = join('red', 'second');
  put(blue, FIELD);
  put(far, { x: flagBases.blue.x + 3, z: 0 });
  put(near, { x: flagBases.blue.x, z: 1 });
  tick();
  assert.equal(game.flags.blue.carrier, near.id);
  assert.equal(far.carrying, null);
  wait(330);
  assert.deepEqual(flagLog(), ['taken'], 'a carried flag cannot be taken again');
});

test('no capture while the own flag is stolen, and the driver is told why without spam', (t) => {
  const { game, join, put, tick, wait, steal, flagLog, home } = match(t);
  const red = join('red'), blue = join('blue');
  steal(blue);
  steal(red);
  assert.equal(game.flags.red.state, 'carried');
  assert.equal(game.flags.blue.state, 'carried', 'both flags can be away');
  put(red, flagBases.red);
  put(blue, flagBases.blue);
  wait(2000);
  assert.deepEqual(game.score, { red: 0, blue: 0 }, 'neither side can score');
  assert.equal(flagLog().filter((a) => a === 'blocked').length, 2, 'one reminder each');
  put(blue, FIELD);
  tick();
  game.kill(blue, red, 'rocket');
  tick();
  assert.equal(game.flags.red.state, 'dropped');
  assert.equal(game.score.red, 0, 'a dropped flag is not home either');
  const mate = join('red', 'mate');
  put(mate, FIELD);
  tick();
  assert.equal(game.flags.red.state, 'returning');
  assert.equal(mate.returns, 1);
  assert.equal(game.score.red, 0);
  wait(home);
  assert.equal(game.score.red, 1, 'counts the moment the flag is home');
});

test('an eliminated carrier drops the flag where it was wrecked', (t) => {
  const { game, join, put, tick, steal, log } = match(t);
  const red = join('red'), blue = join('blue');
  steal(red);
  const y = groundAt(FIELD.x, FIELD.z, 50);
  put(red, FIELD, y + 5);
  red.kart.grounded = false;
  game.kill(red, blue, 'rocket');
  const f = game.flags.blue;
  assert.deepEqual([f.state, f.x, f.z, f.y], ['dropped', FIELD.x, FIELD.z, y + 5]);
  let top = f.y;
  for (let i = 0; i < ticksIn(1500); i++) { tick(); top = Math.max(top, f.y); assert.ok(f.y >= y); }
  assert.ok(top > y + 5, 'pops up first');
  assert.equal(f.y, y, 'then rests on the ground');
  assert.equal(log.find((e) => e.k === 'kill').f, 'blue');
});

test('a carrier wrecked inside the capture zone does not score', (t) => {
  const { game, join, put, wait, steal } = match(t);
  const red = join('red'), blue = join('blue');
  put(blue, FIELD);
  steal(red);
  put(red, flagBases.red);
  game.kill(red, blue, 'rocket');
  wait(170);
  assert.equal(game.score.red, 0);
  assert.equal(game.flags.blue.state, 'dropped');
});

test('either team can reach a dropped flag, and left alone it goes home on a timer', (t) => {
  const { game, join, put, tick, wait, steal, home } = match(t, { flagReturnSeconds: 5 });
  const red = join('red'), blue = join('blue'), mate = join('red', 'mate');
  put(blue, { x: FIELD.x, z: FIELD.z + 15 });
  steal(red);
  put(red, FIELD);
  tick();
  game.flags.drop(red);
  wait(330);
  assert.equal(game.flags.blue.state, 'dropped', 'the driver who let go has to wait');
  put(red, { x: FIELD.x, z: FIELD.z - 15 });
  put(mate, FIELD);
  tick();
  assert.equal(game.flags.blue.carrier, mate.id);
  game.flags.drop(mate);
  put(mate, { x: FIELD.x, z: FIELD.z - 15 });
  assert.equal(game.flags.returnsIn('blue', Date.now()), 5);
  wait(5000 - 70);
  assert.equal(game.flags.blue.state, 'dropped');
  wait(130);
  assert.equal(game.flags.blue.state, 'resetting');
  put(mate, flagBases.blue);
  tick();
  assert.equal(mate.carrying, null, 'cannot be grabbed on its way home');
  put(mate, FIELD);
  wait(home);
  assert.equal(game.flags.blue.state, 'home');
});

test('a flag lost off the map, by reset, fall or disconnect, is never lost', (t) => {
  const { game, join, put, tick, wait, steal, home } = match(t);
  const red = join('red'), blue = join('blue');
  put(blue, FIELD);
  steal(red);
  put(red, VOID, 0);
  game.kill(red, null, 'fell');
  assert.equal(game.flags.blue.state, 'resetting');
  wait(home);
  assert.equal(game.flags.blue.state, 'home');
  const other = join('red', 'other');
  steal(other);
  put(other, FIELD);
  put(blue, { x: FIELD.x, z: FIELD.z + 15 });
  tick();
  game.removePlayer(other.id);
  tick();
  assert.equal(game.flags.blue.state, 'dropped');
  assert.equal(game.flags.blue.carrier, 0);
});

test('spawn protection ends on stealing or shooting, and by itself', (t) => {
  const { game, join, wait, steal, put, now } = match(t);
  const red = join('red'), blue = join('blue');
  game.spawn(red);
  assert.ok(red.shieldUntil > now());
  steal(red);
  assert.equal(red.shieldUntil, 0);
  game.spawn(blue);
  put(blue, FIELD);
  game.giveWeapon(blue, 'rocket');
  game.press(blue);
  assert.equal(blue.shieldUntil, 0);
  game.spawn(blue);
  game.giveWeapon(blue, 'shield');
  game.press(blue);
  assert.ok(blue.shieldUntil > now() + 4000, 'Invincibility itself still protects');
  game.spawn(blue);
  wait(2670);
  assert.ok(blue.shieldUntil <= now());
});

test('a match waits for both teams, counts down, plays, and restarts clean', (t) => {
  const { game, join, put, tick, wait, steal, log, now } = match(t, { countdownSeconds: 3, capLimit: 1 });
  const red = join('red');
  wait(170);
  assert.equal(game.phase, 'waiting');
  steal(red);
  assert.equal(red.carrying, null, 'flags are locked before the start');
  const blue = join('blue');
  tick();
  assert.equal(game.phase, 'countdown');
  assert.equal(game.match.timeLeft(now()), 3);
  const at = { ...red.kart };
  game.onMessage(red, { t: 'input', q: red.spawnSeq, s: 1, throttle: 1, steer: 0 });
  tick();
  assert.equal(red.kart.speed, 0, 'nobody gets a head start');
  assert.equal(red.kart.x, at.x);
  assert.equal(red.ack, 1);
  wait(3000);
  assert.equal(game.phase, 'playing');
  assert.equal(log.filter((e) => e.k === 'start').length, 1);
  put(blue, FIELD);
  steal(red);
  put(red, flagBases.red);
  tick();
  assert.equal(game.phase, 'ended');
  assert.equal(game.match.winner, 'red');
  wait(1000);
  assert.equal(game.score.red, 1);
  wait(12000);
  assert.equal(game.phase, 'countdown');
  assert.deepEqual(game.score, { red: 0, blue: 0 });
  assert.deepEqual([red.caps, red.carrying, red.alive, red.team], [0, null, true, 'red']);
  assert.equal(game.flags.blue.state, 'home');
  game.removePlayer(blue.id);
  wait(70);
  assert.equal(game.phase, 'waiting');
});

test('a short disconnect does not end the match, an empty team does', (t) => {
  const { game, join, wait } = match(t, { countdownSeconds: 1 });
  join('red');
  let blue = join('blue');
  wait(1330);
  game.score.red = 1;
  game.removePlayer(blue.id);
  wait(5000);
  blue = join('blue');
  wait(10000);
  assert.deepEqual([game.phase, game.score.red], ['playing', 1]);
  game.removePlayer(blue.id);
  wait(10330);
  assert.equal(game.phase, 'waiting');
});

test('a tie goes to overtime, the next capture wins, and overtime cannot run forever', (t) => {
  const { game, join, put, tick, wait, steal, log } = match(t, { matchSeconds: 10, overtimeSeconds: 5 });
  const red = join('red'), blue = join('blue');
  put(blue, FIELD);
  wait(10030);
  assert.equal(game.phase, 'overtime');
  assert.equal(log.filter((e) => e.k === 'overtime').length, 1);
  steal(red);
  put(red, flagBases.red);
  tick();
  assert.deepEqual([game.phase, game.match.winner], ['ended', 'red']);
  game.resetMatch();
  wait(10030 + 5030);
  assert.deepEqual([game.phase, game.match.winner], ['ended', 'draw']);
});

test('a capture on the last tick of the match counts', (t) => {
  const { game, join, put, tick, wait, steal } = match(t, { matchSeconds: 10 });
  const red = join('red'), blue = join('blue');
  put(blue, FIELD);
  steal(red);
  put(red, FIELD);
  while (Date.now() - game.startT < 10000 - 1.1 * TICK_MS) tick();
  put(red, flagBases.red);
  wait(70);
  assert.deepEqual([game.phase, game.match.winner, game.score.red], ['ended', 'red', 1]);
});

test('an idle server starts a fresh clock for its first visitor', (t) => {
  let now = 1e9;
  t.mock.method(Date, 'now', () => now);
  const game = new Game({ matchSeconds: 60 });
  now += 10 * 60000; // the invite link was opened much later
  game.addHuman(null, 'A', 'red');
  assert.equal(game.match.timeLeft(now), 60);
});

test('without bots nobody can stack a team, and full teams stay full', (t) => {
  const { game, join } = match(t);
  for (let i = 0; i < 6; i++) join('red', 'p' + i);
  const size = (team) => [...game.players.values()].filter((p) => p.team === team).length;
  assert.deepEqual([size('red'), size('blue')], [3, 3]);
  const mixed = new Game({ teamSize: 4 });
  for (let i = 0; i < 4; i++) assert.equal(mixed.addHuman(null, 'p' + i, 'red').team, 'red', 'bots oppose friends');
  assert.equal(mixed.addHuman(null, 'fifth', 'red').team, 'blue');
  assert.equal(mixed.players.size, 8);
});

test('whoever helped wreck a kart gets an assist', (t) => {
  const { game, join } = match(t);
  const red = join('red'), blue = join('blue'), mate = join('red', 'mate');
  game.damage(blue, 40, red.id, 'rocket');
  game.damage(blue, 60, mate.id, 'rocket');
  assert.deepEqual([red.kills, red.assists, mate.kills, mate.assists], [0, 1, 1, 0]);
});

test('a flag carrier drives as fast as everyone else', (t) => {
  const { join, put, tick, steal } = match(t);
  const red = join('red');
  put(join('blue'), FIELD);
  steal(red);
  assert.equal(red.carrying, 'blue');
  const free = newKart(red.kart.x, red.kart.y, red.kart.z, red.kart.yaw), loaded = { ...red.kart };
  Object.assign(loaded, free);
  for (let i = 0; i < stepsIn(1); i++) for (const k of [free, loaded]) stepKart(k, { throttle: 1, steer: i > stepsIn(0.5) ? 1 : 0 }, STEP);
  assert.deepEqual([loaded.speed, loaded.yaw, loaded.x], [free.speed, free.yaw, free.x]);
  tick();
});

test('a kart that drives into another is held back, and the two give way alike', () => {
  const y = groundAt(FIELD.x, FIELD.z, 50), a = newKart(FIELD.x, y, FIELD.z, 0), b = newKart(FIELD.x, y, FIELD.z + 2, 0);
  a.vz = a.speed = 20;
  collideAll([a, b], () => true, STEP);
  assert.ok(Math.abs(a.z - (FIELD.z - 0.25)) < 1e-9 && Math.abs(b.z - (FIELD.z + 2.25)) < 1e-9, 'half the overlap each');
  assert.ok(a.vz < 0 && a.vz > -4.1);
  assert.ok(Math.abs(a.speed - 20 * 0.85) < 1e-9, 'a bump costs 15% of the speed');
  assert.deepEqual([b.vx, b.vz, b.speed], [0, 0, 0], 'the one that stood there is moved, not sent off');
});

// ---------- arena ----------

test('both teams have the same way to go, from the flag, the spawns and the pickups', () => {
  const links = waypoints.map(() => []);
  for (const [a, b, lane, kind] of wpEdges) {
    const d = Math.hypot(waypoints[a].x - waypoints[b].x, waypoints[a].z - waypoints[b].z);
    links[a].push([b, d]);
    if (kind !== 'drop') links[b].push([a, d]);
  }
  const at = (p) => waypoints.reduce((best, w, i) => {
    const d = (w.x - p.x) ** 2 + (w.z - p.z) ** 2 + ((w.y - p.y) * 4) ** 2;
    return d < best[1] ? [i, d] : best;
  }, [0, Infinity])[0];
  const road = (from, to, avoid = new Set()) => {
    const dist = waypoints.map(() => Infinity), prev = [], open = new Set([from]);
    dist[from] = 0;
    for (const u of open) {
      open.delete(u);
      for (const [v, d] of links[u]) if (!avoid.has(v) && dist[u] + d < dist[v] - 1e-9) { dist[v] = dist[u] + d; prev[v] = u; open.add(v); }
    }
    const via = [];
    for (let u = prev[to]; u !== undefined && u !== from; u = prev[u]) via.push(u);
    return { d: dist[to], via };
  };
  const base = { red: at(flagBases.red), blue: at(flagBases.blue) };
  const out = road(base.red, base.blue), back = road(base.blue, base.red);
  assert.ok(Number.isFinite(out.d) && Math.abs(out.d - back.d) < 0.01, `${out.d} and ${back.d}`);
  // Close the middle of the best road and there is still another way
  assert.ok(Number.isFinite(road(base.red, base.blue, new Set([out.via[out.via.length >> 1]])).d));
  const near = (team) => boxSpots.map((b) => Math.hypot(b.x - flagBases[team].x, b.z - flagBases[team].z)).sort((a, b) => a - b);
  near('red').forEach((d, i) => assert.ok(Math.abs(d - near('blue')[i]) < 0.01));
  for (const team of TEAMS) for (const s of [...spawns[team], flagBases[team]]) assert.equal(blocked(s.x, s.z, s.y, s.yaw ?? 0), false);
});

test('reckless driving rarely leaves Showdown and never gets a kart stuck in a wall', { skip: ARENA !== 'showdown' }, () => {
  let seed = 5;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  let fell = 0; // a kart at full speed off a high deck can clear a rail
  for (let run = 0; run < 24; run++) {
    const s = [...spawns.red, ...spawns.blue][run % 18], k = newKart(s.x, s.y, s.z, s.yaw);
    let inp = { throttle: 1, steer: 0 };
    // A minute of driving: new controls every two thirds of a second, and a knock now and then
    for (let i = 0; i < stepsIn(60); i++) {
      if (i % stepsIn(2 / 3) === 0) inp = { throttle: rnd() < 0.8 ? 1 : -1, steer: Math.round(rnd() * 2 - 1) };
      if (i % stepsIn(11.7) === stepsIn(11.7) - 1) knockKart(k, (rnd() - 0.5) * 30, 10, (rnd() - 0.5) * 30);
      stepKart(k, inp, STEP);
      assert.ok([k.x, k.y, k.z, k.vx, k.vz].every(Number.isFinite), `run ${run}`);
      if (k.y < -6) { fell++; break; }
    }
    assert.equal(blocked(k.x, k.z, k.y), false);
  }
  assert.ok(fell <= 2, `${fell} of 24 minutes ended in a fall`);
});

test('the flag of the winning capture still lands at home behind the results', (t) => {
  const { game, join, put, tick, wait, steal, home } = match(t, { capLimit: 1 });
  const red = join('red');
  put(join('blue'), FIELD);
  steal(red);
  put(red, flagBases.red);
  tick();
  assert.equal(game.phase, 'ended');
  assert.equal(game.flags.blue.state, 'resetting');
  wait(home);
  assert.equal(game.phase, 'ended');
  assert.equal(game.flags.blue.state, 'home');
  assert.deepEqual(game.score, { red: 1, blue: 0 });
});
