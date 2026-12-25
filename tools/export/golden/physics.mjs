// What single calls of shared/physics.js answer in this thread's arena, for
// sim/src/physics.rs to match. Whole drives are in drive.mjs.
import * as map from '../../../shared/map.js';
import * as physics from '../../../shared/physics.js';
import { STEP } from '../../../shared/net.js';
import { Recorder } from './recorder.mjs';
import { FIELDS, toRow, fromRow, kart, kartAt, place, input, yaw, short, groundBelow, solids, slopes } from './karts.mjs';

// Nearly every step is the server's. A browser that falls behind makes longer ones.
const dt = (rng) => rng.pick([STEP, STEP, STEP, 1 / 60]);
const top = (p) => p.top ?? p.y1;
// The server's rule in a match: teammates bump, and so do enemies unless one is ramming.
// In a recording the karts take turns being red and blue.
export const bumps = (karts) => (a, b) => karts.indexOf(a) % 2 === karts.indexOf(b) % 2 || !(physics.ramming(a) || physics.ramming(b));

// A kart with its tail against the lip of a ledge it can back onto, where the arena has
// such ledges, and on its way backward.
const ledges = solids.filter((p) => p.kind === 'wing' || p.kind === 'deck');
function backingUp(rng) {
  if (!ledges.length) return { ...kart(rng), speed: rng.between(-20, -1) };
  const p = rng.pick(ledges), i = Math.floor(rng.random() * p.edges.length), { nx, nz } = p.edges[i];
  const [ax, az] = p.points[i], [bx, bz] = p.points[(i + 1) % p.points.length];
  const along = rng.between(0, 1), out = rng.between(1.3, 2.6);
  const x = short(ax + (bx - ax) * along - nx * out), z = short(az + (bz - az) * along - nz * out);
  // On the ground beside the ledge, or part of the way up its side already.
  const y = rng.pick([groundBelow(x, z), map.groundAt(x, z, top(p) - 1), short(top(p) - rng.between(0, 1.6))].filter(Number.isFinite));
  const k = physics.newKart(x, y, z, short(Math.atan2(-nx, -nz) + rng.between(-1.2, 1.2)));
  k.speed = rng.between(-20, -1);
  k.vx = short(Math.sin(k.yaw) * k.speed);
  k.vz = short(Math.cos(k.yaw) * k.speed);
  return k;
}

