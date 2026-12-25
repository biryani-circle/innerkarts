// The Molotov's fire and the Power Punch
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Game } from '../server/game.js';
import { newKart, stepKart, punchKart, punchSpin, collideKarts, crashDamage, onRamp, PUNCH_SPEED } from '../shared/physics.js';
import { ARENA, groundAt, blocked, solidAt, KILL_Y } from '../shared/map.js';
import { PROJ, chargePower, WEAPONS, FIRE, STICKY, PUNCH, KART_LENGTH, STRIKE, inFire, burnRate, punchHits, gloveAt, lobLaunch, GUN, MAX_HP } from '../shared/weapons.js';

const [X, Z] = ARENA === 'showdown' ? [75, 28] : [62, 0], EAST = Math.PI / 2;
function game(t) {
  let now = 1e9;
  t.mock.method(Date, 'now', () => now);
  const g = new Game({ bots: false, countdownSeconds: 0 });
  const join = (team) => {
    const inbox = [];
    return Object.assign(g.addHuman({ readyState: 1, send: (text) => inbox.push(JSON.parse(text)) }, team, team), { inbox, shieldUntil: 0 });
  };
  const red = join('red'), blue = join('blue');
  red.kart = newKart(X, 0, Z, EAST);
  blue.kart = newKart(X, 0, Z, EAST);
  g.boxes = [];
  let s = 0;
  const tick = (n = 1, throttle = 0) => {
    for (let i = 0; i < n; i++) {
      now += 1000 / 30;
      if (blue.alive) g.onMessage(blue, { t: 'input', q: blue.spawnSeq, s: ++s, throttle, steer: 0 });
      g.tick();
    }
  };
  const fire = (over = {}) => g.fires.push({ id: g.nextId++, owner: red.id, team: 'red', x: X, y: 0, z: Z, until: now + FIRE.ms, ...over });
  const drive = (dx, speed) => { blue.kart = Object.assign(newKart(X + dx, 0, Z, EAST), { speed, vx: speed }); };
  return { g, red, blue, tick, fire, drive, now: () => now };
}

test('the new weapons are in loot boxes, the Power Punch twice as likely as the other uncommon ones', () => {
  for (const w of ['molotov', 'powerpunch']) assert.ok(new Game({ bots: false }).itemPool.includes(w));
  assert.ok(WEAPONS.molotov.weight === WEAPONS.sticky.weight && WEAPONS.powerpunch.weight === 2 * WEAPONS.sticky.weight);
});

test('a thrown Molotov burns where it breaks, 43% longer than a Lob-Grenuke lies there', (t) => {
  const { g, red, blue, tick, now } = game(t);
  assert.equal(FIRE.ms, Math.round((STICKY.quietMs + STICKY.fuseMs) * 1.43));
  red.kart = newKart(X - 10, 0, Z, EAST);
  blue.kart = newKart(X, 0, Z + 30, 0);
  g.giveWeapon(red, 'molotov');
  red.weaponAt = 0;
  g.onMessage(red, { t: 'fire', d: 1, s: 1, w: red.pickupId });
  tick(2);
  g.onMessage(red, { t: 'fire', d: 0, s: 2, w: red.pickupId });
  for (let i = 0; i < 90 && !g.fires.length; i++) tick();
  assert.equal(g.fires.length, 1);
  assert.ok(g.fires[0].x > X - 10);
  assert.equal(blue.inbox.filter((m) => m.t === 's').at(-1).h.length, 1);
  const from = now();
  while (g.fires.length) tick();
  assert.ok(Math.abs(now() - from - FIRE.ms) < 70);
});

test('standing in fire hurts faster and faster until it kills', (t) => {
  const { red, blue, tick, fire, now } = game(t);
  fire();
  const from = now(), hits = [];
  for (let hp = 100; blue.alive && hits.length < 20;) {
    tick();
    if (blue.hp !== hp) { hits.push(now() - from); if (blue.alive) assert.equal(hp - blue.hp, 20); hp = blue.hp; }
  }
  assert.equal(hits.length, 5);
  assert.ok(hits[1] - hits[0] > 1.8 * (hits[4] - hits[3]));
  assert.ok(hits[4] > 2350 && hits[4] < 2550, `${hits[4]}`);
  assert.equal(red.kills, 1);
});

test('leaving the fire saves you, heading for its middle does not', (t) => {
  const { blue, tick, fire, drive } = game(t);
  fire();
  drive(0, 0);
  tick(9);
  tick(90, 1);
  assert.ok(blue.alive && blue.hp < 100 && blue.hp >= 20, `leaving: ${blue.hp}`);
  drive(-14, 24);
  blue.hp = 100;
  tick(45, 1); // on Stormspire something in the middle slows it
  assert.equal(blue.alive, false);
});

test('a kart that got out burns on: once after a touch, three times at most, always 6 or 7', (t) => {
  const { g, red, blue, tick, fire, now } = game(t);
  const burnt = (ticksInside) => {
    fire();
    blue.kart = newKart(X, 0, Z, EAST); blue.hp = 100; blue.burn = null;
    tick(ticksInside);
    g.fires = [];
    const hits = [];
    for (let i = 0, hp = blue.hp; i < 90; i++) {
      tick();
      if (i === 0) assert.ok(blue.inbox.filter((m) => m.t === 's').at(-1).p.some((r) => r[0] === blue.id && r.some((v) => v & 256)), 'seen burning');
      if (blue.hp !== hp) { assert.ok([6, 7].includes(hp - blue.hp)); hits.push(now()); hp = blue.hp; }
    }
    return hits;
  };
  assert.equal(burnt(2).length, 1);
  assert.equal(burnt(14).length, 2);
  const long = burnt(40);
  assert.equal(long.length, 3);
  assert.ok(Math.abs((long[2] - long[1]) - (long[1] - long[0])) < 40, 'a steady pace');
  // It can finish a kart off, and the thrower gets the wreck
  fire();
  blue.burn = null;
  tick(2);
  g.fires = [];
  blue.hp = 5;
  tick(20);
  assert.equal(blue.alive, false);
  assert.equal(red.kills, 1);
});

