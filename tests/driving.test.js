// How a kart behaves on slopes, crests, landings and walls, and how thrown weapons meet the arena.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARENA, BOUNDS, KILL_Y, groundAt, footing, blocked, solidAt, surfaceHit, spawns } from '../shared/map.js';
import { newKart, stepKart, collidePair, MAX_SPEED, CARRY_SPEED, TRAVEL } from '../shared/physics.js';
import { PROJ, slashKart, lobLaunch, lobPath, advanceProjectile, flyShot, hitsTerrain, meetSurface, shotLaunch } from '../shared/weapons.js';
import { Prediction } from '../public/js/prediction.js';

const W = 2.72, DT = 1 / 60;
// One long ramp on each map, as [x at its foot, x at its top, z]
const RAMP = ARENA === 'showdown' ? { foot: 25 * W, top: 14 * W, z: 9 * W } : { foot: 15, top: 8, z: 0 };
const UP = -Math.PI / 2, DOWN = Math.PI / 2;
const showdown = { skip: ARENA !== 'showdown' && 'measured on Showdown' };
const pace = (k) => Math.hypot(k.vx, k.vz);
function put(x, z, yaw, speed = 0) {
  const k = newKart(x, groundAt(x, z, 30), z, yaw);
  k.speed = speed;
  k.vx = Math.sin(yaw) * speed;
  k.vz = Math.cos(yaw) * speed;
  const at = footing(x, z, 30, {});
  Object.assign(k, { dx: at.dx, dz: at.dz, vy: k.vx * at.dx + k.vz * at.dz });
  return k;
}
function run(k, n, inp, each) {
  for (let i = 0; i < n; i++) { stepKart(k, { throttle: 0, steer: 0, ...inp }, DT); each?.(k, i); }
  return k;
}

test('gravity makes downhill faster than flat ground and uphill slower', () => {
  const { foot, top, z } = RAMP, n = ARENA === 'showdown' ? 70 : 30;
  const up = pace(run(put(foot - 0.5, z, UP), n, { throttle: 1 }));
  const down = pace(run(put(top + 0.5, z, DOWN), ARENA === 'showdown' ? 70 : 25, { throttle: 1 }));
  const flat = pace(run(ARENA === 'showdown' ? put(95, 25, 0) : put(91, 0, 0), ARENA === 'showdown' ? 70 : 25, { throttle: 1 }));
  assert.ok(up > 3 && up < flat, `up ${up}, flat ${flat}`);
  assert.ok(down > flat * 1.1, `down ${down}, flat ${flat}`);
});

test('slope speeds settle at a limit instead of building up, and the extra rolls off', showdown, () => {
  const k = put(RAMP.top + 1, RAMP.z, DOWN, MAX_SPEED);
  let peak = 0, last = pace(k), drop = 0;
  run(k, 130, { throttle: 1 }, () => { peak = Math.max(peak, pace(k)); drop = Math.max(drop, last - pace(k)); last = pace(k); });
  assert.ok(peak > MAX_SPEED * 1.1 && peak < MAX_SPEED * 1.3, 'peak ' + peak);
  assert.ok(drop < 0.35, 'no sudden loss at the foot: ' + drop);
  assert.ok(pace(k) < MAX_SPEED * 1.05, 'back to normal on the flat: ' + pace(k));
});

test('a parked kart holds on a slope, brakes work both ways, and coasting never rolls backward', showdown, () => {
  const mid = (RAMP.foot + RAMP.top) / 2;
  for (const yaw of [UP, DOWN, 0, Math.PI, 0.7]) {
    const k = put(mid, RAMP.z, yaw), { x, z } = k;
    run(k, 240);
    assert.deepEqual([k.x, k.z], [x, z], 'parked at ' + yaw);
  }
  const stop = (yaw) => { const k = put(mid, RAMP.z, yaw, 16), x = k.x; let n = 0; while (k.speed > 0 && n < 200) { run(k, 1, { throttle: -1 }); n++; } return [Math.abs(k.x - x), n]; };
  const [up] = stop(UP), [down] = stop(DOWN);
  assert.ok(down > up * 1.2 && down < 8, `down ${down}, up ${up}`);
  const k = put(RAMP.foot - 4, RAMP.z, UP, 12);
  let back = 0, x = k.x;
  run(k, 200, {}, () => { back = Math.max(back, k.x - x); x = k.x; });
  assert.ok(back < 1e-9 && pace(k) === 0);
});