// A kart beside a piece that stands taller than its wheels, within a step's reach of its side.
const walls = solids.filter((p) => top(p) - (p.bottom ?? p.y0) > 1.2);
function atWall(rng) {
  for (let i = 0; i < 40; i++) {
    const p = rng.pick(walls), reach = 3.4;
    const x = rng.between(p.x0 - reach, p.x1 + reach), z = rng.between(p.z0 - reach, p.z1 + reach), y = groundBelow(x, z);
    if (y > -Infinity && top(p) - y > 1.2 && !map.blocked(x, z, y)) return { x, y, z, p };
  }
  return { ...place(rng), p: rng.pick(walls) };
}
const toward = (at, rng) => short(Math.atan2((at.p.x0 + at.p.x1) / 2 - at.x, (at.p.z0 + at.p.z1) / 2 - at.z) + rng.between(-1.1, 1.1));
// Driving into it: fast enough to ride up, or only to be thrown back.
function intoWall(rng) {
  const at = atWall(rng), heading = toward(at, rng), k = physics.newKart(at.x, at.y, at.z, heading);
  k.speed = rng.pick([rng.between(2, 24), rng.between(10, 36), -rng.between(4, 24)]);
  const slip = rng.between(-0.3, 0.3);
  k.vx = short(Math.sin(heading + slip) * k.speed);
  k.vz = short(Math.cos(heading + slip) * k.speed);
  k.corner = rng.pick([0, rng.between(-1, 1)]);
  if (rng.chance(0.15)) k.thrown = 1;
  if (rng.chance(0.15)) k.boostT = rng.between(0, 1.2);
  if (rng.chance(0.15)) k.orbitT = rng.between(0, 6);
  if (rng.chance(0.1)) k.coldT = rng.between(0, 5);
  if (rng.chance(0.2)) { k.grounded = false; k.y = short(k.y + rng.between(0.05, 1.5)); k.vy = rng.between(-10, 8); }
  return k;
}
// Punched into it: sliding or flying, turning, at any speed a punch leaves.
function punchedIntoWall(rng) {
  const at = atWall(rng), way = toward(at, rng), k = physics.newKart(at.x, at.y, at.z, yaw(rng));
  const fast = rng.pick([rng.between(4, 30), rng.between(20, 90)]);
  k.vx = short(Math.sin(way) * fast);
  k.vz = short(Math.cos(way) * fast);
  k.slideT = rng.pick([rng.between(0.05, 2.1), rng.between(0.05, 2.1), 0.004]);
  k.spin = rng.pick([0, rng.between(-4.6, 4.6), rng.between(-4.6, 4.6)]);
  if (rng.chance(0.5)) { k.grounded = false; k.y = short(k.y + rng.between(0, 2)); k.vy = rng.between(-12, 14); }
  if (rng.chance(0.1)) k.iceT = rng.between(0, 3);
  return k;
}
// Up a wall and about to come down at its foot, where it rolls back.
function downWall(rng) {
  const at = atWall(rng), heading = toward(at, rng), k = physics.newKart(at.x, at.y, at.z, heading), to = heading + rng.between(-0.5, 0.5);
  Object.assign(k, { climb: rng.between(0.5, 40), climbY: at.y, climbX: Math.sin(to), climbZ: Math.cos(to), grounded: false, thrown: 1 });
  k.y = short(at.y + rng.pick([rng.between(0, 0.05), rng.between(0, 0.05), rng.between(0, 2.5)]));
  k.vy = rng.between(-9, 4);
  k.vx = rng.between(-3, 3);
  k.vz = rng.between(-3, 3);
  k.speed = rng.between(0, 12);
  return k;
}
// On a slope or just past one of its ends, along it, with spikes or simply too fast: where
// a kart flies off the top of a ramp, or off flat ground that turns into a slope down.
function onSlope(rng) {
  const p = rng.pick(slopes), along = p.ramp.axis === 'x';
  const t = rng.pick([rng.between(-0.15, 1.15), rng.between(-0.04, 0.04), rng.between(0.96, 1.04)]), across = rng.between(0.2, 0.8);
  const x = short(along ? p.x0 + (p.x1 - p.x0) * t : p.x0 + (p.x1 - p.x0) * across);
  const z = short(along ? p.z0 + (p.z1 - p.z0) * across : p.z0 + (p.z1 - p.z0) * t);
  const y = groundBelow(x, z), heading = short((along ? Math.PI / 2 : 0) + rng.pick([0, Math.PI]) + rng.between(-0.2, 0.2));
  const k = physics.newKart(x, y > -Infinity ? y : 0, z, heading);
  k.speed = rng.between(12, 36);
  k.vx = short(Math.sin(heading) * k.speed);
  k.vz = short(Math.cos(heading) * k.speed);
  if (rng.chance(0.6)) k.orbitT = rng.pick([rng.between(0, 6), 0.004]);
  if (rng.chance(0.3)) k.boostT = rng.between(0, 1.2);
  if (rng.chance(0.2)) { k.slideT = rng.between(0, 1.5); k.grounded = rng.chance(0.5); k.vy = rng.between(-4, 8); }
  return k;
}