test('two fires burn twice as fast, a bunch of small ones like one, they spare friends, and stop at a jump or an invincible kart', (t) => {
  const { g, blue, tick, fire } = game(t);
  const kill = (...fires) => {
    g.fires = [];
    Object.assign(blue, { alive: true, hp: 100, burn: null, shieldUntil: 0, kart: newKart(X, 0, Z, EAST) });
    for (const f of fires) fire(f);
    let n = 0;
    while (blue.alive && n < 200) { tick(); n++; }
    return n / 30;
  };
  const one = kill({}), two = kill({}, { x: X + 1 }), three = kill({}, { x: X + 1 }, { x: X - 1 });
  assert.ok(Math.abs(two - one / 2) < 0.1 && Math.abs(three - one / 3) < 0.1, `${one} ${two} ${three}`);
  assert.equal(kill({ size: 0.5 }, { size: 0.5 }, { size: 0.5 }), one);
  g.fires = [];
  Object.assign(blue, { alive: true, shieldUntil: 0, kart: newKart(X, 0, Z, EAST) });
  blue.burn = null;
  blue.hp = 100;
  g.fires = [];
  fire({ team: 'blue' });
  tick(30);
  assert.equal(blue.hp, 100);
  g.fires = [];
  fire();
  g.giveWeapon(blue, 'shield');
  g.press(blue);
  tick(30);
  assert.equal(blue.hp, 100);
  const f = g.fires[0];
  assert.equal(inFire(f, blue.kart), true);
  assert.equal(inFire(f, { ...blue.kart, y: 2.5 }), false);
  assert.equal(inFire(f, { ...blue.kart, x: X + FIRE.radius + 1 }), false);
});

test('a punch reaches 3.53 kart lengths past the nose, straight ahead only', () => {
  const k = newKart(X, 0, Z, EAST), nose = KART_LENGTH / 2;
  const at = (dx, dz = 0) => punchHits(k, newKart(X + dx, 0, Z + dz, EAST));
  assert.ok(Math.abs(PUNCH.reach - 3.53 * KART_LENGTH) < 1e-9);
  assert.equal(at(2 * nose + PUNCH.reach - 0.3), true); // gap between nose and tail just inside
  assert.equal(at(2 * nose + PUNCH.reach + 0.5), false);
  assert.equal(at(8, 2.6), true); // as wide as the glove
  assert.equal(at(8, 3), false);
  assert.equal(at(0, 2.6), false, 'alongside');
  assert.equal(at(5, 4), false);
  assert.equal(at(-5), false);
});

test('a punched kart flies far, takes no damage in the open, and its own screen agrees', (t) => {
  const { g, red, blue, tick, now } = game(t);
  blue.kart = newKart(X + 7, 0, Z, 0);
  const mine = { ...blue.kart };
  tick(3);
  g.giveWeapon(red, 'powerpunch');
  g.press(red);
  assert.equal(red.weapon, null);
  for (let i = 0; i < 4 && !blue.kart.slideT; i++) g.updateGlove(red, now() + i * 33);
  const m = blue.inbox.find((x) => x.t === 'punch');
  assert.ok(m);
  assert.equal(blue.lastAttacker, red.id);
  assert.equal(g.events.find((e) => e.k === 'slam').v, blue.id);
  Object.assign(mine, blue.kart);
  punchKart(mine, m.yaw, m.spin);
  for (const key of ['spin', 'vx', 'vy', 'vz', 'slideT']) assert.equal(mine[key], blue.kart[key]);
  const from = { ...blue.kart }, k = blue.kart;
  for (let i = 0; i < 120; i++) stepKart(k, { throttle: 0, steer: 0 }, 1 / 60);
  const flown = Math.hypot(k.x - from.x, k.z - from.z);
  assert.ok(k.y < KILL_Y || flown > 20, `${flown}`);
  assert.equal(blue.hp, 100);
});

test('no punch on friends or on invincible karts', (t) => {
  const { g, red, blue, now } = game(t);
  const punch = () => { g.events = []; g.punch(red, now()); for (let ms = 33; red.glove; ms += 33) g.updateGlove(red, now() + ms); return g.events.filter((e) => e.k === 'slam').length; };
  blue.kart = newKart(X + 7, 0, Z, 0); blue.trail = [];
  blue.shieldUntil = now() + 1000;
  assert.equal(punch(), 0);
  blue.shieldUntil = 0; blue.team = 'red';
  assert.equal(punch(), 0);
  blue.team = 'blue';
  assert.equal(punch(), 1);
});

test('a wall between two karts stops the glove', () => {
  let walls = 0, open = 0;
  for (let x = -100; x < 100; x += 1.7) for (let z = -60; z < 60; z += 2.3) {
    const y = groundAt(x, z, 200), far = groundAt(x + 7, z, y + 0.5);
    if (y === -Infinity || Math.abs(far - y) > 0.1 || blocked(x, z, y) || blocked(x + 7, z, y)) continue;
    let solid = false;
    for (let d = 1; d < 6; d += 0.25) solid ||= solidAt(x + d, y + 0.9, z);
    if (solid) walls++; else open++;
    assert.equal(punchHits(newKart(x, y, z, EAST), newKart(x + 7, y, z, EAST)), !solid, `${x},${z}`);
  }
  assert.ok(open > 100, `${open} open, ${walls} walls`);
  if (ARENA === 'showdown') assert.ok(walls > 0);
});

