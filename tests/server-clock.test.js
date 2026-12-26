// The Rust server's manual clock: with MANUAL_CLOCK=1 time stands still until a WebSocket
// sends {t:'step', n}, and with SEED every match rolls the same dice. That lets a test
// drive the real server tick by tick and get the same messages on every run.
// A step can also carry the messages of other sockets, so that a test decides their order,
// and a `lab` message reaches into a match: the protocol is described in
// server/src/control.rs, and tests/support/table.js wraps it for the tests of the game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TICK_MS, SNAPSHOT_EVERY } from '../shared/net.js';
import { startRustServer, connect, sleep } from './support/rust-server.js';

const EPOCH = 1_700_000_000_000; // MANUAL_EPOCH_MS in server/src/clock.rs

// Steps the server by n ticks and returns everything it sent meanwhile, up to "stepped".
async function step(client, n) {
  client.send({ t: 'step', n });
  const stepped = await client.next('stepped');
  return { now: stepped.now, sent: client.inbox.splice(0) };
}

test('rust server: the manual clock is announced loudly', async (t) => {
  const server = await startRustServer(t, { MANUAL_CLOCK: '1' });
  for (let i = 0; i < 50 && !server.stderr.includes('MANUAL CLOCK'); i++) await sleep(20);
  assert.match(server.stderr, /MANUAL CLOCK: time stands still/);
  assert.match(server.stderr, /Nobody can play on this server/);
  const real = await startRustServer(t, { MANUAL_CLOCK: 'true', SEED: '5' });
  await sleep(100);
  assert.doesNotMatch(real.stderr, /MANUAL CLOCK/, 'only MANUAL_CLOCK=1 turns it on');
});

test('rust server: on the manual clock nothing happens until it is stepped', async (t) => {
  const server = await startRustServer(t, { MANUAL_CLOCK: '1', SEED: '7' });
  const client = await connect(t, server.ws);
  client.send({ t: 'join', name: 'A', team: 'red' });
  await client.next('welcome');
  await client.next('roster');
  await sleep(400);
  assert.deepEqual(client.take('s'), [], 'no snapshot without a step');

  let ticks = 0;
  for (const n of [1, 1, 2, 7, 24]) {
    const { now, sent } = await step(client, n);
    const before = ticks;
    ticks += n;
    assert.equal(now, EPOCH + Math.round(ticks * TICK_MS), `the time after ${ticks} ticks`);
    const snapshots = sent.filter((m) => m.t === 's').length;
    assert.equal(snapshots, Math.floor(ticks / SNAPSHOT_EVERY) - Math.floor(before / SNAPSHOT_EVERY), `snapshots in ticks ${before + 1} to ${ticks}`);
  }
  await sleep(200);
  assert.deepEqual(client.take('s'), [], 'and none afterwards either');

  // A step counts once, a missing n is one tick, and a second socket moves the same clock
  const other = await connect(t, server.ws);
  other.send({ t: 'step' });
  assert.equal((await other.next('stepped')).now, EPOCH + Math.round((ticks + 1) * TICK_MS));
  assert.equal(client.take('stepped').length, 0, 'only the socket that asked is told');
});

test('rust server: the same seed plays the same session, message for message', async (t) => {
  const session = async () => {
    const server = await startRustServer(t, { MANUAL_CLOCK: '1', SEED: '42' });
    const a = await connect(t, server.ws), b = await connect(t, server.ws);
    const transcript = [];
    a.send({ t: 'join', name: 'A' });
    transcript.push(await a.next('welcome'));
    transcript.push((await step(a, 3)).sent);
    b.send({ t: 'join', name: 'B' });
    transcript.push(await b.next('welcome'));
    a.send({ t: 'ping', c: 1 });
    transcript.push((await step(a, 200)).sent);
    transcript.push((await step(b, 1)).sent);
    return JSON.stringify(transcript);
  };
  const [first, second] = [await session(), await session()];
  assert.ok(first.length > 10000, 'a few hundred messages were compared');
  assert.equal(first, second);
});

test('rust server: a step hands over the messages of other sockets first, in its order, and can tell everyone', async (t) => {
  const server = await startRustServer(t, { MANUAL_CLOCK: '1', SEED: '3', BOTS: '0' });
  const a = await connect(t, server.ws), b = await connect(t, server.ws);
  const number = async (client) => { client.send({ t: 'step', n: 0 }); return (await client.next('stepped')).conn; };
  const [connA, connB] = [await number(a), await number(b)];
  assert.notEqual(connA, connB);

  // B joins before A, although both messages travel on A's socket
  const join = (name) => JSON.stringify({ t: 'join', name, team: 'red' });
  a.send({ t: 'step', n: 0, first: [[connB, join('B')], [connA, join('A')]], all: true });
  const [steppedA, steppedB] = [await a.next('stepped'), await b.next('stepped')];
  assert.deepEqual([steppedA, steppedB], [{ t: 'stepped', now: EPOCH, conn: connA }, { t: 'stepped', now: EPOCH, conn: connB }], 'no time has passed');
  // By the time a socket reads "stepped", all that was sent before it is in its inbox
  const [welcomeA, welcomeB] = [a.take('welcome')[0], b.take('welcome')[0]];
  assert.ok(welcomeB.id < welcomeA.id, 'B got its seat first');
  assert.deepEqual(a.take('roster').at(-1).list.map((p) => p.name), ['B', 'A']);

  // The lab sets the match up and reads it
  a.send({ t: 'lab', ops: [{ op: 'give', id: welcomeA.id, weapon: 'rocket' }, { op: 'driver', id: welcomeA.id }] });
  const lab = await a.next('lab');
  assert.equal(lab.r[0], null);
  assert.equal(lab.r[1].weapon, 'rocket');
  assert.equal(lab.r[1].kart.grounded, true);
  // And whatever it cannot do is refused at once, never left unanswered
  for (const bad of [{ t: 'lab', ops: [{ op: 'driver', id: 99 }] }, { t: 'lab', ops: [{ op: 'conjure' }] }, { t: 'step', n: 'many' }]) {
    a.send(bad);
    assert.match((await a.next('error')).why, /^(lab|step): /, JSON.stringify(bad));
  }
});

test('rust server: on the real clock nobody can step time or reach into a match', async (t) => {
  const server = await startRustServer(t, { BOTS: '0' });
  const client = await connect(t, server.ws);
  client.send({ t: 'join', name: 'A', team: 'red' });
  const { id } = await client.next('welcome');
  client.send({ t: 'step', n: 5000 });
  client.send({ t: 'lab', ops: [{ op: 'give', id, weapon: 'rocket' }] });
  client.send({ t: 'step', n: 'many' });
  client.send({ t: 'ping', c: 1 });
  await client.next('pong');
  await sleep(100);
  assert.deepEqual(client.inbox.filter((m) => ['stepped', 'lab', 'error'].includes(m.t)), [], 'no answer of any kind');
  const snapshots = client.take('s');
  // 5000 ticks would be 39 seconds
  assert.ok(snapshots.length > 0 && snapshots.at(-1).st - snapshots[0].st < 2000, 'time went on at its own pace');
});
