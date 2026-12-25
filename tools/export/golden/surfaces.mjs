// What shared/surfaces.js and the queries of shared/map.js answer in this thread's arena,
// for sim/src/surfaces.rs to match.
import * as map from '../../../shared/map.js';
import { bodyDist2, bodiesTouch, topAt, KART_RADIUS, KART_REACH, STEP } from '../../../shared/surfaces.js';
import { TICK_HZ } from '../../../shared/net.js';
import { Recorder } from './recorder.mjs';

const solids = [...map.platforms, ...map.walls];
const { BOUNDS } = map;
const top = (p) => p.top ?? p.y1, bottom = (p) => p.bottom ?? p.y0;
// How far a kart's nose reaches, and a little more: the band around a piece where things happen.
const BAND = KART_RADIUS + KART_REACH + 0.6;
const HALF_TURN = 3.142;
const short = (v) => Math.round(v * 1000) / 1000;

// A point anywhere over the arena or just outside it, at any height a kart or shot gets to.
const anywhere = (rng) => ({ x: rng.between(BOUNDS.x0 - 8, BOUNDS.x1 + 8), z: rng.between(BOUNDS.z0 - 8, BOUNDS.z1 + 8), y: rng.between(-16, 40) });
// A point on or beside one piece, at a height near its top or its underside.
function beside(rng, p = rng.pick(solids)) {
  const x = rng.between(p.x0 - BAND, p.x1 + BAND), z = rng.between(p.z0 - BAND, p.z1 + BAND);
  const level = rng.pick([topAt(p, x, z), topAt(p, x, z) - STEP, topAt(p, x, z) - 1, bottom(p)]);
  return { x, z, y: short(level + rng.between(-1.6, 0.4)) };
}
// A point exactly on the rim of a piece and exactly level with it. Nothing is rounded here:
// these are the comparisons that fall either way on the last digit.
function onRim(rng) {
  const p = rng.pick(solids);
  const corners = p.points ?? [[p.x0, p.z0], [p.x1, p.z0], [p.x1, p.z1], [p.x0, p.z1]];
  const i = Math.floor(rng.random() * corners.length), [ax, az] = corners[i], [bx, bz] = corners[(i + 1) % corners.length];
  const [x, z] = rng.pick([[ax, az], [(ax + bx) / 2, (az + bz) / 2], [p.x0, az], [ax, p.z1]]);
  return { x, z, y: rng.pick([top(p), top(p) - STEP, bottom(p), topAt(p, x, z), topAt(p, x, z) - STEP]) };
}
const point = (rng) => { const r = rng.random(); return r < 0.2 ? anywhere(rng) : r < 0.88 ? beside(rng) : onRim(rng); };
const yaw = (rng) => rng.between(-HALF_TURN, HALF_TURN);

// A kart that is, more often than not, standing in or against the side of a piece.
function kartBeside(rng, sink) {
  const p = rng.pick(solids), at = beside(rng, p);
  return { ...at, y: short(topAt(p, at.x, at.z) - sink(rng)), yaw: yaw(rng) };
}
const ofKind = (...kinds) => solids.filter((p) => kinds.includes(p.kind));