test('walls stop a punched kart, open edges do not', () => {
  let seed = 5, fell = 0, wall = 0;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let n = 0; n < 600;) {
    const x = (rnd() - 0.5) * 220, z = (rnd() - 0.5) * 120, y = groundAt(x, z, 200), yaw = rnd() * 6.283;
    if (y === -Infinity || y > 20 || blocked(x, z, y)) continue;
    n++;
    const k = newKart(x, y, z, yaw);
    punchKart(k, yaw);
    for (let i = 0; i < 240 && k.y >= KILL_Y; i++) stepKart(k, { throttle: 0, steer: 0 }, 1 / 60);
    if (k.y < KILL_Y) { fell++; continue; }
    assert.ok(!blocked(k.x, k.z, k.y, k.yaw), 'never inside a wall');
    if (Math.hypot(k.x - x, k.z - z) < 15) wall++;
  }
  assert.ok(wall > 0 && fell > 0, `${wall} stopped, ${fell} fell`);
});

test('E puts a static enemy half a kart length ahead, for the super user only', (t) => {
  const { g, red, blue, tick } = game(t);
  const dummies = () => [...g.players.values()].filter((p) => p.dummy);
  blue.kart = newKart(X - 12, 0, Z, 0);
  g.onMessage(blue, { t: 'dummy' });
  g.onMessage(red, { t: 'dummy' });
  assert.equal(dummies().length, 0);
  red.superUser = true;
  g.onMessage(red, { t: 'dummy' });
  const [d] = dummies();
  assert.equal(d.team, 'blue');
  assert.ok(Math.abs(d.kart.x - red.kart.x - KART_LENGTH - 0.5 * KART_LENGTH) < 1e-9); // bumper to bumper
  tick(60);
  assert.ok(Math.hypot(d.kart.x - X - 1.5 * KART_LENGTH, d.kart.z - Z) < 0.1, 'stands still');
  assert.ok(d.alive && !d.weapon);
  // Again: the next one lines up behind the first, and nobody disappears
  g.onMessage(red, { t: 'dummy', k: 'still' });
  assert.equal(dummies().length, 2);
  assert.ok(dummies()[1].kart.x - d.kart.x > KART_LENGTH);
  g.removePlayer(dummies()[1].id, true);
  // It can be punched and wrecked, and is then gone for good
  g.giveWeapon(red, 'powerpunch');
  g.press(red);
  tick(4);
  const e = dummies()[0];
  assert.ok(e.kart.slideT > 0);
  g.kill(e, red, 'rocket');
  assert.equal(red.kills, 1);
  tick(150);
  assert.equal(dummies().length, 0);
  // Never more than eight, and none left behind by a super user who quits
  for (let i = 0; i < 12; i++) { red.kart = newKart(X - 8, 0, Z, i * 0.52); g.onMessage(red, { t: 'dummy' }); }
  assert.ok(dummies().length > 2 && dummies().length <= 8, `${dummies().length}`);
  g.removePlayer(red.id);
  assert.equal(dummies().length, 0);
});

test('static enemies do not take a bot\'s seat or confuse the bots', (t) => {
  let now = 1e9;
  t.mock.method(Date, 'now', () => now);
  const g = new Game({ teamSize: 3, countdownSeconds: 0 }), p = g.addHuman(null, 'p', 'red');
  p.superUser = true;
  const bots = () => [...g.players.values()].filter((o) => o.bot && !o.dummy).length, before = bots();
  p.kart = newKart(X, 0, Z, EAST);
  g.onMessage(p, { t: 'dummy' });
  g.balanceBots();
  for (let i = 0; i < 300; i++) { now += 1000 / 30; g.tick(); }
  assert.equal(bots(), before);
  g.resetMatch();
  assert.ok(![...g.players.values()].some((o) => o.dummy));
});

test('one enemy keeps its direction, another keeps bumping into the super user, unarmed', (t) => {
  const { g, red, blue, tick } = game(t);
  red.superUser = true;
  blue.kart = newKart(X - 40, groundAt(X - 40, Z, 1), Z, 0);
  const spawn = (k) => { g.onMessage(red, { t: 'dummy', k }); return [...g.players.values()].findLast((p) => p.dummy); };
  red.kart = newKart(X - 6, 0, Z, EAST);
  const d = spawn('drive'), from = d.kart.x;
  tick(12);
  d.kart.yaw += 0.6; // a knock
  tick(18);
  assert.ok(d.kart.x - from > 4 && Math.abs(Math.sin(d.kart.yaw) - 1) < 0.02, `${d.kart.x - from} ${d.kart.yaw}`);
  g.removePlayer(d.id, true);
  red.kart = newKart(X, 0, Z, EAST);
  const c = spawn('chase');
  red.kart.x -= 12; // it has to turn round
  let bumps = 0, near = false;
  const seen = new Set();
  for (let i = 0; i < 450; i++) {
    tick();
    const close = Math.hypot(c.kart.x - red.kart.x, c.kart.z - red.kart.z) < 5;
    if (close && !near && c.alive) bumps++;
    near = close;
    seen.add(c.weapon);
  }
  assert.ok(bumps >= 1, `${bumps}`); // later on it may slip off an edge like any other
  assert.deepEqual([...seen], [null]);
  assert.equal(red.hp, 100);
  // Any other word does nothing
  const n = g.players.size;
  for (const k of ['constructor', 'nope', 5]) g.onMessage(red, { t: 'dummy', k });
  assert.equal(g.players.size, n);
});

