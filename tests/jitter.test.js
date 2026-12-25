// Nothing on screen may twitch: not the other karts when their updates are late, not your own
// kart when frames or the connection are uneven, not two karts that lean on each other.
// Real drivers with the real parts of the browser, against the real server on its manual
// clock (tests/support/table.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Prediction } from '../public/js/prediction.js';
import { ServerClock } from '../public/js/clock.js';
import { Track, spinStart, BUFFER_MS } from '../public/js/remote.js';
import { ease, trail } from '../public/js/follow.js';
import { newKart, stepKart, collideKarts, collideAll, MAX_SPEED } from '../shared/physics.js';
import { ARENA, groundAt, blocked } from '../shared/map.js';
import { VIEW_DELAY_MS, MAX_VIEW_DELAY_MS } from '../shared/weapons.js';
import { STEP, TICK_MS, SNAPSHOT_MS, LONGEST_FRAME_MS } from '../shared/net.js';
import { openTable } from './support/table.js';

// The same uneven numbers on every run
const random = (seed) => () => (seed = seed * 16807 % 2147483647) / 2147483647;
// The middle of open, level ground: 20 units of it every way on Showdown
const [X, Z] = ARENA === 'showdown' ? [90, 34] : [62, 0];
const skip = ARENA !== 'showdown' && 'measured on Showdown';
// Lap after lap of a figure of eight, which stays where it started
const eight = (ms) => (ms > 3000 ? { throttle: 1, steer: Math.floor((ms - 3000) / 2250) % 2 ? -1 : 1 } : STILL);
const STILL = { throttle: 0, steer: 0 };

// A match between drivers. Each has { team, at: [x, z, yaw], input(ms into the match) } and gets
// a browser's worth of state back: its predicted kart, the others as it draws them, its corrections
// (fixes: those large enough to see, off: every one).
// lag: ms there and back. uneven: up to this many ms more, each way. stall: this share of all
// messages hangs for stallMs, and holds up everything behind it, the way one connection does.
async function match(t, { drivers, fps = 60, frames = null, lag = 60, uneven = 0, stall = 0, stallMs = 120, seconds = 8 }) {
  const table = await openTable(t, { BOTS: '0', COUNTDOWN_SECONDS: '0' });
  let now = table.now, order = 0;
  const rnd = random(7), start = now, queue = [];
  const at = (when, run) => queue.push({ at: when, n: order++, run });

  const clients = [];
  for (const [i, d] of drivers.entries()) {
    const c = { ...d, kart: null, prediction: null, timing: new ServerClock(), tracks: new Map(), alive: new Set(), fixes: [], off: [], drawn: [], seen: new Map() };
    const arrival = { up: 0, down: 0 };
    c.post = (way, run) => {
      arrival[way] = Math.max(arrival[way], now + lag / 2 + rnd() * uneven + (rnd() < stall ? stallMs : 0));
      at(arrival[way], run);
    };
    c.player = await table.join(t, 'driver' + i, d.team);
    clients.push(c);
  }
  // Each kart is put in its place behind the driver's back: the browser first hears of a
  // spawn point, and is set right by its first update.
  await table.lab({ op: 'clear_boxes' }, ...clients.flatMap((c) => [
    { op: 'put', id: c.player.id, kart: newKart(c.at[0], 0, c.at[1], c.at[2]) },
    { op: 'unshield', id: c.player.id },
  ]));
  // Everything the server has sent sets out for the browsers now
  const deliver = () => { for (const c of clients) for (const m of c.player.take()) c.post('down', () => hear(c, m, c.post)); };
  deliver();

  // What main.js does with a message
  function hear(c, m, post) {
    if (m.t === 'respawn') {
      c.kart = newKart(m.x, m.y, m.z, m.yaw);
      c.prediction = new Prediction(m.seq, (cmd) => post('up', () => c.player.send(cmd)));
    }
    if (m.t !== 's') return;
    c.timing.arrived(now, m.st);
    c.alive.clear();
    for (const [id, x, y, z, yaw, , fl] of m.p) {
      if (id === c.player.id) continue;
      if (!c.tracks.has(id)) c.tracks.set(id, new Track());
      c.tracks.get(id).push(m.st, x, y, z, yaw);
      if (fl & 1) c.alive.add(id);
    }
    if (m.self && c.prediction) c.prediction.heard(m.self, m.st);
  }

  // What main.js does in a frame, as far as karts go
  function draw(c, ms) {
    const frame = ms / 1000, dt = Math.min(0.1, frame), into = now - start;
    c.timing.tick(dt);
    const clock = c.timing.at(now), rt = clock - c.timing.delay;
    for (const [id, track] of c.tracks) {
      const pose = track.sample(rt, dt);
      if (!c.seen.has(id)) c.seen.set(id, []);
      if (pose) c.seen.get(id).push({ ...pose, t: now, into });
    }
    if (!c.kart) return;
    const others = [...c.tracks].filter(([id]) => c.alive.has(id)).map(([, track]) => track.bumper); // bumpers() of main.js
    const error = c.prediction.frame(c.kart, c.input(into) || STILL, others, Math.min(LONGEST_FRAME_MS / 1000, frame), true);
    if (error > 0.05) c.fixes.push({ into, error });
    if (error > 0) c.off.push({ into, error }); // seen or not
    c.drawn.push({ ...c.prediction.pose(c.kart, dt, c.prediction.part), t: now, into });
  }

  // What has arrived by now is heard before the tick
  const tick = async () => { await table.step(); deliver(); at(now + TICK_MS, tick); };
  at(now + TICK_MS, tick);
  for (const c of clients) {
    const gap = frames || (() => 1000 / fps * (0.9 + 0.2 * rnd())); // a screen is never perfectly even
    let last = now;
    const next = () => { draw(c, now - last); last = now; at(now + gap(), next); };
    at(now + 5 + rnd() * 5, next);
  }
  while (now < start + seconds * 1000) {
    let first = 0;
    for (let i = 1; i < queue.length; i++) if (queue[i].at < queue[first].at || (queue[i].at === queue[first].at && queue[i].n < queue[first].n)) first = i;
    const [job] = queue.splice(first, 1);
    now = job.at;
    await job.run();
  }
  return clients;
}

