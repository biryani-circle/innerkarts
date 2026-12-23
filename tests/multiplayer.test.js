import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../server/game.js';
import { blocked, solidAt, ARENA, flagBases, groundAt, spawns } from '../shared/map.js';
import { newKart, stepKart, groundLift, MAX_SPEED, ACCELERATION, SPIKY_MULTIPLIER, STAR_MULTIPLIER } from '../shared/physics.js';
import { WEAPONS, WEAPON_LIST, lobPreview, strikeSpot, lobTime, aimShare, STICKY, chargePower, chargeTime, PROJ, TIERS, STRIKE, lobLaunch, lobRange, volleyPower, shotLaunch, flyShot, lobPath, SLASH, slashPath, slashKart, slashHits } from '../shared/weapons.js';
import { STEP, TICK_MS, SNAPSHOT_EVERY, SNAPSHOT_MS, INPUT_QUEUE, ticksIn } from '../shared/net.js';
import { Prediction } from '../public/js/prediction.js';

// How many steps a kart makes in this many seconds
const stepsIn = (seconds) => Math.round(seconds / STEP);

// Two human protocol endpoints on one match clock. Use an empty straight
// on each map so pickups and walls don't affect the baseline measurements.
function match(t, items) {
  let now = 1e9;
  const real = Date.now;
  Date.now = () => now;
  t.after(() => {
    Date.now = real;
  });
  const game = new Game({ bots: false, items });
  function join(team) {
    const inbox = [];
    const p = game.addHuman({ readyState: 1, send: (text) => inbox.push(JSON.parse(text)) }, team, team);
    p.inbox = inbox;
    p.shieldUntil = 0;
    return p;
  }
  const red = join('red'),
    blue = join('blue');
  const x = ARENA === 'showdown' ? 80 : 66;
  const z = ARENA === 'showdown' ? 28 : 0;
  red.kart = newKart(x, 0, z, Math.PI / 2);
  blue.kart = newKart(x + 18, 0, z, -Math.PI / 2);
  game.boxes = [];
  const tick = (n = 1) => {
    for (let i = 0; i < n; i++) {
      now += TICK_MS;
      game.tick();
    }
  };
  // Whole updates: afterwards the newest snapshot shows the game as it is
  const update = (n = 1) => tick(n * SNAPSHOT_EVERY);
  const wait = (ms) => update(Math.ceil(ms / SNAPSHOT_MS));
  // One command, or n of them ending at s when extra says so
  const input = (p, s, extra = {}) =>
    game.onMessage(p, { t: 'input', q: p.spawnSeq, s, throttle: 1, steer: 0, ...extra });
  const use = (p, w) => {
    game.giveWeapon(p, w, now - 300);
    game.onMessage(p, { t: 'fire', d: 1, s: p.lastSeq + 1, w: p.pickupId });
  };
  const snap = (p) => p.inbox.filter((m) => m.t === 's').at(-1).self;
  return { game, red, blue, tick, update, wait, input, use, snap, now: () => now };
}

test('two clients only control their own inputs, with bounded queues and respawn isolation', (t) => {
  const { game, red, blue, tick, update, wait, input, snap } = match(t);
  const start = { ...red.kart };
  game.onMessage(red, { t: 'st', q: red.spawnSeq, x: 0, y: 100, z: 0, yaw: 2, vx: 99, vz: 99, bo: 1 });
  input(red, 1, { steer: NaN });
  input(red, 1, { q: 0 });
  update();
  assert.deepEqual(red.kart, start);
  for (let i = 1; i <= 100; i++) input(red, i, { throttle: 500 });
  input(red, 100, { throttle: -1 });
  input(blue, 1, { throttle: -1 });
  tick(INPUT_QUEUE);
  assert.ok(Math.abs(red.kart.speed - ACCELERATION * INPUT_QUEUE * STEP) < 1e-8);
  assert.equal(blue.kart.speed, -red.kart.speed);
  assert.equal(snap(red).ack, 100);
  assert.equal(snap(blue).ack, 1);
  assert.deepEqual(snap(red).kart, red.kart);
  wait(1300);
  assert.equal(red.kart.speed, 0, 'release stale controls');
  const old = red.spawnSeq;
  game.spawn(red);
  input(red, 101, { q: old });
  update();
  assert.equal(snap(red).ack, 0);
  assert.equal(red.kart.speed, 0);
});

test('local prediction replays only unacknowledged commands and converges after a delayed correction', (t) => {
  const { red, game, update, snap } = match(t);
  const k = { ...red.kart };
  const mirror = { ...red.kart };
  const sent = [];
  const client = new Prediction(red.spawnSeq, (cmd) => sent.push(cmd));
  // Eight frames of two steps each. A frame's commands leave as one message.
  for (let frame = 0; frame < 8; frame++) {
    const cmd = { throttle: 1, steer: frame < 4 ? 0 : 0.3 };
    for (let i = 0; i < 2; i++) {
      stepKart(mirror, cmd, STEP);
      client.advance(k, cmd, []);
    }
    client.flush();
  }
  assert.ok(sent.every((m) => m.n === 2));
  for (let i = 0; i < 8; i++) {
    game.onMessage(red, sent[i]);
    update();
    if (i === 3) k.x += 1;
    client.reconcile(k, snap(red), [], true);
    assert.deepEqual(k, mirror);
    assert.equal(client.pending.length, 14 - 2 * i);
  }
  assert.deepEqual(k, red.kart);
  assert.ok(Math.abs(client.pose(k, 1).x - red.kart.x) < 1e-6);
  assert.equal(sent.length, 8);
});

test('boost, ice, blocked inputs and the three-second thaw are enforced for human drivers', (t) => {
  const { red, blue, use, tick, wait, snap, input, now } = match(t);
  blue.kart.boostT = 1.2; // boost pad
  use(red, 'frost');
  wait(300);
  assert.ok(blue.hp < 100 && blue.hp > 0);
  assert.equal(blue.kart.boostT, 0);
  assert.ok(snap(blue).frozen > 2800 && snap(blue).frozen <= 3000);
  let s = 0;
  while (now() + TICK_MS < blue.frozenUntil) {
    input(blue, ++s);
    tick();
    assert.equal(blue.kart.speed, 0);
  }
  input(blue, ++s);
  wait(70);
  assert.ok(blue.kart.speed > 0);
});

test('Invincibility blocks damage and knockback for five seconds, then a direct Nuke kills', (t) => {
  const { red, blue, use, wait, snap } = match(t);
  const x = blue.kart.x;
  use(blue, 'shield');
  use(red, 'heavy');
  wait(600);
  assert.equal(blue.hp, 100);
  assert.equal(blue.kart.x, x);
  wait(4500);
  use(red, 'heavy');
  wait(500);
  assert.equal(blue.hp, 0);
  assert.equal(blue.alive, false);
  assert.deepEqual(snap(blue).kart, blue.kart);
});

test('Machine Gun tracks behind, respects range and cover, and deals 84.3 damage per hundred rounds in whole points', (t) => {
  const { red, blue, wait, use } = match(t);
  red.kart.yaw *= -1;
  use(red, 'minigun');
  wait(500);
  assert.equal(100 - blue.hp, Math.floor((175 - red.ammo) * 0.843));
  assert.ok(blue.hp < 100);
  const hp = blue.hp;
  blue.kart.x += 30;
  const left = red.ammo;
  wait(330);
  assert.equal(blue.hp, hp);
  assert.ok(red.ammo < left, 'rounds are used up with nobody to hit');
  if (ARENA === 'showdown') {
    Object.assign(red.kart, { x: 92, y: 0, z: -7 });
    Object.assign(blue.kart, { x: 92, y: 0, z: 7 });
    wait(500);
    assert.equal(blue.hp, hp, 'divider stops shots');
  }
});