test('a super user can kick every bot, and they come back only when asked or when the super user leaves', (t) => {
  let now = 1e9;
  t.mock.method(Date, 'now', () => now);
  const g = new Game({ teamSize: 3, countdownSeconds: 0 }), p = g.addHuman(null, 'p', 'red'), q = g.addHuman(null, 'q', 'blue');
  const bots = () => [...g.players.values()].filter((o) => o.bot).length;
  const run = () => { for (let i = 0; i < 200; i++) { now += 1000 / 30; g.tick(); } };
  assert.equal(bots(), 4);
  g.onMessage(q, { t: 'bots' });
  assert.equal(bots(), 4, 'not for everyone');
  p.superUser = true;
  p.kart = newKart(X, 0, Z, EAST);
  g.onMessage(p, { t: 'dummy', k: 'chase' });
  g.onMessage(p, { t: 'bots' });
  assert.equal(bots(), 0);
  run();
  g.resetMatch();
  run();
  assert.equal(bots(), 0, 'they stay away');
  p.kart = newKart(X, 0, Z, EAST);
  g.onMessage(p, { t: 'dummy', k: 'still' });
  assert.equal(bots(), 1);
  g.onMessage(p, { t: 'bots' });
  assert.equal(bots(), 5, 'the usual four are back, the spawned one stays');
  g.onMessage(p, { t: 'bots' });
  assert.equal(bots(), 0);
  g.removePlayer(p.id);
  assert.equal(bots(), 5);
});

test('kicking the bots and spawning enemies never restarts the match', (t) => {
  let now = 1e9;
  t.mock.method(Date, 'now', () => now);
  const run = (g, seconds) => { for (let i = 0; i < seconds * 30; i++) { now += 1000 / 30; g.tick(); } };
  const dummies = (g) => [...g.players.values()].filter((o) => o.dummy).length;
  for (const bots of [true, false]) { // without bots a lone driver is still waiting for an opponent
    const g = new Game({ teamSize: 3, countdownSeconds: 3, bots }), p = g.addHuman(null, 'p', 'red');
    p.superUser = true;
    run(g, 4);
    assert.equal(g.phase, bots ? 'playing' : 'waiting');
    if (bots) g.onMessage(p, { t: 'bots' });
    run(g, 15); // longer than an empty team is put up with
    p.kart = newKart(X, 0, Z, EAST);
    const spawned = p.spawnSeq, phase = g.phase;
    g.onMessage(p, { t: 'dummy', k: 'still' });
    run(g, 15);
    assert.equal(g.phase, phase);
    assert.equal(p.spawnSeq, spawned, 'not sent back to base');
    assert.equal(dummies(g), 1);
    if (bots) { g.onMessage(p, { t: 'bots' }); run(g, 2); assert.equal(p.spawnSeq, spawned); }
  }
});

test('a punched kart rides up ramps instead of sinking in and jumping out sideways', () => {
  let seed = 9, checked = 0;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const fly = (x, y, z, yaw) => {
    const k = newKart(x, y, z, yaw);
    punchKart(k, yaw, rnd() * 4.8 - 2.4); // with any turn
    for (let i = 0; i < 120 && k.y >= KILL_Y; i++) {
      const from = { ...k };
      stepKart(k, { throttle: 0, steer: 0 }, 1 / 60);
      const far = Math.max(Math.hypot(from.vx, from.vz), Math.hypot(k.vx, k.vz)) / 60;
      if (from.slideT <= 0) break; // from here on it drives like any kart
      assert.ok(Math.hypot(k.x - from.x, k.z - from.z) < far + 1, `from ${x},${z} heading ${yaw}`);
    }
  };
  if (ARENA === 'showdown') fly(-211.69, groundAt(-211.69, 67.92, 5), 67.92, -2.51251); // where it was first seen
  while (checked < 1500) {
    const x = (rnd() - 0.5) * 440, z = (rnd() - 0.5) * 270, y = groundAt(x, z, 200), yaw = rnd() * 6.283;
    if (y === -Infinity || y > 20 || blocked(x, z, y, yaw)) continue;
    checked++;
    fly(x, y, z, yaw);
  }
});

test('a punched kart that hits or brushes a wall is not lifted by it', () => {
  // All over the arena and in every direction: only a ramp may carry it higher than the punch did
  let seed = 11, hits = 0;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let n = 0; n < 3000; n++) {
    const x = (rnd() - 0.5) * 440, z = (rnd() - 0.5) * 270, y = groundAt(x, z, 3), yaw = rnd() * 6.283;
    if (y === -Infinity || blocked(x, z, y, yaw)) continue;
    const k = newKart(x, y, z, yaw);
    punchKart(k, yaw, 0, 1, onRamp(k, yaw));
    for (let i = 0; i < 110; i++) {
      const { vy } = k;
      let hit = false;
      if (!k.slideT && Math.hypot(k.vx, k.vz) < 40) break; // back to a speed it could drive
      stepKart(k, { throttle: 0, steer: 0 }, 1 / 60, () => { hit = true; });
      hits += hit;
      if (k.slideT) assert.equal(k.climb, 0, `${n}/${i}: ${JSON.stringify(k)}`);
      if (hit && !k.grounded && !onRamp(k)) assert.ok(k.vy <= Math.max(0, vy) + 0.01, `${n}: ${vy} to ${k.vy} at ${k.x}, ${k.z}`);
    }
  }
  assert.ok(hits > 100, String(hits));
});