// How a drawn path moves from frame to frame: speeds in units per second between two frames,
// and the change of speed from one such pair to the next, per second
function motion(path) {
  const speeds = [], pushes = [];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], s = (b.t - a.t) / 1000;
    speeds.push({ into: b.into, s, vx: (b.x - a.x) / s, vz: (b.z - a.z) / s, v: Math.hypot(b.x - a.x, b.z - a.z) / s });
  }
  for (let i = 1; i < speeds.length; i++) {
    const a = speeds[i - 1], b = speeds[i];
    pushes.push({ into: b.into, a: Math.hypot(b.vx - a.vx, b.vz - a.vz) / ((a.s + b.s) / 2) });
  }
  return { speeds, pushes };
}
const most = (list, of) => list.reduce((m, v) => Math.max(m, of(v)), 0);
const after = (ms) => (v) => v.into >= ms;

// ---------- other karts ----------

// A kart on a circle at full speed, as the server would report it: 64 times a second, rounded
function circling(track, from, to, { skip = () => false } = {}) {
  const r = 9, w = MAX_SPEED / r;
  for (let i = Math.ceil(from / SNAPSHOT_MS); i * SNAPSHOT_MS < to; i++) {
    const t = i * SNAPSHOT_MS, a = w * t / 1000, r2 = (v) => Math.round(v * 100) / 100;
    if (!skip(t)) track.push(t, r2(Math.sin(a) * r), 0, r2(Math.cos(a) * r), Math.round((a + Math.PI / 2) * 1000) / 1000);
  }
}

test('a kart whose updates are late keeps driving, and eases back when they come', () => {
  for (const late of [40, 90, 150, 250, 400]) for (const fps of [30, 60, 144]) {
    const track = new Track(), dt = 1 / fps, steps = [];
    let fed = 0, was = null;
    for (let t = 300; t < 2500; t += 1000 / fps) {
      // Nothing arrives between 1000 and 1000 + late, then all of it at once
      const have = t >= 1000 && t < 1000 + late ? 1000 : t;
      circling(track, fed, have);
      fed = have;
      const pose = track.sample(t - VIEW_DELAY_MS, dt);
      if (was) steps.push({ t, d: Math.hypot(pose.x - was.x, pose.z - was.z), v: Math.hypot(pose.vx, pose.vz) });
      was = pose;
    }
    const usual = MAX_SPEED * dt, label = `${late} ms late at ${fps} FPS`;
    // Up to 150 ms it is hardly seen. After a longer silence the kart hurries, but it does not leap:
    // freezing and then jumping would be 6 usual steps in one frame at 60 FPS after 150 ms, and 16 after 400.
    const hurry = most(steps, (s) => s.d) / usual;
    assert.ok(hurry < (late <= 150 ? 1.6 : 3.5), `${label}: no jump, at most ${hurry.toFixed(2)} of a usual step`);
    // For the first 60 ms without news the kart still covers most of its usual way
    const blind = steps.filter((s) => s.t > 1000 + VIEW_DELAY_MS + 1000 / fps && s.t < Math.min(1000 + late, 1000 + VIEW_DELAY_MS + 60));
    for (const s of blind) assert.ok(s.d > usual * 0.6, `${label}: froze`);
    for (const s of steps) assert.ok(Math.abs(s.v - MAX_SPEED) < 1.5, `${label}: its body is told a speed of ${s.v.toFixed(1)}`);
  }
});

