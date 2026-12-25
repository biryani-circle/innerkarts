// The Randomizer: weapons from its loot boxes do something else than usual
import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../server/game.js';
import { Rooms } from '../server/rooms.js';
import { newKart, stepKart } from '../shared/physics.js';
import { ARENA } from '../shared/map.js';
import { WEAPONS, WEAPON_LIST, PROJ, SLASH, SEQ } from '../shared/weapons.js';
import { MIXES, HITS, ICE_POOL, mixOf } from '../shared/mixes.js';
import { Shots } from '../public/js/shots.js';

const [X, Z] = ARENA === 'showdown' ? [60, 48] : [44, -48], EAST = Math.PI / 2;
function match(t) {
  let now = 1e9;
  t.mock.method(Date, 'now', () => now);
  const g = new Game({ bots: false, countdownSeconds: 0 }), log = [];
  const join = (team) => {
    const inbox = [];
    return Object.assign(g.addHuman({ readyState: 1, send: (text) => inbox.push(JSON.parse(text)) }, team, team), { inbox, shieldUntil: 0, guarded: false });
  };
  const red = join('red'), blue = join('blue');
  g.boxes = [];
  red.kart = newKart(X - 12, 0, Z, EAST);
  blue.kart = newKart(X, 0, Z, EAST);
  let s = 0;
  const tick = (n = 1, throttle = 0) => {
    for (let i = 0; i < n; i++) {
      now += 1000 / 30;
      if (blue.alive) g.onMessage(blue, { t: 'input', q: blue.spawnSeq, s: ++s, throttle, steer: 0 });
      g.events.push = (...e) => { log.push(...e); return Array.prototype.push.apply(g.events, e); };
      g.tick();
    }
  };
  // Presses, and lets go of a lob after held seconds
  const use = (w, key, held = 0) => {
    g.giveWeapon(red, w, now, mixOf(w, key));
    g.press(red);
    if (red.charge) g.throwLob(red, held);
  };
  return { g, red, blue, tick, use, log, now: () => now };
}

test('every weapon has its mixes, and the game knows how to play them', () => {
  assert.deepEqual(Object.keys(MIXES).sort(), [...WEAPON_LIST].sort());
  for (const [w, list] of Object.entries(MIXES)) {
    assert.equal(new Set(list.map((m) => m.key)).size, list.length, w);
    assert.ok(list.length >= 1, w);
    for (const m of list) {
      assert.ok(m.label && m.unit && m.label !== WEAPONS[w].label, w);
      for (const fx of [m.hit, m.touch, m.punch, m.trail]) if (fx) assert.ok(HITS.includes(fx), `${w} ${fx}`);
      if (m.shoot) assert.ok(PROJ[m.shoot] && m.gap > 0);
    }
  }
});

test('only a Randomizer game mixes its weapons, and only their owner is told', (t) => {
  const rooms = new Rooms();
  const mixed = rooms.create({ pickups: 'random', bots: 0 }).game, plain = rooms.create({ bots: 0 }).game;
  for (const [game, random] of [[mixed, true], [plain, false]]) {
    const inbox = [], p = game.addHuman({ readyState: 1, send: (m) => inbox.push(JSON.parse(m)) }, 'A', 'red'), got = new Set();
    for (let i = 0; i < 60; i++) { game.giveWeapon(p, 'orbit'); got.add(p.mix?.key); }
    assert.deepEqual([...got].sort(), random ? ['nukes', 'strikes'] : [undefined]);
    game.broadcastSnapshot(Date.now());
    const snap = inbox.filter((m) => m.t === 's').at(-1);
    assert.equal(snap.self.mix, p.mix?.key);
    assert.equal(snap.p.length, 1);
    assert.equal(snap.p[0].length, random ? 14 : 12);
    if (random) assert.equal(MIXES.orbit[snap.p[0][13] - 1], p.mix);
  }
});