test('two karts pressed into a corner do not stay inside each other', { skip: ARENA !== 'showdown' }, () => {
  const a = newKart(-228.73, 0, -51.11, Math.PI), b = newKart(-227.91, 0, -50.48, Math.PI + 1.831);
  for (let i = 0; i < 60; i++) {
    for (const k of [a, b]) stepKart(k, { throttle: 0, steer: 0 }, 1 / 60);
    collideKarts(a, [b]);
    collideKarts(b, [a]);
  }
  assert.ok(Math.hypot(a.x - b.x, a.z - b.z) > 2.4, `${Math.hypot(a.x - b.x, a.z - b.z)}`);
  assert.ok(!blocked(a.x, a.z, a.y, a.yaw) && !blocked(b.x, b.z, b.y, b.yaw));
});

test('a punch turns a kart while it flies back, more the further from its middle it lands', () => {
  // In open space: from the first moment on, and done before the slide is
  const turns = (dx, yaw, steer = 0) => {
    const k = newKart(dx, 200, 0, yaw), at = [];
    punchKart(k, 0, punchSpin(newKart(0, 200, -6, 0), k));
    for (let i = 0; i < 90; i++) { stepKart(k, { throttle: 0, steer }, 1 / 60); at.push((k.yaw - yaw) * 180 / Math.PI); }
    return at;
  };
  for (const yaw of [0, EAST, 2, Math.PI]) {
    const [mid, near, far, end] = [0, 0.7, 1.4, 2.15].map((dx) => turns(dx, yaw).at(-1));
    assert.ok(mid > 55 && near > mid + 5 && far > near + 5 && end > far + 5 && end < 105.1, `${mid} ${near} ${far} ${end}`);
    assert.ok(turns(-1.4, yaw).at(-1) < -60, 'the other way on the other side');
    assert.ok(turns(9, yaw).at(-1) < 105.1);
    for (const steer of [-1, 1]) assert.equal(turns(0.7, yaw, steer)[40], turns(0.7, yaw)[40], 'steering does not cancel it');
  }
  const at = turns(2.15, 0);
  assert.ok(at[11] > 0.35 * at[89] && at[59] > 0.9 * at[89], `${at[11]} ${at[59]} ${at[89]}`);
});

test('a wall turns a punched kart by the end that hits it, and reverses a turn into the wall', { skip: ARENA !== 'stormspire' }, () => {
  // Thrown at the flat wall at z = 23
  const thrown = (yaw, spin = 0) => {
    const k = newKart(-97, 0, 13, yaw), turned = [];
    punchKart(k, 0, spin);
    for (let i = 0; i < 90; i++) { stepKart(k, { throttle: 0, steer: 0 }, 1 / 60); turned.push(k.yaw - yaw); }
    assert.ok(!blocked(k.x, k.z, k.y, k.yaw));
    return turned;
  };
  assert.ok(Math.abs(thrown(Math.PI).at(-1)) < 0.02, 'tail square on');
  assert.ok(Math.abs(thrown(EAST).at(-1)) < 0.02, 'flat on its side');
  // Tail first: the tail stays behind, so the nose comes round to the side it already leaned to
  const tail = thrown(EAST + 0.5).at(-1), nose = thrown(EAST - 0.5).at(-1);
  assert.ok(tail < -0.2 && nose > 0.2, `${tail} ${nose}`);
  const into = thrown(EAST + 0.3, 1.9), most = Math.max(...into);
  assert.ok(most > 0.1 && into.at(-1) < most - 0.4, `${most} ${into.at(-1)}`);
});

test('a Molotov is thrown exactly like a Lob Sentry, and a Lob-Grenuke flies the same arc 20% faster', () => {
  const k = newKart(X, 0, Z, 0);
  for (const power of [0, 0.5, 1]) {
    const other = lobLaunch(k, power, 'sentry'), quick = lobLaunch(k, power, 'sticky');
    assert.deepEqual(lobLaunch(k, power, 'molotov'), other);
    assert.ok(Math.abs(quick.time - 0.8 * other.time) < 1e-9);
    const at = (s, w, share) => { const t = s.time * share; return [s.x + s.vx * t, s.y + s.vy * t - PROJ[w].grav * t * t / 2, s.z + s.vz * t]; };
    for (const share of [0.25, 0.5, 0.75, 1]) at(quick, 'sticky', share).forEach((v, i) => assert.ok(Math.abs(v - at(other, 'sentry', share)[i]) < 1e-9));
  }
  for (const held of [0, 0.2, 0.5, 0.9]) assert.ok(Math.abs(chargePower(held / 0.85, 'molotov') - chargePower(held, 'sentry')) < 1e-9);
  assert.equal(PROJ.molotov.grav, PROJ.sentry.grav);
  assert.equal(STRIKE.delayMs, 150);
});

test('fire costs the same per unit driven, so only the length of the way through counts', { skip: ARENA !== 'showdown' }, (t) => {
  const { g, red, blue, tick, fire, now } = game(t), at = [90, -44]; // open, flat ground
  const pass = (off, yaw) => {
    const sy = Math.sin(yaw), cy = Math.cos(yaw);
    g.fires = [];
    fire({ x: at[0], z: at[1], until: now() + 9000 });
    red.kart = newKart(X, 0, Z, 0);
    blue.kart = Object.assign(newKart(at[0] - sy * 17 + cy * off, 0, at[1] - cy * 17 - sy * off, yaw), { speed: 24, vx: sy * 24, vz: cy * 24 });
    Object.assign(blue, { alive: true, hp: 100, burn: null, respawnAt: Infinity });
    tick(90, 1);
    return blue.alive ? blue.hp : 0;
  };
  for (const yaw of [0, EAST, Math.PI, -EAST]) for (const side of [1, -1]) {
    assert.equal(pass(0, yaw), 0, 'through the middle');
    assert.equal(pass(FIRE.radius * 0.5 * side, yaw), 0);
    assert.equal(pass(FIRE.radius * 0.75 * side, yaw), 0, 'three quarters of the way out');
    assert.equal(pass(FIRE.radius * 0.9 * side, yaw), 14, 'across the very edge');
    assert.ok(pass(FIRE.radius * 0.96 * side, yaw) >= 55, 'just clipping it');
  }
});

