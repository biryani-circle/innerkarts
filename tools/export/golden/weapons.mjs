// What shared/weapons.js answers in this thread's arena, for sim/src/weapons.rs to match.
import * as map from '../../../shared/map.js';
import * as weapons from '../../../shared/weapons.js';
import { STEP } from '../../../shared/net.js';
import { Recorder } from './recorder.mjs';
import { toRow, fromRow, kart, kartAt, place, yaw, short, groundBelow } from './karts.mjs';

const { WEAPONS, WEAPON_LIST, PROJ, SLASH, SEQ, LOB_GRAVITY } = weapons;
const LOBS = WEAPON_LIST.filter((w) => WEAPONS[w].family === 'lob');
const SHOTS = ['bullet', 'rocket', 'heavy', 'frost'];
// Everything that explodes, under the name its table has in shared/weapons.js.
const BLASTS = { rocket: PROJ.rocket, heavy: PROJ.heavy, shell: PROJ.shell, sticky: PROJ.sticky, bullet: PROJ.bullet,
  MINE: weapons.MINE, DECOY: weapons.DECOY, WRECK: weapons.WRECK, STRIKE: weapons.STRIKE };
// How long a hold can be: from a tap to well past a full charge.
const held = (rng) => rng.pick([0, rng.between(0, 0.9), rng.between(-0.2, 1.4)]);
const power = (rng) => rng.pick([0, 1, rng.between(0, 1)]);
// A shot is followed in steps this long. The server's are no longer: it splits a tick so
// that nothing moves more than 0.3 units at once.
const FLY = STEP / 4;
// A kart parked on the ground, facing anywhere, as most shots are fired.
const parked = (rng) => { const at = place(rng); return { ...at, yaw: yaw(rng) }; };
// What a weapon reads from the kart that fires it.
const shooter = (rng) => { const k = kart(rng); return [k.x, k.y, k.z, k.yaw, k.pitch, k.roll, k.dip, k.vx, k.vz]; };
const fromShooter = ([x, y, z, heading, pitch, roll, dip, vx, vz]) => ({ x, y, z, yaw: heading, pitch, roll, dip, vx, vz });
const flight = (s) => [s.x, s.y, s.z, s.vx, s.vy, s.vz];
// A path is up to 41 points. Its length and a few points along it say whether two paths agree.
const sketch = (path) => [path.length, path.filter((_, i) => i % 10 === 0 || i === path.length - 1)];

