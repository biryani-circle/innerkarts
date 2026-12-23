// Every shot a driver sees leave their kart must also exist on the server and on other
// screens. The browser's own parts against the real server on its manual clock
// (tests/support/table.js). What the server does with a shot by itself is tested in
// sim/tests/game_firing.rs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Prediction } from '../public/js/prediction.js';
import { Shots } from '../public/js/shots.js';
import { ServerClock } from '../public/js/clock.js';
import { newKart } from '../shared/physics.js';
import { ARENA } from '../shared/map.js';
import { PROJ_KINDS, VIEW_DELAY_MS, MAX_VIEW_DELAY_MS } from '../shared/weapons.js';
import { TICK_MS, SNAPSHOT_EVERY, SNAPSHOT_MS } from '../shared/net.js';
import { openTable } from './support/table.js';

const FRAME_MS = 1000 / 60; // a 60 Hz screen
const SUPER = { login: { name: 'super user', password: 'super user' } }; // may ask for weapons

// Red and blue on open ground, 30 units apart, with nothing else on the map
async function game(t) {
  const table = await openTable(t, { BOTS: '0', COUNTDOWN_SECONDS: '0' });
  const red = await table.join(t, 'red', 'red'), blue = await table.join(t, 'blue', 'blue');
  const [x, z] = ARENA === 'showdown' ? [75, 28] : [62, 0];
  await table.lab(
    { op: 'clear_boxes' }, { op: 'unshield', id: red.id }, { op: 'unshield', id: blue.id },
    { op: 'put', id: red.id, kart: newKart(x, 0, z, Math.PI / 2) }, { op: 'put', id: blue.id, kart: newKart(x + 30, 0, z, 0) },
  );
  // Whole updates: afterwards the newest snapshot shows the game as it is
  const update = (n = 1) => table.step(n * SNAPSHOT_EVERY);
  const wait = (ms) => update(Math.ceil(ms / SNAPSHOT_MS));
  // Hands red a weapon as a loot box would, and returns the number of that pickup
  const give = async (weapon) => (await table.lab({ op: 'give', id: red.id, weapon }, { op: 'driver', id: red.id }))[1].pickupId;
  const last = (p) => p.inbox.filter((m) => m.t === 's').at(-1);
  return { table, red, blue, update, wait, give, last };
}

test('the server says so when it refuses a shot, and the screen takes it back', async (t) => {
  const { table, red, give } = await game(t);
  const pickup = await give('rocket');
  red.send({ t: 'fire', d: 1, s: 7, w: pickup - 1 });
  await table.step(0);
  assert.equal(red.inbox.at(-1).t, 'nofire');
  assert.equal(red.inbox.at(-1).s, 7);
  const shots = new Shots(), state = { x: 0, y: 1, z: 0, vx: 1, vy: 0, vz: 0 };
  shots.launch('rocket', state, 7 * 64 + 1, 0, 0);
  shots.launch('rocket', state, 8 * 64 + 1, 0, 0);
  shots.refuse(red.inbox.at(-1).s);
  assert.deepEqual([...shots.live.values()].map((s) => s.tag), [8 * 64 + 1]);
  red.send({ t: 'fire', d: 1, s: 8, w: pickup });
  await table.step(SNAPSHOT_EVERY);
  assert.equal(red.inbox.filter((m) => m.t === 'nofire').length, 1, 'accepted shots are not refused');
  assert.ok(red.inbox.at(-1).r.some((r) => r[10] === red.id), 'and this one flies');
});

test('others see a shot leave the muzzle, even one that hit before the first update', async (t) => {
  const { table, red, blue, update, wait, give, last } = await game(t);
  await wait(670);
  red.send({ t: 'fire', d: 1, s: 1, w: await give('rocket'), v: table.now - 200 });
  await update();
  const { kart } = await table.driver(red);
  const row = last(blue).r.find((r) => r[10] === red.id);
  assert.ok(row[13][0] < kart.x + 5 && row[2] > row[13][0] + 3, 'already far from the kart, but the muzzle is sent too');
  const shots = new Shots();
  shots.sync(last(blue).r, 0, blue.id, 1);
  shots.frame(0, 1 / 60, null, [], 0);
  const first = shots.visible()[0].draw.x;
  assert.ok(Math.abs(first - row[13][0]) < (row[2] - row[13][0]) / 2, 'drawn from the muzzle');
  await update();
  assert.equal(last(blue).r.find((r) => r[0] === row[0])?.[13], undefined, 'only the first time');

  // Blue is suddenly right in front of red, with no past to be judged by
  await table.lab({ op: 'put', id: blue.id, kart: newKart(kart.x + 9, 0, kart.z, 0) }, { op: 'clear_trail', id: blue.id });
  await wait(400);
  red.send({ t: 'fire', d: 1, s: 2, w: await give('rocket'), v: table.now - 250 });
  await update();
  const hit = last(blue).e.find((e) => (e.k === 'explode' || e.k === 'spark') && e.o === red.id && e.a);
  assert.ok(hit && PROJ_KINDS[hit.ki] === 'rocket');
  const late = new Shots();
  late.trace(hit, 0);
  assert.equal(late.frame(5, 1 / 60, null, [], 0).length, 0);
  assert.equal(late.visible().length, 1, 'flies');
  assert.equal(late.frame(130, 1 / 60, null, [], 0).length, 1, 'then hits');
  assert.equal(late.visible().length, 0);
});