test('only a kart the fire landed on burns less on its way out, and only until it is out', (t) => {
  const { g, blue, tick, fire } = game(t);
  const f = { x: X, y: 0, z: Z }, out = { ...newKart(X + 5, 0, Z, EAST), vx: 24 }, inward = { ...out, vx: -24 };
  assert.ok(burnRate(f, out, true) < burnRate(f, out, false));
  assert.equal(burnRate(f, inward, true), burnRate(f, inward, false));
  assert.equal(burnRate(f, newKart(X, 0, Z, EAST), true), 1);
  fire();
  tick();
  assert.ok(g.fires[0].caught.has(blue.id));
  blue.kart = newKart(X, 0, Z + 14, 0);
  tick();
  blue.kart = newKart(X, 0, Z, EAST);
  tick();
  assert.ok(!g.fires[0].caught.has(blue.id), 'it came back by itself');
});

test('a punched kart knocks away the enemies it slams into, one after another, but nobody else', (t) => {
  const { g, red, blue, tick, now } = game(t);
  const more = [1, 2].map(() => Object.assign(g.addHuman({ readyState: 1, send() {} }, 'b', 'blue'), { shieldUntil: 0, team: 'blue' }));
  const mate = Object.assign(g.addHuman({ readyState: 1, send() {} }, 'r', 'red'), { shieldUntil: 0, team: 'red' });
  const [x, z] = ARENA === 'showdown' ? [82, -44] : [X, Z];
  const line = (gap, last = more[1]) => {
    for (const p of g.players.values()) Object.assign(p, { alive: true, hp: 1000, shieldUntil: 0, flight: null, lastAttacker: 0, trail: [], kart: newKart(x, 0, z + 40, 0) });
    red.kart = newKart(x - 8, 0, z, EAST);
    [blue, more[0], last].forEach((p, i) => { p.kart = newKart(x + gap * i, 0, z, EAST); });
    red.kart.yaw = EAST;
    g.punch(red, now());
  };
  for (const gap of [5, 7]) { // the first of these is hit in passing, below the flying kart
    line(gap);
    const top = [0, 0, 0];
    for (let i = 0; i < 20; i++) { tick(); [blue, ...more].forEach((p, n) => { top[n] = Math.max(top[n], Math.hypot(p.kart.vx, p.kart.vz)); }); }
    assert.ok(top[0] > 60 && top[1] > 30 && top[2] > 20, `${gap}: ${top.map(Math.round)}`);
    for (const p of more) assert.equal(p.lastAttacker, red.id);
    for (const p of [blue, ...more]) assert.ok(p.hp < 1000, 'the crash hurts both');
  }
  // The puncher's own team and an invincible kart are only bumped
  line(7, mate);
  more[0].shieldUntil = now() + 5000;
  tick(20);
  assert.equal(mate.lastAttacker, 0);
  assert.equal(more[0].lastAttacker, 0);
  assert.equal(more[0].kart.slideT, 0);
  assert.equal(mate.hp, 1000);
});

test('bots throw the Molotov and punch whoever is in front of them', (t) => {
  let now = 1e9;
  t.mock.method(Date, 'now', () => now);
  const [x, z] = ARENA === 'showdown' ? [90, -44] : [X, Z];
  for (const [w, gap] of [['powerpunch', 8], ['molotov', 9]]) {
    const g = new Game({ countdownSeconds: 0, teamSize: 1 });
    const foe = Object.assign(g.addHuman(null, 'foe', 'blue'), { shieldUntil: 0 });
    for (let i = 0; i < 60 && ![...g.players.values()].some((p) => p.bot && p.team !== foe.team); i++) { now += 1000 / 30; g.tick(); }
    const bot = [...g.players.values()].find((p) => p.bot && p.team !== foe.team);
    g.boxes = [];
    g.giveWeapon(bot, w);
    for (let i = 0; i < 90 && bot.weapon; i++) {
      Object.assign(foe, { alive: true, hp: 100, shieldUntil: 0 });
      foe.kart = newKart(x, 0, z, EAST);
      bot.kart = newKart(x - gap, 0, z, EAST);
      now += 1000 / 30;
      g.tick();
    }
    assert.equal(bot.weapon, null, w);
  }
});

test('the debugging login does not exist on Render', async () => {
  const run = (env) => execFileSync(process.execPath, ['--input-type=module', '-e', "import { isSuperUser } from './server/super.js'; console.log(isSuperUser('super user', 'super user'))"],
    { cwd: fileURLToPath(new URL('..', import.meta.url)), env: { PATH: process.env.PATH, ...env } }).toString().trim();
  assert.equal(run({}), 'true');
  assert.equal(run({ RENDER: 'true' }), 'false');
  assert.equal(run({ DEBUG_TOOLS: '0' }), 'false');
});

