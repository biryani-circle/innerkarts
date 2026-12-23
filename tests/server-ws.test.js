// The Rust server over WebSockets, from the outside: joining, rooms, limits, the snapshot
// rhythm and a clean shutdown. The game behind it may be the placeholder or the real one:
// these tests only rely on what both do.
// See tests/support/rust-server.js for how the binary is found (it is not built implicitly).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import { readBuild } from '../server/build.js';
import { SNAPSHOT_MS, TICK_HZ, SNAPSHOT_EVERY } from '../shared/net.js';
import { needsRustServer, startRustServer, request, connect, sleep } from './support/rust-server.js';

test('rust server: join is answered with a welcome that carries the build', async (t) => {
  if (needsRustServer(t)) return;
  const server = await startRustServer(t, { ARENA: 'showdown' });
  const client = await connect(t, server.ws);
  client.send({ t: 'join', name: 'Ada', team: 'blue' });
  const welcome = await client.next('welcome');
  assert.equal(welcome.build, readBuild(), 'the fingerprint Node computes for shared/');
  assert.equal(welcome.arena, 'showdown');
  assert.equal(welcome.team, 'blue');
  assert.equal(welcome.capLimit, 3);
  assert.equal(welcome.su, false);
  assert.ok(Number.isInteger(welcome.id) && welcome.id > 0);
  const roster = await client.next('roster');
  assert.deepEqual(roster.list.find((p) => p.id === welcome.id).name, 'Ada');
  const snapshot = await client.next('s');
  assert.ok(snapshot.p.some((p) => p[0] === welcome.id), 'the driver is in the snapshot');
  assert.equal(typeof snapshot.self.kart.x, 'number', 'with its own kart attached');

  // The page this server hands out agrees with it, so the browser does not reload
  assert.ok((await request(server.base, '/')).body.toString().includes(`data-build="${welcome.build}"`));
});

test('rust server: a spectator is welcomed without a kart, and any path will do', async (t) => {
  if (needsRustServer(t)) return;
  const server = await startRustServer(t);
  const client = await connect(t, `${server.ws}/some/path?x=1`);
  client.send({ t: 'spectate' });
  const welcome = await client.next('welcome');
  assert.deepEqual([welcome.id, welcome.team], [0, null]);
  const snapshot = await client.next('s');
  assert.equal(snapshot.self, undefined);
  // Driving after watching, on the same socket
  client.send({ t: 'join', name: 'B' });
  assert.ok((await client.next('welcome')).id > 0);
});

test('rust server: a room is joined by its code, and an unknown code is closed with 4404', async (t) => {
  if (needsRustServer(t)) return;
  const server = await startRustServer(t);
  const made = JSON.parse((await request(server.base, '/api/rooms', { method: 'POST', body: '{"bots":2,"captures":5}' })).body);
  const client = await connect(t, `${server.ws}/?room=${made.code.toLowerCase()}`);
  client.send({ t: 'join', name: 'A' });
  assert.equal((await client.next('welcome')).capLimit, 5);

  for (const query of ['?room=NOPE', '?room=', '?room']) {
    const stray = await connect(t, `${server.ws}/${query}`);
    assert.deepEqual(await stray.closing, { code: 4404, reason: 'This game has ended.' }, query);
  }
});

test('rust server: nonsense is ignored and the socket stays open', async (t) => {
  if (needsRustServer(t)) return;
  const server = await startRustServer(t);
  const client = await connect(t, server.ws);
  for (const text of ['', '{', 'null', '[]', '7', '{"t":7}', '{"t":"input","s":"x"}', '{"t":"step","n":5}', '{"t":"ping"}']) client.send(text);
  client.ws.send(Buffer.from([0xff, 0xfe, 0x00]));
  // A join sent as bytes is still a join, as it was for JSON.parse in Node
  client.ws.send(Buffer.from('{"t":"join","name":"Bytes"}'));
  assert.ok((await client.next('welcome')).id > 0);
  assert.deepEqual(client.take('stepped'), [], 'without the manual clock, "step" means nothing');
});

test('rust server: a ping is answered with its own number, a few times a second', async (t) => {
  if (needsRustServer(t)) return;
  const server = await startRustServer(t);
  const client = await connect(t, server.ws);
  client.send({ t: 'ping', c: 1 });
  client.send({ t: 'spectate' });
  await client.next('welcome');
  client.send({ t: 'ping', c: 2 });
  client.send({ t: 'ping', c: 3 });
  const pong = await client.next('pong');
  assert.equal(pong.c, 2, 'a socket that is nobody yet gets no answer');
  assert.equal(typeof pong.ms, 'number');
  await sleep(300);
  client.send({ t: 'ping', c: 4 });
  assert.equal((await client.next('pong')).c, 4, 'the one sent right after the second was too soon');
});