export default function physicsSuite(arena) {
  const rec = new Recorder('physics', arena);

  // The one case that names the fields, so the order of every other row is pinned to them.
  rec.record('newKart', 'exact', 6, (rng) => [rng.between(-100, 100), rng.between(-2, 20), rng.between(-100, 100), yaw(rng)],
    (x, y, z, heading) => ({ fields: FIELDS, kart: physics.newKart(x, y, z, heading) }));

  // Only multiplication and assignment: the same in any language.
  rec.record('freezeKart', 'exact', 40, (rng) => [toRow(kart(rng)), rng.pick([3, rng.between(0, 5)])], (row, seconds) => {
    const k = fromRow(row);
    physics.freezeKart(k, seconds);
    return toRow(k);
  });
  rec.record('knockKart', 'exact', 40, (rng) => [toRow(kart(rng)), rng.between(-12, 12), rng.between(0, 16), rng.between(-12, 12)], (row, vx, vy, vz) => {
    const k = fromRow(row);
    physics.knockKart(k, vx, vy, vz);
    return toRow(k);
  });
  rec.record('ramming', 'exact', 12, (rng) => [rng.pick([0, 0, 0.004, rng.between(0, 6)]), rng.pick([0, 0, rng.between(0, 5)])],
    (orbitT, starT) => physics.ramming({ orbitT, starT }));

  // From here on a heading's sine and cosine, an arc tangent, an exponential or a power take
  // part, so the answers are close and not exact (see recorder.mjs).
  rec.record('supportAt', 'close', 400, (rng) => { const k = kart(rng); return [k.x, k.y, k.z]; }, physics.supportAt);
  rec.record('groundTilt', 'close', 300, (rng) => { const k = kart(rng); return [k.x, k.y, k.z, k.yaw]; },
    (x, y, z, heading) => { const t = physics.groundTilt(x, y, z, heading); return [t.pitch, t.roll, t.dip]; });
  rec.record('tiltKart', 'close', 220, (rng) => [toRow(kart(rng)), dt(rng)], (row, step) => {
    const k = fromRow(row);
    physics.tiltKart(k, step);
    return [k.pitch, k.roll, k.pitchV, k.rollV, k.dip];
  });
  // A kart that is only seen from outside is jolted by what it hit.
  rec.record('seenHit', 'close', 60, (rng) => [yaw(rng), rng.pick([0, rng.between(-2, 2)]), rng.pick([0, rng.between(-2, 2)]), rng.between(-1, 1), rng.between(-1, 1), rng.between(0, 40), rng.chance(0.4)],
    (heading, pitchV, rollV, x, z, v, up) => { const k = { yaw: heading, pitchV, rollV }; physics.seenHit(k, x, z, v, up); return [k.pitchV, k.rollV]; });

  // Punches: how one turns a kart, how much of a ramp is under it, and the flight itself.
  rec.record('punchSpin', 'close', 80, (rng) => [rng.between(-60, 60), rng.between(-60, 60), yaw(rng), rng.between(-3, 3), rng.between(-3, 3)],
    (x, z, heading, dx, dz) => physics.punchSpin({ x, z, yaw: heading }, { x: short(x + dx), z: short(z + dz) }));
  // On a slope more often than not, standing on it or a little above, with and without a heading.
  const onGround = (rng) => { const at = rng.chance(0.7) ? onSlope(rng) : kart(rng); return [at.x, short(at.y + rng.pick([0, 0, rng.between(0, 0.9)])), at.z]; };
  rec.record('onRamp', 'close', 300, (rng) => [...onGround(rng), rng.pick([null, yaw(rng), yaw(rng)])],
    (x, y, z, heading) => physics.onRamp({ x, y, z }, heading));
  const ramp = (rng) => rng.pick([0, 0, 1, rng.between(0, 1), -rng.between(0.1, 0.6)]);
  rec.record('punchKart', 'close', 80, (rng) => [toRow(kart(rng)), yaw(rng), rng.pick([0, rng.between(-4.6, 4.6)]), rng.pick([1, 1, rng.between(0.1, 1)]), ramp(rng)], (row, heading, spin, power, onto) => {
    const k = fromRow(row);
    physics.punchKart(k, heading, spin, power, onto);
    return toRow(k);
  });
  rec.record('crashDamage', 'close', 120, (rng) => [rng.pick([rng.between(0, 30), rng.between(0, 110)]), rng.pick([0, rng.between(0, 50)])], physics.crashDamage);
  // A punched kart and one in its way. null: it only brushes past and keeps its speed.
  rec.record('passPunch', 'close', 120, (rng) => {
    const s = kart(rng), fast = rng.between(5, 90), way = yaw(rng), off = way + rng.between(-1.3, 1.3), d = rng.between(0, 3.2);
    s.vx = short(Math.sin(way) * fast);
    s.vz = short(Math.cos(way) * fast);
    const moving = rng.chance(0.5);
    return [toRow(s), [short(s.x + Math.sin(off) * d), s.y, short(s.z + Math.cos(off) * d), moving ? rng.between(-24, 24) : 0, moving ? rng.between(-24, 24) : 0]];
  }, (row, [x, y, z, vx, vz]) => {
    const s = fromRow(row), pass = physics.passPunch(s, { x, y, z, vx, vz });
    return pass && [pass.yaw, pass.spin, pass.power, pass.into, s.vx, s.vz];
  });

  // The whole kart after one step, what the step reported, and how hard a punched kart hit
  // a wall in it, or null.
  const step = (row, throttle, steer, seconds) => {
    let crash = null;
    const k = fromRow(row), event = physics.stepKart(k, { throttle, steer }, seconds, (into) => {
      if (crash !== null) throw new Error('two crashes in one step');
      crash = into;
    });
    return [[toRow(k), event], crash];
  };
  rec.record('stepKart', 'close', 800, (rng) => [toRow(kart(rng)), ...input(rng), dt(rng)], step);
  rec.record('stepKart backing up', 'close', ledges.length ? 120 : 30, (rng) => [toRow(backingUp(rng)), rng.pick([-1, -1, rng.between(-1, 0)]), rng.between(-1, 1), dt(rng)], step);
  rec.record('stepKart into a wall', 'close', 400, (rng) => [toRow(intoWall(rng)), ...input(rng), dt(rng)], step);
  rec.record('stepKart down a wall', 'close', 200, (rng) => [toRow(downWall(rng)), ...input(rng), dt(rng)], step);
  rec.record('stepKart punched', 'close', 400, (rng) => [toRow(punchedIntoWall(rng)), ...input(rng), dt(rng)], step);
  rec.record('stepKart on a slope', 'close', 400, (rng) => [toRow(onSlope(rng)), rng.pick([1, 1, 0, -1]), rng.pick([0, 0, rng.between(-1, 1)]), dt(rng)], step);

  // A kart among one to three others that stand within reach, some of them a level up or
  // down, and half of them moving.
  const others = (rng, k) => Array.from({ length: 1 + Math.floor(rng.random() * 3) }, () => {
    const moving = rng.chance(0.5);
    return [short(k.x + rng.between(-3, 3)), short(k.y + rng.pick([0, 0, rng.between(-2, 2)])), short(k.z + rng.between(-3, 3)), moving ? rng.between(-24, 24) : 0, moving ? rng.between(-24, 24) : 0];
  });
  const bumped = (k) => [k.x, k.z, k.vx, k.vz, k.speed];
  rec.record('collideKarts', 'close', 300, (rng) => { const k = kart(rng); return [toRow(k), others(rng, k)]; }, (row, around) => {
    const k = fromRow(row);
    physics.collideKarts(k, around.map(([x, y, z, vx, vz]) => ({ x, y, z, vx, vz })));
    return bumped(k);
  });
  rec.record('collideAll', 'close', 80, (rng) => {
    const first = kartAt(rng, place(rng));
    const rest = others(rng, first).map(([x, y, z]) => kartAt(rng, { x, y, z }));
    return [[first, ...rest].map(toRow)];
  }, (rows) => {
    const karts = rows.map(fromRow);
    physics.collideAll(karts, bumps(karts));
    return karts.map(bumped);
  });
  return rec;
}