test('the glove hits what it touches while it turns with the kart, and nothing it has turned away from', (t) => {
  const { g, red, blue, now } = game(t);
  const [x, z] = ARENA === 'showdown' ? [90, -44] : [X, Z], end = gloveAt(PUNCH.outMs);
  // The target stands at this angle from where the kart pointed at the press. turn: radians per second
  const swing = (angle, turn, far = end, step = 1000 / 30) => {
    red.kart = newKart(x, 0, z, 0);
    Object.assign(blue, { alive: true, trail: [], shieldUntil: 0, kart: newKart(x + Math.sin(angle) * far, 0, z + Math.cos(angle) * far, 0) });
    g.events = [];
    g.punch(red, now());
    for (let ms = step; red.glove; ms += step) { red.kart.yaw = turn * ms / 1000; g.updateGlove(red, now() + ms); }
    return g.events.some((e) => e.k === 'slam');
  };
  for (const side of [1, -1]) {
    assert.equal(swing(0.5 * side, 0), false, 'beside the glove');
    assert.equal(swing(0.5 * side, 3 * side), true, 'the glove swings into it');
    assert.equal(swing(0.5 * side, -3 * side), false, 'the glove swings away');
    assert.equal(swing(-0.3 * side, 3 * side), false, 'gone before the glove got that far');
    // A browser drawing at another rate comes to the same result, apart from the very edge
    for (const angle of [0, 0.2, 0.4, 0.6, 1.2]) assert.equal(swing(angle * side, 3 * side, end, 1000 / 144), swing(angle * side, 3 * side), `${angle}`);
  }
  assert.equal(swing(0, 0), true);
  assert.equal(swing(0, 0, end + PUNCH.size + 2.5), false, 'past the tip');
  assert.equal(gloveAt(PUNCH.outMs + PUNCH.holdMs + PUNCH.backMs), null);
});

test('the Lob Sentry hits 5% softer than the Machine Gun and reaches 2.6% less far', (t) => {
  const { g, red, blue, now } = game(t);
  const dealt = (how) => {
    const tally = {};
    let sum = 0;
    blue.kart = newKart(X + 8, 0, Z, 0);
    for (let i = 0; i < 1000; i++) {
      Object.assign(blue, { alive: true, hp: 100, shieldUntil: 0 });
      g.fireAt({ id: 1, owner: red.id, team: 'red', x: X, y: 1.7, z: Z }, tally, 10, how);
      sum += 100 - blue.hp;
    }
    return sum;
  };
  const gun = dealt('minigun'), turret = dealt('sentry');
  assert.ok(Math.abs(gun - 100 * GUN.power) <= 1, `${gun}`);
  assert.ok(Math.abs(turret - 95 * GUN.power) <= 1, `${turret}`);
  const hits = (how, d) => {
    Object.assign(blue, { alive: true, hp: 100, shieldUntil: 0, kart: newKart(X, 0, Z, 0) });
    g.fireAt({ id: 1, owner: red.id, team: 'red', x: X, y: 0.9 + d, z: Z }, {}, 10, how);
    return blue.hp < 100;
  };
  for (const [how, range] of [['minigun', GUN.range], ['sentry', GUN.range * 0.95 * 1.025]]) assert.deepEqual([hits(how, range - 0.1), hits(how, range + 0.1)], [true, false], how);
  assert.ok(Math.abs(MAX_HP / (GUN.rate * GUN.power / 100) - 2.1) < 0.001, 'a kill takes 2.1 seconds');
});

test('the katana beats a Spiky on the line and one whose spikes it comes out beside, but not for long, and landing on top kills both', (t) => {
  const { g, red, blue, tick } = game(t);
  const [x, z] = ARENA === 'showdown' ? [70, -44] : [25, 0]; // open, flat ground
  const duel = (ahead, side, wait = 0) => {
    for (const p of [red, blue]) Object.assign(p, { alive: true, hp: 100, shieldUntil: 0, awayUntil: 0, bladeUntil: 0, action: null, trail: [] });
    red.kart = newKart(x, 0, z, EAST);
    blue.kart = newKart(x + (wait ? -30 : ahead), 0, z + side, 0);
    g.giveWeapon(blue, 'orbit');
    g.press(blue);
    g.giveWeapon(red, 'slash');
    g.press(red);
    if (wait) { tick(wait); blue.kart.x = red.kart.x; blue.kart.z = red.kart.z + side; blue.trail = []; }
    tick(12);
    return [red.alive, blue.alive];
  };
  assert.deepEqual(duel(10, 0), [true, false], 'cut on the line');
  assert.deepEqual(duel(17.7, 3), [true, false], 'comes out inside its spikes');
  assert.deepEqual(duel(14, 0), [true, false], 'passes through it and comes out just past it');
  assert.deepEqual(duel(21, 0), [true, false], 'comes out right in front of it');
  for (const [ahead, side] of [[17.7, 0], [17.7, 1], [16.7, 0], [18.7, 0]]) assert.deepEqual(duel(ahead, side), [false, false], `comes out on top of it: ${ahead}, ${side}`);
  const kills = [red.kills, blue.kills];
  duel(17.7, 0);
  assert.deepEqual([red.kills, blue.kills], kills.map((n) => n + 1), 'each gets the other');
  assert.deepEqual(duel(0, 3, 16), [false, true], 'spikes kill again once the blade is down');
});

test('a crash after a punch costs more the harder it is and the closer to the punch', () => {
  assert.equal(crashDamage(PUNCH_SPEED, 0), 100);
  assert.equal(crashDamage(PUNCH_SPEED, 5), 100);
  assert.equal(crashDamage(5, 0), 0, 'a touch');
  for (let way = 0, last = 100; way < 80; way++) { const now = crashDamage(PUNCH_SPEED, way); assert.ok(now <= last); last = now; }
  for (let into = 12, last = 0; into < 100; into++) { const now = crashDamage(into, 10); assert.ok(now >= last); last = now; }
  const half = crashDamage(PUNCH_SPEED, 20), far = crashDamage(PUNCH_SPEED, 45);
  assert.ok(half > 35 && half < 55 && far > 0 && far <= 5, `${half} ${far}`);
});