export default function surfaces(arena) {
  const rec = new Recorder('surfaces', arena);
  const step = 1 / TICK_HZ;

  rec.record('topAt', 'exact', 400, (rng) => {
    const i = Math.floor(rng.random() * solids.length), p = solids[i];
    return [i, rng.between(p.x0 - 3, p.x1 + 3), rng.between(p.z0 - 3, p.z1 + 3)];
  }, (i, x, z) => topAt(solids[i], x, z));

  rec.record('groundAt', 'exact', 1000, (rng) => { const { x, y, z } = point(rng); return [x, z, y]; }, map.groundAt);
  rec.record('solidAt', 'exact', 1000, (rng) => { const { x, y, z } = point(rng); return [x, y, z]; }, map.solidAt);
  // Without a heading only arithmetic decides. With one, its sine and cosine do too, and
  // those may differ in the last digit (see recorder.mjs). A yes or no has no "close", so
  // these stay exact: a sample would have to sit within that digit of a wall to flip.
  rec.record('blocked', 'exact', 1000, (rng) => { const { x, y, z } = point(rng); return [x, z, y, null]; },
    (x, z, y) => map.blocked(x, z, y));
  rec.record('blocked facing', 'exact', 1000, (rng) => { const { x, y, z } = point(rng); return [x, z, y, yaw(rng)]; }, map.blocked);

  const pads = map.pads.length ? map.pads : [{ x: 0, z: 0, y: 0, r: 2.2 }];
  rec.record('padAt', 'exact', map.pads.length ? 300 : 20, (rng) => {
    const p = rng.pick(pads), a = rng.between(0, 6.283), d = rng.pick([rng.between(0, 1.6 * p.r), p.r]);
    return [p.x + Math.sin(a) * d, p.z + Math.cos(a) * d, rng.pick([p.y, p.y + 0.6, p.y + rng.between(-1, 1)])];
  }, (x, z, y) => { const p = map.padAt(x, z, y); return p ? map.pads.indexOf(p) : null; });

  // Backing up onto a ledge: the kart stands just outside a face of a wing or a deck with its
  // tail toward it, and the place it backs into is a little further that way.
  const ledges = ofKind('wing', 'deck');
  rec.record('reverseLedge', 'exact', ledges.length ? 700 : 60, (rng) => {
    const p = rng.pick(ledges.length ? ledges : solids), faces = p.edges ?? [{ nx: 1, nz: 0 }];
    const i = Math.floor(rng.random() * faces.length), { nx, nz } = faces[i];
    const [ax, az] = (p.points ?? [[p.x0, p.z0]])[i], [bx, bz] = (p.points ?? [[p.x0, p.z1]])[(i + 1) % faces.length];
    const along = rng.between(0, 1), out = rng.between(0.4, BAND);
    const x = short(ax + (bx - ax) * along - nx * out), z = short(az + (bz - az) * along - nz * out);
    const y = rng.pick([map.groundAt(x, z, 100), short(top(p) - rng.between(0, 2))]);
    const heading = short(Math.atan2(-nx, -nz) + rng.between(-1.4, 1.4)), back = rng.between(0.05, 0.6);
    return [x, y, z, heading, x - Math.sin(heading) * back, z - Math.cos(heading) * back];
  }, (kx, ky, kz, kyaw, x, z) => map.reverseLedge({ x: kx, y: ky, z: kz, yaw: kyaw }, x, z));

  // Both of these change the kart they are given. null: they left it as it was.
  // Where it ends up depends on the sine and cosine of its heading, hence close.
  rec.record('slideOff', 'close', 700, (rng) => {
    const k = kartBeside(rng, () => rng.pick([rng.between(0, 1), rng.between(-0.5, 2)]));
    return [k.x, k.y, k.z, k.yaw, rng.pick([13 * step, 13 / 60, 0.02])];
  }, (x, y, z, kyaw, distance) => {
    const k = { x, y, z, yaw: kyaw };
    map.slideOff(k, distance);
    return k.x === x && k.z === z ? null : [k.x, k.z];
  });

  // limit and pushed as shared/physics.js passes them: all at once after driving in, a little
  // per step after falling or turning in.
  rec.record('separateKart', 'close', 800, (rng) => {
    const k = kartBeside(rng, () => rng.between(0.4, 3));
    const slide = rng.chance(0.6);
    return [k.x, k.y, k.z, k.yaw, rng.between(-30, 30), rng.between(-30, 30), rng.between(-24, 36),
      slide, rng.pick([Infinity, 12 * step, 12 / 60]), slide ? rng.pick([0, 20 * step, 20 / 60]) : 0];
  }, (x, y, z, kyaw, vx, vz, speed, slide, limit, pushed) => {
    const k = { x, y, z, yaw: kyaw, vx, vz, speed };
    map.separateKart(k, slide, limit, pushed);
    return k.x === x && k.z === z ? null : [k.x, k.z, k.vx, k.vz, k.speed];
  });

  // Where on its body a kart in or against a piece touches it. [0, 0]: nothing is in its way.
  rec.record('touchPoint', 'close', 800, (rng) => {
    const k = kartBeside(rng, () => rng.between(0.4, 3));
    return [k.x, k.y, k.z, k.yaw];
  }, (x, y, z, kyaw) => map.touchPoint({ x, y, z, yaw: kyaw }));

  // The way out of a solid for a point inside it, as [x, y, z]. null outside. Only
  // arithmetic, hence exact.
  rec.record('wayOut', 'exact', 1000, (rng) => {
    if (rng.chance(0.3)) { const { x, y, z } = point(rng); return [x, y, z]; }
    const p = rng.pick(solids);
    return [rng.between(p.x0 - 0.3, p.x1 + 0.3), rng.between(bottom(p) - 0.3, top(p) + 0.3), rng.between(p.z0 - 0.3, p.z1 + 0.3)];
  }, (x, y, z) => { const way = map.wayOut(x, y, z); return way && [way.x, way.y, way.z]; });

  // Two karts within a few lengths of each other, at any angle.
  const other = (rng) => [rng.between(-6, 6), rng.between(-6, 6), yaw(rng)];
  rec.record('bodyDist2', 'close', 300, (rng) => [rng.between(-200, 200), rng.between(-200, 200), yaw(rng), rng.between(-5, 5), rng.between(-5, 5)],
    (x, z, kyaw, dx, dz) => bodyDist2({ x, z, yaw: kyaw }, { x: x + dx, z: z + dz }));
  rec.record('bodiesTouch', 'exact', 300, (rng) => [0, 0, yaw(rng), ...other(rng), rng.pick([0, 0.3, 1])],
    (ax, az, ayaw, bx, bz, byaw, pad) => bodiesTouch({ x: ax, z: az, yaw: ayaw }, { x: bx, z: bz, yaw: byaw }, pad));
  return rec;
}