export default function weaponsSuite(arena) {
  const rec = new Recorder('weapons', arena);

  // Charging and range are sums and products: the same in any language.
  rec.record('chargeTime', 'exact', WEAPON_LIST.length, (_, i) => [WEAPON_LIST[i]], weapons.chargeTime);
  rec.record('chargeFraction', 'exact', 60, (rng) => [held(rng), rng.pick(LOBS)], weapons.chargeFraction);
  rec.record('chargePower', 'exact', 120, (rng) => [held(rng), rng.pick(rng.chance(0.8) ? LOBS : WEAPON_LIST)], weapons.chargePower);
  rec.record('lobRange', 'exact', 40, (rng) => [power(rng)], weapons.lobRange);
  rec.record('lobTime', 'exact', 40, (rng) => [power(rng)], weapons.lobTime);
  // The balls of a volley, and the middle of one, which a bot aims with.
  rec.record('volleyPower', 'exact', 80, (rng) => [power(rng), rng.pick([0, 1, 2, 3, 1.5])], weapons.volleyPower);

  rec.record('kartFrame', 'close', 80, (rng) => [yaw(rng), ...rng.pick([[0, 0], [rng.between(-0.9, 0.9), rng.between(-0.9, 0.9)]])], (heading, pitch, roll) => {
    const { f, s, u } = weapons.kartFrame({ yaw: heading, pitch, roll });
    return [f, s, u].map(({ x, y, z }) => [x, y, z]);
  });
  rec.record('lobLaunch', 'close', 120, (rng) => [shooter(rng), power(rng)], (from, p) => {
    const s = weapons.lobLaunch(fromShooter(from), p);
    return [...flight(s), s.arm, s.time];
  });
  rec.record('shotLaunch', 'close', 120, (rng, i) => [shooter(rng), SHOTS[i % SHOTS.length]],
    (from, kind) => weapons.shotLaunch(fromShooter(from), kind).map(flight));

  const airborne = (rng) => [rng.between(-100, 100), rng.between(-5, 30), rng.between(-100, 100), rng.between(-60, 60), rng.between(-40, 40), rng.between(-60, 60)];
  const fly = (move) => (x, y, z, vx, vy, vz, ...how) => { const s = { x, y, z, vx, vy, vz }; move(s, ...how); return flight(s); };
  rec.record('advanceProjectile', 'exact', 80, (rng) => [...airborne(rng), rng.pick([0, LOB_GRAVITY, rng.between(0, 90)]), rng.pick([STEP, FLY, rng.between(0, 0.02)])],
    fly(weapons.advanceProjectile));
  rec.record('flyShot', 'exact', 64, (rng, i) => [...airborne(rng), weapons.PROJ_KINDS[i % weapons.PROJ_KINDS.length], rng.pick([STEP, FLY])], fly(weapons.flyShot));

  // Points around the pieces of the arena, some of them just below where they were.
  rec.record('hitsTerrain', 'exact', 500, (rng) => {
    const k = kartAt(rng, place(rng)), y = short(k.y + rng.pick([rng.between(-1, 1), rng.between(-3, 6)]));
    return [k.x, y, k.z, short(y + rng.pick([0, rng.between(0, 1.5)]))];
  }, (x, y, z, previousY) => weapons.hitsTerrain({ x, y, z }, previousY));

  // Whole flights, launch to impact: how many steps it took and where it ended. Lobs fall
  // until they meet the ground, straight shots fly until a wall or the end of their life.
  rec.record('lob flight', 'close', 150, (rng) => { const k = parked(rng); return [k.x, k.y, k.z, k.yaw, rng.pick(LOBS), held(rng)]; }, (x, y, z, heading, weapon, heldS) => {
    const s = weapons.lobLaunch({ x, y, z, yaw: heading }, weapons.chargePower(heldS, weapon));
    let steps = 0;
    for (let life = PROJ.shell.life; life > 0; life -= FLY) {
      const before = s.y;
      weapons.advanceProjectile(s, LOB_GRAVITY, FLY);
      steps++;
      if (weapons.hitsTerrain(s, before)) break;
    }
    return [steps, s.x, s.y, s.z];
  });
  rec.record('shot flight', 'close', 120, (rng, i) => { const k = parked(rng); return [k.x, k.y, k.z, k.yaw, SHOTS[i % SHOTS.length]]; }, (x, y, z, heading, kind) =>
    weapons.shotLaunch({ x, y, z, yaw: heading }, kind).map((s) => {
      let steps = 0;
      for (let life = PROJ[kind].life; life > 0 && !map.solidAt(s.x, s.y, s.z); life -= FLY) {
        weapons.flyShot(s, kind, FLY);
        steps++;
      }
      return [steps, s.x, s.y, s.z];
    }));

  // Every table that explodes, at its own edges and anywhere in between and beyond. A bullet
  // does not explode: at no distance at all its answer is undefined, written here as NaN.
  const names = Object.keys(BLASTS);
  rec.record('blastDamage', 'exact', 360, (rng, i) => {
    const name = names[i % names.length], spec = BLASTS[name];
    const edges = [0, 2.5, spec.blast, ...(spec.rings ?? spec.falloff ?? []).map(([r]) => r)];
    return [name, rng.pick([rng.pick(edges), rng.between(0, spec.blast * 1.2 + 1), rng.pick(edges) + rng.pick([-1e-9, 1e-9, 0.004])])];
  }, (name, d) => weapons.blastDamage(BLASTS[name], d) ?? NaN);

  // The Sonic Slash from anywhere a kart may stand or fly.
  const slasher = (rng) => { const k = kart(rng); return [k.x, k.y, k.z, k.yaw, k.grounded]; };
  rec.record('slashPath', 'close', 150, slasher,
    (x, y, z, heading, grounded) => sketch(weapons.slashPath({ x, y, z, yaw: heading, grounded })));
  rec.record('slashKart', 'close', 80, (rng) => [toRow(kart(rng))], (row) => {
    const k = fromRow(row), path = weapons.slashKart(k);
    return [toRow(k), path.length];
  });
  // Someone near the line, a little to its side, standing on the ground there or above it.
  rec.record('slashHits', 'exact', 400, (rng) => {
    const k = parked(rng), far = rng.between(-3, SLASH.range + 4), side = rng.pick([rng.between(-1.2, 1.2), rng.between(-3, 3)]);
    const x = short(k.x + Math.sin(k.yaw) * far + Math.cos(k.yaw) * side), z = short(k.z + Math.cos(k.yaw) * far - Math.sin(k.yaw) * side);
    const ground = groundBelow(x, z), y = ground > -Infinity ? ground : k.y;
    return [k.x, k.y, k.z, k.yaw, x, short(y + rng.pick([0, 0, 0, rng.between(-2, 3)])), z, yaw(rng)];
  }, (x, y, z, heading, ox, oy, oz, oyaw) => weapons.slashHits(weapons.slashPath({ x, y, z, yaw: heading, grounded: true }), { x: ox, y: oy, z: oz, yaw: oyaw }));

  rec.record('orbitBall', 'close', 100, (rng) => [rng.between(-100, 100), rng.between(0, 10), rng.between(-100, 100), rng.between(0, SEQ.orbitMs), Math.floor(rng.random() * SEQ.orbitBalls)],
    (x, y, z, elapsedMs, i) => { const b = weapons.orbitBall(x, y, z, elapsedMs, i); return [b.x, b.y, b.z]; });
  return rec;
}
