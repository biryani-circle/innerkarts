import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Box3, Vector3 } from 'three';
import { createRacer } from '../public/js/kart.js';
import { ARENA, platforms, spawns, groundAt, solidAt, blocked } from '../shared/map.js';
import { referenceCamera } from '../public/js/reference-camera.js';
import { newKart, stepKart, collideAll, freezeKart, groundTilt, MAX_SPEED } from '../shared/physics.js';
import { STEP } from '../shared/net.js';

// How many steps a kart makes in this many seconds
const stepsIn = (seconds) => Math.round(seconds / STEP);

function openCourt() {
  return ARENA === 'showdown' ? newKart(95, 0, 35, 0) : newKart(91, 0, 8, 0);
}

test('holding W+D or W+A slides round a circle of about 1.94 kart lengths in two and a half seconds', () => {
  const racer = createRacer('red');
  const length = new Box3().setFromObject(racer.body).getSize(new Vector3()).z;
  racer.dispose();
  for (const steer of [-1, 1]) {
    for (const entry of [0, MAX_SPEED]) {
      const k = openCourt();
      if (ARENA !== 'showdown') Object.assign(k, { x: steer > 0 ? 96 : 86, z: -10 }); // room for the way into the slide
      k.speed = k.vz = entry;
      const xs = [], zs = [];
      let yaw;
      const settled = stepsIn(4), end = stepsIn(7);
      for (let i = 0; i < end; i++) {
        stepKart(k, { throttle: 1, steer }, STEP);
        assert.ok(k.grounded);
        if (i < settled) continue; // Let the slide settle after the launch or the entry at speed.
        if (i === settled) yaw = k.yaw;
        xs.push(k.x);
        zs.push(k.z);
      }
      assert.ok(-steer * k.yaw > 2 * Math.PI);
      for (const axis of [xs, zs]) {
        const diameter = (Math.max(...axis) - Math.min(...axis)) / length;
        assert.ok(Math.abs(diameter - 1.94) < 0.04, String(diameter));
      }
      const lap = 2 * Math.PI / (Math.abs(k.yaw - yaw) / ((end - 1 - settled) * STEP));
      assert.ok(Math.abs(lap - 2.5) < 0.03, String(lap));
      // The nose points well inside the direction of travel, with no extra key.
      const slip = Math.abs(Math.atan2(k.vx * Math.cos(k.yaw) - k.vz * Math.sin(k.yaw), k.vx * Math.sin(k.yaw) + k.vz * Math.cos(k.yaw)));
      assert.ok(slip > 0.8 && slip < 1, String(slip));
    }
  }
});

test('every spawn starts with the chase camera inside the arena', () => {
  const { back, up } = referenceCamera(0);
  for (const s of [...spawns.red, ...spawns.blue]) {
    const x = s.x - Math.sin(s.yaw) * (back + 2), z = s.z - Math.cos(s.yaw) * (back + 2);
    assert.ok(groundAt(x, z, s.y + 1) > -Infinity, `camera leaves the map at ${s.x}, ${s.z}`);
    assert.equal(solidAt(x, s.y + up, z), false);
  }
});

test('W builds speed progressively from rest', () => {
  const k = openCourt();
  k.yaw = Math.PI;
  const start = k.z;
  for (let i = 1; i <= stepsIn(1.25); i++) {
    stepKart(k, { throttle: 1, steer: 0 }, STEP);
    if (i === stepsIn(0.5)) assert.ok(-k.vz > 4 && -k.vz < 6.5);
  }
  // 0.16 less than with 60 steps a second: shorter steps run less far ahead of the smooth curve
  assert.ok(Math.abs(start - k.z - 10.09) < 0.05);
  assert.ok(k.speed > 20 && k.speed < 22);
  assert.ok(-k.vz > 17 && -k.vz < 19);
});