test('the screen clock follows the quickest updates and keeps more in hand when they are uneven', () => {
  const run = (wait, start = () => 0) => {
    const c = new ServerClock();
    for (let i = 0; i < 10000 / SNAPSHOT_MS; i++) {
      const st = i * SNAPSHOT_MS;
      c.arrived(st + 40 + start(i) + wait(i), st);
      c.tick(SNAPSHOT_MS / 1000);
    }
    return c;
  };
  const even = run(() => 0);
  assert.equal(Math.round(even.offset), -40);
  assert.equal(even.delay, VIEW_DELAY_MS);
  const uneven = run((i) => (i % 5 === 0 ? 80 : 0));
  assert.equal(Math.round(uneven.offset), -40);
  assert.ok(uneven.delay > SNAPSHOT_MS + 80 && uneven.delay <= MAX_VIEW_DELAY_MS);
  assert.equal(Math.round(run(() => 0, (i) => (i < 10 ? 900 : 0)).offset), -40, 'a slow start is forgotten at once');
});

test('rapid debug shots all exist on the server at any ping', { skip: ARENA !== 'showdown' && 'measured on Showdown' }, async (t) => {
  for (const [lag, gap] of [[20, 150], [80, 150], [80, 900], [250, 400]]) {
    const table = await openTable(t, { BOTS: '0', COUNTDOWN_SECONDS: '0' });
    const p = await table.join(t, 'red', 'red', SUPER), watcher = await table.watch(t);
    assert.equal(p.welcome.su, true, 'logged in as the super user');
    let now = table.now, seq = 0, given = 0, got = 0, kart, client, me = {}, spent = -1, order = 0, acc = 0;
    const mail = [], post = (run) => mail.push({ at: now + lag / 2, n: order++, run }), drawn = new Set(), seen = new Set();
    // Everything the server has sent sets out for the browser now. The watcher sits next to the server.
    const deliver = () => {
      for (const m of p.take()) post(() => {
        if (m.t === 'respawn') { kart = newKart(m.x, m.y, m.z, m.yaw); client = new Prediction(m.seq, (c) => post(() => p.send(c))); }
        if (m.t !== 's') return;
        const a = m.p.find((row) => row[0] === p.id);
        me = { pid: a[10], w: a[7], v: m.st - now };
        got = m.self.gives;
        client.reconcile(kart, m.self, [], true);
      });
      for (const m of watcher.take('s')) { for (const r of m.r) seen.add(r[11] >> 6); for (const e of m.e) if (e.o) seen.add(e.n >> 6); }
    };
    deliver();
    const end = now + 8000;
    for (let tick = now, frame = now, pick = now + 1000; now < end;) {
      mail.sort((a, b) => a.at - b.at || a.n - b.n);
      now = Math.min(mail[0]?.at ?? Infinity, tick, frame);
      if (mail[0]?.at === now) { mail.shift().run(); continue; }
      if (tick === now) { tick += TICK_MS; await table.step(); deliver(); continue; }
      frame += FRAME_MS;
      if (!kart) continue;
      for (acc += FRAME_MS; acc >= TICK_MS; acc -= TICK_MS) client.advance(kart, { throttle: 0, steer: 0 }, []);
      client.flush();
      if (now < pick || now > end - 1000) continue;
      pick = now + gap;
      if (me.w && me.pid !== spent && got >= given) {
        spent = me.pid;
        drawn.add(++seq);
        const m = { t: 'fire', d: 1, s: seq, w: me.pid, i: client.sequence, v: now + me.v };
        post(() => p.send(m));
      }
      given++;
      const m = { t: 'give', w: 'rocket', i: client.sequence };
      post(() => p.send(m));
    }
    assert.ok(drawn.size > 5, `${lag} ms`);
    assert.deepEqual([...seen].sort((a, b) => a - b), [...drawn], `${lag} ms`);
  }
});
