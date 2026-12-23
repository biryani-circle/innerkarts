// Every shot a driver sees leave their kart must also exist on the server and on other screens.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../server/game.js';
import { Prediction } from '../public/js/prediction.js';
import { Shots } from '../public/js/shots.js';
import { ServerClock } from '../public/js/clock.js';
import { newKart } from '../shared/physics.js';
import { ARENA } from '../shared/map.js';
import { PROJ_KINDS, VIEW_DELAY_MS, MAX_VIEW_DELAY_MS } from '../shared/weapons.js';
import { TICK_MS, SNAPSHOT_EVERY, SNAPSHOT_MS } from '../shared/net.js';

const FRAME_MS = 1000 / 60; // a 60 Hz screen

function game(t) {
  let now = 1e9;
  t.mock.method(Date, 'now', () => now);
  const g = new Game({ bots: false, countdownSeconds: 0 });
  const join = (team) => {
    const inbox = [], p = g.addHuman({ readyState: 1, send: (text) => inbox.push(JSON.parse(text)) }, team, team);
    return Object.assign(p, { inbox, shieldUntil: 0 });
  };
  const red = join('red'), blue = join('blue'), [x, z] = ARENA === 'showdown' ? [75, 28] : [62, 0];
  red.kart = newKart(x, 0, z, Math.PI / 2);
  blue.kart = newKart(x + 30, 0, z, 0);
  g.boxes = [];
  red.superUser = true;
  const tick = (n = 1) => { for (let i = 0; i < n; i++) { now += TICK_MS; g.tick(); } };
  // Whole updates: afterwards the newest snapshot shows the game as it is
  const update = (n = 1) => tick(n * SNAPSHOT_EVERY);
  const wait = (ms) => update(Math.ceil(ms / SNAPSHOT_MS));
  const input = (s) => g.onMessage(red, { t: 'input', q: red.spawnSeq, s, throttle: 0, steer: 0 });
  const last = (p) => p.inbox.filter((m) => m.t === 's').at(-1);
  return { g, red, blue, tick, update, wait, input, last, now: () => now };
}

test('picking the next weapon does not take the shot that is still waiting', (t) => {
  const { g, red, blue, update, wait, input } = game(t);
  g.giveWeapon(red, 'rocket');
  update();
  for (let s = 1; s <= 3; s++) input(s);
  g.onMessage(red, { t: 'fire', d: 1, s: 1, w: red.pickupId, i: 3 });
  g.onMessage(red, { t: 'give', w: 'heavy', i: 3 });
  wait(130);
  assert.ok(blue.inbox.some((m) => m.t === 's' && m.r.some((r) => r[10] === red.id && r[11] >> 6 === 1)), 'the other player saw it');
  assert.equal(red.weapon, 'heavy');
  assert.equal(red.gives, 1);
});

test('all cannonballs leave before the next weapon arrives', (t) => {
  const { g, red, blue, wait } = game(t);
  g.giveWeapon(red, 'cannon');
  g.onMessage(red, { t: 'fire', d: 1, s: 1, w: red.pickupId });
  wait(200);
  g.onMessage(red, { t: 'fire', d: 0, s: 2, w: red.pickupId });
  g.onMessage(red, { t: 'give', w: 'rocket' });
  wait(1330);
  const balls = new Set(blue.inbox.filter((m) => m.t === 's').flatMap((m) => m.r.filter((r) => r[10] === red.id).map((r) => r[0])));
  assert.equal(balls.size, 4);
  assert.equal(red.weapon, 'rocket');
});

test('the server says so when it refuses a shot, and the screen takes it back', (t) => {
  const { g, red } = game(t);
  g.giveWeapon(red, 'rocket');
  g.onMessage(red, { t: 'fire', d: 1, s: 7, w: red.pickupId - 1 });
  assert.equal(red.inbox.at(-1).t, 'nofire');
  assert.equal(red.inbox.at(-1).s, 7);
  const shots = new Shots(), state = { x: 0, y: 1, z: 0, vx: 1, vy: 0, vz: 0 };
  shots.launch('rocket', state, 7 * 64 + 1, 0, 0);
  shots.launch('rocket', state, 8 * 64 + 1, 0, 0);
  shots.refuse(7);
  assert.deepEqual([...shots.live.values()].map((s) => s.tag), [8 * 64 + 1]);
  g.onMessage(red, { t: 'fire', d: 1, s: 8, w: red.pickupId });
  assert.equal(red.inbox.filter((m) => m.t === 'nofire').length, 1, 'accepted shots are not refused');
});

test('aiming that ice ended is refused at release, a normal throw is not', (t) => {
  const { g, red, wait } = game(t);
  g.giveWeapon(red, 'cannon');
  g.onMessage(red, { t: 'fire', d: 1, s: 1, w: red.pickupId });
  g.freeze(red, 300);
  g.onMessage(red, { t: 'fire', d: 0, s: 2, w: red.pickupId });
  assert.equal(red.inbox.filter((m) => m.t === 'nofire').at(-1)?.s, 1);
  wait(400);
  g.onMessage(red, { t: 'fire', d: 1, s: 3, w: red.pickupId });
  wait(130);
  g.onMessage(red, { t: 'fire', d: 0, s: 4, w: red.pickupId });
  wait(1000);
  assert.equal(red.inbox.filter((m) => m.t === 'nofire').length, 1);
});