test('coast through the logged W release and D hold, then stop even with D held', () => {
  // At 37.701s D went down. W came up at 37.746s, D stayed down past 39.74s.
  for (const sign of [-1, 1]) {
    const k = openCourt();
    if (ARENA === 'showdown') k.z = 35;
    else Object.assign(k, { x: 88, z: -5 }); // clear of the walls on both sides
    k.speed = k.vz = MAX_SPEED;
    const drive = throttle => stepKart(k, { throttle, steer: sign }, STEP);
    for (let i = 0; i < stepsIn(0.05); i++) drive(1);
    const start = k.z;
    for (let i = 1; i <= stepsIn(3.17); i++) {
      drive(0);
      if (i === stepsIn(0.5)) assert.ok(k.z - start > 9 && Math.hypot(k.vx, k.vz) > 15);
      if (i === stepsIn(1)) assert.ok(Math.hypot(k.vx, k.vz) > 4 && -sign * k.yaw > 1.7);
    }
    assert.ok(-sign * k.yaw > 3.6 && -sign * k.yaw < 4.6, String(k.yaw));
    assert.equal(Math.hypot(k.vx, k.vz), 0);
    const stopped = { ...k };
    for (let i = 0; i < stepsIn(0.47); i++) drive(0);
    assert.deepEqual(k, stopped);
  }
});

test('steering still works a quarter second after releasing W', () => {
  // W up at 58.051s, D down at 58.301s in the recording.
  const k = openCourt();
  k.z = ARENA === 'showdown' ? 31 : -5;
  k.speed = k.vz = MAX_SPEED;
  for (let i = 0; i < stepsIn(3.17); i++) {
    if (i === stepsIn(0.25)) assert.equal(k.yaw, 0);
    stepKart(k, { throttle: 0, steer: i >= stepsIn(0.25) ? 1 : 0 }, STEP);
  }
  assert.ok(-k.yaw > 3 && -k.yaw < 4, String(k.yaw));
  assert.equal(Math.hypot(k.vx, k.vz), 0);
});

test('brief corrections retain straight-line speed and releasing steering restores it', () => {
  const k = openCourt();
  if (ARENA !== 'showdown') Object.assign(k, { x: 96, z: 0 });
  k.speed = k.vz = MAX_SPEED;
  const drive = (seconds, steer) => {
    for (let i = 0; i < stepsIn(seconds); i++) stepKart(k, { throttle: 1, steer }, STEP);
  };
  drive(0.1, 1);
  assert.ok(Math.hypot(k.vx, k.vz) > MAX_SPEED * 0.94);
  drive(0.9, 1);
  assert.ok(Math.hypot(k.vx, k.vz) < MAX_SPEED * 0.65);
  drive(1.58, 0);
  assert.ok(Math.hypot(k.vx, k.vz) > MAX_SPEED * 0.98);
  assert.ok(Math.abs(k.vx * Math.cos(k.yaw) - k.vz * Math.sin(k.yaw)) < 0.3, 'the slide ends once the wheels straighten');
});

test('each racer has four grounded wheels with independent steering and finite geometry', () => {
  for (const team of ['red', 'blue']) {
    const { body, wheels, fronts } = createRacer(team);
    assert.equal(wheels.length, 4);
    assert.equal(fronts.length, 2);
    assert.equal(new Set(fronts).size, 2);
    assert.equal(wheels.filter((w) => fronts.includes(w.parent)).length, 2);
    const box = new Box3().setFromObject(body);
    assert.ok(Math.abs(box.min.y) < 0.001);
    assert.ok(Math.abs(box.max.y - 2.33) < 0.05);
    for (const wheel of wheels) {
      const size = new Box3().setFromObject(wheel).getSize(new Vector3());
      assert.ok(Math.abs(size.y - 0.92) < 0.001);
    }
    body.traverse((obj) => {
      if (!obj.isMesh) return;
      for (const attr of Object.values(obj.geometry.attributes)) assert.ok(attr.array.every(Number.isFinite));
    });
  }
});

test('every visible pickup has a finite, reusable equipment mesh', async () => {
  const { equipment } = await import('../public/js/equipment.js');
  const { WEAPONS, WEAPON_LIST } = await import('../shared/weapons.js');
  assert.equal(WEAPON_LIST.length, 16);
  // Secret pickups never appear on the kart, so they have no model
  assert.deepEqual(WEAPON_LIST.filter((w) => WEAPONS[w].secret), ['mine', 'orbit', 'shield', 'decoy', 'airstrike']);
  for (const name of WEAPON_LIST.filter((w) => !WEAPONS[w].secret)) {
    const model = equipment(name);
    assert.equal(model.geometry, equipment(name).geometry);
    assert.ok(model.geometry.index.count > 0);
    for (const attr of Object.values(model.geometry.attributes)) assert.ok(attr.array.every(Number.isFinite), name);
  }
});