test('driving across a slope holds its line, and only a slide drifts downhill', showdown, () => {
  const mid = (RAMP.foot + RAMP.top) / 2, k = put(mid, -8 * W, 0, 15);
  run(k, 60, { throttle: 1 });
  assert.ok(Math.abs(k.x - mid) < 0.3, 'drifted ' + (k.x - mid));
  assert.ok(k.grounded && Math.abs(k.roll) > 0.2, 'leans with the ground');
});

test('a crest at speed is a clean jump, slow driving stays down, and every landing settles', () => {
  for (const [speed, flies] of [[7, false], [MAX_SPEED, true]]) {
    const start = ARENA === 'showdown' ? RAMP.top + 3 : RAMP.top + 1;
    const k = put(start, RAMP.z, UP, speed);
    let air = 0, high = 0, turn = 0, jump = 0, y = k.y;
    run(k, 90, { throttle: speed / MAX_SPEED }, () => {
      if (!k.grounded) { air++; high = Math.max(high, k.y - groundAt(k.x, k.z, k.y)); }
      turn = Math.max(turn, Math.abs(k.pitch), Math.abs(k.roll));
      jump = Math.max(jump, Math.abs(k.y - y)); y = k.y;
      assert.ok(Math.abs(k.sus) <= TRAVEL);
    });
    assert.equal(air > 5, flies, `${speed}: ${air} steps in the air`);
    if (flies) assert.ok(high > 0.3 && high < 3 && air < 70, `high ${high}, air ${air}`);
    assert.ok(turn < 0.6, 'never flips: ' + turn);
    assert.ok(jump < 0.45, 'no vertical teleport: ' + jump);
  }
});

test('a drop compresses the springs, costs grip for a moment and settles without bouncing on', () => {
  const k = ARENA === 'showdown' ? newKart(95, 4, 25, 0) : newKart(91, 4, 0, 0);
  k.grounded = false;
  let low = 0, landings = 0, crossings = 0, sign = 0;
  for (let i = 0; i < 120; i++) {
    if (stepKart(k, { throttle: 0, steer: 0 }, DT) === 'land') { landings++; assert.ok(k.impact > 10 && k.jolt > 0.3); }
    low = Math.min(low, k.sus);
    if (Math.abs(k.sus) > 0.01 && Math.sign(k.sus) !== sign) { crossings++; sign = Math.sign(k.sus); }
  }
  assert.equal(landings, 1);
  assert.ok(low < -TRAVEL * 0.6, 'compressed ' + low);
  assert.ok(crossings <= 3, 'rebounds ' + crossings);
  assert.deepEqual([k.sus, k.susV, k.jolt, k.pitch, k.roll], [0, 0, 0, 0, 0]);
});

test('a kart in the air over a rising ramp lands on it, never inside it', () => {
  for (let i = 0; i < 12; i++) {
    const k = put(RAMP.foot + 2 + i * 0.4, RAMP.z, UP, MAX_SPEED);
    Object.assign(k, { grounded: false, vy: 2 + i * 0.3, y: k.y + 0.1 });
    run(k, 60, { throttle: 1 }, () => assert.ok(k.y >= groundAt(k.x, k.z, k.y) - 1e-6, 'below the ramp'));
  }
});

test('60 and 120 steps a second drive the same line, so 60 is enough', () => {
  const drive = (hz) => {
    const k = ARENA === 'showdown' ? put(95, 20, 0) : put(88, -4, 0);
    for (let i = 0; i < hz * 1.2; i++) stepKart(k, { throttle: 1, steer: i > hz * 0.5 ? 0.6 : 0 }, 1 / hz);
    return k;
  };
  const a = drive(60), b = drive(120);
  assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 0.35, String(Math.hypot(a.x - b.x, a.z - b.z)));
});

test('the drawn kart moves evenly over ramps and landings at every refresh rate', showdown, () => {
  for (const hz of [30, 60, 75, 144, 240]) {
    const k = put(RAMP.foot + 8, RAMP.z, UP), p = new Prediction(1, () => {});
    let acc = 0, last = null, frozen = 0, frames = 0;
    for (let i = 0; i < hz * 3; i++) {
      acc += 1 / hz;
      while (acc >= DT) { p.advance(k, { throttle: 1, steer: 0 }, []); acc -= DT; }
      const pose = p.pose(k, 1 / hz, acc * 60);
      if (last && i > hz / 2 && i < hz * 2) { frames++; if (Math.hypot(pose.x - last.x, pose.z - last.z) < pace(k) / hz * 0.5) frozen++; }
      last = pose;
    }
    assert.equal(frozen, 0, `${hz} Hz: ${frozen} of ${frames}`);
  }
});