test('a kart that is not heard from stops within a couple of metres and stays there', () => {
  const track = new Track();
  circling(track, 0, 1000);
  const end = track.newest, far = (t) => { const p = track.sample(t, 1 / 60); return Math.hypot(p.x - end.x, p.z - end.z); };
  let t = end.t, was = 0;
  for (; t < end.t + 600; t += 1000 / 60) { const d = far(t); assert.ok(d >= was - 1e-9 && d < MAX_SPEED * 0.11); was = d; }
  assert.ok(Math.abs(far(t + 5000) - was) < 1e-9, 'it holds');
  assert.ok(was > MAX_SPEED * 0.08, 'after carrying on for about a tenth of a second of driving');
});

test('a respawn or a Sonic Slash is drawn at once, never as a slide', () => {
  const track = new Track();
  for (let i = 0; i < 20; i++) track.push(i * SNAPSHOT_MS, i * 0.3, 0, 0, 0);
  track.sample(20 * SNAPSHOT_MS + 50, 1 / 60); // coasting
  track.push(25 * SNAPSHOT_MS, 60, 0, 40, 1);
  for (let i = 26; i < 40; i++) track.push(i * SNAPSHOT_MS, 60, 0, 40, 1);
  const pose = track.sample(30 * SNAPSHOT_MS, 1 / 60);
  assert.deepEqual([pose.x, pose.z, pose.vx, pose.vz], [60, 40, 0, 0]);
  // A slash is shorter than a respawn, and marked
  track.push(40 * SNAPSHOT_MS, 68, 0, 40, 1, true);
  assert.equal(track.sample(39.5 * SNAPSHOT_MS, 1 / 60).x, 68);
});

test('positions are kept for a second, however many arrive', () => {
  const track = new Track();
  for (let t = 0; t < 5000; t += SNAPSHOT_MS / 4) track.push(t, 0, 0, 0, 0);
  assert.ok(track.newest.t - track.buf[0].t <= BUFFER_MS && track.newest.t - track.buf[0].t > BUFFER_MS - SNAPSHOT_MS);
  track.push(10, 5, 0, 0, 0); // the server started over
  assert.equal(track.buf.length, 1);
  assert.equal(new Track().sample(0, 0.016), null);
});

test('rounded positions do not make a kart skid or rock', () => {
  // Straight ahead at an odd angle. Any speed sideways is only an effect of the rounding.
  const track = new Track(), yaw = 0.7391, fx = Math.sin(yaw), fz = Math.cos(yaw), r2 = (v) => Math.round(v * 100) / 100;
  let slip = 0, uneven = 0, was = null, crude = 0;
  for (let i = 0; i < 400; i++) {
    const t = i * SNAPSHOT_MS, d = MAX_SPEED * t / 1000;
    track.push(t, r2(fx * d), 0, r2(fz * d), yaw);
    if (i < 10) continue;
    const pose = track.sample(t - VIEW_DELAY_MS + 3.3, 1 / 64), ahead = pose.vx * fx + pose.vz * fz;
    slip = Math.max(slip, Math.abs(pose.vx * fz - pose.vz * fx));
    if (was !== null) uneven = Math.max(uneven, Math.abs(ahead - was));
    was = ahead;
    const [a, b] = track.buf.slice(-2);
    crude = Math.max(crude, Math.abs((b.x - a.x) * fz - (b.z - a.z) * fx) / (b.t - a.t) * 1000);
  }
  assert.ok(crude > 0.5, 'two neighbouring positions alone would say it slides sideways at ' + crude.toFixed(2));
  assert.ok(slip < 0.2, `sideways ${slip.toFixed(3)}: skid marks start at 1.6`);
  assert.ok(uneven < 0.2, `its speed wobbles by ${uneven.toFixed(3)} between frames`);
});

test('saw blades turn by the server clock, not by when updates arrive', () => {
  let start;
  const rnd = random(3), seen = [];
  // The blades have turned for `turned` ms. Updates say so, a little off each time.
  for (let turned = 0; turned < 3000; turned += SNAPSHOT_MS) {
    start = spinStart(start, 50000 + turned, Math.round(turned + rnd() * 6 - 3));
    seen.push(start);
  }
  assert.ok(seen.every((s) => s === seen[0]) && Math.abs(seen[0] - 50000) <= 3, 'one answer for the whole spin');
  assert.equal(spinStart(start, 60000, 20), 59980, 'the next spin starts over');
  assert.equal(spinStart(undefined, 1000, 0), 1000);
});