test('every pickup has a badge picture, and thrown models are finite', async () => {
  const { readFileSync } = await import('node:fs');
  const { equipment } = await import('../public/js/equipment.js');
  const { WEAPON_LIST } = await import('../shared/weapons.js');
  for (const name of WEAPON_LIST) {
    const png = readFileSync(new URL(`../public/icons/${name}.png`, import.meta.url));
    assert.equal(png.toString('latin1', 1, 4), 'PNG', name);
  }
  for (const name of ['missile', 'bullet', 'snowball', 'shell', 'spikes', 'crate', 'rotor', 'mine:friend', 'mine:enemy', 'drone:friend', 'drone:enemy', 'airstrike', 'gunbody', 'barrels', 'glove', 'coil', 'radio', 'molotov:held',
    ...['heavy', 'missile', 'sticky', 'sentry', 'molotov'].flatMap((n) => [n + ':ally', n + ':enemy'])]) {
    for (const attr of Object.values(equipment(name).geometry.attributes)) assert.ok(attr.array.every(Number.isFinite), name);
  }
});

test('karts tilt with a ramp whichever way they face, and lean out over an edge', { skip: ARENA !== 'showdown' && 'measured on Showdown' }, () => {
  const [x, z] = [19 * 2.72, 9 * 2.72], y = groundAt(x, z, 20); // the ramp climbs toward the middle
  const slope = Math.atan(3 / 11);
  const settle = (yaw) => { const k = newKart(x, y, z, yaw); for (let i = 0; i < stepsIn(0.67); i++) stepKart(k, { throttle: 0, steer: 0 }, STEP); return k; };
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.02, `${a} vs ${b}`);
  near(settle(-Math.PI / 2).pitch, -slope);
  near(settle(Math.PI / 2).pitch, slope);
  near(settle(0).roll, -slope);
  near(settle(Math.PI).roll, slope);
  const flat = settle(-Math.PI / 2);
  assert.ok(Object.values(flat).every((v) => !Object.is(v, -0)), 'survives the trip through JSON');
  // Flag platform: its side drops to the court
  const apron = platforms.find((p) => p.kind === 'apron' && p.x0 > 0), ax = 60 * 2.72;
  let az = 0;
  while (groundAt(ax, az + 0.1, 8.5) > 8) az += 0.1;
  const lean = groundTilt(ax, apron.top, az - 0.5, 0), safe = groundTilt(ax, apron.top, az - 3, 0);
  assert.equal(safe.roll, 0);
  assert.ok(Math.abs(groundTilt(ax, apron.top, az - 0.5, Math.PI / 2).roll) > 0.15 && Math.abs(lean.pitch) > 0.15, 'leans over the edge');
});