test('walls: a glancing hit slides along, a square one stops, and backing off always works', showdown, () => {
  const z = 23 * W; // the long rail behind the middle court
  for (const x of [20 * W, -20 * W]) {
    const angle = 0.3, k = put(x > 0 ? x - 4 : x + 4, z - 5, Math.sign(x) * (Math.PI / 2 - angle), 20);
    run(k, 25, { throttle: 1 });
    assert.ok(pace(k) > 14, 'keeps going along the wall: ' + pace(k));
    assert.equal(blocked(k.x, k.z, k.y, k.yaw), false);
  }
  const k = put(19 * W, z - 8, 0, MAX_SPEED);
  run(k, 60, { throttle: 1 });
  assert.ok(pace(k) < 1);
  const at = k.z;
  run(k, 40, { throttle: -1 });
  assert.ok(at - k.z > 2, 'reversed free: ' + (at - k.z));
});

test('karts that meet on a ramp separate, stay on it and do not shake', showdown, () => {
  const mid = (RAMP.foot + RAMP.top) / 2, a = put(mid + 6, RAMP.z, UP, 14), b = put(mid - 6, RAMP.z, DOWN, 14);
  for (let i = 0; i < 90; i++) {
    for (const k of [a, b]) stepKart(k, { throttle: i < 40 ? 1 : 0, steer: 0 }, DT);
    collidePair(a, b);
    for (const k of [a, b]) assert.ok(k.y >= groundAt(k.x, k.z, k.y) - 0.5 && pace(k) < 30);
  }
  assert.ok(Math.hypot(a.x - b.x, a.z - b.z) > 2.4);
});

test('a flag carrier feels the same slope at a lower speed', showdown, () => {
  const climb = (carry) => { const k = put(RAMP.foot + 10, RAMP.z, UP, 20); k.carry = carry; run(k, 75, { throttle: 1 }); return pace(k); };
  const free = climb(0), carrying = climb(1);
  assert.ok(carrying < free && carrying > free * CARRY_SPEED * 0.9, `${carrying} of ${free}`);
});

test('rough driving anywhere never leaves a kart inside the ground or a wall', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  for (let n = 0; n < 60; n++) {
    const s = [...spawns.red, ...spawns.blue][n % (spawns.red.length * 2)], k = newKart(s.x, s.y, s.z, s.yaw);
    let inp = { throttle: 1, steer: 0 };
    for (let i = 0; i < 900 && k.y > KILL_Y; i++) {
      if (i % 25 === 0) inp = { throttle: rnd() < 0.8 ? 1 : -1, steer: rnd() * 2 - 1, drift: rnd() < 0.3 ? 1 : 0 };
      if (i % 150 === 149) k.boostT = 1;
      stepKart(k, inp, DT);
      for (const key in k) assert.ok(Number.isFinite(k[key]) || typeof k[key] === 'boolean', key);
      const g = groundAt(k.x, k.z, k.y);
      if (k.grounded) assert.ok(k.y >= g - 1e-6 || g - k.y < 0.71, `sunk ${g - k.y}`);
      assert.ok(pace(k) < MAX_SPEED * 2 && Math.abs(k.vy) < 80);
    }
  }
});

test('surface contact finds the face that was hit and its angle', showdown, () => {
  const slope = Math.atan(3 / 11), x = (RAMP.foot + RAMP.top) / 2, y = groundAt(x, RAMP.z, 20);
  const ramp = surfaceHit({ x, y: y + 0.2, z: RAMP.z }, { x, y: y - 0.2, z: RAMP.z });
  assert.ok(Math.abs(Math.acos(ramp.n.y) - slope) < 1e-6 && ramp.n.x > 0 && Math.abs(ramp.f - 0.5) < 1e-6);
  const f = footing(x, RAMP.z, 20, {});
  assert.ok(Math.abs(Math.atan(f.dx) + slope) < 1e-9 && f.dz === 0);
  const back = 85 * W; // the rail behind the blue deck
  const wall = surfaceHit({ x: back - 3, y: 11, z: 0 }, { x: back, y: 11, z: 0 });
  assert.ok(wall.n.x < -0.99 && Math.abs(wall.n.y) < 1e-9);
});

