import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import WebSocket from 'ws';
import { Game } from '../server/game.js';
import { Rooms } from '../server/rooms.js';
import { cleanSetup } from '../shared/setup.js';

const count = (game, team, bot) => [...game.players.values()].filter((p) => p.team === team && p.bot === bot).length;

test('game rules are clamped to safe values', () => {
  assert.deepEqual(cleanSetup({ level: 'hard', bots: 500, captures: -3, minutes: 4.4 }),
    { level: 'hard', bots: 11, captures: 1, minutes: 4 });
  assert.deepEqual(cleanSetup({ level: '__proto__', bots: 'x', captures: NaN }),
    { level: 'hard', bots: 7, captures: 10, minutes: 0 });
  assert.equal(cleanSetup({ level: 'extreme', minutes: 0 }).level, 'extreme');
  assert.deepEqual([cleanSetup({ minutes: 1 }).minutes, cleanSetup({ minutes: 99 }).minutes], [2, 30]);
  assert.deepEqual(cleanSetup(null), cleanSetup({}));
});

test('a custom game keeps the chosen number of bots and evens out the teams', () => {
  const game = new Game({ botCount: 5 });
  game.addHuman(null, 'A', 'red');
  assert.deepEqual([count(game, 'red', true), count(game, 'blue', true)], [2, 3]);
  // Friends can share a side and let the bots oppose them
  game.addHuman(null, 'B', 'red');
  const c = game.addHuman(null, 'C', 'red');
  assert.deepEqual([count(game, 'red', false), count(game, 'red', true), count(game, 'blue', true)], [3, 1, 4]);
  game.removePlayer(c.id);
  assert.equal(count(game, 'red', true) + count(game, 'blue', true), 5);
});

test('rooms are separate matches, and an abandoned link expires', (t) => {
  let now = 1e9;
  t.mock.method(Date, 'now', () => now);
  const rooms = new Rooms({ max: 2 });
  const a = rooms.create({ bots: 0, captures: 1 }), b = rooms.create({ bots: 3, level: 'hard' });
  assert.notEqual(a.code, b.code);
  assert.equal(rooms.find(a.code.toLowerCase()), a);
  assert.equal(rooms.create({}), null, 'full');
  const p = a.game.addHuman(null, 'A', 'red');
  now += 9 * 60000; rooms.tick();
  assert.equal(b.game.players.size, 3);
  now += 2 * 60000; rooms.tick();
  assert.equal(rooms.find(b.code), null);
  assert.equal(rooms.find(a.code), a);
  a.game.score.red = 1;
  a.game.removePlayer(p.id);
  rooms.tick();
  assert.equal(a.game.score.red, 0, 'the next visitor gets a fresh match');
});

test('create a game over HTTP and join it by code', async (t) => {
  const port = 20000 + Math.floor(Math.random() * 20000), base = `http://localhost:${port}`;
  const server = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: port } });
  t.after(() => server.kill());
  await once(server.stdout, 'data');
  const made = await (await fetch(base + '/api/rooms', { method: 'POST', body: '{"bots":2,"captures":5,"level":"easy"}' })).json();
  assert.deepEqual((await (await fetch(`${base}/api/rooms/${made.code}`)).json()).setup, made.setup);
  assert.equal((await fetch(base + '/api/rooms/NOPE')).status, 404);
  assert.equal((await fetch(base + '/api/rooms', { method: 'POST', body: '{' })).status, 400);
  const ws = new WebSocket(`ws://localhost:${port}/?room=${made.code}`);
  const roster = new Promise((resolve) => ws.on('message', (data) => {
    const m = JSON.parse(data);
    if (m.t === 'welcome') assert.equal(m.capLimit, 5);
    if (m.t === 'roster') resolve(m.list);
  }));
  await once(ws, 'open');
  ws.send('{"t":"join","name":"A"}');
  assert.equal((await roster).length, 3);
  ws.close();
  const [code] = await once(new WebSocket(`ws://localhost:${port}/?room=NOPE`), 'close');
  assert.equal(code, 4404);
});

test('created games follow the server setting for perks', () => {
  const on = (options) => !!new Rooms(options).create({}).game.perks.config;
  assert.deepEqual([on({}), on({ perks: false }), on({ items: ['rocket'] })], [true, false, false]);
});