test('weighted item intervals and a restricted two-player pool produce the expected pickups', (t) => {
  const { red, game, now } = match(t, ['frost', 'shield', 'turret', 'boost']);
  const original = Math.random;
  t.after(() => {
    Math.random = original;
  });
  const box = { ...red.kart };
  game.boxes = [box];
  function draw(v) {
    box.active = true;
    red.weapon = null;
    Math.random = () => v;
    game.updateBoxes(now());
    return red.weapon;
  }
  assert.equal(draw(0.6), 'frost');
  assert.equal(draw(0.63), 'shield');
  game.itemPool = Object.keys(WEAPONS);
  const total = Object.values(WEAPONS).reduce((s, w) => s + w.weight, 0);
  let i = 0;
  for (const [name, w] of Object.entries(WEAPONS)) {
    for (const part of [0.05, 0.5, 0.95]) assert.equal(draw((i + w.weight * part) / total), name);
    i += w.weight;
  }
});

test('capture requires a real server-side visit to both bases', (t) => {
  const { red, blue, game, tick } = match(t);
  Object.assign(red.kart, flagBases.blue);
  tick();
  assert.equal(red.carrying, 'blue');
  game.onMessage(red, { t: 'st', q: red.spawnSeq, ...flagBases.red, yaw: 0, vx: 0, vz: 0 });
  tick();
  assert.equal(game.score.red, 0);
  Object.assign(red.kart, flagBases.red);
  tick();
  assert.equal(game.score.red, 1);
  assert.equal(blue.carrying, null);
});

test('a full-speed ram shatters ice once across different contact timings', (t) => {
  const { game, red, blue, tick, input } = match(t);
  const start = red.kart.x,
    z = red.kart.z;
  const DRIVE = ticksIn(1830); // commands that take the kart up to full speed and through the ice
  for (let i = 0; i < 40; i++) {
    red.kart = newKart(start, 0, z, Math.PI / 2);
    blue.kart = newKart(start + 20 + i * 0.04, 0, z, 0);
    blue.hp = 100;
    blue.alive = true;
    game.freeze(blue, 3000);
    for (let j = 1; j <= DRIVE; j++) {
      input(red, DRIVE * i + j);
      tick();
    }
    assert.equal(blue.hp, 0, 'contact offset ' + i);
    assert.equal(blue.frozenUntil, 0);
  }
});

test('a flag replaces the equipped weapon, blocks pickups and can be handed off without a stale press dropping it', (t) => {
  const { game, red, tick, now } = match(t);
  game.giveWeapon(red, 'cannon');
  game.press(red);
  const old = red.pickupId;
  Object.assign(red.kart, flagBases.blue);
  tick();
  assert.equal(red.charge, null);
  assert.equal(red.weapon, null);
  game.boxes = [{ ...red.kart, active: true }];
  game.onMessage(red, { t: 'fire', d: 1, s: 3, w: old });
  tick();
  assert.equal(red.carrying, 'blue');
  assert.equal(game.boxes[0].active, true);
  game.onMessage(red, { t: 'fire', d: 1, s: 4, w: red.pickupId });
  game.updateFlags(now());
  assert.equal(red.carrying, null);
  assert.equal(game.flags.blue.state, 'dropped');
  const friend = game.addHuman(null, 'Partner', 'red');
  Object.assign(friend.kart, flagBases.blue);
  game.updateFlags(now());
  assert.equal(friend.carrying, 'blue');
});

for (const [kind, hits] of [['rocket',1], ['shell',1], ['bullet',8], ['heavy',1], ['sticky',1]]) {
  test(kind + ' direct hits to defeat a full-health kart = ' + hits, (t) => {
    const { game, red, blue, now } = match(t);
    for (let i=0; i<hits; i++) {
      assert.ok(blue.alive);
      const k = blue.kart;
      game.spawnProj(red,kind,k.x-PROJ[kind].r-0.1,k.y+1,k.z,25,0,0);
      game.updateProjectiles(1/30,now());
      assert.equal(blue.hp,Math.max(0,100 - PROJ[kind].dmg * (i+1)));
    }
    assert.equal(blue.alive,false);
  });
}

test('a tapped cannon wrecks a stationary kart in front', (t) => {
  const { game, red, blue, use, wait } = match(t);
  use(red, 'cannon');
  wait(230);
  game.release(red);
  wait(1430);
  assert.equal(blue.alive,false);
  assert.equal(red.kills,1);
});

test('splash falls off and cannot pass through a divider', {skip: ARENA !== 'showdown'}, (t) => {
  const { game, red, blue } = match(t);
  Object.assign(blue.kart, {x: 92, y: 0, z: 5.5});
  const wide = { ...PROJ.heavy, blast: 14 }; // reaches across the divider if nothing stops it
  game.explode(92,1,-4,red.id,red.team,wide,'heavy');
  assert.equal(blue.hp,100);
  game.explode(92,1,14,red.id,red.team,PROJ.heavy,'heavy');
  assert.ok(blue.hp>20 && blue.hp<50, String(blue.hp));
  assert.ok(blue.kart.vz<0);
});

for (const w of ['shield','orbit','mine']) {
  test(w + ' contact kills and credits the attacker', (t) => {
    const { red, blue, use, wait } = match(t);
    blue.kart.x = red.kart.x + (w === 'mine' ? -2.8 : 2.8);
    use(red,w);
    wait(830);
    assert.equal(blue.alive,false);
    assert.equal(red.kills,1);
  });
}

test('forward and reverse have matching acceleration, top speed and coasting in either direction', () => {
  for (const orbitT of [0, 6]) {
    const forward = newKart(ARENA === 'showdown' ? 81 : 64, 0, ARENA === 'showdown' ? 28 : 0, Math.PI / 2);
    const reverse = { ...forward, yaw: -Math.PI / 2 };
    forward.orbitT = reverse.orbitT = orbitT;
    // Full throttle is reached after 1.2 s. Let go a little later and coast.
    for (let i = 0; i < stepsIn(1.4); i++) {
      const throttle = i < stepsIn(1.27) ? 1 : 0;
      stepKart(forward, { throttle, steer: 0 }, STEP);
      stepKart(reverse, { throttle: -throttle, steer: 0 }, STEP);
      assert.equal(forward.speed, -reverse.speed);
      assert.equal(forward.x, reverse.x);
      if (i === stepsIn(1.25)) assert.equal(forward.speed, MAX_SPEED * (orbitT ? SPIKY_MULTIPLIER : 1));
    }
  }
});

test('Spiky boosts human driving and prediction only during the six-second action', (t) => {
  const { game, red, blue, use, update, wait, input, snap } = match(t);
  blue.kart.z += 10;
  use(red, 'orbit');
  assert.equal(red.kart.orbitT, 6);
  const predicted = { ...red.kart };
  for (let s = SNAPSHOT_EVERY; s <= stepsIn(1.27); s += SNAPSHOT_EVERY) {
    input(red, s, { n: SNAPSHOT_EVERY });
    update();
    for (let j = 0; j < SNAPSHOT_EVERY; j++) stepKart(predicted, { throttle: 1, steer: 0 }, STEP);
    assert.deepEqual(snap(red).kart, predicted);
  }
  assert.equal(predicted.speed, MAX_SPEED * SPIKY_MULTIPLIER);
  assert.equal(predicted.boostT, 0);
  wait(4800);
  assert.equal(red.kart.orbitT, 0);
  assert.equal(red.action, null);
  use(red, 'orbit');
  game.kill(red, null, 'reset');
  assert.equal(red.kart.orbitT, 0);
  game.spawn(red);
  assert.equal(red.kart.orbitT, 0);
});

test('spectators receive the match without taking a team slot', () => {
  const inbox = [];
  const ws = { readyState: 1, send: (text) => inbox.push(JSON.parse(text)) };
  const game = new Game({ teamSize: 2 });
  const drivers = game.players.size;
  game.addWatcher(ws);
  assert.equal(inbox[0].id, 0);
  assert.equal(game.players.size, drivers);
  const update = () => { for (let i = 0; i < SNAPSHOT_EVERY; i++) game.tick(); };
  update();
  const snap = inbox.findLast((m) => m.t === 's');
  assert.equal(snap.p.length, drivers);
  assert.equal(snap.self, undefined);
  game.watchers.delete(ws);
  inbox.length = 0;
  update();
  assert.equal(inbox.length, 0);
});