// The tests below that step at a plain 1 / 60 are upstream's, with the numbers their server gives. At this
// game's 128 steps a kart rides a little higher up a wall and flies a little longer off an edge.
test('a hard hit carries a kart a little way up the wall, then it drops and rolls back', { skip: ARENA !== 'stormspire' }, () => {
  // The high wall at x = 103
  const hit = (v, yaw = Math.PI / 2, throttle = 0) => {
    const k = newKart(100, groundAt(97, 8, 5), 8, yaw), y = k.y, out = { top: 0, tip: 0, pitch: 0, end: k, x: 0 };
    k.vx = v;
    k.speed = v * Math.sin(yaw);
    for (let i = 0; i < 240; i++) {
      stepKart(k, { throttle, steer: 0 }, 1 / 60);
      assert.ok(!blocked(k.x, k.z, y, k.yaw), 'never in the wall');
      out.tip = Math.max(out.tip, Math.abs(k.pitch));
      if (k.y - y > out.top) { out.top = k.y - y; out.pitch = k.pitch; }
      out.x = Math.max(out.x, k.x);
    }
    assert.ok(k.grounded && k.y === y && !k.climb && Math.abs(k.pitch) < 0.05, 'back on its wheels');
    return out;
  };
  // One curve from a tap to a crash: every bit of speed counts for more than the one before, with no step anywhere
  const curve = [];
  for (let v = 6; v <= MAX_SPEED; v++) curve.push(hit(v));
  for (let i = 1; i < curve.length; i++) {
    const [a, b] = [curve[i - 1], curve[i]];
    assert.ok(b.top >= a.top && b.top - a.top < 0.13 && b.tip > a.tip && b.tip - a.tip < 0.09, `${i + 6}: ${a.top} ${b.top}, ${a.tip} ${b.tip}`);
  }
  assert.ok(curve[0].top < 0.01 && curve[0].tip < 0.06, 'a tap only nudges it');
  assert.ok(curve[6].top > 0.05 && curve[6].tip > 0.08, 'a hit at 10 shows');
  for (const gap of [0, 1, 3, 5]) for (const orbitT of [0, 9]) {
    const k = newKart(100.9 - gap, groundAt(97, 8, 5), 8, Math.PI / 2), y = k.y;
    k.orbitT = orbitT;
    for (let i = 0; i < 180; i++) { stepKart(k, { throttle: 1, steer: 0 }, 1 / 60); assert.ok(k.y - y < 0.02 + gap * 0.08, `${k.y - y} from a standing start ${gap} away`); }
  }
  const usual = hit(MAX_SPEED), fast = hit(MAX_SPEED * 1.5), tail = hit(MAX_SPEED, -Math.PI / 2);
  assert.ok(usual.top > 0.9 && usual.top < 1.5 && usual.pitch < -0.5, `${usual.top} ${usual.pitch}`);
  assert.ok(fast.top > usual.top && fast.top < 2.7, String(fast.top));
  assert.ok(tail.pitch > 0.5, 'the tail goes up when it hits first');
  assert.ok(usual.x - usual.end.x > 1, 'rolls back');
  assert.ok(hit(MAX_SPEED, Math.PI / 2, 1).x < 101, 'holding W does not get it further');
});

test('only an impact shoves another kart, pushing from a standing start does not', () => {
  const drive = (gap, v = 0) => {
    const a = openCourt(), b = openCourt();
    a.z -= 8; b.z = a.z + 2.5 + gap;
    a.vz = a.speed = v;
    const from = b.z;
    for (let i = 0; i < 90; i++) {
      stepKart(a, { throttle: 1, steer: 0 }, 1 / 60);
      stepKart(b, { throttle: 0, steer: 0 }, 1 / 60);
      collideAll(i % 2 ? [a, b] : [b, a], () => true); // in either order
    }
    assert.ok(b.z - a.z > 2.5 - 1e-9, 'does not drive through it');
    return b.z - from;
  };
  assert.ok(drive(0) < 0.05 && drive(1) < 0.1, `${drive(0)} ${drive(1)}`);
  const some = drive(0.5, 12), hard = drive(0.5, MAX_SPEED);
  assert.ok(some > 0.5 && hard > some * 2, `${some} ${hard}`);
});

test('a Spiky flies off the top of a ramp by how fast it climbs, others stay on the ground', () => {
  // Up the ramp in the middle of Stormspire, or onto the side deck of Showdown
  const [x, z, yaw] = ARENA === 'showdown' ? [-80, -35, Math.PI / 2] : [0, -15, 0];
  const climb = (v, orbitT) => {
    const k = newKart(x, groundAt(x, z, 1), z, yaw);
    Object.assign(k, { speed: v, vx: Math.sin(yaw) * v, vz: Math.cos(yaw) * v, orbitT });
    let air = 0, top = 0;
    for (let i = 0; i < 120 && !(air && k.grounded); i++) {
      stepKart(k, { throttle: v / MAX_SPEED / (orbitT ? 1.5 : 1), steer: 0 }, 1 / 60);
      if (k.hop) { air++; top = Math.max(top, k.y - groundAt(k.x, k.z, k.y)); }
    }
    return { air: air / 60, top };
  };
  assert.equal(climb(MAX_SPEED, 0).air, 0);
  const slow = climb(MAX_SPEED, 5), fast = climb(MAX_SPEED * 1.5, 5);
  assert.ok(fast.air > 0.57 && fast.air < 0.7 && fast.top > 1.2 && (ARENA !== 'showdown' || fast.top < 2.3), JSON.stringify(fast));
  assert.ok(slow.air > 0 && slow.air < fast.air && slow.top < fast.top, JSON.stringify([slow, fast]));
});

