import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../server/game.js';
import { ARENA, flagBases } from '../shared/map.js';
import { newKart, stepKart, MAX_SPEED } from '../shared/physics.js';
import { WEAPONS, PROJ } from '../shared/weapons.js';
import { Prediction } from '../public/js/prediction.js';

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
      now += 1000 / 30;
      game.tick();
    }
  };
  const input = (p, s, extra = {}) =>
    game.onMessage(p, { t: 'input', q: p.spawnSeq, s, throttle: 1, steer: 0, drift: false, ...extra });
  const use = (p, w) => {
    game.giveWeapon(p, w, now - 300);
    game.onMessage(p, { t: 'fire', d: 1, s: p.lastSeq + 1, w: p.pickupId });
  };
  const snap = (p) => p.inbox.filter((m) => m.t === 's').at(-1).self;
  return { game, red, blue, tick, input, use, snap, now: () => now };
}

test('two clients only control their own inputs, with bounded queues and respawn isolation', (t) => {
  const { game, red, blue, tick, input, snap } = match(t);
  const start = { ...red.kart };
  game.onMessage(red, { t: 'st', q: red.spawnSeq, x: 0, y: 100, z: 0, yaw: 2, vx: 99, vz: 99, bo: 1 });
  input(red, 1, { steer: NaN });
  input(red, 1, { q: 0 });
  tick();
  assert.deepEqual(red.kart, start);
  for (let i = 1; i <= 100; i++) input(red, i, { throttle: 500 });
  input(red, 100, { throttle: -1 });
  input(blue, 1, { throttle: -1 });
  tick(4);
  assert.ok(Math.abs(red.kart.speed - MAX_SPEED / 6) < 1e-8);
  assert.equal(blue.kart.speed, -red.kart.speed);
  assert.equal(snap(red).ack, 100);
  assert.equal(snap(blue).ack, 1);
  assert.deepEqual(snap(red).kart, red.kart);
  tick(40);
  assert.equal(red.kart.speed, 0, 'release stale controls');
  const old = red.spawnSeq;
  game.spawn(red);
  input(red, 101, { q: old });
  tick();
  assert.equal(snap(red).ack, 0);
  assert.equal(red.kart.speed, 0);
});

test('local prediction replays only unacknowledged commands and converges after a delayed correction', (t) => {
  const { red, game, tick, snap } = match(t);
  const k = { ...red.kart };
  const mirror = { ...red.kart };
  const sent = [];
  const client = new Prediction(red.spawnSeq, (cmd) => sent.push(cmd));
  for (let i = 0; i < 16; i++) {
    const cmd = { throttle: 1, steer: i < 8 ? 0 : 0.3, drift: i >= 12 };
    stepKart(mirror, cmd, 1 / 60);
    client.advance(k, cmd, []);
  }
  for (let i = 0; i < 8; i++) {
    game.onMessage(red, sent[i]);
    tick();
    if (i === 3) k.x += 1;
    client.reconcile(k, snap(red), [], true);
    assert.deepEqual(k, mirror);
    assert.equal(client.pending.length, 7 - i);
  }
  assert.deepEqual(k, red.kart);
  assert.ok(Math.abs(client.pose(k, 1).x - red.kart.x) < 1e-6);
  assert.equal(sent.length, 8);
});

test('boost, ice, blocked inputs and the three-second thaw are enforced for human drivers', (t) => {
  const { red, blue, use, tick, snap, input, now } = match(t);
  blue.kart.boostT = 1.2; // boost pad
  use(red, 'frost');
  tick(9);
  assert.ok(blue.hp < 100 && blue.hp > 0);
  assert.equal(blue.kart.boostT, 0);
  assert.ok(snap(blue).frozen > 2800 && snap(blue).frozen <= 3000);
  let s = 0;
  while (now() + 1000 / 30 < blue.frozenUntil) {
    input(blue, ++s);
    tick();
    assert.equal(blue.kart.speed, 0);
  }
  input(blue, ++s);
  tick(2);
  assert.ok(blue.kart.speed > 0);
});

test('Invincibility blocks damage and knockback for five seconds, then a direct Nuke kills', (t) => {
  const { red, blue, use, tick, snap } = match(t);
  const x = blue.kart.x;
  use(blue, 'shield');
  use(red, 'heavy');
  tick(18);
  assert.equal(blue.hp, 100);
  assert.equal(blue.kart.x, x);
  tick(135);
  use(red, 'heavy');
  tick(15);
  assert.equal(blue.hp, 0);
  assert.equal(blue.alive, false);
  assert.deepEqual(snap(blue).kart, blue.kart);
});

test('Machine Gun tracks behind, respects range and cover, and uses one damage per consumed round', (t) => {
  const { red, blue, tick, use } = match(t);
  red.kart.yaw *= -1;
  use(red, 'minigun');
  tick(15);
  assert.equal(100 - blue.hp, 175 - red.ammo);
  assert.ok(blue.hp < 100);
  const hp = blue.hp;
  blue.kart.x += 30;
  tick(10);
  assert.equal(blue.hp, hp);
  if (ARENA === 'showdown') {
    Object.assign(red.kart, { x: 92, y: 0, z: -7 });
    Object.assign(blue.kart, { x: 92, y: 0, z: 7 });
    tick(15);
    assert.equal(blue.hp, hp, 'divider stops shots');
  }
});

