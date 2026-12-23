// The Rust server's manual clock: with MANUAL_CLOCK=1 time stands still until a WebSocket
// sends {t:'step', n}, and with SEED every match rolls the same dice. That lets a test
// drive the real server tick by tick and get the same messages on every run.
// See tests/support/rust-server.js for how the binary is found (it is not built implicitly).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TICK_MS, SNAPSHOT_EVERY } from '../shared/net.js';
import { needsRustServer, startRustServer, connect, sleep } from './support/rust-server.js';

const EPOCH = 1_700_000_000_000; // MANUAL_EPOCH_MS in server/src/clock.rs

// Steps the server by n ticks and returns everything it sent meanwhile, up to "stepped".
async function step(client, n) {
  client.send({ t: 'step', n });
  const stepped = await client.next('stepped');
  return { now: stepped.now, sent: client.inbox.splice(0) };
}

test('rust server: the manual clock is announced loudly', async (t) => {
  if (needsRustServer(t)) return;
  const server = await startRustServer(t, { MANUAL_CLOCK: '1' });
  for (let i = 0; i < 50 && !server.stderr.includes('MANUAL CLOCK'); i++) await sleep(20);
  assert.match(server.stderr, /MANUAL CLOCK: time stands still/);
  assert.match(server.stderr, /Nobody can play on this server/);
  const real = await startRustServer(t, { MANUAL_CLOCK: 'true', SEED: '5' });
  await sleep(100);
  assert.doesNotMatch(real.stderr, /MANUAL CLOCK/, 'only MANUAL_CLOCK=1 turns it on');
});

test('rust server: on the manual clock nothing happens until it is stepped', async (t) => {
  if (needsRustServer(t)) return;
  const server = await startRustServer(t, { MANUAL_CLOCK: '1', SEED: '7' });
  const client = await connect(t, server.ws);
  client.send({ t: 'join', name: 'A', team: 'red' });
  await client.next('welcome');
  await client.next('roster');
  await sleep(400);
  assert.deepEqual(client.take('s'), [], 'no snapshot without a step');

  let ticks = 0;
  for (const n of [1, 1, 2, 7, 64]) {
    const { now, sent } = await step(client, n);
    const before = ticks;
    ticks += n;
    assert.equal(now, EPOCH + ticks * TICK_MS, `the time after ${ticks} ticks`);
    const snapshots = sent.filter((m) => m.t === 's').length;
    assert.equal(snapshots, Math.floor(ticks / SNAPSHOT_EVERY) - Math.floor(before / SNAPSHOT_EVERY), `snapshots in ticks ${before + 1} to ${ticks}`);
  }
  await sleep(200);
  assert.deepEqual(client.take('s'), [], 'and none afterwards either');

  // A step counts once, a missing n is one tick, and a second socket moves the same clock
  const other = await connect(t, server.ws);
  other.send({ t: 'step' });
  assert.equal((await other.next('stepped')).now, EPOCH + (ticks + 1) * TICK_MS);
  assert.equal(client.take('stepped').length, 0, 'only the socket that asked is told');
});

test('rust server: the same seed plays the same session, message for message', async (t) => {
  if (needsRustServer(t)) return;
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
