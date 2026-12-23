// The rhythm of the server: one step per tick and per command, an update every other tick,
// and bots that think on some ticks only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../server/game.js';
import { ARENA } from '../shared/map.js';
import { newKart, stepKart, ACCELERATION } from '../shared/physics.js';
import { Prediction } from '../public/js/prediction.js';
import {
  TICK_HZ, STEP, TICK_MS, SNAPSHOT_EVERY, SNAPSHOT_MS, INPUT_QUEUE, OWED_MAX, BATCH_MAX, PENDING_MAX,
  BOT_THINK_EVERY, BOT_THINK_HZ, BOT_STEP, ticksIn,
} from '../shared/net.js';

// One driver on open ground, and a fake clock that moves a tick at a time
function alone(t, options = {}) {
  let now = 1e9;
  t.mock.method(Date, 'now', () => now);
  const game = new Game({ bots: false, ...options });
  const inbox = [];
  const red = game.addHuman({ readyState: 1, send: (text) => inbox.push(JSON.parse(text)) }, 'red', 'red');
  const [x, z] = ARENA === 'showdown' ? [80, 28] : [66, 0];
  red.kart = newKart(x, 0, z, Math.PI / 2);
  game.boxes = [];
  const tick = (n = 1) => { for (let i = 0; i < n; i++) { now += TICK_MS; game.tick(); } };
  const input = (s, n, extra = {}) => game.onMessage(red, { t: 'input', q: red.spawnSeq, s, n, throttle: 1, steer: 0, ...extra });
  const snaps = () => inbox.filter((m) => m.t === 's');
  return { game, red, tick, input, snaps, now: () => now };
}

test('the rates fit together', () => {
  assert.equal(TICK_HZ, 128);
  assert.equal(STEP * TICK_HZ, 1);
  assert.equal(TICK_MS * TICK_HZ, 1000);
  assert.equal(1000 / SNAPSHOT_MS, 64);
  assert.equal(BOT_THINK_HZ, 32);
  assert.equal(BOT_STEP, BOT_THINK_EVERY * STEP);
  // Limits are times. Their counts follow from the tick.
  assert.deepEqual([INPUT_QUEUE, OWED_MAX, BATCH_MAX, PENDING_MAX], [200, 265, 250, 1500].map(ticksIn));
  assert.ok(BATCH_MAX > INPUT_QUEUE, 'a whole slow frame can arrive at once, the queue then keeps its end');
});

test('every tick moves a kart by one step, and one command is used up for it', (t) => {
  const { red, tick, input } = alone(t);
  const mirror = { ...red.kart };
  for (let s = 1; s <= 20; s++) {
    input(s);
    tick();
    stepKart(mirror, { throttle: 1, steer: 0 }, STEP);
    assert.equal(red.ack, s);
    assert.deepEqual(red.kart, mirror);
  }
  assert.ok(Math.abs(red.kart.speed - ACCELERATION * 20 * STEP) < 1e-9);
});

test('one message carries the commands of a whole frame', (t) => {
  const { red, tick, input } = alone(t);
  const mirror = { ...red.kart };
  input(3, 3);
  assert.deepEqual(red.controls.map((c) => c.s), [1, 2, 3]);
  tick(3);
  for (let i = 0; i < 3; i++) stepKart(mirror, { throttle: 1, steer: 0 }, STEP);
  assert.equal(red.ack, 3);
  assert.equal(red.owed, 0);
  assert.deepEqual(red.kart, mirror);
  input(5, 4); // two of these four came before
  assert.deepEqual(red.controls.map((c) => c.s), [4, 5]);
  input(5, 2); // nothing new
  input(6); // no count means one
  assert.deepEqual(red.controls.map((c) => c.s), [4, 5, 6]);
  input(9, 2); // a gap is not filled in
  assert.deepEqual(red.controls.map((c) => c.s), [4, 5, 6, 8, 9]);
  tick(5);
  assert.equal(red.ack, 9);
});

test('a count that makes no sense is one command, and a huge one cannot flood the queue', (t) => {
  const { red, tick, input } = alone(t);
  let s = 0;
  for (const n of [0, -4, 1.5, '3', null, NaN, Infinity]) {
    input(++s, n);
    assert.equal(red.controls.length, 1, String(n));
    tick();
  }
  input(s += 1e6, 1e6);
  assert.equal(red.controls.length, INPUT_QUEUE);
  assert.equal(red.controls.at(-1).s, s);
  assert.equal(red.controls[0].s, s - INPUT_QUEUE + 1, 'the newest are kept');
  input(s += BATCH_MAX, BATCH_MAX, { throttle: 9, steer: -9 });
  assert.deepEqual([red.controls.at(-1).throttle, red.controls.at(-1).steer], [1, -1]);
  const speed = red.kart.speed;
  tick(INPUT_QUEUE);
  assert.ok(Math.abs(red.kart.speed - speed - ACCELERATION * INPUT_QUEUE * STEP) < 1e-9, 'a backlog buys no extra driving');
});

