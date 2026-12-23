// What a driver sees with a slow screen or an uneven connection: the browser's prediction
// against the real server, which runs on its manual clock (tests/support/table.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Prediction } from '../public/js/prediction.js';
import { newKart } from '../shared/physics.js';
import { ARENA } from '../shared/map.js';
import { Stats, verdict, rows } from '../public/js/stats.js';
import { STEP, TICK_MS, SNAPSHOT_MS } from '../shared/net.js';
import { openTable } from './support/table.js';

// Drives a circle for ten seconds and returns how often and how far the kart was corrected
async function drive(t, { fps, lag, uneven }) {
  const table = await openTable(t, { BOTS: '0', COUNTDOWN_SECONDS: '0' });
  const seat = await table.join(t, 'red', 'red');
  let now = table.now, seed = 7, count = 0, biggest = 0, heard = 0, kart = null, client = null, order = 0;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const mail = [], arrival = { up: 0, down: 0 }, start = now;
  const post = (way, run) => {
    arrival[way] = Math.max(arrival[way], now + lag / 2 + rnd() * uneven); // always in order, like the real connection
    mail.push({ at: arrival[way], n: order++, run });
  };
  // Everything the server has sent sets out for the browser now
  const deliver = () => {
    for (const m of seat.take()) post('down', () => {
      if (m.t === 'respawn') {
        kart = newKart(m.x, m.y, m.z, m.yaw);
        client = new Prediction(m.seq, (cmd) => post('up', () => seat.send(cmd)));
      } else if (m.t === 's' && client) {
        const error = client.reconcile(kart, m.self, [], true);
        heard++;
        if (now > start + 4000 && error > 0.05) { count++; biggest = Math.max(biggest, error); }
      }
    });
  };
  deliver();
  let tick = now, frame = now + 5, last = now, acc = 0;
  while (now < start + 14000) {
    mail.sort((a, b) => a.at - b.at || a.n - b.n);
    now = Math.min(mail[0]?.at ?? Infinity, tick, frame);
    if (mail[0]?.at === now) { mail.shift().run(); continue; }
    // What has arrived by now is heard before the tick
    if (tick === now) { tick += TICK_MS; await table.step(); deliver(); continue; }
    if (kart) {
      for (acc += (now - last) / 1000; acc >= STEP; acc -= STEP) client.advance(kart, { throttle: 1, steer: 1 }, []);
      client.flush();
    }
    last = now;
    frame = now + 1000 / fps * (0.9 + 0.2 * rnd());
  }
  assert.ok(heard > 800 && kart.speed > 10, `the kart drove and was told where it is, ${heard} times`);
  if (process.env.DEBUG_SMOOTH) console.log(JSON.stringify({ fps, lag, uneven, heard, count, biggest }));
  return { perSecond: count / 10, biggest };
}

const skip = ARENA !== 'showdown' && 'measured on Showdown';
for (const fps of [60, 30, 20, 12, 7]) test(`a kart does not jump back and forth at ${fps} FPS`, { skip }, async (t) => {
  for (const lag of [60, 250]) assert.ok((await drive(t, { fps, lag, uneven: 3 })).perSecond <= 0.2, `${lag} ms away`);
});

test('an uneven connection rarely moves the kart', { skip }, async (t) => {
  for (const fps of [60, 20]) {
    const r = await drive(t, { fps, lag: 80, uneven: 40 });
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
