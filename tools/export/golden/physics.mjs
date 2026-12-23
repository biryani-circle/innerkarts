// What single calls of shared/physics.js answer in this thread's arena, for
// sim/src/physics.rs to match. Whole drives are in drive.mjs.
import * as map from '../../../shared/map.js';
import * as physics from '../../../shared/physics.js';
import { STEP } from '../../../shared/net.js';
import { Recorder } from './recorder.mjs';
import { FIELDS, toRow, fromRow, kart, kartAt, place, input, yaw, short, groundBelow, solids } from './karts.mjs';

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

  // From here on a heading's sine and cosine, an arc tangent or an exponential take part,
  // so the answers are close and not exact (see recorder.mjs).
  rec.record('supportAt', 'close', 400, (rng) => { const k = kart(rng); return [k.x, k.y, k.z]; }, physics.supportAt);
  rec.record('groundTilt', 'close', 300, (rng) => { const k = kart(rng); return [k.x, k.y, k.z, k.yaw]; },
    (x, y, z, heading) => { const t = physics.groundTilt(x, y, z, heading); return [t.pitch, t.roll, t.dip]; });
  rec.record('tiltKart', 'close', 150, (rng) => [toRow(kart(rng)), dt(rng)], (row, step) => {
    const k = fromRow(row);
    physics.tiltKart(k, step);
    return [k.pitch, k.roll, k.pitchV, k.rollV, k.dip];
  });

  // The whole kart after one step, and what the step reported.
  const step = (row, throttle, steer, seconds) => {
    const k = fromRow(row), event = physics.stepKart(k, { throttle, steer }, seconds);
    return [toRow(k), event];
  };
  rec.record('stepKart', 'close', 640, (rng) => [toRow(kart(rng)), ...input(rng), dt(rng)], step);
  rec.record('stepKart backing up', 'close', ledges.length ? 120 : 30, (rng) => [toRow(backingUp(rng)), rng.pick([-1, -1, rng.between(-1, 0)]), rng.between(-1, 1), dt(rng)], step);

  // A kart among one to three others that stand within reach, some of them a level up or down.
  const others = (rng, k) => Array.from({ length: 1 + Math.floor(rng.random() * 3) }, () =>
    [short(k.x + rng.between(-3, 3)), short(k.y + rng.pick([0, 0, rng.between(-2, 2)])), short(k.z + rng.between(-3, 3))]);
  rec.record('collideKarts', 'close', 220, (rng) => { const k = kart(rng); return [toRow(k), others(rng, k), dt(rng)]; }, (row, around, seconds) => {
    const k = fromRow(row);
    physics.collideKarts(k, around.map(([x, y, z]) => ({ x, y, z })), seconds);
    return [k.x, k.z, k.vx, k.vz, k.speed, k.clearT];
  });
  rec.record('collideAll', 'close', 50, (rng) => {
    const first = kartAt(rng, place(rng));
    const rest = others(rng, first).map(([x, y, z]) => kartAt(rng, { x, y, z }));
    return [[first, ...rest].map(toRow), dt(rng)];
  }, (rows, seconds) => {
    const karts = rows.map(fromRow);
    physics.collideAll(karts, bumps(karts), seconds);
    return karts.map((k) => [k.x, k.z, k.vx, k.vz, k.speed, k.clearT]);
  });
  return rec;
}