test('another kart is drawn evenly over a connection that stalls now and then', { skip }, async (t) => {
  for (const fps of [30, 60, 144]) {
    const [me] = await match(t, { fps, lag: 80, uneven: 10, stall: 0.03, seconds: 12, drivers: [
      { team: 'red', at: [X - 18, Z, Math.PI / 2], input: () => STILL },
      { team: 'blue', at: [X, Z, Math.PI / 2], input: eight },
    ] });
    const path = [...me.seen.values()][0].filter(after(5000)), { speeds } = motion(path);
    assert.ok(speeds.length > 6 * fps * 0.9);
    const top = most(speeds, (s) => s.v), stopped = speeds.filter((s) => s.v < 2).length;
    assert.ok(top < MAX_SPEED * 1.5, `${fps} FPS: fastest frame ${top.toFixed(1)} units a second`);
    assert.ok(stopped / speeds.length < 0.01, `${fps} FPS: stood still in ${stopped} of ${speeds.length} frames`);
  }
});

// ---------- my own kart ----------

// A 144 Hz screen that only gets 60 frames a second drawn shows them after two or three refreshes in turn
function paced144() {
  let t = 0, last = 0, due = 0;
  return () => {
    due += 1000 / 60;
    do t += 1000 / 144; while (t < due - 1e-6);
    const gap = t - last;
    last = t;
    return gap;
  };
}

test('my kart moves evenly at any frame rate, on an uneven connection', { skip }, async (t) => {
  for (const [name, options] of [['30', { fps: 30 }], ['45', { fps: 45 }], ['60', { fps: 60 }], ['144', { fps: 144 }], ['60 on a 144 Hz screen', { frames: paced144() }]]) {
    // The eight leads off behind and to the right of where it starts (15.7 back and 15.4 to the side of it at
    // most, 2.5 and 8.2 the other way), so it starts off the middle to stay on the level ground.
    const [me] = await match(t, { ...options, lag: 80, uneven: 30, stall: 0.05, seconds: 12, drivers: [{ team: 'red', at: [X + 7, Z + 4, Math.PI / 2], input: eight }] });
    assert.ok(me.drawn.filter(after(1000)).every((p) => p.y === 0 && Math.hypot(p.x - X, p.z - Z) < 20), 'stayed on the level ground');
    const path = me.drawn.filter(after(4500)), { speeds, pushes } = motion(path);
    // Full lock at full speed pulls about 70 units per second squared. A step of 0.1 units
    // in one frame at 60 FPS would show as 360, and a correction that starts at full pace as 300.
    // One thing no browser can foresee: the connection hangs just as the driver throws the wheel over. The
    // server went on with the old lock for as long as it heard nothing (17 steps in the worst case here), so
    // the kart is up to 0.44 units from where it was driven, and is eased there over a fifth of a second.
    // That shows as 187, where putting it there in one frame would show as 1600. It only happens there.
    const turned = (ms) => (ms - 3000) % 2250, late = me.off.filter(after(4500)).filter((f) => f.error > 0.1);
    assert.ok(late.every((f) => turned(f.into) < 600 && f.error < 0.6), `${name} FPS: set right only after a turn of the wheel that hung: ${late.map((f) => `${f.error.toFixed(2)} at ${f.into.toFixed(0)}`)}`);
    const eased = (p) => late.some((f) => p.into >= f.into - 1 && p.into < f.into + 250);
    const hardest = most(pushes.filter((p) => !eased(p)), (p) => p.a), easing = most(pushes.filter(eased), (p) => p.a);
    assert.ok(hardest < 150, `${name} FPS: speed changed by ${hardest.toFixed(0)} units/s² between frames`);
    assert.ok(easing < 250, `${name} FPS: speed changed by ${easing.toFixed(0)} units/s² between frames while a correction was eased in`);
    // Thrown from one full lock to the other the kart itself slows to 9.97 (stepKart alone, no server),
    // and holds 10.8 in the turn. Drawn any slower than that it would be hanging.
    const slowest = speeds.reduce((m, s) => Math.min(m, s.v), Infinity);
    assert.ok(most(speeds, (s) => s.v) < MAX_SPEED * 1.1 && slowest > 9.5, `${name} FPS: never stalls or leaps, slowest ${slowest.toFixed(2)}`);
    const lean = most(path.slice(1).map((p, i) => ({ d: Math.abs(p.pitch - path[i].pitch) + Math.abs(p.roll - path[i].roll) })), (p) => p.d);
    assert.ok(lean < 0.03, `${name} FPS: the body tilts by ${lean.toFixed(3)} in a frame`);
  }
});