test('weighted item intervals and a restricted two-player pool produce the expected pickups', (t) => {
  const { red, game, now } = match(t, ['frost', 'shield', 'sentry', 'boost']);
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
  assert.equal(draw(0.66), 'frost');
  assert.equal(draw(0.67), 'shield');
  game.itemPool = Object.keys(WEAPONS);
  const total = Object.values(WEAPONS).reduce((s, w) => s + w.weight, 0);
  let i = 0;
  for (const [name, w] of Object.entries(WEAPONS)) {
    for (let j = 0; j < w.weight; j++) assert.equal(draw((i++ + 0.5) / total), name);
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
  for (let i = 0; i < 40; i++) {
    red.kart = newKart(start, 0, z, Math.PI / 2);
    blue.kart = newKart(start + 20 + i * 0.04, 0, z, 0);
    blue.hp = 100;
    blue.alive = true;
    game.freeze(blue, 3000);
    for (let j = 1; j <= 55; j++) {
      input(red, 55 * i + j);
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

for (const [kind, hits] of [['rocket',2], ['shell',3], ['bullet',15], ['heavy',1], ['sticky',1]]) {
  test(kind + ' direct hits to defeat a full-health kart = ' + hits, (t) => {
    const { game, red, blue, now } = match(t);
    for (let i=0; i<hits; i++) {
      assert.ok(blue.alive);
      const k = blue.kart;
      game.spawnProj(red,kind,k.x-PROJ[kind].r-0.1,k.y+1,k.z,25,0,0,true);
      game.updateProjectiles(1/30,now());
      assert.equal(blue.hp,Math.max(0,100 - PROJ[kind].dmg * (i+1)));
    }
    assert.equal(blue.alive,false);
  });
}

test('full volley from a stationary cannon lands three lethal hits on a stationary kart', (t) => {
  const { game, red, blue, use, tick } = match(t);
  use(red, 'cannon');
  tick(7);
  game.release(red);
  tick(43);
  assert.equal(blue.alive,false);
  assert.equal(red.kills,1);
});

test('splash falls off and cannot pass through a divider', {skip: ARENA !== 'showdown'}, (t) => {
  const { game, red, blue } = match(t);
  Object.assign(blue.kart, {x: 92, y: 0, z: 5.5});
  game.explode(92,1,-4,red.id,red.team,PROJ.heavy,'heavy');
  assert.equal(blue.hp,100);
  game.explode(92,1,10,red.id,red.team,PROJ.heavy,'heavy');
  assert.ok(blue.hp>50 && blue.hp<100);
  assert.ok(blue.kart.vz<0);
});

for (const w of ['shield','orbit','mine']) {
  test(w + ' contact kills and credits the attacker', (t) => {
    const { red,blue,use,tick } = match(t);
    blue.kart.x = red.kart.x + (w === 'mine' ? -2.8 : 2.8);
    use(red,w);
    tick(25);
    assert.equal(blue.alive,false);
    assert.equal(red.kills,1);
  });
}

test('forward and reverse have matching acceleration, top speed and coasting in either direction', () => {
  for (const orbitT of [0, 6]) {
    const forward = newKart(ARENA === 'showdown' ? 81 : 64, 0, ARENA === 'showdown' ? 28 : 0, Math.PI / 2);
    const reverse = { ...forward, yaw: -Math.PI / 2 };
    forward.orbitT = reverse.orbitT = orbitT;
    for (let i = 0; i < 84; i++) {
      const throttle = i < 66 ? 1 : 0;
      stepKart(forward, { throttle, steer: 0 }, 1 / 60);
      stepKart(reverse, { throttle: -throttle, steer: 0 }, 1 / 60);
      assert.equal(forward.speed, -reverse.speed);
      assert.equal(forward.x, reverse.x);
      if (i === 58) assert.equal(forward.speed, MAX_SPEED * (orbitT ? 1.25 : 1));
    }
  }
});

test('Spiky boosts human driving and prediction only during the six-second action', (t) => {
  const { game, red, blue, use, tick, input, snap } = match(t);
  blue.kart.z += 10;
  use(red, 'orbit');
  assert.equal(red.kart.orbitT, 6);
  const predicted = { ...red.kart };
  for (let i = 1; i <= 30; i++) {
    input(red, i);
    tick();
    for (let j = 0; j < 2; j++) stepKart(predicted, { throttle: 1, steer: 0 }, 1 / 60);
    assert.deepEqual(snap(red).kart, predicted);
  }
  assert.equal(predicted.speed, MAX_SPEED * 1.25);
  assert.equal(predicted.boostT, 0);
  tick(152);
  assert.equal(red.kart.orbitT, 0);
  assert.equal(red.action, null);
  use(red, 'orbit');
  game.kill(red, null, 'reset');
  assert.equal(red.kart.orbitT, 0);
  game.spawn(red);
  assert.equal(red.kart.orbitT, 0);
});
