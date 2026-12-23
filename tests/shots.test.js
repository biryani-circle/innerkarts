// The browser's prediction and the server's simulation, joined by a slow connection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../server/game.js';
import { ARENA } from '../shared/map.js';
import { newKart, stepKart } from '../shared/physics.js';
import { WEAPONS, PROJ, VIEW_DELAY_MS, lobLaunch, shotLaunch, chargePower, lobPath } from '../shared/weapons.js';
import { Prediction } from '../public/js/prediction.js';
import { Shots } from '../public/js/shots.js';
import { STEP, TICK_MS } from '../shared/net.js';

const FRAME = 1000 / 60, ONE_WAY = 133;

function connect(t) {
  let now = 1e9;
  const real = Date.now;
  Date.now = () => now;
  t.after(() => { Date.now = real; });
  const game = new Game({ bots: false });
  const wire = []; // { at, run }
  const later = (run) => wire.push({ at: now + ONE_WAY, run });
  const c = { shots: new Shots(), hits: [], ends: [], snaps: [], input: { throttle: 0, steer: 0 }, st: 0 };
  const red = game.addHuman({ readyState: 1, send: (text) => { const m = JSON.parse(text); later(() => receive(m)); } }, 'red', 'red');
  const blue = game.addHuman(null, 'blue', 'blue');
  red.shieldUntil = blue.shieldUntil = 0;
  const [x, z] = ARENA === 'showdown' ? [75, 28] : [62, 0]; // open ground on both maps
  red.kart = newKart(x, 0, z, Math.PI / 2);
  blue.kart = newKart(x + 30, 0, z, 0);
  game.boxes = [];
  c.kart = { ...red.kart };
  c.prediction = new Prediction(red.spawnSeq, (cmd) => later(() => game.onMessage(red, cmd)));
  function receive(m) {
    if (m.t !== 's') return;
    c.st = m.st;
    c.snaps.push(m);
    c.shots.sync(m.r, m.st, red.id, 0);
    if (m.self.ack) c.prediction.reconcile(c.kart, m.self, [], true);
    for (const e of m.e) if (e.k === 'explode' || e.k === 'spark') c.ends.push({ ...e, drawn: c.shots.ended(e, red.id), at: now });
  }
  // Clock on screen: the newest snapshot, aged by the time since it was sent and received
  c.clock = () => now - ONE_WAY;
  let seq = 0, tag = 0, press = 0;
  c.send = (d) => { const m = { t: 'fire', d, s: ++seq, w: red.pickupId, i: c.prediction.sequence, v: c.clock() }; if (d) { press = seq; tag = 0; } later(() => game.onMessage(red, m)); };
  c.launch = (kind, s) => c.shots.launch(kind, s, press * 64 + ++tag, 0, c.clock());
  let tickAt = now, acc = 0;
  // Frame by frame. The server ticks at its own times in between.
  c.run = (ms) => {
    for (const end = now + ms; now < end;) {
      const frame = now + FRAME;
      for (; tickAt <= frame; tickAt += TICK_MS) { now = tickAt; game.tick(); }
      now = frame;
      wire.sort((a, b) => a.at - b.at);
      while (wire.length && wire[0].at <= now) wire.shift().run();
      for (acc += FRAME; acc >= TICK_MS; acc -= TICK_MS) c.prediction.advance(c.kart, c.input, []);
      c.prediction.flush();
      const old = c.snaps.findLast((m) => m.st <= c.clock() - VIEW_DELAY_MS);
      const foes = old ? old.p.filter((p) => p[0] === blue.id && p[6] & 1).map(([id, x, y, z, yaw]) => ({ id, x, y, z, yaw })) : [];
      const me = { ...c.kart, id: red.id };
      for (const h of c.shots.frame(c.clock(), FRAME / 1000, me, foes, c.prediction.lead(c.clock() - c.st))) c.hits.push({ ...h, at: now });
      c.each?.();
    }
  };
  return { game, red, blue, c, now: () => now };
}

test('a lob thrown at full speed over a 266 ms connection leaves the kart at once and matches the server', { skip: ARENA !== 'showdown' && 'flies off the island' }, (t) => {
  const { game, red, c, now } = connect(t);
  game.giveWeapon(red, 'sticky');
  c.input = { throttle: 1, steer: 0.4 };
  c.run(900);
  c.send(1);
  const from = now();
  c.run(300);
  const s = lobLaunch(c.kart, chargePower((now() - from) / 1000, 'sticky'));
  const landing = lobPath(c.kart, chargePower((now() - from) / 1000, 'sticky')).at(-1);
  c.send(0);
  c.launch('sticky', s);
  c.run(FRAME);
  const [shot] = c.shots.visible();
  assert.ok(Math.hypot(shot.draw.x - s.x, shot.draw.z - s.z) < 2, 'on screen the next frame, at the muzzle');
  let last = shot.draw, jump = 0;
  c.each = () => {
    const [v] = c.shots.visible();
    if (!v) return;
    jump = Math.max(jump, Math.hypot(v.draw.x - last.x, v.draw.z - last.z) - Math.hypot(s.vx, s.vz) * FRAME / 1000);
    last = v.draw;
  };
  c.run(1100);
  assert.equal(c.shots.visible().length, 1, 'one bomb, not a copy of each');
  assert.equal(c.shots.visible()[0].ghost, false, 'handed over to the server');
  assert.ok(jump < 0.6, 'smooth hand-over: ' + jump);
  const real = game.projectiles[0];
  assert.ok(Math.hypot(real.x - landing[0], real.z - landing[2]) < 1.5, 'lands where the preview showed');
});