test('a correction eases the whole pose, tilt included', () => {
  const kart = newKart(X, 0, Z, 0), client = new Prediction(1, () => {});
  const server = { ...kart, x: X + 0.5, yaw: 0.1, pitch: 0.2, roll: -0.15, dip: 0.1 };
  const before = client.pose(kart, 0, 1);
  client.heard({ q: 1, ack: 0, owed: 0, frozen: 0, kart: server }, 1000);
  assert.ok(Math.abs(client.frame(kart, STILL, [], 0, true) - 0.5) < 1e-9);
  assert.equal(kart.pitch, 0.2, 'the kart itself is where the server has it');
  const at = client.pose(kart, 0, 1);
  for (const key of ['x', 'y', 'z', 'yaw', 'pitch', 'roll', 'dip']) assert.ok(Math.abs(at[key] - before[key]) < 1e-9, key + ' is drawn where it was');
  const later = client.pose(kart, 0.5, 1);
  for (const key of ['x', 'yaw', 'pitch', 'roll', 'dip']) assert.ok(Math.abs(later[key] - server[key]) < 1e-3, key + ' gets there');
});

test('several updates between two frames are taken in once, the newest of them', { skip }, async (t) => {
  const [me] = await match(t, { fps: 20, seconds: 5, drivers: [{ team: 'red', at: [X, Z, Math.PI / 2], input: (ms) => (ms > 3000 ? { throttle: 1, steer: 0 } : STILL) }] });
  const client = me.prediction, kart = { ...me.kart }, state = (ack) => ({ q: client.q, ack, owed: 0, frozen: 0, kart: { ...kart, x: kart.x + ack } });
  let replays = 0;
  const reconcile = client.reconcile.bind(client);
  client.reconcile = (...args) => { replays++; return reconcile(...args); };
  const s = client.sequence;
  client.pending = [];
  client.heard(state(s - 2), 1);
  client.heard(state(s - 1), 2);
  client.heard({ ...state(s), q: client.q + 1 }, 3); // from a life before this one
  client.frame(me.kart, STILL, [], 0, true);
  assert.equal(replays, 1);
  assert.equal(client.asOf, 2);
  assert.ok(Math.abs(me.kart.x - (kart.x + s - 1)) < 1e-9);
  client.frame(me.kart, STILL, [], 0, true);
  assert.equal(replays, 1, 'and nothing without news');
  assert.ok(me.fixes.filter(after(1000)).length === 0 && me.drawn.length > 80, 'a slow screen on a good connection is never corrected');
});

// ---------- two karts touching ----------

test('who gives way in a touch does not depend on who joined first', () => {
  const pair = () => [{ ...newKart(X, 0, Z, 0), vz: 10, speed: 10 }, { ...newKart(X + 0.3, 0, Z + 2.2, Math.PI), vz: -10, speed: -10 }];
  const [a, b] = pair(), [c, d] = pair();
  collideAll([a, b], () => true);
  collideAll([d, c], () => true);
  assert.deepEqual([a, b], [c, d]);
  assert.ok(a.z < Z && b.z > Z + 2.2 && a.vz < 0 && b.vz > 0, 'both give way and both bounce');
  // Each ends where a browser puts it that only moves its own kart
  const [mine, other] = pair();
  collideKarts(mine, [other]);
  assert.deepEqual(mine, a);
  const [left, right] = pair();
  collideAll([left, right], () => false);
  assert.equal(left.z, Z, 'karts that pass through each other are left alone');
});

