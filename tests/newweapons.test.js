// The Molotov's fire and the Power Punch, as shared/ works them out for the server and the browser
// alike. What the server makes of them in a match (who is hit, hurt, wrecked and told about it) is
// tested in Rust.
import test from 'node:test';
import assert from 'node:assert/strict';
import { newKart, stepKart, punchKart, punchSpin, collideKarts, crashDamage, onRamp, PUNCH_SPEED } from '../shared/physics.js';
import { ARENA, groundAt, blocked, solidAt, KILL_Y } from '../shared/map.js';
import { PROJ, chargePower, WEAPONS, FIRE, STICKY, PUNCH, KART_LENGTH, STRIKE, inFire, burnRate, punchHits, gloveAt, lobLaunch, GUN, MAX_HP } from '../shared/weapons.js';
import { STEP } from '../shared/net.js';

// How many steps a kart makes in this many seconds
const stepsIn = (seconds) => Math.round(seconds / STEP);

const [X, Z] = ARENA === 'showdown' ? [75, 28] : [62, 0], EAST = Math.PI / 2;

test('the Power Punch is twice as likely as the other uncommon weapons, the Molotov as likely', () => {
  assert.ok(WEAPONS.molotov.weight === WEAPONS.sticky.weight && WEAPONS.powerpunch.weight === 2 * WEAPONS.sticky.weight);
});

test('a Molotov burns 43% longer than a Lob-Grenuke lies there, and the Machine Gun kills in 2.1 seconds', () => {
  assert.equal(FIRE.ms, Math.round((STICKY.quietMs + STICKY.fuseMs) * 1.43));
  assert.ok(Math.abs(MAX_HP / (GUN.rate * GUN.power / 100) - 2.1) < 0.001, 'a kill takes 2.1 seconds');
});

test('fire reaches a kart on the ground inside its circle, not one that jumps or stands outside', () => {
  const f = { x: X, y: 0, z: Z }, k = newKart(X, 0, Z, EAST);
  assert.equal(inFire(f, k), true);
  assert.equal(inFire(f, { ...k, y: 2.5 }), false);
  assert.equal(inFire(f, { ...k, x: X + FIRE.radius + 1 }), false);
});

test('only a kart the fire landed on burns less on its way out', () => {
  const f = { x: X, y: 0, z: Z }, out = { ...newKart(X + 5, 0, Z, EAST), vx: 24 }, inward = { ...out, vx: -24 };
  assert.ok(burnRate(f, out, true) < burnRate(f, out, false));
  assert.equal(burnRate(f, inward, true), burnRate(f, inward, false));
  assert.equal(burnRate(f, newKart(X, 0, Z, EAST), true), 1);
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
  assert.equal(gloveAt(PUNCH.outMs + PUNCH.holdMs + PUNCH.backMs), null, 'the glove is back in');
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
    for (let i = 0; i < stepsIn(4) && k.y >= KILL_Y; i++) stepKart(k, { throttle: 0, steer: 0 }, STEP);
    if (k.y < KILL_Y) { fell++; continue; }
    assert.ok(!blocked(k.x, k.z, k.y, k.yaw), 'never inside a wall');
    if (Math.hypot(k.x - x, k.z - z) < 15) wall++;
  }
  assert.ok(wall > 0 && fell > 0, `${wall} stopped, ${fell} fell`);
});