test('riding up a wall never takes a kart over a rail or up a ledge', () => {
  // Every wall in the arena, hit from the ground around it at Spiky's speed
  let rides = 0, seed = 7;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let n = 0; n < 4000; n++) {
    const p = platforms[Math.floor(rnd() * platforms.length)], x = p.x0 + rnd() * (p.x1 - p.x0), z = p.z0 + rnd() * (p.z1 - p.z0);
    const y = groundAt(x, z, 100), yaw = rnd() * 6.28;
    if (y === -Infinity || blocked(x, z, y, yaw)) continue;
    const k = newKart(x, y, z, yaw);
    k.speed = MAX_SPEED * 1.5;
    k.vx = Math.sin(yaw) * k.speed;
    k.vz = Math.cos(yaw) * k.speed;
    let foot = null;
    for (let i = 0; i < 90; i++) {
      stepKart(k, { throttle: 1, steer: 0 }, 1 / 60);
      if (k.climb) { rides += foot === null; foot = k.climbY; } else if (foot !== null) {
        if (k.grounded) assert.ok(k.y - foot < 0.71, `from ${foot} to ${k.y} at ${k.x}, ${k.z}`);
        foot = null;
      }
    }
  }
  assert.ok(rides > 100, String(rides));
});

test('a frozen kart slides a little the way it was going, then stops, and cannot be driven', () => {
  const k = openCourt();
  k.speed = k.vz = MAX_SPEED;
  freezeKart(k, 3);
  const z = k.z;
  for (let i = 0; i < stepsIn(2.83); i++) stepKart(k, { throttle: 1, steer: 1 }, STEP);
  assert.ok(k.z - z > 11 && k.z - z < 19, 'slid ' + (k.z - z));
  assert.equal(k.yaw, 0);
  assert.ok(Math.hypot(k.vx, k.vz) < 2.5);
  for (let i = 0; i < stepsIn(0.67); i++) stepKart(k, { throttle: 1, steer: 0 }, STEP);
  assert.ok(k.speed > 5, 'drives again once thawed');
});

test('a kart balances half over an edge, can drive back, and is carried over by its speed', { skip: ARENA !== 'showdown' && 'measured on Showdown' }, () => {
  const x = 163, top = 3 * 2.72;
  let edge = 0;
  while (groundAt(x, edge + 0.05, 8.5) > 8) edge += 0.05;
  const run = (k, seconds, throttle = 0) => { for (let i = 0; i < stepsIn(seconds); i++) stepKart(k, { throttle, steer: 0 }, STEP); return k; };
  const at = (off) => run(newKart(x, top, edge + off, 0), 2);
  const leans = [-1, -0.5, 0, 0.4, 0.8].map((off) => {
    const k = at(off);
    assert.equal(k.y, top, 'still up there at ' + off);
    assert.ok(Math.abs(k.z - edge - off) < 1e-6, 'does not creep');
    return k.pitch;
  });
  for (let i = 1; i < leans.length; i++) assert.ok(leans[i] > leans[i - 1] + 0.05, 'leans further out: ' + leans);
  assert.equal(at(1.6).y, 0, 'tips over past the balance point');
  const back = run(at(0.8), 1, -1);
  assert.ok(back.z < edge - 4 && back.y === top && Math.abs(back.pitch) < 0.05);
  // Rolling up to it slowly stops there. At speed the same braking is too late.
  const roll = (v) => { const k = newKart(x, top, edge - 1, 0); k.speed = k.vz = v; return run(k, 2.5); };
  assert.equal(roll(4).y, top);
  assert.equal(roll(14).y, 0);
});