test('karts that touch end exactly apart, never thrown clear', () => {
  const gap = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  for (const [dx, dz] of [[0, 1], [0.3, 2.2], [-1.7, 0.4], [2.4, 0.6]]) {
    const a = newKart(X, 0, Z, 0), b = newKart(X + dx, 0, Z + dz, 1);
    const overlap = 2.5 - gap(a, b);
    collideAll([a, b], () => true);
    assert.ok(Math.abs(gap(a, b) - 2.5) < 1e-12, `${dx}, ${dz}: ${gap(a, b)} apart`);
    assert.ok(Math.abs(Math.hypot(a.x - X, a.z - Z) - overlap / 2) < 1e-12, 'half the way each, as neither drove into the other');
    assert.deepEqual([a.vx, a.vz, b.vx, b.vz], [0, 0, 0, 0], 'and neither is sent off');
  }
  // Three in a row: the one in the middle is pressed evenly and stays, and the row opens
  // by half of what is missing with every step
  const row = [newKart(X, 0, Z - 2, 0), newKart(X, 0, Z, 0), newKart(X, 0, Z + 2, 0)];
  collideAll(row, () => true);
  assert.deepEqual(row.map((k) => k.z), [Z - 2.25, Z, Z + 2.25]);
  for (let i = 0; i < 30; i++) collideAll(row, () => true);
  assert.ok(Math.abs(row[2].z - row[0].z - 5) < 1e-5 && row[1].z === Z);
  // Any order of the three gives each kart the same place. A browser may list them its own way.
  const heap = () => [{ ...newKart(X, 0, Z, 0), vz: 12, speed: 12 }, newKart(X + 1.2, 0, Z + 2, 0), newKart(X - 1.3, 0, Z + 1.9, 0)];
  const one = heap(), other = heap();
  collideAll(one, () => true);
  collideAll(other.toReversed(), () => true);
  assert.deepEqual(one, other);
  assert.ok(one[0].z < Z && one[0].vz < 0 && Math.abs(one[0].x - X) < 0.05, 'the one that drove in between is sent back out');
  // And each is where a browser puts it that moves only its own kart
  for (const i of [0, 1, 2]) { const all = heap(), mine = all[i]; collideKarts(mine, all.filter((o) => o !== mine)); assert.deepEqual(mine, one[i]); }
});

// Two real karts on the server's terms: both step, then both give way.
function meet(a, b, inputs, seconds, each) {
  for (let i = 1; i <= Math.round(seconds / STEP); i++) {
    stepKart(a, inputs[0], STEP);
    stepKart(b, inputs[1], STEP);
    const came = [{ ...a }, { ...b }];
    collideAll([a, b], () => true);
    each?.(came, i * STEP);
  }
}
const driving = (z, yaw, speed = 0) => ({ ...newKart(X, 0, z, yaw), speed, vz: Math.cos(yaw) * speed });
const GO = { throttle: 1, steer: 0 };

test('a touch moves a kart by half a step of driving at most, and leaves the two exactly apart', { skip }, () => {
  for (const [name, a, b, inputs] of [
    ['ramming a parked kart', driving(Z - 8, 0, 24), driving(Z, 0), [GO, STILL]],
    ['pushing a parked kart from rest', driving(Z - 2.5, 0), driving(Z, 0), [GO, STILL]],
    ['head on at full speed', driving(Z - 6, 0, 24), driving(Z + 6, Math.PI, 24), [GO, GO]],
  ]) {
    let moved = 0, touches = 0, apart = 0;
    meet(a, b, inputs, 3, (came) => {
      if (Math.hypot(came[0].x - came[1].x, came[0].z - came[1].z) >= 2.5) return;
      touches++;
      moved = Math.max(moved, Math.abs(a.z - came[0].z), Math.abs(b.z - came[1].z));
      apart = Math.max(apart, Math.abs(b.z - a.z - 2.5));
    });
    assert.ok(touches > 0, `${name}: they do touch`);
    assert.ok(apart < 1e-9, `${name}: ${apart} from exactly apart after a touch`);
    // The gap two karts at full speed close in one step, shared between them
    assert.ok(moved <= MAX_SPEED * STEP * (inputs[1] === GO ? 1 : 0.5) + 1e-9, `${name}: moved ${moved.toFixed(4)} in one step`);
  }
});

test('ramming, pushing and meeting head on feel as they should', { skip }, () => {
  // Into a parked kart at full speed: three quarters of the speed go to it, and the rammer rolls on behind it
  const rammer = driving(Z - 8, 0, 24), parked = driving(Z, 0);
  let back = 0, first = null;
  meet(rammer, parked, [GO, STILL], 2, () => { back = Math.min(back, rammer.vz); if (!first && parked.vz) first = [rammer.vz, parked.vz]; });
  assert.ok(Math.abs(first[0] - 6) < 0.1 && Math.abs(first[1] - 18) < 0.1, `after the hit: ${first}`);
  assert.ok(parked.z - Z > 20 && parked.z - rammer.z >= 2.5 - 1e-9, `the parked kart was sent ${(parked.z - Z).toFixed(2)} ahead`);
  assert.equal(back, 0, 'the rammer never bounces back');
  assert.equal(parked.yaw, 0, 'and the other is not turned');
  // From rest against it, the parked kart is only in the way: it does not move and the pusher leans on it at a crawl
  const pusher = driving(Z - 2.5, 0), load = driving(Z, 0);
  meet(pusher, load, [GO, STILL], 4);
  assert.deepEqual([load.z, load.vz, load.speed], [Z, 0, 0]);
  assert.ok(Math.abs(pusher.z - (Z - 2.5)) < 1e-9 && Math.abs(pusher.speed - 3) < 0.15 && Math.abs(pusher.vz) < 0.1, `${pusher.z - Z} ${pusher.speed}`);
  // Head on, the same from both sides: they bounce off at half their speed and end up leaning in the middle
  const left = driving(Z - 6, 0, 24), right = driving(Z + 6, Math.PI, 24);
  let bounce = 0;
  meet(left, right, [GO, GO], 4, () => { bounce = Math.min(bounce, left.vz); assert.ok(Math.abs(left.vz + right.vz) < 1e-9); });
  assert.ok(Math.abs(bounce + 12) < 0.1, `bounced back at ${-bounce}`);
  assert.ok(Math.abs(left.z + right.z - 2 * Z) < 1e-9 && Math.abs(right.z - left.z - 2.5) < 1e-3, 'in the middle, touching');
  assert.ok(Math.abs(left.speed - 3) < 0.15 && Math.abs(left.vz) < 0.1);
});