test('a punch into a wall right behind wrecks, from further away it only hurts', { skip: ARENA !== 'stormspire' }, (t) => {
  const { g, red, blue, tick, now } = game(t);
  // The high wall at x = 103, punched toward it. room: from the kart's nose to the wall, gap: between the karts
  const hit = (room, gap = 1, off = 0) => { // off: how far from square the punch meets the wall, in degrees
    const x = 103 - 2.15 - room, z = 12, yaw = EAST + off * Math.PI / 180;
    Object.assign(blue, { alive: true, hp: 100, shieldUntil: 0, flight: null, trail: [], kart: newKart(x, 0, z, yaw) });
    red.kart = newKart(x - (4.42 + gap) * Math.sin(yaw), 0, z - (4.42 + gap) * Math.cos(yaw), yaw);
    red.glove = null;
    g.events = [];
    g.punch(red, now());
    const kills = [];
    for (let i = 0; i < 30; i++) { tick(); kills.push(...g.events.filter((e) => e.k === 'kill')); if (!blue.alive) break; }
    return blue.alive ? 100 - blue.hp : 100;
  };
  assert.equal(hit(0.2), 100);
  assert.equal(hit(3), 100);
  const near = hit(12), far = hit(26), reach = hit(8, 12), close = hit(8);
  assert.ok(near < 100 && near > 50 && far < near / 2 && far > 0, `${near} ${far}`);
  assert.ok(reach < close, `${reach} ${close}`);
  for (const off of [10, 20, 30, 40, -20, -40]) assert.equal(hit(1, 1, off), 100, `angled by ${off}`);
  const steep = hit(1, 1, 60), graze = hit(1, 1, 80);
  assert.ok(steep > 55 && steep < 100 && graze < steep / 2, `${steep} ${graze}`);
});

test('a punch on a ramp sends the kart up high, on level ground and at edges it does not', (t) => {
  const { g, red, blue, tick, now } = game(t);
  const [rx, rz] = ARENA === 'showdown' ? [-64, -30] : [-13, -1];
  let climbed;
  const top = (x, z, yaw = EAST) => {
    const y = groundAt(x, z, 3), way = { x: x - 7, z };
    Object.assign(blue, { alive: true, hp: 1000, shieldUntil: 0, flight: null, trail: [], kart: newKart(x, y, z, EAST) });
    red.kart = newKart(way.x, groundAt(way.x, z, 3), z, EAST);
    g.sendFlying(blue, { yaw, spin: 0, power: 1 }, { by: red.id, team: 'red', hit: new Set() }, now(), 0);
    let most = 0, dragged = 0;
    for (let i = 0; i < 40; i++) {
      tick();
      const { x: at, y: up, z: beside } = blue.kart, g0 = groundAt(at, beside, up);
      most = Math.max(most, up - y);
      if (g0 > y + 0.5 && up - g0 < 1.5) dragged++;
    }
    climbed = { above: most, dragged };
    return most;
  };
  assert.ok(onRamp(newKart(rx, groundAt(rx, rz, 3), rz, 0)) === 1, 'this is a ramp');
  assert.equal(onRamp(newKart(X, groundAt(X, Z, 3), Z, 0)), 0);
  assert.equal(onRamp(newKart(X, 5, Z, 0)), 0, 'in the air');
  const ramp = top(rx, rz, 0), flat = top(X, Z);
  assert.ok(ramp > 9 && flat < 4, `${ramp} ${flat}`);
  // Down the ramp it goes straight back along the slope, without an arc
  {
    const steep = -onRamp(newKart(rx, groundAt(rx, rz, 3), rz, 0), -EAST), k = newKart(rx, groundAt(rx, rz, 3), rz, EAST), from = k.x;
    assert.ok(steep > 0.2 && steep < 0.5, String(steep));
    punchKart(k, -EAST, 0, 1, -steep);
    for (let i = 0; i < 20; i++) {
      stepKart(k, { throttle: 0, steer: 0 }, 1 / 60);
      assert.ok(k.y - groundAt(k.x, k.z, k.y) < 0.05 && k.grounded, `${i}: ${k.y}`);
    }
    assert.ok(from - k.x > 20, 'and still far');
  }
  // Punched up the ramp, from on it or from the level ground in front of it
  assert.equal(onRamp(newKart(rx, groundAt(rx, rz, 3), rz, 0), EAST).toFixed(2), '0.40');
  for (const back of [0, 9]) {
    top(rx - back, rz);
    assert.ok(climbed.above > 4 && climbed.dragged >= 2, `${back}: ${climbed.above} ${climbed.dragged}`);
  }
  const { ramp: told } = blue.inbox.filter((m) => m.t === 'punch').at(0);
  assert.ok(told > 0.99, 'its own screen knows');
});

test('punching a kart that is still flying from a punch counts up a combo', (t) => {
  const { g, red, blue, tick, now } = game(t);
  const other = Object.assign(g.addHuman({ readyState: 1, send() {} }, 'r2', 'red'), { shieldUntil: 0, team: 'red' });
  blue.hp = 1e6;
  const punch = (by) => {
    const k = blue.kart;
    Object.assign(by, { alive: true, glove: null, trail: [], kart: newKart(k.x - 6, k.y, k.z, EAST) });
    blue.trail = [];
    g.events = [];
    g.punch(by, now());
    for (let ms = 10; by.glove && !g.events.some((e) => e.k === 'slam'); ms += 10) g.updateGlove(by, now() + ms);
    return g.events.find((e) => e.k === 'slam')?.c;
  };
  blue.kart = newKart(X, 0, Z, EAST);
  assert.equal(punch(red), undefined, 'the first one is no combo');
  tick(3);
  assert.equal(punch(other), 2);
  tick(3);
  assert.equal(punch(red), 3);
  Object.assign(blue, { kart: newKart(X, 0, Z, EAST), flight: null });
  assert.equal(punch(other), undefined, 'it starts over once the kart has come to rest');
});