test('every mix does something, and nothing of it hurts its own driver', (t) => {
  for (const [w, list] of Object.entries(MIXES)) for (const m of list) {
    const { g, red, blue, tick, use, log } = match(t);
    if (['mine', 'decoy'].includes(w)) red.kart = newKart(X + 4.5, 0, Z, EAST); // drops it right in front of blue
    if (['orbit', 'shield', 'slash', 'powerpunch'].includes(w)) red.kart = newKart(X - 5, 0, Z, EAST);
    if (w === 'orbit') red.kart = newKart(X - 3.5, 0, Z, EAST);
    if (w === 'shield') blue.kart = newKart(X - 9, 0, Z, EAST);
    use(w, m.key);
    let effect = false, frozen = false;
    for (let i = 0; i < 260 && !effect; i++) {
      tick();
      if (blue.frozenUntil > Date.now()) frozen = true;
      effect = blue.hp < 100 || !blue.alive || frozen || (m.hit === 'mines' && g.mines.length > 0);
    }
    const shown = log.map((e) => e.k + (e.w ? ':' + e.w : ''));
    assert.ok(effect || log.some((e) => e.k === 'slam'), `${w} ${m.key}: ${[...new Set(shown)]}`);
    assert.ok(red.alive && red.hp === 100, `${w} ${m.key} hurts its driver`);
    t.mock.restoreAll();
  }
});

test('the Flamethrower and the Freeze Ray aim by themselves and hurt less than the Machine Gun', (t) => {
  for (const key of ['burn', 'freeze']) {
    const { red, blue, tick, use, log, now } = match(t);
    red.kart = newKart(X - 12, 0, Z, -EAST); // facing away
    use('minigun', key);
    const from = now();
    tick(12);
    assert.ok(blue.hp < 100 && blue.hp > 75, `${key} ${blue.hp}`);
    assert.ok(log.some((e) => e.k === 'tracer' && e.m === key));
    if (key === 'freeze') {
      assert.ok(blue.kart.coldT > 0 && blue.frozenUntil <= now());
      while (blue.frozenUntil <= now() && now() - from < 3000) tick();
      assert.ok(now() - from > 850 && now() - from < 1200, `${now() - from}`);
      tick(80);
      assert.ok(blue.alive, 'it does not kill alone');
    } else {
      Object.assign(red.kart, newKart(X - 12, 60, Z, 0)); // out of range: it keeps burning
      const hp = blue.hp;
      red.action = null;
      tick(60);
      assert.ok(blue.hp < hp - 10 && blue.hp > hp - 30, `${hp} ${blue.hp}`);
    }
    t.mock.restoreAll();
  }
});

test('a Mine Punch makes the kart it hits drop mines of the puncher', (t) => {
  const { g, red, blue, tick, use } = match(t);
  red.kart = newKart(X - 5, 0, Z, EAST);
  use('powerpunch', 'mines');
  tick(33);
  assert.ok(blue.kart.x > X + 4, 'it flies');
  assert.ok(g.mines.length > 2 && g.mines.every((m) => m.team === 'red' && m.owner === red.id));
  assert.ok(blue.alive, 'its own trail does not kill it');
});

test('a mixed nuke still kills whoever it hits, at once', (t) => {
  for (const key of ['strike', 'scatter']) {
    const { red, blue, tick, use, log } = match(t);
    use('heavy', key);
    for (let i = 0; i < 30 && !log.some((e) => e.k === 'spark'); i++) tick();
    assert.ok(!blue.alive && red.alive, key);
    t.mock.restoreAll();
  }
  const { g, red, blue } = match(t);
  g.unleash('nuke', X - 4.8, 0.6, Z, { owner: red.id, team: 'red' });
  assert.ok(!blue.alive, 'so does one that lands a kart length away');
});

test('a Boxing Grenuke punches harder the closer it is', (t) => {
  const speed = [1.5, 4, 6.5].map((d) => {
    const { g, red, blue } = match(t);
    g.unleash('punch', X - d, 0.6, Z, { owner: red.id, team: 'red' });
    t.mock.restoreAll();
    return blue.kart.vx;
  });
  assert.ok(speed[0] > 1.3 * speed[1] && speed[1] > 1.3 * speed[2] && speed[2] > 5, String(speed));
});

test('a Boxing Sentry throws karts back again and again, without killing in the open', (t) => {
  const { g, red, blue, tick, log } = match(t);
  g.deploySentry({ x: X - 14, y: 1, z: Z, owner: red.id, team: 'red', mix: mixOf('sentry', 'punch') }, Date.now());
  for (let i = 0; i < 180; i++) { if (blue.kart.x > X + 12 && !(blue.kart.slideT > 0)) blue.kart = newKart(X, 0, Z, EAST); tick(); }
  assert.ok(log.filter((e) => e.k === 'slam').length >= 3);
  assert.ok(blue.alive);
});

test('a Triple Slash cuts three times, then it is gone', (t) => {
  const { g, red, blue, tick, use } = match(t);
  red.kart = newKart(X - 5, 0, Z, EAST);
  use('slash', 'triple');
  assert.ok(!blue.alive);
  for (const left of [2, 1]) {
    assert.deepEqual([red.weapon, red.mix?.key, red.ammo], ['slash', 'triple', left]);
    tick(6);
    red.kart = newKart(X - 5, 0, Z, EAST);
    g.press(red);
  }
  assert.equal(red.weapon, null);
});