test('a Lob Sentry deploys where it lands, guards against enemies only, respects cover and expires', (t) => {
  const { game, red, blue, use, wait } = match(t);
  use(red, 'sentry');
  wait(70);
  game.release(red);
  wait(2000);
  assert.equal(red.weapon, null);
  assert.equal(game.sentries.length, 1);
  const [s] = game.sentries;
  assert.equal(red.hp, 100);
  assert.ok(blue.hp < 100, 'the enemy is in range');
  wait(3000);
  assert.equal(blue.alive, false);
  assert.equal(red.kills, 1);
  game.kill(red, null, 'reset');
  wait(670);
  assert.ok(game.sentries.includes(s), 'outlives its owner');
  wait(6000);
  assert.equal(game.sentries.length, 0);
});

test('a Fake Loot Box ignores its own team and wrecks an enemy who tries to collect it', (t) => {
  const { game, red, blue, use, tick, wait } = match(t);
  use(red, 'decoy');
  assert.equal(red.weapon, null);
  assert.equal(game.mines[0].decoy, true);
  const { x, y, z } = game.mines[0];
  Object.assign(red.kart, { x, y, z });
  wait(830);
  assert.equal(red.alive, true);
  assert.equal(game.mines.length, 1);
  red.kart.x += 12;
  Object.assign(blue.kart, { x: x + 2.6, y, z });
  tick();
  assert.equal(blue.alive, false);
  assert.equal(blue.weapon, null);
  assert.equal(red.kills, 1);
  assert.equal(game.mines.length, 0);
});

test('the balls of a cannon volley land apart, the last at the aimed range, even after a kill', (t) => {
  for (const power of [0, 0.2, 0.5, 1]) {
    const at = [0, 1, 2, 3].map((i) => lobRange(volleyPower(power, i)));
    for (let i = 1; i < 4; i++) assert.ok(at[i] - at[i - 1] > 2.5, String(at));
    assert.ok(at[0] >= 8 - 1e-9 && at[3] <= 100 + 1e-9);
    if (power >= 0.2) assert.ok(Math.abs(at[3] - lobRange(power)) < 1e-9);
  }
  const { game, red, blue, use, wait } = match(t);
  const booms = [], explode = game.explode;
  game.explode = function (...a) { if (a[6] === 'cannon' && a[8]) booms.push(a[0]); return explode.apply(this, a); };
  blue.kart.x = red.kart.x + 9;
  use(red, 'cannon');
  game.release(red);
  wait(2000);
  assert.equal(blue.alive, false);
  assert.equal(booms.length, 4);
  assert.ok(Math.max(...booms) - Math.min(...booms) > 5, String(booms));
});

test('snowballs reach a kart well beyond their old range', (t) => {
  const { game, red, blue, now } = match(t);
  Object.assign(red.kart, { x: 0, y: 40, z: 0, yaw: Math.PI / 2 });
  Object.assign(blue.kart, { x: 60, y: 40, z: 0 });
  game.giveWeapon(red, 'frost', now() - 300);
  game.press(red);
  for (let i = 0; i < 45; i++) game.updateProjectiles(1 / 30, now());
  assert.ok(blue.frozenUntil > now());
});

test('Invincibility is a touch faster than Spiky in prediction and on the server, and ends on time', (t) => {
  const { game, red, blue, use, update, wait, input, snap } = match(t);
  blue.kart.z += 10;
  use(red, 'shield');
  const predicted = { ...red.kart };
  assert.equal(predicted.starT, 5);
  for (let s = SNAPSHOT_EVERY; s <= stepsIn(1.27); s += SNAPSHOT_EVERY) {
    input(red, s, { n: SNAPSHOT_EVERY });
    update();
    for (let j = 0; j < SNAPSHOT_EVERY; j++) stepKart(predicted, { throttle: 1, steer: 0 }, STEP);
    assert.deepEqual(snap(red).kart, predicted);
  }
  assert.ok(Math.abs(predicted.speed - MAX_SPEED * STAR_MULTIPLIER) < 1e-9);
  assert.equal(SPIKY_MULTIPLIER, 1.1);
  assert.equal(STAR_MULTIPLIER, 1.12);
  wait(4000);
  assert.equal(red.kart.starT, 0);
  use(red, 'shield');
  game.kill(red, null, 'reset');
  assert.equal(red.kart.starT, 0);
});

test('stars pass through a Fake Loot Box and snowballs knock Spiky off', (t) => {
  const { game, red, blue, use, tick, wait } = match(t);
  use(red, 'decoy');
  wait(270);
  use(blue, 'shield');
  const { x, y, z } = game.mines[0];
  Object.assign(blue.kart, { x, y, z });
  red.kart.x += 15;
  tick();
  assert.equal(blue.alive, true);
  assert.equal(game.mines.length, 1);
  blue.shieldUntil = 0;
  game.spend(blue);
  game.mines = [];
  use(blue, 'orbit');
  assert.equal(blue.kart.orbitT, 6);
  game.freeze(blue, 3000);
  assert.equal(blue.action, null);
  assert.equal(blue.kart.orbitT, 0);
});

test('a Lob-Grenuke lies silent for 3 seconds and ticks for 2.5, or goes off once an enemy comes up to it', (t) => {
  const { game, red, blue, tick, wait, now } = match(t);
  const k = blue.kart;
  game.spawnProj(red, 'sticky', k.x + 5, k.y + 1, k.z, 0, 0, 0);
  while (!game.projectiles[0].stuck) tick();
  const landed = now();
  while (game.projectiles.length) { assert.equal(blue.hp, 100); tick(); }
  assert.ok(Math.abs(now() - landed - 5500) < 40, String(now() - landed));
  assert.ok(blue.alive && blue.hp < 100);

  blue.hp = 100;
  game.spawnProj(red, 'sticky', k.x + 9, k.y + 1, k.z, 0, 0, 0);
  while (!game.projectiles[0].stuck) tick();
  wait(270);
  assert.equal(blue.hp, 100, 'nobody near yet');
  red.kart.x = game.projectiles[0].x + 1; // its own team does not set it off
  wait(100);
  assert.equal(game.projectiles.length, 1);
  blue.kart.x = game.projectiles[0].x - 1.5;
  wait(70);
  assert.equal(blue.alive, false, 'lethal on top of it');
});

test('a Lob-Grenuke sticks to the wall it hits and still works as a mine there', { skip: ARENA !== 'showdown' }, (t) => {
  const { game, red, blue, tick, wait, now } = match(t);
  blue.kart.x = 0;
  const x = 85 * 2.72 - 4, floor = groundAt(x, 0, 12);
  Object.assign(red.kart, newKart(x - 6, floor, 0, Math.PI / 2));
  game.spawnProj(red, 'sticky', x, floor + 2.5, 0, 40, 0, 0);
  for (let i = 0; i < ticksIn(1300) && !game.projectiles[0].stuck; i++) tick();
  const bomb = game.projectiles[0], { y } = bomb, at = now();
  assert.ok(bomb.stuck && y - floor > 1.2 && y - floor < 2.6 && solidAt(bomb.x + 0.6, y, bomb.z), JSON.stringify(bomb));
  wait(1000);
  assert.equal(bomb.y, y, 'it does not slide down');
  Object.assign(blue.kart, newKart(bomb.x - 2.2, floor, bomb.z, 0));
  bomb.y = floor + 1.9;
  wait(70);
  assert.equal(blue.alive, false, 'it kills whoever comes up to the wall');
  // High up, out of reach of a passing kart, it goes off by its timer
  let side = 100;
  while (!solidAt(side, 5, 12)) side += 0.2;
  Object.assign(red.kart, newKart(side - 6, 0, 12, Math.PI / 2));
  game.spawnProj(red, 'sticky', side - 3, 5, 12, 40, 0, 0); // at the side of the flag platform
  while (!game.projectiles[0].stuck) tick();
  const high = now();
  assert.ok(game.projectiles[0].y > 3 && solidAt(game.projectiles[0].x + 0.6, game.projectiles[0].y, 12), JSON.stringify(game.projectiles));
  while (game.projectiles.length) tick();
  assert.ok(Math.abs(now() - high - 5500) < 40 && high > at);
});

