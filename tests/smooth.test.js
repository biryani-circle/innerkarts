// What a driver sees with a slow screen or an uneven connection, against a real server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../server/game.js';
import { Prediction } from '../public/js/prediction.js';
import { newKart } from '../shared/physics.js';
import { ARENA } from '../shared/map.js';
import { Stats, verdict, rows } from '../public/js/stats.js';
import { STEP, TICK_MS, SNAPSHOT_MS } from '../shared/net.js';

// Drives a circle for ten seconds and returns how often and how far the kart was corrected
function drive(t, { fps, lag, uneven }) {
  let now = 1e9, seed = 7, count = 0, biggest = 0, kart = null, client = null, order = 0;
  t.mock.method(Date, 'now', () => now);
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const mail = [], arrival = { up: 0, down: 0 }, start = now;
  const post = (way, run) => {
    arrival[way] = Math.max(arrival[way], now + lag / 2 + rnd() * uneven); // always in order, like the real connection
    mail.push({ at: arrival[way], n: order++, run });
  };
  const game = new Game({ bots: false, countdownSeconds: 0 });
  const p = game.addHuman({ readyState: 1, send: (text) => {
    const m = JSON.parse(text);
    post('down', () => {
      if (m.t === 'respawn') {
        kart = newKart(m.x, m.y, m.z, m.yaw);
        client = new Prediction(m.seq, (cmd) => post('up', () => game.onMessage(p, cmd)));
      } else if (m.t === 's' && client) {
        const error = client.reconcile(kart, m.self, [], true);
        if (now > start + 4000 && error > 0.05) { count++; biggest = Math.max(biggest, error); }
      }
    });
  } }, 'red', 'red');
  let tick = now, frame = now + 5, last = now, acc = 0;
  while (now < start + 14000) {
    mail.sort((a, b) => a.at - b.at || a.n - b.n);
    now = Math.min(mail[0]?.at ?? Infinity, tick, frame);
    if (mail[0]?.at === now) { mail.shift().run(); continue; }
    if (tick === now) { tick += TICK_MS; game.tick(); continue; }
    if (kart) {
      for (acc += (now - last) / 1000; acc >= STEP; acc -= STEP) client.advance(kart, { throttle: 1, steer: 1 }, []);
      client.flush();
    }
    last = now;
    frame = now + 1000 / fps * (0.9 + 0.2 * rnd());
  }
  return { perSecond: count / 10, biggest };
}

const skip = ARENA !== 'showdown' && 'measured on Showdown';
for (const fps of [60, 30, 20, 12, 7]) test(`a kart does not jump back and forth at ${fps} FPS`, { skip }, (t) => {
  for (const lag of [60, 250]) assert.ok(drive(t, { fps, lag, uneven: 3 }).perSecond <= 0.2, `${lag} ms away`);
});

test('an uneven connection rarely moves the kart', { skip }, (t) => {
  for (const fps of [60, 20]) {
    const r = drive(t, { fps, lag: 80, uneven: 40 });
    assert.ok(r.perSecond <= 1 && r.biggest < 2, JSON.stringify(r));
  }
});

test('the stats tell a slow screen, a bad connection and a slow server apart', () => {
  const run = ({ fps = 60, uneven = 0, ping = 60, server = 2 }) => {
    const s = new Stats();
    for (let t = 0; t < 5000; t += 1000 / fps) s.frame(t, 1000 / fps);
    for (let i = 0; i < 5000 / SNAPSHOT_MS; i++) s.update(i * SNAPSHOT_MS + (i % 9 === 0 ? uneven : 0), i * SNAPSHOT_MS, 2048);
    s.pong(4900, 4900 - ping, server);
    return s.read(5000);
  };
  const good = run({});
  const perSecond = 1000 / SNAPSHOT_MS;
  assert.ok(Math.abs(good.fps - 60) < 1 && good.ping === 60 && good.late === 0 && Math.abs(good.rate - perSecond) < 1 && Math.abs(good.kbps - 2 * perSecond) < 3);
  assert.equal(verdict(good)[1], 'All good');
  assert.equal(verdict(run({ fps: 20 }))[1], 'Low FPS');
  assert.equal(verdict(run({ uneven: 120 }))[1], 'Unsteady connection');
  assert.equal(verdict(run({ ping: 260 }))[1], 'Far from the server');
  assert.equal(verdict(run({ server: 40 }))[1], 'Server too slow');
  assert.ok(rows(good).every((r) => r.length === 2 && !/NaN|undefined/.test(r[1])));
  assert.ok(rows(new Stats().read(0)).every((r) => !/NaN|Infinity/.test(r[1])));
});

test('every driver and every spectator gets answers to pings, a few per second', (t) => {
  let now = 1e9;
  t.mock.method(Date, 'now', () => now);
  const game = new Game({ bots: false });
  const socket = () => { const ws = { readyState: 1, sent: [], send: (text) => ws.sent.push(JSON.parse(text)) }; return ws; };
  const pongs = (ws) => ws.sent.filter((m) => m.t === 'pong').map((m) => m.c);
  const driver = socket(), boss = socket(), watcher = socket();
  game.onMessage(game.addHuman(driver, 'x', 'auto'), { t: 'ping', c: 5 });
  game.onMessage(game.addHuman(boss, 'y', 'auto', null, { name: 'super user', password: 'super user' }), { t: 'ping', c: 6 });
  game.addWatcher(watcher);
  game.onPing(watcher, { t: 'ping', c: 7 });
  assert.deepEqual([pongs(driver), pongs(boss), pongs(watcher)], [[5], [6], [7]]);
  assert.ok(Number.isFinite(driver.sent.find((m) => m.t === 'pong').ms), 'with the time a tick takes');
  game.onPing(watcher, { t: 'ping', c: 'x' });
  game.onPing(null, { t: 'ping', c: 1 });
  assert.equal(pongs(watcher).length, 1, 'nonsense gets no answer');
  // Asking over and over gets no more than a handful of answers per second
  for (let ms = 0; ms < 1000; ms += 10) { now += 10; game.onPing(watcher, { t: 'ping', c: ms }); }
  assert.ok(pongs(watcher).length > 2 && pongs(watcher).length <= 6, String(pongs(watcher).length));
});