test('changing direction never steers a kart against the way it is rolling', () => {
  for (const [from, throttle] of [[24, -1], [10, -1], [5, -1], [-24, 1], [-10, 1]]) {
    const k = openCourt(), { x, z } = k;
    k.speed = k.vz = from;
    let turned = 0;
    for (let i = 0; i < 150; i++) {
      const yaw = k.yaw, rolling = k.vx * Math.sin(yaw) + k.vz * Math.cos(yaw);
      stepKart(k, { throttle, steer: 1 }, 1 / 60);
      Object.assign(k, { x, z }); // endless ground
      const rate = (k.yaw - yaw) * 60;
      if (Math.abs(rolling) > 0.5) assert.ok(rate * rolling < 0.01, `from ${from}: turns ${rate} at ${rolling}`);
      assert.ok(Math.abs(rate) < 0.3 + Math.max(Math.abs(rolling), Math.hypot(k.vx, k.vz)) * 0.9, `from ${from}: spins ${rate} at ${rolling}`);
      turned = rate;
    }
    assert.ok(turned * throttle < -2, 'steers fully again the other way');
  }
});

test('a hop while reversing keeps the steering the same way round', () => {
  for (const speed of [15, -15]) {
    const k = openCourt();
    Object.assign(k, { speed, vz: speed, y: 3, grounded: false });
    stepKart(k, { throttle: Math.sign(speed), steer: 1 }, 1 / 60);
    assert.ok(k.yaw * speed < 0);
  }
});

test('the side entry past the pillar is just wide enough with a third of the kart over the edge', { skip: ARENA !== 'showdown' && 'measured on Showdown' }, () => {
  const W = 2.72, deck = groundAt(75 * W, -10 * W, 100);
  for (const s of [1, -1]) { // both bases
    const room = (z) => !blocked(68 * W * s, -z * W * s, deck, Math.PI / 2);
    let z = 18;
    while (z > 17 && room(z)) z -= 0.005;
    const over = z + 0.5 - 18; // in kart widths
    assert.ok(over > 0.3 && over < 0.36, 'hangs over by ' + over);
    // Slowly around the pillar and down onto the flag platform
    const k = newKart(71.5 * W * s, deck, -17.84 * W * s, -Math.PI / 2 * s);
    const path = [[66, -17.84], [64.6, -17], [62.3, -13.5], [59, -8]];
    for (let i = 0; path.length && i < 900; i++) {
      const dx = path[0][0] * W * s - k.x, dz = path[0][1] * W * s - k.z, e = Math.atan2(dx, dz) - k.yaw;
      if (Math.hypot(dx, dz) < 1.3) { path.shift(); continue; }
      stepKart(k, { throttle: Math.hypot(k.vx, k.vz) < 6 ? 1 : 0, steer: Math.max(-1, Math.min(1, -3 * Math.atan2(Math.sin(e), Math.cos(e)))) }, 1 / 60);
      assert.ok(k.y > 7, 'fell at ' + k.x / W + ', ' + k.z / W);
    }
    assert.equal(path.length, 0, 'gets through');
  }
});

test('a fast kart flies when flat ground turns into a slope down, as long as off a ramp top', () => {
  const [x, z, yaw] = ARENA === 'showdown' ? [77 * 2.72, -13 * 2.72, Math.PI] : [0, 0, 0];
  const [X, Z, YAW] = ARENA === 'showdown' ? [-80, -35, Math.PI / 2] : [0, -15, 0];
  const drive = (px, pz, turn, v, timers) => {
    const k = newKart(px, groundAt(px, pz, timers.from ?? 100), pz, turn);
    Object.assign(k, { speed: v, vx: Math.sin(turn) * v, vz: Math.cos(turn) * v, orbitT: 0, ...timers });
    let air = 0;
    for (let i = 0; i < 150 && !(air && k.grounded); i++) {
      stepKart(k, { throttle: 1, steer: 0 }, 1 / 60);
      if (!k.hop) continue;
      air++;
      assert.ok(k.y > groundAt(k.x, k.z, k.y) - 0.01, 'never below the slope');
    }
    return air / 60;
  };
  assert.equal(drive(x, z, yaw, MAX_SPEED, {}), 0, 'ordinary driving stays on the ground');
  const spiky = drive(x, z, yaw, MAX_SPEED * 1.5, { orbitT: 5 }), up = drive(X, Z, YAW, MAX_SPEED * 1.5, { orbitT: 5, from: 1 });
  // The ramp of Stormspire is so short that the kart lands at its foot
  assert.ok(ARENA === 'showdown' ? spiky > 0.57 && Math.abs(spiky - up) < 0.08 : spiky > 0.15 && spiky < up, `${spiky} down, ${up} up`);
  assert.ok(drive(x, z, yaw, MAX_SPEED * 1.5, { boostT: 5 }) > 0.15, 'a boost too');
  assert.ok(drive(x, z, yaw, MAX_SPEED * 1.46, { starT: 5 }) > 0.15, 'Invincibility too');
});