for (const w of ['shield', 'orbit']) {
  test(w + ': running an enemy over kills at once and costs no speed', (t) => {
    for (const lag of [false, true]) {
      const { game, red, blue, use, tick, wait, input } = match(t);
      Object.assign(blue.kart, newKart(red.kart.x + 14, 0, red.kart.z, 0));
      use(red, w);
      red.kart.speed = red.kart.vx = MAX_SPEED;
      let s = 0;
      if (!lag) {
        for (let i = 0; i < ticksIn(830); i++) { input(red, ++s); tick(); }
        assert.equal(blue.alive, false);
        assert.equal(red.kills, 1);
      } else {
        // On the driver's screen they touched. Here the enemy has already moved out of the way.
        wait(70);
        Object.assign(blue.kart, newKart(red.kart.x + 3, 0, red.kart.z + 1, 0));
        blue.trail = [];
        for (let i = 0; i < 3; i++) blue.trail.push({ t: Date.now(), x: red.kart.x + 3, y: 0, z: red.kart.z + 1, yaw: 0 });
        Object.assign(blue.kart, newKart(red.kart.x, 0, red.kart.z + 7, 0));
        game.onMessage(red, { t: 'ram', v: blue.id });
        assert.equal(blue.alive, false);
      }
      assert.ok(red.kart.vx > MAX_SPEED * 0.9, 'no bounce: ' + red.kart.vx);
    }
  });
}

test('claiming a ram needs the weapon and an enemy close by', (t) => {
  const { game, red, blue, use, tick, wait } = match(t);
  const claim = () => { game.onMessage(red, { t: 'ram', v: blue.id }); return !blue.alive; };
  blue.kart.x = red.kart.x + 3;
  tick();
  assert.equal(claim(), false, 'no star, no spikes');
  blue.kart.x = red.kart.x + 30;
  blue.trail = [];
  use(red, 'shield');
  wait(70);
  assert.equal(claim(), false, 'too far away');
  game.onMessage(red, { t: 'ram', v: 'x' });
  game.onMessage(red, { t: 'ram' });
});

test('a Nuke fades smoothly, reaches twice as high as wide and climbs the wall of the flag platform', { skip: ARENA !== 'showdown' }, (t) => {
  const { game, red, blue } = match(t);
  const hurt = (at, to) => {
    Object.assign(blue, { alive: true, hp: 100, shieldUntil: 0, lastAttacker: 0 });
    Object.assign(blue.kart, newKart(...to, Math.PI / 2));
    game.explode(...at, red.id, 'red', PROJ.heavy, 'heavy');
    return 100 - blue.hp;
  };
  const side = (d) => hurt([40, 40.6, 1.3 + d], [40, 40, 0]), all = [];
  for (let d = 0; d < 13; d += 0.25) all.push(side(d));
  assert.ok(side(2.95) === 100 && side(3.05) < 100 && side(12.95) >= 10 && side(13.1) === 0);
  assert.ok(all.every((v, i) => Number.isInteger(v) && (!i || (v <= all[i - 1] && all[i - 1] - v <= 4))) && new Set(all).size > 30, String(all));
  for (const d of [4, 6, 9]) assert.equal(hurt([40, 40.6 + d * 2, 0], [40, 40, 0]), side(d), 'height counts half');
  // Hit the platform's wall at x = 126 from the ground, with a kart on top
  const top = (x, z = 0) => hurt([125.7, 1, z], [x, 8.16, z]);
  const near = top(129), far = top(133);
  assert.ok(near >= 40 && near < 100 && far >= 10 && far < near, `${near} ${far}`);
  assert.equal(top(145), 0);
  // The deck's side wall has a rail that hangs out over it
  const behind = (z) => hurt([200, 1, 49.1], [200, 9.384, z]);
  assert.ok(behind(46) >= 40 && behind(46) < 100 && behind(43) >= 20 && behind(43) < behind(46), `${behind(46)} ${behind(43)}`);
  // Rails and dividers still give cover on the same level
  assert.equal(hurt([95, 1, 7], [95, 0, -6]), 0);
  assert.equal(hurt([0, 1, 0], [0, 8.16, 0]), 0, 'a floor overhead still protects');
});

test('straight shots never leave the line of the nose, on ramps, over edges or while sliding', { skip: ARENA !== 'showdown' }, () => {
  const settle = (x, y, z, yaw) => { const k = newKart(x, y, z, yaw); for (let i = 0; i < stepsIn(1); i++) stepKart(k, { throttle: 0, steer: 0 }, STEP); return k; };
  const karts = [];
  for (const yaw of [Math.PI / 2, -Math.PI / 2, 0, 0.7]) for (let x = 30; x < 82; x += 3) karts.push(settle(x, groundAt(x, 24.5, 20), 24.5, yaw));
  let edge = 0;
  while (groundAt(163, edge + 0.05, 8.5) > 8) edge += 0.05;
  for (const past of [-0.6, 0, 0.5, 0.8]) karts.push(settle(163, groundAt(163, edge - 1, 20), edge + past, 0));
  assert.ok(karts.some((k) => k.pitch > 0.1) && karts.some((k) => k.pitch < -0.1));
  for (const k of karts) for (const slide of [0, 9]) for (const kind of ['heavy', 'rocket', 'frost', 'burst']) {
    k.vx = Math.cos(k.yaw) * slide; k.vz = -Math.sin(k.yaw) * slide; // sideways
    const shots = shotLaunch(k, kind === 'burst' ? 'bullet' : kind), s = shots[shots.length >> 1], from = { ...s };
    const nose = [Math.sin(k.yaw) * Math.cos(k.pitch), -Math.sin(k.pitch), Math.cos(k.yaw) * Math.cos(k.pitch)];
    for (let i = 0; i < 300; i++) flyShot(s, kind === 'burst' ? 'bullet' : kind, 1 / 150);
    const d = Math.hypot(s.x - from.x, s.y - from.y, s.z - from.z);
    [s.x - from.x, s.y - from.y, s.z - from.z].forEach((v, a) => assert.ok(Math.abs(v / d - nose[a]) < 1e-9, `${kind} bends`));
  }
});

test('the aim follows the start of the real throw, straight, and grows evenly whatever is ahead', () => {
  const free = { x: 95, y: 500, z: 35, yaw: Math.PI / 2, pitch: 0, roll: 0, vx: 0, vz: 0 }; // nothing up here to hit
  for (const pose of [{}, { pitch: -0.35 }, { pitch: 0.3 }, { roll: 0.3 }, { vx: 9, vz: -4 }]) for (const yaw of [0, 1, Math.PI / 2, -2.4]) {
    const k = { ...free, yaw, ...pose }, sizes = [];
    for (let i = 0; i <= 10; i++) {
      const pts = lobPreview(k, i / 10), real = lobPath(k, i / 10), end = pts.at(-1), slant = pts[0][0] * Math.cos(yaw) - pts[0][2] * Math.sin(yaw);
      for (const p of pts) {
        assert.ok(Math.abs(p[0] * Math.cos(yaw) - p[2] * Math.sin(yaw) - slant) < 1e-9, 'no bend to the side');
        assert.ok(real.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 0.35), 'on the real path');
      }
      if (!k.vx) { const share = Math.hypot(end[0] - k.x, end[2] - k.z) / lobRange(i / 10); assert.ok(share > 0.12 && share < 0.5, `well short of the landing: ${share}`); }
      sizes.push(Math.hypot(end[0] - k.x, end[2] - k.z));
    }
    assert.ok(sizes.every((v, i) => !i || v > sizes[i - 1]), 'always growing');
    for (const at of [{ x: 100, z: 12, y: 0 }, { x: 150, z: 0, y: 8 }]) { // under the platform's wall, and on top of it
      const here = lobPreview({ ...k, ...at }, 0.6), there = lobPreview(k, 0.6);
      here.forEach((p, i) => assert.ok(Math.abs(p[0] - at.x - there[i][0] + k.x) + Math.abs(p[1] - at.y - there[i][1] + k.y) < 1e-6));
    }
  }
});

