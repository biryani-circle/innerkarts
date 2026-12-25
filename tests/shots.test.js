// The browser's prediction and the server's simulation, joined by a slow connection: the
// browser's own classes against the real server on its manual clock (tests/support/table.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARENA } from '../shared/map.js';
import { newKart, stepKart } from '../shared/physics.js';
import { PROJ, VIEW_DELAY_MS, lobLaunch, shotLaunch, chargePower, lobPath } from '../shared/weapons.js';
import { Prediction } from '../public/js/prediction.js';
import { Shots } from '../public/js/shots.js';
import { STEP, TICK_MS } from '../shared/net.js';
import { openTable } from './support/table.js';

const FRAME = 1000 / 60, ONE_WAY = 133;

// Red drives a browser 133 ms away from the server. Blue stands 30 units ahead.
async function connect(t) {
  const table = await openTable(t, { BOTS: '0', COUNTDOWN_SECONDS: '0' });
  const red = await table.join(t, 'red', 'red'), blue = await table.join(t, 'blue', 'blue');
  // The time of the tick the server runs next: its clock and this one then agree at every tick
  let now = table.now + TICK_MS;
  const wire = []; // { at, run }
  const later = (run) => wire.push({ at: now + ONE_WAY, run });
  const c = { shots: new Shots(), hits: [], ends: [], snaps: [], input: { throttle: 0, steer: 0 }, st: 0 };
  const [x, z] = ARENA === 'showdown' ? [75, 28] : [62, 0]; // open ground on both maps
  const kart = newKart(x, 0, z, Math.PI / 2);
  const [, , , , , me] = await table.lab(
    { op: 'unshield', id: red.id }, { op: 'unshield', id: blue.id }, { op: 'clear_boxes' },
    { op: 'put', id: red.id, kart }, { op: 'put', id: blue.id, kart: newKart(x + 30, 0, z, 0) },
    { op: 'driver', id: red.id },
  );
  c.kart = { ...kart };
  c.prediction = new Prediction(red.inbox.find((m) => m.t === 'respawn').seq, (cmd) => later(() => red.send(cmd)));
  function receive(m) {
    if (m.t !== 's') return;
    c.st = m.st;
    c.snaps.push(m);
    c.shots.sync(m.r, m.st, red.id, 0);
    if (m.self.ack) c.prediction.reconcile(c.kart, m.self, [], true);
    for (const e of m.e) if (e.k === 'explode' || e.k === 'spark') c.ends.push({ ...e, drawn: c.shots.ended(e, red.id), at: now });
  }
  // Everything the server has sent sets out for red's browser now. Nobody reads blue's.
  const deliver = () => { for (const m of red.take()) later(() => receive(m)); blue.take(); };
  deliver();
  // Clock on screen: the newest snapshot, aged by the time since it was sent and received
  c.clock = () => now - ONE_WAY;
  let seq = 0, tag = 0, press = 0, pickup = me.pickupId;
  c.send = (d) => { const m = { t: 'fire', d, s: ++seq, w: pickup, i: c.prediction.sequence, v: c.clock() }; if (d) { press = seq; tag = 0; } later(() => red.send(m)); };
  c.launch = (kind, s) => c.shots.launch(kind, s, press * 64 + ++tag, 0, c.clock());
  let tickAt = now, acc = 0;
  // Frame by frame. The server ticks at its own times in between.
  c.run = async (ms) => {
    for (const end = now + ms; now < end;) {
      const frame = now + FRAME;
      for (; tickAt <= frame; tickAt += TICK_MS) { now = tickAt; await table.step(); deliver(); }
      now = frame;
      wire.sort((a, b) => a.at - b.at);
      while (wire.length && wire[0].at <= now) wire.shift().run();
      for (acc += FRAME; acc >= TICK_MS; acc -= TICK_MS) c.prediction.advance(c.kart, c.input, []);
      c.prediction.flush();
      const old = c.snaps.findLast((m) => m.st <= c.clock() - VIEW_DELAY_MS);
      const foes = old ? old.p.filter((p) => p[0] === blue.id && p[6] & 1).map(([id, x, y, z, yaw]) => ({ id, x, y, z, yaw })) : [];
      const me = { ...c.kart, id: red.id };
      for (const h of c.shots.frame(c.clock(), FRAME / 1000, me, foes, c.prediction.lead(c.clock() - c.st))) c.hits.push({ ...h, at: now });
      await c.each?.();
    }
  };
  // What the server holds, read behind the connection's back
  const truth = (seat) => table.driver(seat);
  const give = async (weapon) => { pickup = (await table.lab({ op: 'give', id: red.id, weapon }, { op: 'driver', id: red.id }))[1].pickupId; };
  // Moves a kart on the server, keeping everything else about it
  const move = async (seat, change) => {
    const { alive, kart } = await truth(seat);
    if (alive) await table.lab({ op: 'put', id: seat.id, kart: { ...kart, ...change(kart) } });
  };
  // A shot of blue's that nobody steers: its gunner joins, fires from where the shot starts
  // and is gone, so the shot is judged against where karts are now, like a bot's.
  const enemyShot = async (kind, at, v) => {
    const gunner = await table.join(t, 'gunner', 'blue');
    await table.lab({ op: 'put', id: gunner.id, kart: newKart(at[0], 0, at[2], 0) }, { op: 'shoot', id: gunner.id, kind, at, v }, { op: 'remove', id: gunner.id });
  };
  const shots = async () => (await table.lab({ op: 'shots' }))[0];
  return { red, blue, c, now: () => now, truth, give, move, enemyShot, shots };
}