test('a kart pressed against a wall cannot give way, and the one that rams it does not sink in', { skip }, () => {
  const WALL = 85 * 2.72 - 14, EAST = Math.PI / 2; // 14 units short of the outer wall behind the blue base
  const y = groundAt(WALL, 0, 50), pinned = newKart(WALL, y, 0, EAST), pusher = { ...newKart(WALL, y, 0, EAST), speed: 24, vx: 24 };
  for (let i = 0; i < 4 / STEP; i++) stepKart(pinned, GO, STEP); // up against the wall, and settled there
  const held = pinned.x;
  let deepest = 0;
  for (let i = 1; i <= 3 / STEP; i++) {
    stepKart(pusher, GO, STEP);
    stepKart(pinned, STILL, STEP);
    collideAll([pusher, pinned], () => true);
    deepest = Math.max(deepest, 2.5 - (pinned.x - pusher.x));
    assert.ok(!blocked(pinned.x, pinned.z, y, pinned.yaw), 'never in the wall');
  }
  assert.ok(Math.abs(pinned.x - held) < 0.01, `the wall holds: ${pinned.x - held}`);
  assert.ok(deepest < MAX_SPEED * STEP, `at most ${deepest.toFixed(3)} into it, on the first touch`);
  assert.ok(2.5 - (pinned.x - pusher.x) < 0.002, `and ${(2.5 - (pinned.x - pusher.x)).toFixed(5)} while leaning`);
});

const press = (ms) => (ms > 3000 ? { throttle: 1, steer: 0 } : STILL);
test('karts that lean on each other are not corrected', { skip }, async (t) => {
  // Head on, both pushing, and the same with the drivers the other way round
  for (const [first, second] of [['red', 'blue'], ['blue', 'red']]) for (const fps of [60, 144]) {
    const clients = await match(t, { fps, lag: 80, uneven: 3, seconds: 9, drivers: [
      { team: first, at: [X - 7, Z, Math.PI / 2], input: press },
      { team: second, at: [X + 7, Z, -Math.PI / 2], input: press },
    ] });
    const gap = Math.hypot(clients[0].kart.x - clients[1].kart.x, clients[0].kart.z - clients[1].kart.z);
    assert.ok(gap < 4, 'they met');
    for (const [i, c] of clients.entries()) {
      // Neither can know the other's next move, so a bump is set right a few times. They meet at
      // 10 units a second each and bounce off, so there are three bumps, each softer, before they lean
      // (at 4.05, 4.86 and 5.36 s, the last correction at 5.7 s). Leaning is not off by anything that
      // could be drawn.
      const fixes = c.fixes.filter(after(1000)), leaning = c.off.filter(after(6500));
      const bumps = fixes.reduce((list, f) => { if (!list.length || f.into - list.at(-1).at(-1).into > 300) list.push([]); list.at(-1).push(f); return list; }, []);
      const said = `driver ${i + 1} at ${fps} FPS: ${bumps.map((b) => `${b.length} corrections up to ${most(b, (f) => f.error).toFixed(2)}`).join(', ')}`;
      assert.ok(bumps.length <= 3 && bumps.every((b) => b.length <= 4) && most(fixes, (f) => f.error) < 0.6, said);
      assert.ok(most(leaning, (f) => f.error) < 1e-4, `driver ${i + 1} at ${fps} FPS: ${most(leaning, (f) => f.error)} off while leaning`);
      assert.ok(Math.abs(c.kart.speed - 3) < 0.15 && Math.abs(c.kart.vx) < 0.1, 'and they do lean at the end');
    }
  }
});