test('the game world only calls methods it has', () => {
  const code = readFileSync(new URL('../public/js/world.js', import.meta.url), 'utf8'), body = code.slice(code.indexOf('export class World {'));
  const has = new Set([...body.matchAll(/^  (?:async |get |set )?(\w+)\(.*\{/gm)].map((m) => m[1])), set = new Set([...body.matchAll(/this\.(\w+)\s*=[^=]/g)].map((m) => m[1]));
  const missing = [...body.matchAll(/this\.(\w+)\(/g)].map((m) => m[1]).filter((n) => !has.has(n) && !set.has(n));
  assert.deepEqual([...new Set(missing)], []);
  const main = readFileSync(new URL('../public/js/main.js', import.meta.url), 'utf8');
  const asked = [...main.matchAll(/\bworld\.(\w+)\(/g)].map((m) => m[1]).filter((n) => !has.has(n) && !set.has(n));
  assert.deepEqual([...new Set(asked)], []);
});

test('only a super user with the password can take any weapon', (t) => {
  const { game } = match(t);
  const sent = [];
  const join = (name, password, nick = name) => game.addHuman({ readyState: 1, send: (text) => sent.push(text) }, nick, 'auto', null, { name, password });
  const boss = join('Super User', 'super user', 'Speedy'), fake = join('super user', 'guess'), other = join('Racer', 'super user');
  for (const w of WEAPON_LIST) {
    for (const p of [boss, fake, other]) game.onMessage(p, { t: 'give', w });
    assert.equal(boss.weapon, w);
    assert.equal(boss.ammo, WEAPONS[w].count);
    assert.equal(fake.weapon, null);
    assert.equal(other.weapon, null);
  }
  // Everyone sees the nickname, never the login name, and a bare name unlocks nothing
  assert.deepEqual([boss, fake, other].map((p) => p.name), ['Speedy', 'Racer', 'Racer']);
  assert.ok(sent.some((m) => m.includes('Speedy')) && !sent.some((m) => /super ?user/i.test(m)));
  for (const login of [undefined, null, 'super user', {}]) assert.equal(game.addHuman(null, 'super user', 'auto', null, login).superUser, false);
  for (const w of ['nope', 'constructor', undefined]) game.onMessage(boss, { t: 'give', w });
  assert.equal(boss.weapon, WEAPON_LIST.at(-1));
});

test('cannonballs deal 100, 76 and 44 in three rings, a Lob-Grenuke fades like a smaller Nuke, never a fraction', (t) => {
  const { game, red, blue } = match(t);
  const hurt = (kind, gap) => {
    Object.assign(blue, { alive: true, hp: 100 });
    Object.assign(blue.kart, { x: 40, y: 40, z: 0, yaw: Math.PI / 2, vx: 0, vy: 0, vz: 0 });
    game.explode(40, 40.6, 1.3 + gap, red.id, 'red', PROJ[kind], kind); // gap from the kart's side
    return 100 - blue.hp;
  };
  for (const kind of ['shell']) {
    const [[core], [mid], [edge]] = PROJ[kind].rings;
    assert.deepEqual([core - 0.05, core + 0.05, mid - 0.05, mid + 0.05, edge - 0.05, edge + 0.05].map((d) => hurt(kind, d)), [100, 76, 76, 44, 44, 0], kind);
  }
  assert.ok(PROJ.sticky.blast > PROJ.shell.blast);
  assert.ok(Math.abs(PROJ.sticky.blast / PROJ.heavy.blast - 0.69) < 0.001);
  const nuke = (d) => hurt('heavy', d / 0.69);
  assert.equal(hurt('sticky', 2), 100);
  for (let d = 2.2; d < 4.9; d += 0.2) assert.ok(Math.abs(hurt('sticky', d) - nuke(d)) <= 2, `like the Nuke above 50: ${d}`);
  for (let d = 5.8; d < 8.8; d += 0.3) assert.ok(hurt('sticky', d) < nuke(d) - 2, `steeper below 50: ${d}`);
  assert.equal(hurt('sticky', 9.1), 0);
  for (let d = 0; d < 6; d += 0.13) assert.ok(Number.isInteger(hurt('rocket', d)));
});

for (const w of ['cannon', 'sticky']) {
  test(w + ': a tap kills from 1.5 kart lengths but not the kart right in front', (t) => {
    const { red, blue, use, game, tick } = match(t);
    const tap = (gap) => {
      Object.assign(blue, { alive: true, hp: 100, shieldUntil: 0 });
      Object.assign(red.kart, newKart(red.kart.x, 0, red.kart.z, Math.PI / 2));
      Object.assign(blue.kart, newKart(red.kart.x + gap, 0, red.kart.z, Math.PI / 2));
      game.projectiles = [];
      use(red, w);
      game.release(red);
      let low = 100;
      for (let i = 0; i < ticksIn(6000); i++) { tick(); if (!blue.alive) return 0; low = Math.min(low, blue.hp); }
      return low;
    };
    assert.equal(tap(1.5 * 4.42), 0);
    assert.ok(tap(4.4) > 0, 'survives nose to tail');
    assert.ok(tap(4.4) < 100, 'but is hurt');
  });
}

test('a full lob from the tip of the flag platform reaches the first purple diamond in the middle', { skip: ARENA !== 'showdown' }, () => {
  for (const s of [-1, 1]) {
    const x = s * 47 * 2.72, k = newKart(x, groundAt(x, 0, 20), 0, -s * Math.PI / 2);
    const [ex, ey] = lobPath(k, 1).at(-1);
    assert.ok(s * ex > 4.9 * 2.72 && s * ex < 13 * 2.72 && ey > 8, `lands at ${ex}, ${ey}`);
  }
});

test('a tilted kart throws exactly like a level one', () => {
  const k = newKart(3, 5, 7, 0.8), flat = lobLaunch(k, 0.5);
  for (const tilt of [{ pitch: -0.27 }, { pitch: 0.3 }, { roll: 0.27 }, { pitch: 0.2, roll: -0.3, dip: 0.4 }]) assert.deepEqual(lobLaunch({ ...k, ...tilt }, 0.5), flat);
});

// Ground, ramps, edges and platforms all over the map, each kart settled into its tilt there
function* places(count) {
  let seed = 11;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  while (count) {
    const x = (rnd() - 0.5) * 440, z = (rnd() - 0.5) * 180, yaw = rnd() * 6.28, y = groundAt(x, z, 30);
    if (!(y > -5 && y < 12) || blocked(x, z, y, yaw)) continue;
    const k = newKart(x, y, z, yaw);
    for (let i = 0; i < stepsIn(0.5); i++) stepKart(k, { throttle: 0, steer: 0 }, STEP);
    if (k.y < -5 || !k.grounded) continue;
    count--;
    yield k;
  }
}

test('anywhere on the map, all four lobs land where they were aimed and the arrow lies on their path', (t) => {
  const { game, red, blue } = match(t);
  let tilted = 0, climbs = 0, thrown = 0;
  for (const place of places(60)) for (const w of ['cannon', 'sticky', 'sentry', 'airstrike']) for (const held of [0.25, 0.6, 1]) {
    Object.assign(red, { alive: true, hp: 100 });
    Object.assign(red.kart, place);
    blue.alive = false; blue.respawnAt = Infinity;
    Object.assign(game, { projectiles: [], sentries: [], strikes: [], events: [] });
    game.giveWeapon(red, w);
    red.lag = 0;
    const power = chargePower(held * chargeTime(w), w), from = { ...red.kart };
    const first = w === 'cannon' ? volleyPower(power, 0) : power, seen = lobPreview(from, first), end = w === 'airstrike' ? strikeSpot(from, power) : lobPath(from, first).at(-1);
    game.press(red);
    game.throwLob(red, held * chargeTime(w));
    if (w === 'cannon') game.updateActions(Date.now());
    const shot = game.projectiles[0];
    thrown++;
    if (Math.abs(place.pitch) + Math.abs(place.roll) > 0.05) tilted++;
    if (end[1] > place.y + 3) climbs++;
    // The arrow is the shot's own path
    const muzzle = Math.hypot(shot.x - seen[0][0], shot.y - seen[0][1], shot.z - seen[0][2]);
    if (muzzle > 0.01) continue; // nose against a wall
    const tip = seen.at(-1), f = { ...shot };
    for (let i = 0; i < 200; i++) flyShot(f, w === 'cannon' ? 'shell' : w, lobTime(first) * aimShare(first) / 200);
    assert.ok(Math.hypot(f.x - tip[0], f.y - tip[1], f.z - tip[2]) < 0.01, `${w}: arrow off the path`);
    // Fly the real thing
    let at = null;
    if (w === 'airstrike') {
      for (let i = 0; i < 60 && !game.strikes.length; i++) game.updateProjectiles(1 / 30, Date.now());
      at = game.strikes[0] || game.events.find((e) => e.k === 'strike');
      assert.ok(at, 'an Airstrike always comes down');
    } else {
      let live = true;
      const step = game.stepShot.bind(game);
      for (let i = 0; i < 130 && live; i++) { at = { x: shot.x, z: shot.z, y: shot.y }; live = !step(shot, 1 / 240, Date.now(), Date.now()) && !shot.stuck; if (live) at = { x: shot.x, z: shot.z, y: shot.y }; else if (shot.stuck) at = shot; }
      for (let i = 0; i < 900 && live; i++) { live = !step(shot, 1 / 240, Date.now(), Date.now()) && !shot.stuck; at = { x: shot.x, z: shot.z, y: shot.y }; }
      if (at.y < -5 || end[1] < -5) continue; // off the island
    }
    assert.ok(Math.hypot(at.x - end[0], at.z - end[2]) < 1.5, `${w} at ${held}: aimed ${end.map((v) => v.toFixed(1))}, landed ${at.x.toFixed(1)}, ${at.z.toFixed(1)}`);
  }
  assert.ok(tilted > 20 && thrown === 720, `${tilted} of ${thrown} from a tilt`);
  if (ARENA === 'showdown') assert.ok(climbs > 20, `${climbs} onto higher ground`);
});

test('driving over ramps, lips and platforms never swings the aim', () => {
  let steps = 0;
  for (const k of places(80)) {
    let was = null;
    for (let i = 0; i < stepsIn(3.33); i++) {
      const { vx, vz } = k;
      stepKart(k, { throttle: 1, steer: i % stepsIn(1.33) < stepsIn(0.67) ? 0.2 : -0.1 }, STEP);
      if (k.y < -5) break;
      const sy = Math.sin(k.yaw), cy = Math.cos(k.yaw), tip = lobPreview(k, 0.6).at(-1), spot = strikeSpot(k, 0.6);
      for (const p of [tip, spot]) assert.ok(Math.abs((p[0] - k.x) * cy - (p[2] - k.z) * sy) < 1e-9, 'dead ahead');
      const now = [(tip[0] - k.x) * sy + (tip[2] - k.z) * cy, tip[1] - k.y, (spot[0] - k.x) * sy + (spot[2] - k.z) * cy];
      const push = Math.hypot(k.vx - vx, k.vz - vz);
      // Only the kart's own change of speed may move them
      if (was) { now.forEach((v, a) => assert.ok(Math.abs(v - was[a]) < push * 1.5 + Math.abs(was[3]) * 0.1 + 0.05, `${v} after ${was[a]}`)); steps++; }
      was = [...now, Math.hypot(k.vx, k.vz) * 12 * STEP]; // a little more than it moves in a step
    }
  }
  assert.ok(steps > 10000);
});

test('a Lob-Grenuke kills whoever drives into it and only hurts whoever gets away', (t) => {
  const { game, red, blue, tick } = match(t);
  const home = red.kart.x;
  const run = (gap, speed) => {
    Object.assign(blue, { alive: true, hp: 100, shieldUntil: 0 });
    game.projectiles = [];
    Object.assign(red.kart, newKart(home - 6, 0, red.kart.z, 0));
    const x = home + 14, z = red.kart.z;
    game.spawnProj(red, 'sticky', x, 0.5, z, 0, 0, 0);
    Object.assign(blue.kart, newKart(home - 14, 0, z, 0)); // out of the way until it lies there
    while (!game.projectiles[0].stuck) tick();
    assert.equal(blue.hp, 100);
    let at = x + gap;
    for (let i = 0; i < ticksIn(2000) && game.projectiles.length; i++) {
      Object.assign(blue.kart, newKart(at, 0, z, Math.PI / 2), { vx: speed, speed });
      tick();
      if (blue.alive && blue.hp === 100) at += speed * STEP;
    }
    return blue.alive ? blue.hp : 0;
  };
  assert.equal(run(-12, 24), 0, 'driving into it');
  assert.equal(run(-8, 8), 0, 'creeping into it');
  const away = run(5.1, 24);
  assert.ok(away >= 10 && away < 60, `speeding away: ${away}`);
  assert.equal(run(5.5, 0), 100, 'standing beside it, before the fuse runs out');
  assert.ok(STICKY.near < PROJ.sticky.falloff[0][0]);
});

test('an Airstrike shows every landing spot in advance, covers its circle and needs three hits', (t) => {
  const { game, red, blue, tick, now } = match(t);
  const flag = 9; // outer radius of the ring marked around a flag
  assert.ok(Math.abs((STRIKE.radius / flag) ** 2 - 2) < 1e-9);
  assert.equal(Math.ceil(100 / STRIKE.dmg), 3);
  const { x, z } = red.kart;
  blue.kart.x = x + 400;
  let hits = 0;
  for (let n = 0; n < 6; n++) {
    game.callStrike({ x: x + 10, y: 0, z, owner: red.id, team: 'red' }, now());
    const e = game.events.findLast((e) => e.k === 'strike'), spots = structuredClone(e.d);
    assert.equal(spots.length, STRIKE.rockets);
    assert.ok(spots.every((d) => Math.hypot(d[0] - x - 10, d[2] - z) <= STRIKE.radius && d[3] >= now() + STRIKE.delayMs - 1));
    assert.ok(Math.abs(spots.at(-1)[3] - spots[0][3] - 1500) < 2);
    Object.assign(blue, { alive: true, hp: 100, shieldUntil: 0 });
    const hp = red.hp;
    let last = 100;
    for (let i = 0; i < ticksIn(3000); i++) {
      if (blue.alive) Object.assign(blue.kart, newKart(x + 10, 0, z, 0)); // parked in the middle
      tick();
      if (blue.hp < last) { assert.ok([63, 26, 0].includes(blue.hp), String(blue.hp)); hits++; last = blue.hp; }
      if (!blue.alive) blue.respawnAt = Infinity;
    }
    assert.equal(red.hp, hp, 'its own team is safe');
    assert.equal(game.strikes.length, 0);
    red.hp = 100;
  }
  assert.ok(hits >= 9, 'staying put is dangerous: ' + hits);
});

test('a Sonic Slash jumps four karts ahead and kills everyone on its narrow line', (t) => {
  const { game, red, blue, wait, use, now } = match(t);
  const extra = [0, 1, 2].map(() => game.addHuman({ readyState: 1, send() {} }, 'x', 'blue'));
  for (const p of game.players.values()) p.team = p === red ? 'red' : 'blue';
  const { x, z } = red.kart, foes = [blue, ...extra];
  const place = (spots) => {
    Object.assign(red.kart, newKart(x, 0, z, Math.PI / 2));
    red.trail = [];
    foes.forEach((f, i) => {
      Object.assign(f, { alive: true, hp: 100, shieldUntil: 0, trail: [], action: null });
      const [ahead, side, yaw = Math.PI / 2, up = 0] = spots[i] ?? [-30 - i * 5, 0];
      f.kart = newKart(x + ahead, up, z + side, yaw);
    });
  };
  // Two in the line die, one just beside it and one past the end do not
  place([[6, 0], [12, 1.34], [9, -1.4], [24, 0]]);
  red.kart.speed = red.kart.vx = 20;
  use(red, 'slash');
  assert.ok(Math.abs(red.kart.x - x - 4 * 4.42) < 1e-6 && Math.abs(red.kart.z - z) < 1e-6, `${red.kart.x - x}`);
  assert.equal(red.kart.vx, 20, 'it keeps its speed');
  assert.deepEqual(foes.map((f) => f.alive), [false, false, true, true]);
  assert.equal(foes[2].hp, 100);
  assert.equal(red.kills, 2);
  assert.equal(red.weapon, null);
  const e = game.events.find((v) => v.k === 'slash');
  assert.deepEqual([e.p, e.d[0][0], e.d.at(-1)[0]], [red.id, x, Math.round((x + 17.68) * 100) / 100]);
  // Someone crossing sideways is a longer target. Height and protection save a kart.
  place([[8, 2, 0], [10, 0, 0, 4], [13, 0]]);
  foes[2].shieldUntil = now() + 1000;
  use(red, 'slash');
  assert.deepEqual(foes.slice(0, 3).map((f) => f.alive), [false, true, true]);
  // Teammates are never cut
  place([[8, 0]]);
  blue.team = 'red';
  use(red, 'slash');
  assert.equal(blue.hp, 100);
  wait(100);
});

test('a Sonic Slash cuts up and down a slope, off its edges, and never through the floor', { skip: ARENA !== 'showdown' && 'measured on Showdown' }, () => {
  const [x, z] = [19 * 2.72, 9 * 2.72], at = (X, Z, yaw, y = groundAt(X, Z, 20)) => newKart(X, y, Z, yaw); // the ramp climbs toward the middle
  assert.ok(groundAt(x - 8, z, 20) - groundAt(x + 8, z, 20) > 3);
  for (const [from, to] of [[8, -8], [-8, 8], [3, -7], [-5, 6]]) {
    const yaw = Math.PI / 2 * Math.sign(to - from), me = at(x + from, z, yaw);
    for (const turn of [0, 1, 2]) assert.ok(slashHits(slashPath(me), at(x + to, z, turn)), `${from} to ${to}`);
    assert.ok(!slashHits(slashPath(me), at(x + to, z + 1.8, yaw)), 'still only on the line');
    // In the air over the slope, looking down it
    assert.ok(slashHits(slashPath({ ...me, y: me.y + 2.5, grounded: false }), at(x + to, z, 0)), 'from a jump');
    const k = { ...me };
    slashKart(k);
    if (k.grounded) assert.ok(groundLift(k) < 0.12, `lies on the ground: ${groundLift(k)}`);
  }
  // Up on the flag platform and right below it: the floor is in the way
  assert.ok(!slashHits(slashPath(at(160, 0, Math.PI / 2)), newKart(170, 0, 0, 0)));
});

test('nothing hits a kart in the middle of a Sonic Slash, and everything does once it is back', (t) => {
  const { game, red, blue, tick, wait, use, now } = match(t);
  const { x, z } = red.kart, end = x + SLASH.range;
  const slash = () => {
    Object.assign(red, { alive: true, hp: 100, shieldUntil: 0, guarded: false, frozenUntil: 0 });
    red.kart = newKart(x, 0, z, Math.PI / 2);
    Object.assign(blue.kart, newKart(x - 8, 0, z + 12, 0));
    game.clearField();
    use(red, 'slash');
  };
  const threats = {
    blast: () => game.explode(end, 0.6, z, blue.id, 'blue', PROJ.heavy, 'heavy'),
    bullet: () => game.spawnProj(blue, 'bullet', end - 1, 0.6, z, 90, 0, 0),
    ice: () => game.freeze(red, 3000),
    mine: () => game.mines.push({ id: 9e5, owner: blue.id, team: 'blue', x: end, y: 0, z, armAt: 0, expire: now() + 9e4 }),
    ram: () => { Object.assign(blue.kart, { x: end + 1, z }); game.giveWeapon(blue, 'orbit', now() - 300); game.press(blue); },
  };
  for (const [name, threat] of Object.entries(threats)) {
    slash();
    threat();
    wait(70);
    assert.ok(red.alive && red.hp === 100 && red.frozenUntil <= now(), name + ' while away');
    assert.equal(red.kart.grounded, true, name + ' does not throw it');
    while (now() < red.awayUntil) tick();
    Object.assign(red.kart, { x: end, z, vx: 0, vz: 0 });
    threat();
    wait(70);
    assert.ok(!red.alive || red.hp < 100 || red.frozenUntil > now(), name + ' once it is back');
    game.cancelActions(blue);
  }
});

test('a Sonic Slash follows the ground, stops at walls and never ends inside one', () => {
  let far = 0, short = 0;
  for (const s of [...spawns.red, ...spawns.blue]) for (let i = 0; i < 72; i++) {
    const k = newKart(s.x, s.y, s.z, i * Math.PI / 36), path = slashPath(k);
    path.forEach(([x, y, z], j) => {
      assert.ok(!j || !blocked(x, z, y, k.yaw));
      assert.ok(y >= groundAt(x, z, y) - 1e-9);
      if (j) assert.ok(y - path[j - 1][1] <= 0.7 + 1e-9);
    });
    const d = Math.hypot(path.at(-1)[0] - s.x, path.at(-1)[2] - s.z);
    assert.ok(d < SLASH.range + 1e-6);
    if (d > SLASH.range - 0.1) far++; else short++;
  }
  assert.ok(far > 0 && short > 0, `${far} full, ${short} stopped by a wall`);
});

test('the driver sees a slash at once, and it survives late, early and refused answers', (t) => {
  const { red, game, update, snap, now } = match(t);
  // One round of the loop is one update. Commands take 160 ms to arrive, the press a little longer.
  const rounds = (ms) => Math.round(ms / SNAPSHOT_MS), TRIP = rounds(160);
  const go = (refuse) => {
    game.spawn(red);
    Object.assign(red.kart, newKart(ARENA === 'showdown' ? 80 : 66, 0, ARENA === 'showdown' ? 28 : 0, Math.PI / 2));
    red.shieldUntil = 0;
    game.giveWeapon(red, refuse ? 'mine' : 'slash', now() - 300);
    const k = { ...red.kart }, mail = [], client = new Prediction(red.spawnSeq, (cmd) => mail.push(cmd)), xs = [];
    for (let i = 0; i < rounds(1330); i++) {
      for (let j = 0; j < SNAPSHOT_EVERY; j++) client.advance(k, { throttle: 1, steer: 0 }, []);
      client.flush();
      if (i === rounds(270)) {
        const from = k.x;
        client.slash(k);
        assert.ok(k.x - from > 17);
        assert.ok(client.pose(k, 0.01, 0).x - from > 17, 'drawn there at once');
        mail.push({ t: 'fire', d: 1, s: red.lastSeq + 1, i: client.sequence, w: red.pickupId });
      }
      for (const m of mail) m.at ??= i + (m.t === 'fire' ? TRIP + 2 : TRIP);
      for (const m of mail.filter((m) => m.at === i)) game.onMessage(red, m);
      mail.splice(0, mail.length, ...mail.filter((m) => m.at > i));
      update();
      client.reconcile(k, snap(red), [], true);
      xs.push(k.x);
    }
    assert.equal(client.hop, null);
    return xs.slice(1).map((x, i) => x - xs[i]);
  };
  const good = go(false);
  assert.equal(good.filter((d) => d > 10).length, 1, 'one jump');
  assert.ok(good.every((d) => d > -0.7), `never thrown back: ${Math.min(...good)}`);
  const refused = go(true);
  assert.equal(refused.filter((d) => d < -10).length, 1, 'put back once');
});

test('pickups come in three tiers, with Invincibility and the Airstrike the rarest', () => {
  assert.deepEqual(TIERS[0].items.toSorted(), ['burst', 'minigun', 'rocket']);
  assert.deepEqual(TIERS[2].items.toSorted(), ['airstrike', 'shield']);
  for (const w of ['sentry', 'cannon', 'sticky']) assert.equal(WEAPONS[w].tier, 1);
  assert.deepEqual(TIERS.flatMap((x) => x.items).toSorted(), Object.keys(WEAPONS).toSorted());
  const total = Object.values(WEAPONS).reduce((s, w) => s + w.weight, 0);
  assert.ok(WEAPONS.shield.weight / total < 0.04 && WEAPONS.shield.weight < WEAPONS.sentry.weight && WEAPONS.rocket.weight / total > 0.15);
});

test('a late command is skipped once its time was already covered, so input delay cannot build up', (t) => {
  const { red, tick, input } = match(t);
  input(red, 1); tick();
  tick(3); // three commands are late
  for (const s of [2, 3, 4, 5]) input(red, s);
  tick();
  assert.equal(red.ack, 5);
  assert.equal(red.controls.length, 0);
});

test('a kart wrecked by a Nuke takes a teammate beside it along', (t) => {
  const { game, red, blue } = match(t);
  const mate = game.addHuman(null, 'Mate', 'blue');
  mate.shieldUntil = 0;
  Object.assign(mate.kart, { x: blue.kart.x + 3.5, y: blue.kart.y, z: blue.kart.z });
  game.explode(blue.kart.x, blue.kart.y + 0.6, blue.kart.z, red.id, 'red', PROJ.heavy, 'heavy', blue);
  assert.equal(blue.alive, false);
  assert.equal(mate.alive, false);
  assert.equal(red.kills, 2);
});

test('every straight shot fired point blank at a wall dies there', (t) => {
  const { game, red, blue, use, tick } = match(t);
  // Face the outer wall behind each base from closer than the length of the muzzle.
  const [x, z, yaw] = ARENA === 'showdown' ? [85 * 2.72 - 3.6, 0, Math.PI / 2] : [102 - 2.3, 10, Math.PI / 2];
  const y = groundAt(x, z, 20);
  for (const w of ['heavy', 'rocket', 'frost', 'burst']) {
    Object.assign(red.kart, newKart(x, y, z, yaw));
    Object.assign(blue.kart, { x: x + 6, y, z });
    use(red, w);
    for (let i = 0; i < ticksIn(2330); i++) {
      tick();
      Object.assign(red.kart, newKart(x, y, z, yaw));
      for (const pr of game.projectiles) assert.ok(pr.x < x + 5, w + ' went through');
    }
    assert.equal(game.projectiles.length, 0, w);
    assert.equal(red.weapon, null);
  }
});

test('a kart pinned against a wall can still steer itself free at the full rate', () => {
  const [x, z] = ARENA === 'showdown' ? [85 * 2.72 - 3.6, 0] : [102 - 2.3, 10];
  const k = newKart(x, groundAt(x, z, 20), z, Math.PI / 2);
  for (let i = 0; i < stepsIn(1); i++) stepKart(k, { throttle: 1, steer: 0 }, STEP);
  const yaw = k.yaw;
  for (let i = 0; i < stepsIn(0.75); i++) stepKart(k, { throttle: 1, steer: 1 }, STEP);
  assert.ok(yaw - k.yaw > 1.3, String(yaw - k.yaw));
});

test('shots hit the nose and tail, and are judged against the kart the shooter saw', (t) => {
  const { game, red, blue, now } = match(t);
  const shoot = (offset) => {
    Object.assign(blue.kart, { x: 40, y: 40, z: 0, yaw: Math.PI / 2 });
    blue.hp = 100;
    game.projectiles = [];
    game.spawnProj(red, 'bullet', 40 + offset, 40.6, -8, 0, 0, PROJ.bullet.speed);
    for (let i = 0; i < 6; i++) game.updateProjectiles(1 / 30, now());
    return blue.hp < 100;
  };
  Object.assign(red.kart, { x: 40, y: 40, z: -12 });
  blue.trail = [];
  assert.ok(shoot(2) && shoot(-2), 'the whole body counts');
  assert.ok(!shoot(3) && !shoot(-3), 'a clear miss stays a miss');
  // Driving along +x at full speed, seen by a shooter who draws it 66 ms late: 1.6 units back.
  red.view = 66;
  const ago = Array.from({ length: ticksIn(130) }, (_, n) => n * TICK_MS).reverse();
  blue.trail = ago.map((ms) => ({ t: now() - ms, x: 40 - MAX_SPEED * ms / 1000, y: 40, z: 0, yaw: Math.PI / 2 }));
  assert.ok(shoot(-3.5), 'hits where the shooter saw it');
  red.bot = true;
  assert.ok(!shoot(-3.5), 'bots aim at the present');
  red.bot = false;
});

test('a mine goes off when the body touches it, not before', (t) => {
  const { game, red, blue, now } = match(t);
  const mine = (dx, dz) => {
    Object.assign(blue, { alive: true, hp: 100 });
    Object.assign(blue.kart, { x: 40, y: 40, z: 0, yaw: Math.PI / 2 });
    game.mines = [{ id: 9, owner: red.id, team: 'red', x: 40 + dx, y: 40, z: dz, armAt: 0, expire: now() + 1e4 }];
    game.updateProjectiles(1 / 30, now());
    return !blue.alive;
  };
  assert.ok(mine(2.5, 0) && mine(0, 1.7));
  assert.ok(!mine(2.9, 0) && !mine(0, 2));
});

for (const hz of [60, 72, 75, 144, 165]) test(`a kart is drawn moving evenly on a ${hz} Hz screen`, () => {
  const k = newKart(ARENA === 'showdown' ? 80 : 66, 0, ARENA === 'showdown' ? 28 : 0, Math.PI / 2);
  k.y = groundAt(k.x, k.z, 50);
  k.speed = k.vx = MAX_SPEED;
  const client = new Prediction(1, () => {}), dt = 1 / hz, moves = [];
  let acc = 0, x = null;
  for (let i = 0; i < hz / 3; i++) {
    for (acc += dt; acc >= STEP; acc -= STEP) client.advance(k, { throttle: 1, steer: 0 }, []);
    client.flush();
    const pose = client.pose(k, dt, acc / STEP);
    if (x !== null && i > 4) moves.push(pose.x - x);
    x = pose.x;
  }
  const even = MAX_SPEED * dt;
  for (const m of moves) assert.ok(Math.abs(m - even) < even * 0.02, `moved ${m}, expected ${even}`);
});

test('uneven timers do not make karts speed up and slow down', (t) => {
  let now = 1e9;
  t.mock.method(Date, 'now', () => now);
  const game = new Game({ bots: false }), times = [];
  game.addHuman({ readyState: 1, send: (text) => { const m = JSON.parse(text); if (m.t === 's') times.push(m.st); } }, 'red', 'red');
  // Ten seconds of ticks that only ever run when a 15.6 ms timer fires
  for (let i = 0; i < ticksIn(10000); i++) { now = 1e9 + Math.ceil((i + 1) * TICK_MS / 15.6) * 15.6; game.tick(); }
  assert.ok(times.length > 600);
  for (let i = 1; i < times.length; i++) assert.ok(Math.abs(times[i] - times[i - 1] - SNAPSHOT_MS) < 1, `gap ${times[i] - times[i - 1]}`);
  assert.ok(Math.abs(times.at(-1) - now) < 20, 'and still follows the real clock');
});