test('a lob thrown at full speed over a 266 ms connection leaves the kart at once and matches the server', { skip: ARENA !== 'showdown' && 'flies off the island' }, async (t) => {
  const { c, now, give, shots } = await connect(t);
  await give('sticky');
  c.input = { throttle: 1, steer: 0.4 };
  await c.run(900);
  c.send(1);
  const from = now();
  await c.run(300);
  const s = lobLaunch(c.kart, chargePower((now() - from) / 1000, 'sticky'), 'sticky');
  const landing = lobPath(c.kart, chargePower((now() - from) / 1000, 'sticky'), 'sticky').at(-1);
  c.send(0);
  c.launch('sticky', s);
  await c.run(FRAME);
  const [shot] = c.shots.visible();
  assert.ok(Math.hypot(shot.draw.x - s.x, shot.draw.z - s.z) < 2, 'on screen the next frame, at the muzzle');
  let last = shot.draw, jump = 0;
  c.each = () => {
    const [v] = c.shots.visible();
    if (!v) return;
    jump = Math.max(jump, Math.hypot(v.draw.x - last.x, v.draw.z - last.z) - Math.hypot(s.vx, s.vz) * FRAME / 1000);
    last = v.draw;
  };
  await c.run(1100);
  assert.equal(c.shots.visible().length, 1, 'one bomb, not a copy of each');
  assert.equal(c.shots.visible()[0].ghost, false, 'handed over to the server');
  assert.ok(jump < 0.6, 'smooth hand-over: ' + jump);
  const [real] = await shots();
  assert.ok(Math.hypot(real.x - landing[0], real.z - landing[2]) < 1.5, 'lands where the preview showed');
});

test('a Nuke hits a crossing kart on screen and on the server, with a single explosion', async (t) => {
  const { red, blue, c, now, truth, give, move } = await connect(t);
  await give('heavy');
  await c.run(500);
  const at = (await truth(red)).kart;
  await move(blue, () => ({ x: at.x + 22, z: at.z - 6 }));
  c.each = () => move(blue, (k) => ({ z: k.z + 12 * FRAME / 1000 })); // about 0.5 s to cross 6 units
  await c.run(200);
  c.send(1);
  for (const s of shotLaunch(c.kart, 'heavy')) c.launch('heavy', s);
  const fired = now();
  await c.run(900);
  // Either side may get there first. The player must see one explosion, on time.
  const booms = c.ends.filter((e) => e.k === 'explode' && e.i);
  const seen = [...c.hits.map((h) => h.at), ...booms.filter((e) => !e.drawn).map((e) => e.at)];
  assert.equal(seen.length, 1);
  assert.equal((await truth(blue)).alive, false, 'the server agrees with the screen');
  const flight = (22 - 2.4 - PROJ.heavy.r) / PROJ.heavy.speed * 1000;
  assert.ok(Math.abs(seen[0] - fired - flight) < 60, `on contact, not a round trip later: ${seen[0] - fired} vs ${flight}`);
  assert.ok(booms[0].at - fired - flight < 80, 'and the kill is confirmed with it');
});