test('a sentry bounces off walls, a Lob-Grenuke sticks where it hits, and nothing ends inside anything', () => {
  let bounced = 0, stuck = 0, thrown = 0;
  for (const s of [...spawns.red, ...spawns.blue]) for (let a = 0; a < 12; a++) for (const kind of ['sticky', 'sentry', 'shell']) for (const power of [0, 0.3, 0.8]) {
    const k = newKart(s.x, s.y, s.z, a * Math.PI / 6), p = lobLaunch(k, power);
    if (solidAt(p.x, p.y, p.z)) continue;
    thrown++;
    let met = null;
    for (let i = 0; i < 1200 && p.y > KILL_Y && (!met || met === 'bounce'); i++) {
      const old = { x: p.x, y: p.y, z: p.z };
      advanceProjectile(p, PROJ[kind].grav, 1 / 240);
      if (!hitsTerrain(p, old.y)) continue;
      met = meetSurface(p, kind, old);
      if (met === 'bounce') bounced++;
      assert.equal(solidAt(p.x, p.y, p.z), false, kind + ' inside a wall');
    }
    if (p.y <= KILL_Y) continue;
    const gap = p.y - groundAt(p.x, p.z, p.y);
    assert.equal(met, 'end');
    if (kind === 'sentry') assert.ok(gap < 0.1, `${kind} stopped ${gap} above the floor`);
    if (kind === 'sticky' && gap > 1) stuck++; // up on a wall
    // What the bots and the aiming expect is where it goes
    const [x, , z] = lobPath(k, power, kind).at(-1);
    assert.ok(Math.hypot(x - p.x, z - p.z) < 0.01, `preview off by ${Math.hypot(x - p.x, z - p.z)}`);
  }
  assert.ok(thrown > 400 && bounced > 25 && stuck > 25, `${thrown} ${bounced} ${stuck}`);
});

test('straight weapons never climb or dip with the ground, and a ramp stops them like a wall', showdown, () => {
  for (const kind of ['rocket', 'heavy', 'bullet', 'frost']) {
    // From the flat toward the foot of a ramp, from its top over the way down, and tilted on it
    for (const [x, yaw] of [[RAMP.foot + 8, UP], [RAMP.top - 4, DOWN], [(RAMP.foot + RAMP.top) / 2, UP], [(RAMP.foot + RAMP.top) / 2, DOWN]]) {
      const k = run(put(x, RAMP.z, yaw), 60), s = shotLaunch(k, kind)[0], { x: x0, y: y0, vx, vy } = s;
      let hit = false;
      for (let i = 0; i < 400 && !hit; i++) {
        flyShot(s, kind, 0.3 / PROJ[kind].speed);
        assert.ok(Math.abs(s.y - (y0 + (s.x - x0) * vy / vx)) < 1e-6, kind + ' left its line');
        hit = solidAt(s.x, s.y, s.z);
      }
      if (x > RAMP.foot) {
        assert.ok(Math.abs(vy) < 1e-9, 'level from flat ground');
        assert.ok(hit && s.x < RAMP.foot && s.x > RAMP.top, `${kind} hits the slope, at ${s.x}`);
      }
    }
  }
});

test('a Sonic Slash off a ramp keeps the kart on the ground it comes out on', showdown, () => {
  let checked = 0;
  for (const yaw of [UP, DOWN]) for (let x = RAMP.foot + 12; x > RAMP.top - 12; x -= 1.5) {
    const k = run(put(x, RAMP.z, yaw, MAX_SPEED), 6, { throttle: 1 });
    if (!k.grounded) continue;
    slashKart(k);
    if (!k.grounded || k.y - groundAt(k.x, k.z, k.y) > 0.1) continue; // came out over an edge
    if (yaw === UP && Math.abs(k.x - RAMP.top) < 1) continue; // at the very top, where any fast kart jumps
    stepKart(k, { throttle: 1, steer: 0 }, DT);
    assert.ok(k.grounded, `thrown into the air from ${x}`);
    checked++;
  }
  assert.ok(checked > 15, String(checked));
});