test('rust server: a message over 16 KiB closes the socket with 1009', async (t) => {
  if (needsRustServer(t)) return;
  const server = await startRustServer(t);
  const fits = await connect(t, server.ws);
  fits.send(JSON.stringify({ t: 'noise', pad: 'x'.repeat(16 * 1024) }).slice(0, 16 * 1024));
  fits.send({ t: 'spectate' });
  await fits.next('welcome');

  const tooBig = await connect(t, server.ws);
  tooBig.send('x'.repeat(16 * 1024 + 1));
  assert.equal((await tooBig.closing).code, 1009);
  fits.send({ t: 'ping', c: 9 });
  assert.equal((await fits.next('pong')).c, 9, 'nobody else notices');
});

test('rust server: snapshots arrive 64 times a second, evenly', async (t) => {
  if (needsRustServer(t)) return;
  const server = await startRustServer(t);
  const client = await connect(t, server.ws);
  client.send({ t: 'join', name: 'A' });
  await client.next('s');
  const times = [];
  client.ws.on('message', (data) => { if (String(data).startsWith('{"t":"s"') || JSON.parse(data).t === 's') times.push(performance.now()); });
  const seconds = 3;
  await sleep(seconds * 1000);
  const rate = TICK_HZ / SNAPSHOT_EVERY;
  assert.ok(Math.abs(times.length - rate * seconds) <= rate * seconds * 0.05, `${times.length} snapshots in ${seconds} s, wanted ${rate * seconds}`);
  // No drift: the whole run took as long as that many snapshots should
  const span = times.at(-1) - times[0];
  assert.ok(Math.abs(span - (times.length - 1) * SNAPSHOT_MS) < 60, `${times.length} snapshots spanned ${span.toFixed(1)} ms`);
});

test('rust server: a socket that is not a WebSocket handshake is turned away', async (t) => {
  if (needsRustServer(t)) return;
  const server = await startRustServer(t);
  const ask = async (head) => {
    const socket = net.connect(server.port, '127.0.0.1');
    t.after(() => socket.destroy());
    socket.write(`${head}\r\nHost: localhost\r\nConnection: Upgrade\r\n\r\n`);
    const [answer] = await once(socket, 'data');
    return String(answer).split('\r\n')[0];
  };
  assert.equal(await ask('GET / HTTP/1.1\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13'), 'HTTP/1.1 400 Bad Request', 'no key');
  assert.equal(await ask('GET / HTTP/1.1\r\nUpgrade: h2c'), 'HTTP/1.1 400 Bad Request');
  assert.equal(await ask('POST / HTTP/1.1\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=='), 'HTTP/1.1 405 Method Not Allowed');
});

test('rust server: SIGTERM closes every socket with 1001 and exits cleanly', async (t) => {
  if (needsRustServer(t)) return;
  const server = await startRustServer(t);
  const driver = await connect(t, server.ws);
  const watcher = await connect(t, server.ws);
  driver.send({ t: 'join', name: 'A' });
  watcher.send({ t: 'spectate' });
  await Promise.all([driver.next('s'), watcher.next('s')]);
  server.child.kill('SIGTERM');
  assert.equal((await driver.closing).code, 1001);
  assert.equal((await watcher.closing).code, 1001);
  const [code, signal] = await server.exited;
  assert.deepEqual([code, signal], [0, null]);
  assert.match(server.stderr, /\[engine\] since the start: \d+ ticks, average [\d.]+ ms, worst [\d.]+ ms, \d+ over budget, \d+ stalls; 2 connections, 0 rooms/);
});

test('rust server: SIGUSR1 writes the tick figures to the log', { skip: process.platform === 'win32' }, async (t) => {
  if (needsRustServer(t)) return;
  const server = await startRustServer(t);
  await sleep(200);
  server.child.kill('SIGUSR1');
  for (let i = 0; i < 50 && !server.stderr.includes('[engine]'); i++) await sleep(20);
  assert.match(server.stderr, /\[engine\] since the start: \d+ ticks/);
  assert.equal((await request(server.base, '/health')).status, 200, 'and it keeps running');
});