test('others see a shot leave the muzzle, even one that hit before the first update', (t) => {
  const { g, red, blue, update, wait, last, now } = game(t);
  wait(670);
  g.giveWeapon(red, 'rocket');
  g.onMessage(red, { t: 'fire', d: 1, s: 1, w: red.pickupId, v: now() - 200 });
  update();
  const row = last(blue).r.find((r) => r[10] === red.id);
  assert.ok(row[13][0] < red.kart.x + 5 && row[2] > row[13][0] + 3, 'already far from the kart, but the muzzle is sent too');
  const shots = new Shots();
  shots.sync(last(blue).r, 0, blue.id, 1);
  shots.frame(0, 1 / 60, null, [], 0);
  const first = shots.visible()[0].draw.x;
  assert.ok(Math.abs(first - row[13][0]) < (row[2] - row[13][0]) / 2, 'drawn from the muzzle');
  update();
  assert.equal(last(blue).r.find((r) => r[0] === row[0])?.[13], undefined, 'only the first time');

  blue.kart = newKart(red.kart.x + 9, 0, red.kart.z, 0);
  blue.trail = [];
  wait(400);
  g.giveWeapon(red, 'rocket');
  g.onMessage(red, { t: 'fire', d: 1, s: 2, w: red.pickupId, v: now() - 250 });
  update();
  const hit = last(blue).e.find((e) => (e.k === 'explode' || e.k === 'spark') && e.o === red.id && e.a);
  assert.ok(hit && PROJ_KINDS[hit.ki] === 'rocket');
  const late = new Shots();
  late.trace(hit, 0);
  assert.equal(late.frame(5, 1 / 60, null, [], 0).length, 0);
  assert.equal(late.visible().length, 1, 'flies');
  assert.equal(late.frame(130, 1 / 60, null, [], 0).length, 1, 'then hits');
  assert.equal(late.visible().length, 0);
});

test('a slow connection skips old positions but misses no event', (t) => {
  const { g, blue, update } = game(t);
  update();
  blue.ws.bufferedAmount = 1e5;
  const before = blue.inbox.filter((m) => m.t === 's').length;
  g.events.push({ k: 'box', p: 1, w: 'rocket' });
  update(5);
  assert.equal(blue.inbox.filter((m) => m.t === 's').length, before);
  blue.ws.bufferedAmount = 0;
  update(2);
  const got = blue.inbox.filter((m) => m.t === 's').slice(before);
  assert.equal(got.length, 2);
  assert.equal(got.flatMap((m) => m.e).filter((e) => e.k === 'box').length, 1);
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

test('rapid debug shots all exist on the server at any ping', { skip: ARENA !== 'showdown' && 'measured on Showdown' }, (t) => {
  for (const [lag, gap] of [[20, 150], [80, 150], [80, 900], [250, 400]]) {
    let now = 1e9, seq = 0, given = 0, got = 0, kart, client, me = {}, spent = -1, order = 0, acc = 0;
    t.mock.method(Date, 'now', () => now);
    const mail = [], post = (run) => mail.push({ at: now + lag / 2, n: order++, run }), drawn = new Set(), seen = new Set();
    const g = new Game({ bots: false, countdownSeconds: 0 });
    const p = g.addHuman({ readyState: 1, send: (text) => { const m = JSON.parse(text); post(() => {
      if (m.t === 'respawn') { kart = newKart(m.x, m.y, m.z, m.yaw); client = new Prediction(m.seq, (c) => post(() => g.onMessage(p, c))); }
      if (m.t !== 's') return;
      const a = m.p.find((row) => row[0] === p.id);
      me = { pid: a[10], w: a[7], v: m.st - now };
      got = m.self.gives;
      client.reconcile(kart, m.self, [], true);
    }); } }, 'red', 'red');
    p.superUser = true;
    g.watchers.add({ readyState: 1, send: (text) => { const m = JSON.parse(text); if (m.t === 's') { for (const r of m.r) seen.add(r[11] >> 6); for (const e of m.e) if (e.o) seen.add(e.n >> 6); } } });
    const end = now + 8000;
    for (let tick = now, frame = now, pick = now + 1000; now < end;) {
      mail.sort((a, b) => a.at - b.at || a.n - b.n);
      now = Math.min(mail[0]?.at ?? Infinity, tick, frame);
      if (mail[0]?.at === now) { mail.shift().run(); continue; }
      if (tick === now) { tick += TICK_MS; g.tick(); continue; }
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
        post(() => g.onMessage(p, m));
      }
      given++;
      const m = { t: 'give', w: 'rocket', i: client.sequence };
      post(() => g.onMessage(p, m));
    }
    assert.ok(drawn.size > 5, `${lag} ms`);
    assert.deepEqual([...seen].sort((a, b) => a - b), [...drawn], `${lag} ms`);
    t.mock.restoreAll();
  }
});