test('a punched kart rides up ramps instead of sinking in and jumping out sideways', () => {
  let seed = 9, checked = 0;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const fly = (x, y, z, yaw) => {
    const k = newKart(x, y, z, yaw);
    punchKart(k, yaw, rnd() * 4.8 - 2.4); // with any turn
    for (let i = 0; i < stepsIn(2) && k.y >= KILL_Y; i++) {
      const from = { ...k };
      stepKart(k, { throttle: 0, steer: 0 }, STEP);
      const far = Math.max(Math.hypot(from.vx, from.vz), Math.hypot(k.vx, k.vz)) * STEP;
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
    for (let i = 0; i < stepsIn(1.83); i++) {
      const { vy } = k;
      let hit = false;
      if (!k.slideT && Math.hypot(k.vx, k.vz) < 40) break; // back to a speed it could drive
      stepKart(k, { throttle: 0, steer: 0 }, STEP, () => { hit = true; });
      hits += hit;
      if (k.slideT) assert.equal(k.climb, 0, `${n}/${i}: ${JSON.stringify(k)}`);
      if (hit && !k.grounded && !onRamp(k)) assert.ok(k.vy <= Math.max(0, vy) + 0.01, `${n}: ${vy} to ${k.vy} at ${k.x}, ${k.z}`);
    }
  }
  assert.ok(hits > 100, String(hits));
});

test('two karts pressed into a corner do not stay inside each other', { skip: ARENA !== 'showdown' }, () => {
  const a = newKart(-228.73, 0, -51.11, Math.PI), b = newKart(-227.91, 0, -50.48, Math.PI + 1.831);
  for (let i = 0; i < stepsIn(1); i++) {
    for (const k of [a, b]) stepKart(k, { throttle: 0, steer: 0 }, STEP);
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
    for (let i = 0; i < stepsIn(1.5); i++) { stepKart(k, { throttle: 0, steer }, STEP); at.push((k.yaw - yaw) * 180 / Math.PI); }
    return at;
  };
  const after = (at, seconds) => at[stepsIn(seconds) - 1];
  for (const yaw of [0, EAST, 2, Math.PI]) {
    const [mid, near, far, end] = [0, 0.7, 1.4, 2.15].map((dx) => turns(dx, yaw).at(-1));
    assert.ok(mid > 55 && near > mid + 5 && far > near + 5 && end > far + 5 && end < 105.1, `${mid} ${near} ${far} ${end}`);
    assert.ok(turns(-1.4, yaw).at(-1) < -60, 'the other way on the other side');
    assert.ok(turns(9, yaw).at(-1) < 105.1);
    for (const steer of [-1, 1]) assert.equal(after(turns(0.7, yaw, steer), 0.68), after(turns(0.7, yaw), 0.68), 'steering does not cancel it');
  }
  const at = turns(2.15, 0);
  assert.ok(after(at, 0.2) > 0.35 * at.at(-1) && after(at, 1) > 0.9 * at.at(-1), `${after(at, 0.2)} ${after(at, 1)} ${at.at(-1)}`);
});

test('a wall turns a punched kart by the end that hits it, and reverses a turn into the wall', { skip: ARENA !== 'stormspire' }, () => {
  // Thrown at the flat wall at z = 23
  const thrown = (yaw, spin = 0) => {
    const k = newKart(-97, 0, 13, yaw), turned = [];
    punchKart(k, 0, spin);
    for (let i = 0; i < stepsIn(1.5); i++) { stepKart(k, { throttle: 0, steer: 0 }, STEP); turned.push(k.yaw - yaw); }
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

test('a crash after a punch costs more the harder it is and the closer to the punch', () => {
  assert.equal(crashDamage(PUNCH_SPEED, 0), 100);
  assert.equal(crashDamage(PUNCH_SPEED, 5), 100);
  assert.equal(crashDamage(5, 0), 0, 'a touch');
  for (let way = 0, last = 100; way < 80; way++) { const now = crashDamage(PUNCH_SPEED, way); assert.ok(now <= last); last = now; }
  for (let into = 12, last = 0; into < 100; into++) { const now = crashDamage(into, 10); assert.ok(now >= last); last = now; }
  const half = crashDamage(PUNCH_SPEED, 20), far = crashDamage(PUNCH_SPEED, 45);
  assert.ok(half > 35 && half < 55 && far > 0 && far <= 5, `${half} ${far}`);
});

test('only a real ramp sends a punch upward, and down a ramp the kart is thrown straight back along it', () => {
  const [rx, rz] = ARENA === 'showdown' ? [-64, -30] : [-13, -1];
  assert.ok(onRamp(newKart(rx, groundAt(rx, rz, 3), rz, 0)) === 1, 'this is a ramp');
  assert.equal(onRamp(newKart(X, groundAt(X, Z, 3), Z, 0)), 0);
  assert.equal(onRamp(newKart(X, 5, Z, 0)), 0, 'in the air');
  // Down the ramp it goes straight back along the slope, without an arc
  const steep = -onRamp(newKart(rx, groundAt(rx, rz, 3), rz, 0), -EAST), k = newKart(rx, groundAt(rx, rz, 3), rz, EAST), from = k.x;
  assert.ok(steep > 0.2 && steep < 0.5, String(steep));
  punchKart(k, -EAST, 0, 1, -steep);
  for (let i = 0; i < stepsIn(0.33); i++) {
    stepKart(k, { throttle: 0, steer: 0 }, STEP);
    assert.ok(k.y - groundAt(k.x, k.z, k.y) < 0.05 && k.grounded, `${i}: ${k.y}`);
  }
  assert.ok(from - k.x > 20, 'and still far');
  // Up the ramp the slope is in the way, so less of the punch goes upward
  assert.equal(onRamp(newKart(rx, groundAt(rx, rz, 3), rz, 0), EAST).toFixed(2), '0.40');
});