test('late commands are covered by repeating the last one, for a quarter of a second at most', (t) => {
  const { red, tick, input, snaps } = alone(t);
  input(1);
  tick(2);
  assert.equal(snaps().at(-1).self.owed, 1);
  tick(ticksIn(200));
  assert.equal(red.owed, ticksIn(200) + 1);
  assert.ok(red.kart.speed > 4, 'still driving');
  // A trickle of commands keeps the kart going, but the debt stops growing
  for (let s = 2; s < 6; s++) { input(s); tick(ticksIn(200)); }
  assert.equal(red.owed, OWED_MAX);
  // The late ones are skipped when they come, all but the newest
  input(40, 30);
  tick();
  assert.deepEqual([red.ack, red.owed, red.controls.length], [40, OWED_MAX - 29, 0]);
  tick(ticksIn(400));
  assert.equal(red.owed, 0, 'given up');
  tick(ticksIn(1500));
  assert.equal(red.kart.speed, 0, 'and rolled to a stop');
});

test('the browser sends one message per frame and replays one step per command', (t) => {
  const { game, red, tick, snaps } = alone(t);
  const sent = [], k = { ...red.kart }, client = new Prediction(red.spawnSeq, (m) => sent.push(m));
  for (let i = 0; i < 3; i++) client.advance(k, { throttle: 1, steer: 0 }, []);
  assert.equal(sent.length, 0, 'nothing leaves before the frame is done');
  client.flush();
  client.flush();
  assert.deepEqual(sent, [{ t: 'input', q: red.spawnSeq, s: 3, n: 3, throttle: 1, steer: 0 }]);
  // Controls that change within a frame cannot share a message
  client.advance(k, { throttle: 1, steer: 0 }, []);
  client.advance(k, { throttle: 1, steer: 0.5 }, []);
  client.flush();
  assert.deepEqual(sent.slice(1).map((m) => [m.s, m.n, m.steer]), [[4, 1, 0], [5, 1, 0.5]]);
  assert.equal(client.lead(0), 5 * TICK_MS);
  for (const m of sent) game.onMessage(red, m);
  tick(4);
  const before = { ...k };
  assert.equal(client.reconcile(k, snaps().at(-1).self, [], true), 0);
  assert.deepEqual(k, before, 'the server agrees, so nothing moves');
  assert.equal(client.pending.length, 1);
  // More steps in one frame than a message may hold
  for (let i = 0; i < BATCH_MAX + 2; i++) client.advance(k, { throttle: 0, steer: 0 }, []);
  client.flush();
  assert.deepEqual(sent.slice(3).map((m) => m.n), [BATCH_MAX, 2]);
  for (let i = 0; i < PENDING_MAX * 2; i++) client.advance(k, { throttle: 0, steer: 0 }, []);
  assert.equal(client.pending.length, PENDING_MAX);
});

test('browsers get an update after every second tick, with all that happened since the last', (t) => {
  const { game, tick, snaps } = alone(t);
  tick(SNAPSHOT_EVERY * 10);
  assert.equal(snaps().length, 10);
  const times = snaps().map((m) => m.st);
  for (let i = 1; i < times.length; i++) assert.ok(Math.abs(times[i] - times[i - 1] - SNAPSHOT_MS) < 0.02);
  const seen = snaps().length;
  for (let i = 0; i < SNAPSHOT_EVERY; i++) {
    game.events.push({ k: 'emote', p: 1, index: i });
    tick();
  }
  assert.equal(snaps().length, seen + 1);
  assert.deepEqual(snaps().at(-1).e.map((e) => e.index), [0, 1], 'nothing is lost in the tick without an update');
  tick(SNAPSHOT_EVERY);
  assert.deepEqual(snaps().at(-1).e, []);
});

test('bots think 32 times a second, not all at once, and hold the wheel in between', (t) => {
  let now = 1e9, seed = 11;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(Math, 'random', () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296));
  const game = new Game({ alwaysRun: true, teamSize: 4, capLimit: 99, matchSeconds: 9999 });
  game.broadcastSnapshot = () => { game.events = []; };
  const bots = [...game.players.values()];
  assert.equal(bots.length, 8);
  const thoughts = new Map(bots.map((p) => [p, []])), steps = [];
  for (const p of bots) {
    const think = p.brain.update.bind(p.brain);
    p.brain.update = (dt, at) => { thoughts.get(p).push(game.ticks); steps.push(dt); return think(dt, at); };
  }
  let held = 0, driven = 0;
  for (let i = 0; i < TICK_HZ; i++) {
    const before = new Map(bots.map((p) => [p, p.held]));
    now += TICK_MS;
    game.tick();
    for (const p of bots) {
      if (!p.alive || p.frozenUntil > now) continue;
      driven++;
      if (thoughts.get(p).at(-1) !== game.ticks) { held++; assert.equal(p.held, before.get(p)); }
    }
  }
  for (const [p, ticks] of thoughts) {
    assert.equal(ticks.length, BOT_THINK_HZ, p.name);
    for (let i = 1; i < ticks.length; i++) assert.equal(ticks[i] - ticks[i - 1], BOT_THINK_EVERY);
  }
  assert.ok(steps.every((dt) => dt === BOT_STEP), 'each thought covers the time since the last');
  const busiest = Math.max(...Array.from({ length: TICK_HZ }, (_, i) => bots.filter((p) => thoughts.get(p).includes(i + 1)).length));
  assert.ok(busiest <= Math.ceil(bots.length / BOT_THINK_EVERY), `${busiest} bots think in one tick`);
  assert.equal(held, driven * (BOT_THINK_EVERY - 1) / BOT_THINK_EVERY);
  assert.ok(bots.some((p) => Math.hypot(p.kart.vx, p.kart.vz) > 10), 'and they drive');
});