test('driving into a slope throws the nose up past it, by how fast, and it settles on the slope', { skip: ARENA !== 'showdown' && 'measured on Showdown' }, () => {
  const [x, z, yaw] = [-80, -35, Math.PI / 2];
  const nose = [6, 12, 18, 24].map((v) => {
    const k = newKart(x, groundAt(x, z, 1), z, yaw);
    Object.assign(k, { speed: v, vx: Math.sin(yaw) * v, vz: Math.cos(yaw) * v });
    let up = 0;
    for (let i = 0; i < 120; i++) { stepKart(k, { throttle: v / MAX_SPEED, steer: 0 }, 1 / 60); up = Math.max(up, -k.pitch); }
    return up;
  });
  assert.ok(nose[0] < nose[1] && nose[1] < nose[2] && nose[2] < nose[3] && nose[3] - nose[0] > 0.06, String(nose));
});

test('braking to change direction, either way, hardly turns a kart', () => {
  const run = (v, throttle) => {
    const k = openCourt(), { x, z } = k;
    k.speed = k.vz = v;
    let last = 0, step = 0, turned = 0;
    for (let i = 0; i < 40; i++) {
      const yaw = k.yaw;
      stepKart(k, { throttle, steer: 1 }, 1 / 60);
      Object.assign(k, { x, z });
      const rate = (k.yaw - yaw) * 60;
      step = Math.max(step, Math.abs(rate - last));
      last = rate;
    }
    turned = Math.abs(k.yaw);
    return { turned, step };
  };
  const drive = run(MAX_SPEED, 1), brake = run(MAX_SPEED, -1), back = run(-MAX_SPEED, 1);
  assert.ok(brake.turned > drive.turned * 0.05 && brake.turned < drive.turned * 0.15, `${brake.turned} ${drive.turned}`);
  assert.ok(Math.abs(back.turned - brake.turned) < 0.01, 'the same from reverse into forward');
  assert.ok(brake.step < 0.3 && back.step < 0.3, 'without a jerk');
});

test('a kart is at top speed in 1.75 seconds, brakes from it in 1.33 and rolls out in 2.42', () => {
  const time = (v, throttle, done) => {
    const k = openCourt(), { x, z } = k;
    k.speed = k.vz = v;
    for (let i = 1; ; i++) {
      stepKart(k, { throttle, steer: 0 }, 1 / 60);
      Object.assign(k, { x, z });
      if (done(k.vz) || i > 600) return i / 60;
    }
  };
  for (const [t, want] of [[time(0, 1, (v) => v >= 23.5), 1.75], [time(MAX_SPEED, -1, (v) => v <= 0), 1.33], [time(MAX_SPEED, 0, (v) => v < 0.05), 2.42]])
    assert.ok(Math.abs(t - want) < 0.03, `${t} instead of ${want}`);
});

test('a Spiky that flies off the middle ramp of Stormspire still takes the jump pad behind it', { skip: ARENA !== 'stormspire' }, () => {
  for (const v of [MAX_SPEED, MAX_SPEED * 1.5]) {
    const k = newKart(0, groundAt(0, -15, 1), -15, 0);
    Object.assign(k, { speed: v, vz: v, orbitT: 5 });
    let jumps = 0;
    for (let i = 0; i < 240 && k.z < 50; i++) {
      if (stepKart(k, { throttle: v / MAX_SPEED / 1.5, steer: 0 }, 1 / 60) === 'jump') jumps++;
      assert.ok(k.y > -1, `falls at ${v}, z ${k.z}`);
    }
    assert.equal(jumps, 1);
  }
});
