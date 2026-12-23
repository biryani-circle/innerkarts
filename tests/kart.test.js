import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Box3, Vector3 } from 'three';
import { createRacer } from '../public/js/kart.js';
import { ARENA, platforms, spawns, groundAt, solidAt } from '../shared/map.js';
import { referenceCamera } from '../public/js/reference-camera.js';
import { newKart, stepKart, freezeKart, groundTilt, MAX_SPEED, PACE } from '../shared/physics.js';

// The recording was driven at PACE 1. Faster karts take the same lines in less time,
// so these tests divide the step by PACE and compare against the recorded distances.

function openCourt() {
  return ARENA === 'showdown' ? newKart(95, 0, 35, 0) : newKart(91, 0, 8, 0);
}

test('holding W+D or W+A slides round a two-kart diameter at the recorded lap time', () => {
  const racer = createRacer('red');
  const length = new Box3().setFromObject(racer.body).getSize(new Vector3()).z;
  racer.dispose();
  for (const steer of [-1, 1]) {
    for (const entry of [0, MAX_SPEED]) {
      const k = openCourt();
      if (ARENA !== 'showdown') Object.assign(k, { x: entry ? 86 : 90, z: 3 });
      k.speed = k.vz = entry;
      const xs = [], zs = [];
      let yaw;
      for (let i = 0; i < 240; i++) {
        stepKart(k, { throttle: 1, steer }, 1 / 60);
        assert.ok(k.grounded);
        if (i < 75) continue; // Let the slide settle after the launch or the entry at speed.
        if (i === 75) yaw = k.yaw;
        xs.push(k.x);
        zs.push(k.z);
      }
      assert.ok(-steer * k.yaw > 2 * Math.PI);
      for (const axis of [xs, zs]) {
        const diameter = (Math.max(...axis) - Math.min(...axis)) / length;
        assert.ok(Math.abs(diameter - 2) < 0.04, String(diameter));
      }
      const lap = 2 * Math.PI / (Math.abs(k.yaw - yaw) / (164 / 60));
      assert.ok(Math.abs(lap * PACE - 2.25) < 0.03, String(lap));
      // The nose points well inside the direction of travel, with no extra key.
      const slip = Math.abs(Math.atan2(k.vx * Math.cos(k.yaw) - k.vz * Math.sin(k.yaw), k.vx * Math.sin(k.yaw) + k.vz * Math.cos(k.yaw)));
      assert.ok(slip > 0.7 && slip < 0.87, String(slip));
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
  for (let i = 1; i <= 75; i++) {
    stepKart(k, { throttle: 1, steer: 0 }, 1 / 60 / PACE);
    if (i === 30) assert.ok(-k.vz > 6 * PACE && -k.vz < 8 * PACE);
  }
  assert.ok(Math.abs(start - k.z - 12.61) < 0.05);
  assert.equal(k.speed, MAX_SPEED);
  assert.ok(-k.vz > 21 * PACE && -k.vz < 23 * PACE);
});

test('coast through the logged W release and D hold, then stop even with D held', () => {
  // At 37.701s D went down. W came up at 37.746s, D stayed down past 39.74s.
  for (const sign of [-1, 1]) {
    const k = openCourt();
    k.z = ARENA === 'showdown' ? 35 : -5;
    k.speed = k.vz = MAX_SPEED;
    const drive = throttle => stepKart(k, { throttle, steer: sign }, 1 / 60 / PACE);
    for (let i = 0; i < 3; i++) drive(1);
    const start = k.z;
    for (let i = 1; i <= 90; i++) {
      drive(0);
      if (i === 30) assert.ok(k.z - start > 9 && Math.hypot(k.vx, k.vz) > 15 * PACE);
      if (i === 60) assert.ok(Math.hypot(k.vx, k.vz) > 6 * PACE && -sign * k.yaw > 1.9);
    }
    assert.ok(-sign * k.yaw > 2.45 && -sign * k.yaw < 3);
    assert.equal(Math.hypot(k.vx, k.vz), 0);
    const stopped = { ...k };
    for (let i = 0; i < 28; i++) drive(0);
    assert.deepEqual(k, stopped);
  }
});

test('steering still works a quarter second after releasing W', () => {
  // W up at 58.051s, D down at 58.301s in the recording.
  const k = openCourt();
  k.z = ARENA === 'showdown' ? 31 : -5;
  k.speed = k.vz = MAX_SPEED;
  for (let i = 0; i < 90; i++) {
    if (i === 15) assert.equal(k.yaw, 0);
    stepKart(k, { throttle: 0, steer: i >= 15 ? 1 : 0 }, 1 / 60);
  }
  assert.ok(-k.yaw > 1.8 && -k.yaw < 2.1);
  assert.equal(Math.hypot(k.vx, k.vz), 0);
});

test('brief corrections retain straight-line speed and releasing steering restores it', () => {
  const k = openCourt();
  if (ARENA !== 'showdown') Object.assign(k, { x: 90, z: 3 });
  k.speed = k.vz = MAX_SPEED;
  const drive = (frames, steer) => {
    for (let i = 0; i < frames; i++) stepKart(k, { throttle: 1, steer }, 1 / 60 / PACE);
  };
  drive(6, 1);
  assert.ok(Math.hypot(k.vx, k.vz) > MAX_SPEED * 0.94);
  drive(54, 1);
  assert.ok(Math.hypot(k.vx, k.vz) < MAX_SPEED * 0.6);
  drive(60, 0);
  assert.ok(Math.hypot(k.vx, k.vz) > MAX_SPEED * 0.99);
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
  assert.equal(WEAPON_LIST.length, 15);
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
  for (const name of ['missile', 'bullet', 'snowball', 'shell', 'spikes', 'crate', 'rotor', 'mine:friend', 'mine:enemy', 'drone:friend', 'drone:enemy', 'airstrike', 'flare', 'gunbody', 'barrels']) {
    for (const attr of Object.values(equipment(name).geometry.attributes)) assert.ok(attr.array.every(Number.isFinite), name);
  }
});

test('drifting slides the kart diagonally, costs a little speed and ends with the key', () => {
  const run = (drift) => {
    const k = newKart(ARENA === 'showdown' ? 95 : 90, 0, ARENA === 'showdown' ? 25 : -6, 0);
    k.speed = k.vz = MAX_SPEED;
    let slip = 0;
    for (let i = 0; i < 70; i++) stepKart(k, { throttle: 1, steer: 1, drift }, 1 / 60);
    slip = Math.abs(Math.atan2(k.vx * Math.cos(k.yaw) - k.vz * Math.sin(k.yaw), k.vx * Math.sin(k.yaw) + k.vz * Math.cos(k.yaw)));
    return { k, slip, speed: Math.hypot(k.vx, k.vz) };
  };
  const { k, slip, speed } = run(1), turn = run(0);
  assert.ok(slip > 0.5 && slip < 0.9, 'slip ' + slip);
  assert.ok(speed > MAX_SPEED * 0.75 && speed < MAX_SPEED * 0.95, 'speed ' + speed);
  assert.ok(speed > turn.speed * 1.2, 'faster than an ordinary tight turn');
  for (let i = 0; i < 30; i++) stepKart(k, { throttle: 1, steer: 0 }, 1 / 60);
  assert.equal(k.drift, 0);
  const straight = newKart(k.x, 0, 25, 0), held = { ...straight };
  for (let i = 0; i < 30; i++) { stepKart(straight, { throttle: 1, steer: 0 }, 1 / 60); stepKart(held, { throttle: 1, steer: 0, drift: 1 }, 1 / 60); }
  assert.deepEqual(held, straight, 'the key does nothing without steering');
});

test('karts tilt with a ramp whichever way they face, and lean out over an edge', { skip: ARENA !== 'showdown' && 'measured on Showdown' }, () => {
  const [x, z] = [19 * 2.72, 9 * 2.72], y = groundAt(x, z, 20); // the ramp climbs toward the middle
  const slope = Math.atan(3 / 11);
  const settle = (yaw) => { const k = newKart(x, y, z, yaw); for (let i = 0; i < 40; i++) stepKart(k, { throttle: 0, steer: 0 }, 1 / 60); return k; };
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

test('a frozen kart slides a little the way it was going, then stops, and cannot be driven', () => {
  const k = openCourt();
  k.speed = k.vz = MAX_SPEED;
  freezeKart(k, 3);
  const z = k.z;
  for (let i = 0; i < 170; i++) stepKart(k, { throttle: 1, steer: 1 }, 1 / 60);
  assert.ok(k.z - z > 3 && k.z - z < 7, 'slid ' + (k.z - z));
  assert.equal(k.yaw, 0);
  assert.ok(Math.hypot(k.vx, k.vz) < 0.4);
  for (let i = 0; i < 40; i++) stepKart(k, { throttle: 1, steer: 0 }, 1 / 60);
  assert.ok(k.speed > 5, 'drives again once thawed');
});

test('a kart balances half over an edge, can drive back, and is carried over by its speed', { skip: ARENA !== 'showdown' && 'measured on Showdown' }, () => {
  const x = 163, top = 3 * 2.72;
  let edge = 0;
  while (groundAt(x, edge + 0.05, 8.5) > 8) edge += 0.05;
  const run = (k, n, throttle = 0) => { for (let i = 0; i < n; i++) stepKart(k, { throttle, steer: 0 }, 1 / 60); return k; };
  const at = (off) => run(newKart(x, top, edge + off, 0), 120);
  const leans = [-1, -0.5, 0, 0.4, 0.8].map((off) => {
    const k = at(off);
    assert.equal(k.y, top, 'still up there at ' + off);
    assert.ok(Math.abs(k.z - edge - off) < 1e-6, 'does not creep');
    return k.pitch;
  });
  for (let i = 1; i < leans.length; i++) assert.ok(leans[i] > leans[i - 1] + 0.05, 'leans further out: ' + leans);
  assert.equal(at(1.6).y, 0, 'tips over past the balance point');
  const back = run(at(0.8), 60, -1);
  assert.ok(back.z < edge - 4 && back.y === top && Math.abs(back.pitch) < 0.05);
  // Rolling up to it slowly stops there. At speed the same braking is too late.
  const roll = (v) => { const k = newKart(x, top, edge - 1, 0); k.speed = k.vz = v; return run(k, 150); };
  assert.equal(roll(6).y, top);
  assert.equal(roll(14).y, 0);
});
