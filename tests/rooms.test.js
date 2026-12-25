import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import WebSocket from 'ws';
import { Game } from '../server/game.js';
import { Rooms } from '../server/rooms.js';
import { cleanSetup, describeSetup } from '../shared/setup.js';
import { blocked, groundAt } from '../shared/map.js';

const count = (game, team, bot) => [...game.players.values()].filter((p) => p.team === team && p.bot === bot).length;

test('game rules are clamped to safe values', () => {
  assert.deepEqual(cleanSetup({ level: 'hard', bots: 500, captures: -3, minutes: 4.4 }),
    { level: 'hard', pickups: 'all', bots: 30, captures: 1, minutes: 4 });
  assert.deepEqual(cleanSetup({ level: '__proto__', bots: 'x', captures: NaN }),
    { level: 'normal', pickups: 'all', bots: 7, captures: 10, minutes: 0 });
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

test('only the chosen kinds of bots join, and none when no kind is chosen', () => {
  const rooms = new Rooms();
  const kinds = (raw) => { const { game, setup } = rooms.create(raw); game.addHuman(null, 'A', 'red'); return [setup, [...game.players.values()].filter((p) => p.bot).map((p) => p.brain.style.name)]; };
  const [setup, some] = kinds({ bots: 6, styles: ['hunter', 'camper', 'nope'] });
  assert.equal(some.length, 6);
  assert.deepEqual([...new Set(some)].sort(), ['camper', 'hunter']);
  assert.match(describeSetup(setup), /6 normal bots \(Hunter, Camper\)/);
  assert.deepEqual(kinds({ bots: 6, styles: [] })[1], []);
  assert.equal(new Set(kinds({ bots: 11 })[1]).size, 5, 'all kinds unless told otherwise');
  assert.equal(new Set(kinds({ bots: 6, styles: ['runner'] })[1]).size, 1);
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

test('lobs, melee and custom games hand out every weapon of theirs and nothing else', () => {
  const rooms = new Rooms({ items: ['rocket'] });
  for (const [raw, items, title] of [
    [{ pickups: 'lobs' }, ['airstrike', 'cannon', 'molotov', 'sentry', 'sticky'], 'Lobs only'],
    [{ pickups: 'melee' }, ['orbit', 'powerpunch', 'shield', 'slash'], 'Melee only'],
    [{ pickups: 'custom', items: ['mine', 'heavy', 'nope'] }, ['heavy', 'mine'], '2 weapons'],
    [{ pickups: 'custom', items: ['slash'] }, ['slash'], 'Sonic Slash only'],
  ]) {
    const { game, setup } = rooms.create({ ...raw, bots: 0 });
    assert.ok(describeSetup(setup).startsWith(title), describeSetup(setup));
    const p = game.addHuman(null, 'A', 'red'), box = game.boxes[0], got = new Set();
    for (let i = 0; i < 400; i++) {
      Object.assign(p.kart, { x: box.x, y: box.y, z: box.z });
      Object.assign(p, { alive: true, weapon: null });
      for (const b of game.boxes) b.active = b === box;
      game.updateBoxes(1);
      got.add(p.weapon);
    }
    assert.deepEqual([...got].sort(), items);
  }
  assert.deepEqual(rooms.create({}).game.itemPool, ['rocket'], 'other games keep the server\'s pickups');
  for (const raw of [{ pickups: 'nukes' }, { pickups: 'custom' }, { pickups: 'custom', items: [] }, { pickups: 'custom', items: 'slash' }]) assert.equal(cleanSetup(raw).pickups, 'all');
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

test('thirty bots all get a name and their own place to start', () => {
  const game = new Game({ botCount: 30, countdownSeconds: 0 });
  game.addHuman({ readyState: 1, send() {} }, 'me', 'red');
  const all = [...game.players.values()];
  assert.equal(all.filter((p) => p.bot).length, 30);
  assert.ok(Math.abs(all.filter((p) => p.team === 'red').length - 15.5) < 1);
  assert.equal(new Set(all.map((p) => p.name)).size, 31);
  assert.ok(all.every((p) => !/^Bot/.test(p.name)));
  for (const p of all) {
    assert.ok(!blocked(p.kart.x, p.kart.z, p.kart.y, p.kart.yaw) && p.kart.y === groundAt(p.kart.x, p.kart.z, p.kart.y + 1));
    for (const o of all) if (p !== o) assert.ok(Math.hypot(p.kart.x - o.kart.x, p.kart.z - o.kart.z) > 2.6, `${p.name} ${o.name}`);
  }
});