test('the Airstrike Cannon throws nothing and bombs a line, the Grenuke Cannon throws real Lob-Grenukes', (t) => {
  const { g, tick, use } = match(t);
  use('cannon', 'strike');
  assert.equal(g.projectiles.length, 0);
  assert.equal(g.strikes.length, 4);
  const at = g.strikes.map((s) => s.x);
  assert.ok(at.every((x, i) => !i || x > at[i - 1]) && at.every((x) => x > X), String(at));
  g.clearField();
  use('cannon', 'lay');
  tick(18);
  assert.ok(g.projectiles.length > 0 && g.projectiles.every((s) => s.kind === 'sticky' && !s.fx));
});

test('ten nukes, five airstrikes, three sentries and seven mines come out where they should', (t) => {
  const { g, red, tick, use, log } = match(t);
  g.removePlayer?.(0);
  const by = { owner: red.id, team: 'red' };
  g.unleash('strikes', X, 0.5, Z, by);
  assert.equal(g.strikes.length, 5);
  g.unleash('sentries', X, 0.5, Z, by);
  assert.equal(g.sentries.length, 3);
  assert.ok(g.sentries.every((s) => s.expire - Date.now() === 5000), 'half as long as a normal one');
  g.unleash('mines', X, 0.5, Z, by);
  assert.ok(ARENA === 'showdown' ? g.mines.length === 7 : g.mines.length >= 5); // those over the void are left out
  g.clearField();
  use('airstrike', 'nukes', 0);
  tick(120);
  const { d } = red.inbox.flatMap((m) => m.e || []).findLast((e) => e.k === 'strike'); // none is wasted on the void beside the ground
  assert.ok(ARENA === 'showdown' ? d.length === 10 : d.length > 5);
  assert.equal(log.filter((e) => e.k === 'explode' && e.w === 'heavy' && e.r === PROJ.heavy.blast).length, d.length);
});

test('a super user takes any mix in any game, or the normal weapon in a Randomizer', (t) => {
  const { g, red, tick } = match(t);
  red.superUser = true;
  g.onMessage(red, { t: 'give', w: 'sticky', x: 'sentries' });
  assert.deepEqual([red.weapon, red.mix.key], ['sticky', 'sentries']);
  g.random = true;
  for (const x of [null, 'nope']) { g.onMessage(red, { t: 'give', w: 'sticky', x }); assert.equal(red.mix, null); }
  g.onMessage(red, { t: 'give', w: 'sticky' });
  assert.ok(red.mix);
  red.superUser = false;
  g.onMessage(red, { t: 'give', w: 'orbit', x: 'nukes' });
  assert.equal(red.weapon, 'sticky');
});

test('each nuke around a Spiky goes off once and is gone on every screen', (t) => {
  const { g, red, blue, tick, use, log } = match(t);
  red.kart = newKart(X - 3.4, 0, Z, EAST);
  use('orbit', 'nukes');
  const row = () => red.inbox.filter((m) => m.t === 's').at(-1).p.find((p) => p[0] === red.id);
  for (let i = 0; i < 30 && blue.alive; i++) tick();
  assert.ok(!blue.alive);
  const nukes = () => log.filter((e) => e.k === 'explode' && e.w === 'heavy' && e.r === PROJ.heavy.blast).length;
  assert.equal(nukes(), 1);
  assert.equal(row()[12] >> 5, HITS.indexOf('nuke') + 1);
  const left = () => { let n = 0; for (let i = 0; i < SEQ.orbitBalls; i++) n += !(row()[12] >> i & 1); return n; };
  assert.equal(left(), SEQ.orbitBalls - 1);
  red.action.used = 31; // all of them gone
  Object.assign(blue, { alive: true, hp: 100, shieldUntil: 0, kart: newKart(red.kart.x + 2.4, 0, Z, EAST) });
  tick(5);
  assert.ok(blue.alive, 'nothing left to ram with');
});