test('an enemy rocket is seen hitting a moving kart where it is drawn, before the server reports it', async (t) => {
  const { red, c, truth, enemyShot } = await connect(t);
  c.input = { throttle: 1, steer: 0 };
  await c.run(700);
  const k = (await truth(red)).kart;
  await enemyShot('rocket', [k.x + 34, k.y + 0.9, k.z], [-PROJ.rocket.speed, 0, 0]);
  await c.run(900);
  assert.equal(c.hits.length, 1);
  assert.equal(c.hits[0].victim, red.id);
  assert.ok((await truth(red)).hp < 100);
  const boom = c.ends.find((e) => e.k === 'explode');
  assert.ok(boom.drawn && boom.at - c.hits[0].at > 150, 'shown early: ' + (boom.at - c.hits[0].at));
});

test('enemy shots crossing a moving kart are drawn hitting only when the server agrees', { skip: ARENA !== 'showdown' && 'needs open ground' }, async (t) => {
  let hits = 0, early = 0, wrong = 0;
  for (const kind of ['rocket', 'sticky', 'shell', 'heavy']) for (let i = 0; i < 14; i++) {
    const { red, blue, c, truth, move, enemyShot } = await connect(t);
    await move(blue, (k) => ({ z: k.z + 18 }));
    c.input = { throttle: 1, steer: 0 };
    await c.run(600);
    const k = (await truth(red)).kart, time = 0.6, vz = -30, end = { ...k };
    for (let n = 0; n < Math.round(time / STEP); n++) stepKart(end, c.input, STEP);
    const aim = end.x + (i - 6.5) * 0.9;
    const g = PROJ[kind].grav;
    // Crosses the kart's path from the side, a little early or late each time
    await move(blue, () => ({ x: aim }));
    await enemyShot(kind, [aim, 0.9, k.z - vz * time], [0, g * time / 2, vz]);
    await c.run(1000);
    const { hp } = await truth(red);
    const real = hp < 100 && c.ends.some((e) => e.k === 'explode');
    if (hp <= 100 - PROJ[kind].dmg) hits++;
    if (c.hits.some((h) => h.victim === red.id)) real ? early++ : wrong++;
  }
  assert.ok(hits > 15, 'enough real hits to judge: ' + hits);
  // Some of the hits are cannonballs that land right beside the kart and kill it without touching it
  assert.ok(early > hits * 0.65, `most are shown early: ${early} of ${hits}`);
  assert.equal(wrong, 0, 'false explosions: ' + wrong);
});

test('a refused shot disappears, and a claimed launch time cannot buy more than the limit', async (t) => {
  const { red, c, now, truth, give, shots } = await connect(t);
  await c.run(300);
  c.send(1); // no weapon
  for (const s of shotLaunch(c.kart, 'heavy')) c.launch('heavy', { ...s, vx: 0.1 });
  await c.run(1400);
  assert.equal(c.shots.visible().length, 0);
  await give('heavy');
  const { kart: { x }, pickupId } = await truth(red);
  red.send({ t: 'fire', d: 1, s: 99, w: pickupId, v: now() - 1e6 });
  const [shot] = await shots();
  assert.ok(shot.x - x < 2.4 + PROJ.heavy.speed * 0.3 + 0.1);
});

test('a moving kart passes its speed on to what it throws', () => {
  const still = newKart(0, 0, 0, 0), moving = { ...still, vz: 24, speed: 24 };
  for (const power of [0, 0.5, 1]) {
    assert.ok(Math.abs(lobLaunch(moving, power).vz - lobLaunch(still, power).vz - 24) < 1e-9);
    assert.ok(lobLaunch(moving, power).vz > 24, 'never outrun');
  }
  assert.equal(shotLaunch(moving, 'heavy')[0].vz, PROJ.heavy.speed + 24);
});