test('driving into a parked kart is not corrected', { skip }, async (t) => {
  // The parked one joined first in one match and second in the other
  for (const parkedFirst of [true, false]) {
    const drivers = [{ team: 'red', at: [X - 8, Z, Math.PI / 2], input: press }, { team: 'blue', at: [X, Z, 0], input: () => STILL }];
    const clients = await match(t, { lag: 80, uneven: 3, seconds: 9, drivers: parkedFirst ? drivers.reverse() : drivers });
    for (const c of clients) {
      const fixes = c.fixes.filter(after(1000)), off = most(c.off.filter(after(1000)), (f) => f.error);
      // The parked kart gives way under the first touch before either browser hears of it
      assert.ok(off < 0.03, `${c.team} was ${off.toFixed(3)} off, a quarter of a step at full speed at most`);
      assert.equal(fixes.length, 0, `parked kart joined ${parkedFirst ? 'first' : 'second'}: ${c.team} corrected ${fixes.length} times, up to ${most(fixes, (f) => f.error).toFixed(2)}`);
    }
    const [pusher, parked] = ['red', 'blue'].map((team) => clients.find((c) => c.team === team));
    assert.ok(parked.kart.x - pusher.kart.x < 2.6 && pusher.kart.x > X - 3, 'they did touch');
  }
});

// ---------- the clock ----------

// The clock as it was: sort every update of the last three seconds, on every update
function sortedEveryTime() {
  const list = [];
  return (now, st) => {
    list.push([now, st - now]);
    while (now - list[0][0] > 3000) list.shift();
    const target = list.reduce((a, [, off]) => Math.max(a, off), -Infinity);
    const waits = list.map(([, off]) => target - off).sort((a, b) => a - b);
    const late = waits[Math.floor((waits.length - 1) * 0.95)];
    return { target, want: Math.min(MAX_VIEW_DELAY_MS, Math.max(VIEW_DELAY_MS, SNAPSHOT_MS + late + 10)) };
  };
}

test('the screen clock judges a connection exactly as before, without sorting it every time', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const rnd = random(seed), clock = new ServerClock(), old = sortedEveryTime();
    let now = 5000, n = 0;
    for (let i = 0; i < 4000; i++) {
      const st = i * SNAPSHOT_MS;
      // Mostly prompt, sometimes late, sometimes several at once, now and then silent for seconds
      const wait = rnd() < 0.1 ? rnd() * 150 : rnd() * 8 * seed;
      now = Math.max(now, 5000 + st + 40 + wait) + (rnd() < 0.002 ? 4000 : 0);
      clock.arrived(now, rnd() < 0.05 ? Math.round(st) : st); // equal values too
      const was = old(now, clock.arrivals.at(-1)[1] + now);
      assert.equal(clock.target, was.target);
      assert.equal(clock.want, was.want);
      assert.equal(clock.sorted.length, clock.arrivals.length);
      n = Math.max(n, clock.sorted.length);
    }
    assert.ok(n > 150, 'with a full window of updates');
  }
});

// ---------- the camera ----------

test('what follows the kart keeps its distance when frames are unevenly spaced', () => {
  // A goal at a steady 24 units a second, on a 144 Hz screen that shows 60 frames a second: 13.9 and 20.8 ms in turn
  const gap = paced144(), k = 9.23, v = MAX_SPEED;
  let goal = 0, exact = 0, shared = 0;
  const gaps = { exact: [], shared: [] };
  for (let i = 0; i < 600; i++) {
    const dt = gap() / 1000, step = v * dt;
    exact = goal + step - trail(goal - exact, step, k, dt);
    goal += step;
    shared += (goal - shared) * ease(k, dt); // a share of the way per frame
    if (i > 300) { gaps.exact.push(goal - exact); gaps.shared.push(goal - shared); }
  }
  const spread = (list) => Math.max(...list) - Math.min(...list);
  assert.ok(spread(gaps.exact) < 1e-9 && Math.abs(gaps.exact[0] - v / k) < 1e-9, 'settles at speed / k');
  assert.ok(spread(gaps.shared) > 0.005, 'a share of the way per frame shakes by ' + spread(gaps.shared).toFixed(3));
  // A goal that stands still is approached like any easing, and no time means no move
  assert.ok(Math.abs(trail(2, 0, 5, 0.1) - 2 * Math.exp(-0.5)) < 1e-12);
  assert.equal(trail(2, 0.5, 5, 0), 2.5);
  assert.ok(Math.abs(ease(8, 1 / 60) - (1 - Math.exp(-8 / 60))) < 1e-12);
});