test('a Nuke hits a crossing kart on screen and on the server, with a single explosion', (t) => {
  const { game, red, blue, c, now } = connect(t);
  game.giveWeapon(red, 'heavy');
  c.run(500);
  Object.assign(blue.kart, { x: red.kart.x + 22, z: red.kart.z - 6 });
  const move = () => { if (blue.alive) blue.kart.z += 12 * FRAME / 1000; }; // about 0.5 s to cross 6 units
  c.each = move;
  c.run(200);
  c.send(1);
  for (const s of shotLaunch(c.kart, 'heavy')) c.launch('heavy', s);
  const fired = now();
  c.run(900);
  // Either side may get there first. The player must see one explosion, on time.
  const booms = c.ends.filter((e) => e.k === 'explode' && e.i);
  const seen = [...c.hits.map((h) => h.at), ...booms.filter((e) => !e.drawn).map((e) => e.at)];
  assert.equal(seen.length, 1);
  assert.equal(blue.alive, false, 'the server agrees with the screen');
  const flight = (22 - 2.4 - PROJ.heavy.r) / PROJ.heavy.speed * 1000;
  assert.ok(Math.abs(seen[0] - fired - flight) < 60, `on contact, not a round trip later: ${seen[0] - fired} vs ${flight}`);
  assert.ok(booms[0].at - fired - flight < 80, 'and the kill is confirmed with it');
});

test('an enemy rocket is seen hitting a moving kart where it is drawn, before the server reports it', (t) => {
  const { game, red, blue, c } = connect(t);
  c.input = { throttle: 1, steer: 0 };
  c.run(700);
  const k = red.kart;
  game.spawnProj(blue, 'rocket', k.x + 34, k.y + 0.9, k.z, -PROJ.rocket.speed, 0, 0);
  game.projectiles[0].owner = 0; // judged in the present, like a bot's shot
  c.run(900);
  assert.equal(c.hits.length, 1);
  assert.equal(c.hits[0].victim, red.id);
  assert.ok(red.hp < 100);
  const boom = c.ends.find((e) => e.k === 'explode');
  assert.ok(boom.drawn && boom.at - c.hits[0].at > 150, 'shown early: ' + (boom.at - c.hits[0].at));
});

test('enemy shots crossing a moving kart are drawn hitting only when the server agrees', { skip: ARENA !== 'showdown' && 'needs open ground' }, (t) => {
  let hits = 0, early = 0, wrong = 0;
  for (const kind of ['rocket', 'sticky', 'shell', 'heavy']) for (let i = 0; i < 14; i++) {
    const { game, red, blue, c } = connect(t);
    blue.kart.z += 18;
    c.input = { throttle: 1, steer: 0 };
    c.run(600);
    const k = red.kart, time = 0.6, vz = -30, end = { ...k };
    for (let n = 0; n < Math.round(time / STEP); n++) stepKart(end, c.input, STEP);
    const aim = end.x + (i - 6.5) * 0.9;
    const g = PROJ[kind].grav;
    // Crosses the kart's path from the side, a little early or late each time
    blue.kart.x = aim;
    game.spawnProj(blue, kind, aim, 0.9, k.z - vz * time, 0, g * time / 2, vz);
    game.projectiles[0].owner = 0;
    c.run(1000);
    const real = red.hp < 100 && c.ends.some((e) => e.k === 'explode');
    if (red.hp <= 100 - PROJ[kind].dmg) hits++;
    if (c.hits.some((h) => h.victim === red.id)) real ? early++ : wrong++;
  }
  assert.ok(hits > 15, 'enough real hits to judge: ' + hits);
  assert.ok(early > hits * 0.7, `most are shown early: ${early} of ${hits}`);
  assert.equal(wrong, 0, 'false explosions: ' + wrong);
});

test('a refused shot disappears, and a claimed launch time cannot buy more than the limit', (t) => {
  const { game, red, c, now } = connect(t);
  c.run(300);
  c.send(1); // no weapon
  for (const s of shotLaunch(c.kart, 'heavy')) c.launch('heavy', { ...s, vx: 0.1 });
  c.run(1400);
  assert.equal(c.shots.visible().length, 0);
  game.giveWeapon(red, 'heavy');
  const x = red.kart.x;
  game.onMessage(red, { t: 'fire', d: 1, s: 99, w: red.pickupId, v: now() - 1e6 });
  assert.ok(game.projectiles[0].x - x < 2.4 + PROJ.heavy.speed * 0.3 + 0.1);
});

test('a moving kart passes its speed on to what it throws', () => {
  const still = newKart(0, 0, 0, 0), moving = { ...still, vz: 24, speed: 24 };
  for (const power of [0, 0.5, 1]) {
    assert.ok(Math.abs(lobLaunch(moving, power).vz - lobLaunch(still, power).vz - 24) < 1e-9);
    assert.ok(lobLaunch(moving, power).vz > 24, 'never outrun');
  }
  assert.equal(shotLaunch(moving, 'heavy')[0].vz, PROJ.heavy.speed + 24);
  assert.ok(WEAPONS.sticky.autoAt);
});
