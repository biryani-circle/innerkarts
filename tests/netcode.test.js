// The rhythm of the game as the browser knows it: the rates in shared/net.js, and one
// command and one step per tick. The server's side is tested in sim/tests/game_netcode.rs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARENA } from '../shared/map.js';
import { newKart, stepKart } from '../shared/physics.js';
import { Prediction } from '../public/js/prediction.js';
import {
  TICK_HZ, STEP, TICK_MS, SNAPSHOT_EVERY, SNAPSHOT_MS, INPUT_QUEUE, OWED_MAX, BATCH_MAX, PENDING_MAX,
  BOT_THINK_EVERY, BOT_THINK_HZ, BOT_STEP, ticksIn,
} from '../shared/net.js';

test('the rates fit together', () => {
  assert.equal(TICK_HZ, 60);
  assert.equal(STEP * TICK_HZ, 1);
  assert.ok(Math.abs(TICK_MS * TICK_HZ - 1000) < 1e-9);
  assert.equal(Math.round(1000 / SNAPSHOT_MS), 60);
  assert.equal(BOT_THINK_HZ, 30);
  assert.equal(BOT_STEP, BOT_THINK_EVERY * STEP);
  // Limits are times. Their counts follow from the tick.
  assert.deepEqual([INPUT_QUEUE, OWED_MAX, BATCH_MAX, PENDING_MAX], [200, 265, 250, 1500].map(ticksIn));
  assert.ok(BATCH_MAX > INPUT_QUEUE, 'a whole slow frame can arrive at once, the queue then keeps its end');
});

test('the browser sends one message per frame and replays one step per command', () => {
  const [x, z] = ARENA === 'showdown' ? [80, 28] : [66, 0];
  // The server's side of it: one step for each command it was sent, and the last one it ran
  const server = { q: 7, ack: 0, owed: 0, frozen: 0, kart: newKart(x, 0, z, Math.PI / 2) };
  const run = (commands) => {
    for (const { s, throttle, steer } of commands) { stepKart(server.kart, { throttle, steer }, STEP); server.ack = s; }
    return { ...server, kart: { ...server.kart } };
  };
  const sent = [], k = { ...server.kart }, client = new Prediction(server.q, (m) => sent.push(m));
  for (let i = 0; i < 3; i++) client.advance(k, { throttle: 1, steer: 0 }, []);
  assert.equal(sent.length, 0, 'nothing leaves before the frame is done');
  client.flush();
  client.flush();
  assert.deepEqual(sent, [{ t: 'input', q: server.q, s: 3, n: 3, throttle: 1, steer: 0 }]);
  // Controls that change within a frame cannot share a message
  client.advance(k, { throttle: 1, steer: 0 }, []);
  client.advance(k, { throttle: 1, steer: 0.5 }, []);
  client.flush();
  assert.deepEqual(sent.slice(1).map((m) => [m.s, m.n, m.steer]), [[4, 1, 0], [5, 1, 0.5]]);
  assert.equal(client.lead(0), 5 * TICK_MS);
  // Each message stands for n commands ending at s. The server has had time for four of the five.
  const commands = sent.flatMap((m) => Array.from({ length: m.n }, (_, i) => ({ ...m, s: m.s - m.n + 1 + i })));
  const before = { ...k };
  assert.equal(client.reconcile(k, run(commands.slice(0, 4)), [], true), 0);
  assert.deepEqual(k, before, 'the server agrees, so nothing moves');
  assert.equal(client.pending.length, 1);
  // More steps in one frame than a message may hold
  for (let i = 0; i < BATCH_MAX + 2; i++) client.advance(k, { throttle: 0, steer: 0 }, []);
  client.flush();
  assert.deepEqual(sent.slice(3).map((m) => m.n), [BATCH_MAX, 2]);
  for (let i = 0; i < PENDING_MAX * 2; i++) client.advance(k, { throttle: 0, steer: 0 }, []);
  assert.equal(client.pending.length, PENDING_MAX);
});