test('a Frost Molotov gives frostbite at once, then freezes whoever stays until it is gone', (t) => {
  const { g, red, blue, tick, log, now } = match(t);
  g.unleash('ice', X, 0.5, Z, { owner: red.id, team: 'red' });
  const until = g.fires[0].until;
  tick(3);
  assert.ok(blue.kart.coldT > 0 && blue.frozenUntil <= now());
  assert.ok(blue.inbox.filter((m) => m.t === 's').at(-1).p.find((p) => p[0] === blue.id)[6] & 512, 'everyone sees it turn blue');
  tick(20);
  assert.ok(Math.abs(blue.frozenUntil - until) < 50);
  assert.equal(blue.hp, 100);
  assert.equal(log.filter((e) => e.k === 'cold').length, 1);
  while (now() < until + 50) tick();
  assert.ok(blue.frozenUntil <= now() && blue.kart.coldT > 0);
  tick(Math.ceil(ICE_POOL.biteS * 30) + 5);
  assert.equal(blue.kart.coldT, 0);
  assert.equal(red.kart.coldT, 0);
});

test('frostbite slows a kart down', () => {
  const go = (coldT) => {
    const k = Object.assign(newKart(X, 0, Z, EAST), { coldT });
    for (let i = 0; i < 90; i++) { if (k.x > X + 20) k.x = X; stepKart(k, { throttle: 1, steer: 0 }, 1 / 60); }
    return k.speed;
  };
  assert.ok(go(9) < 0.65 * go(0), `${go(9)} ${go(0)}`);
});

test('a fake box cracks open into a Lob Sentry when someone comes near', (t) => {
  const { g, red, blue, tick, use } = match(t);
  red.kart = newKart(X + 20, 0, Z, EAST);
  use('decoy', 'sentry');
  tick(40);
  assert.deepEqual([g.mines.length, g.sentries.length], [1, 0], 'closed while nobody is there');
  Object.assign(blue.kart, newKart(g.mines[0].x - 6, 0, Z, EAST));
  tick(2);
  assert.deepEqual([g.mines.length, g.sentries.length], [0, 1]);
  assert.equal(blue.hp, 100);
});

test('a browser never draws the usual blast of a mixed shot', () => {
  const shots = new Shots(), row = (bits) => [[7, 1, 0, 50, 0, 40, 0, 0, 0, 1, 2, 65, bits]];
  shots.sync(row(2 * (HITS.indexOf('fire') + 1)), 0, 1, 0);
  assert.equal(shots.live.get(7).fx, 'fire');
  assert.equal(shots.live.get(7).arm, 0);
  shots.clear();
  shots.sync(row(1), 0, 1, 0);
  assert.deepEqual([shots.live.get(7).fx, shots.live.get(7).arm], [null, 1]);
});

test('thirty bots play the Randomizer without trouble', (t) => {
  let now = 1e9;
  t.mock.method(Date, 'now', () => now);
  const g = new Game({ botCount: 30, countdownSeconds: 0, alwaysRun: true, random: true });
  for (let i = 0; i < 1800; i++) { now += 1000 / 30; g.tick(); }
  assert.ok(g.projectiles.length < 400 && g.fires.length < 60, `${g.projectiles.length} ${g.fires.length}`);
  for (const p of g.players.values()) assert.ok([p.kart.x, p.kart.y, p.kart.z, p.kart.yaw, p.hp].every(Number.isFinite));
  assert.ok([...g.players.values()].reduce((n, p) => n + p.kills, 0) > 5);
});

// In every game, not only the Randomizer
test('a rocket behind a driver loses them when they slash, one that comes at them does not', (t) => {
  for (const [from, dir, safe] of [[-25, 1, true], [SLASH.range + 24, -1, false]]) {
    const { g, red, blue, tick, now } = match(t);
    red.kart = newKart(X - 11, 0, Z, EAST);
    const x = red.kart.x;
    blue.kart = newKart(x + from, 0, Z, EAST * dir);
    g.spawnShots(blue, 'rocket');
    tick();
    g.giveWeapon(red, 'slash', now());
    g.press(red);
    tick(45);
    assert.equal(red.alive, safe, `${from}`);
    t.mock.restoreAll();
  }
});

test('nothing hits a driver whose slash only waits for the drive commands before it', (t) => {
  const { g, red, blue, tick, now } = match(t);
  g.giveWeapon(red, 'slash', now());
  red.lastInput = 9;
  g.onMessage(red, { t: 'fire', d: 1, s: 1, w: red.pickupId, i: 9 });
  assert.equal(red.weapon, 'slash', 'still waiting');
  g.damage(red, 100, blue.id, 'rocket');
  assert.ok(red.alive && red.hp === 100);
  tick(16);
  assert.equal(red.weapon, null);
  g.damage(red, 100, blue.id, 'rocket');
  assert.ok(!red.alive);
});
