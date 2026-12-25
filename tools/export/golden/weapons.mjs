// What shared/weapons.js answers in this thread's arena, for sim/src/weapons.rs to match.
import * as map from '../../../shared/map.js';
import * as weapons from '../../../shared/weapons.js';
import { MIX_NUKE, NUKE_CORE } from '../../../shared/mixes.js';
import { STEP } from '../../../shared/net.js';
import { Recorder } from './recorder.mjs';
import { kart, kartAt, place, yaw, short, groundBelow } from './karts.mjs';

const { WEAPON_LIST, LOB_LIST: LOBS, PROJ, SLASH, SEQ, LOB_GRAVITY, FIRE, PUNCH } = weapons;
// How hard a throw falls. shared/weapons.js keeps lobGravity to itself, and PROJ has the same numbers.
const gravityOf = (weapon) => (weapon === 'cannon' ? PROJ.shell.grav : weapon === 'sticky' ? PROJ.sticky.grav : LOB_GRAVITY);
const SHOTS = ['bullet', 'rocket', 'heavy', 'frost'];
// Everything that explodes, under the name its table has in shared/weapons.js.
const BLASTS = { rocket: PROJ.rocket, heavy: PROJ.heavy, shell: PROJ.shell, sticky: PROJ.sticky, bullet: PROJ.bullet,
  MINE: weapons.MINE, DECOY: weapons.DECOY, WRECK: weapons.WRECK, STRIKE: weapons.STRIKE, MIX_NUKE, NUKE_CORE };
// How long a hold can be: from a tap to well past a full charge.
const held = (rng) => rng.pick([0, rng.between(0, 0.9), rng.between(-0.2, 2.2)]);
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
  rec.record('chargeFull', 'exact', WEAPON_LIST.length, (_, i) => [WEAPON_LIST[i]], weapons.chargeFull);
  rec.record('chargeFraction', 'exact', 120, (rng) => [held(rng), rng.pick(LOBS)], weapons.chargeFraction);
  rec.record('chargePower', 'exact', 200, (rng) => [held(rng), rng.pick(rng.chance(0.8) ? LOBS : WEAPON_LIST)], weapons.chargePower);
  rec.record('lobRange', 'exact', 40, (rng) => [power(rng)], weapons.lobRange);
  rec.record('lobTime', 'exact', 60, (rng) => [power(rng), rng.pick(LOBS)], weapons.lobTime);
  // The balls of a volley, and the middle of one, which a bot aims with.
  rec.record('volleyPower', 'exact', 80, (rng) => [power(rng), rng.pick([0, 1, 2, 3, 1.5])], weapons.volleyPower);

  rec.record('kartFrame', 'close', 80, (rng) => [yaw(rng), ...rng.pick([[0, 0], [rng.between(-0.9, 0.9), rng.between(-0.9, 0.9)]])], (heading, pitch, roll) => {
    const { f, s, u } = weapons.kartFrame({ yaw: heading, pitch, roll });
    return [f, s, u].map(({ x, y, z }) => [x, y, z]);
  });
  const thrown = (s) => [...flight(s), s.arm, s.time];
  rec.record('lobLaunch', 'close', 200, (rng, i) => [shooter(rng), power(rng), LOBS[i % LOBS.length]], (from, p, weapon) => thrown(weapons.lobLaunch(fromShooter(from), p, weapon)));
  // Every ball of a volley, of Cannonballs and of the Lob-Grenukes a mixed cannon fires.
  rec.record('ballLaunch', 'close', 160, (rng, i) => [shooter(rng), power(rng), i % SEQ.cannonBalls, rng.pick(['cannon', 'cannon', 'sticky'])],
    (from, p, ball, weapon) => thrown(weapons.ballLaunch(fromShooter(from), p, ball, weapon)));
  rec.record('strikeSpot', 'close', 60, (rng) => [shooter(rng), rng.pick([0, 1, rng.between(0, 1.25)])], (from, p) => weapons.strikeSpot(fromShooter(from), p));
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
  rec.record('lob flight', 'close', 200, (rng) => { const k = parked(rng); return [k.x, k.y, k.z, k.yaw, rng.pick(LOBS), held(rng)]; }, (x, y, z, heading, weapon, heldS) => {
    const s = weapons.lobLaunch({ x, y, z, yaw: heading }, weapons.chargePower(heldS, weapon), weapon);
    let steps = 0;
    for (let life = PROJ.shell.life; life > 0; life -= FLY) {
      const before = s.y;
      weapons.advanceProjectile(s, gravityOf(weapon), FLY);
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

  // A Lob Sentry's ball where it has just entered something. Half of them are thrown and followed until
  // they come down, mostly on open ground. The others are put into the side or the underside of a
  // piece, moving any way, with the point they came from a step back along their way.
  const entered = (rng, i) => {
    if (i % 2) {
      const k = parked(rng), s = weapons.lobLaunch(k, power(rng), 'sentry');
      for (let n = 0; n < 2000; n++) {
        const from = [s.x, s.y, s.z];
        weapons.advanceProjectile(s, LOB_GRAVITY, FLY);
        if (weapons.hitsTerrain(s, from[1])) return [...flight(s), ...from];
      }
    }
    const k = kartAt(rng, place(rng)), y = short(k.y + rng.pick([rng.between(-2, 0.5), rng.between(-4, 4)]));
    const v = [rng.between(-40, 40), rng.between(-30, 12), rng.between(-40, 40)], dt = rng.pick([FLY, STEP, 0.05]);
    return [k.x, y, k.z, ...v, short(k.x - v[0] * dt), short(y - v[1] * dt), short(k.z - v[2] * dt)];
  };
  rec.record('settle', 'exact', 500, entered, (x, y, z, vx, vy, vz, fx, fy, fz) => {
    const s = { x, y, z, vx, vy, vz }, settled = weapons.settle(s, { x: fx, y: fy, z: fz });
    return [settled, flight(s)];
  });
  // Where the sentry of a ball unfolds that lies anywhere a kart may stand, or a little off the ground.
  rec.record('sentrySpot', 'close', 300, (rng) => { const at = place(rng); return [at.x, short(at.y + rng.pick([0, 0, rng.between(-0.5, 3)])), at.z]; }, (x, y, z) => {
    const at = weapons.sentrySpot({ x, y, z });
    return at && [at.x, at.y, at.z, at.g];
  });

  // A fire on the ground and a kart somewhere around it: inside or out, behind a wall, in the air.
  const sizes = [1, 1, 0.5, 0];
  rec.record('fireRadius', 'exact', sizes.length, (_, i) => [sizes[i]], (size) => weapons.fireRadius({ size }));
  rec.record('inFire', 'exact', 500, (rng) => {
    const f = place(rng), size = rng.pick(sizes), far = rng.between(0, FIRE.radius * (size || 1) * 1.25), turn = yaw(rng);
    const x = short(f.x + Math.sin(turn) * far), z = short(f.z + Math.cos(turn) * far), ground = groundBelow(x, z);
    const y = short((ground > -Infinity && rng.chance(0.8) ? map.groundAt(x, z, f.y + 1.5) : f.y) + rng.pick([0, 0, 0, rng.between(-1, 4)]));
    return [f.x, f.y, f.z, size, x, Number.isFinite(y) ? y : f.y, z];
  }, (fx, fy, fz, size, x, y, z) => weapons.inFire({ x: fx, y: fy, z: fz, size }, { x, y, z }));
  rec.record('burnRate', 'exact', 120, (rng) => [rng.between(-9, 9), rng.between(-9, 9), ...rng.pick([[0, 0], [rng.between(-36, 36), rng.between(-36, 36)]]), rng.chance(0.5)],
    (x, z, vx, vz, caught) => weapons.burnRate({ x: 0, y: 0, z: 0 }, { x, z, vx, vz }, caught));

  // The glove of a Power Punch: how far out it is, and whom it touches on its way.
  const PUNCH_MS = PUNCH.outMs + PUNCH.holdMs + PUNCH.backMs;
  rec.record('gloveAt', 'exact', 80, (rng, i) => [[0, PUNCH.outMs, PUNCH.outMs + PUNCH.holdMs, PUNCH_MS, -1][i] ?? rng.between(-20, PUNCH_MS + 40)], weapons.gloveAt);
  const GLOVE_FAR = weapons.gloveAt(PUNCH.outMs);
  rec.record('punchHits', 'exact', 500, (rng) => {
    const at = parked(rng), k = [at.x, at.y, at.z, at.yaw, rng.pick([0, 0, rng.between(-0.5, 0.5)])];
    const far = rng.between(-3, GLOVE_FAR + 5), side = rng.pick([rng.between(-2, 2), rng.between(-5, 5)]);
    const x = short(k[0] + Math.sin(at.yaw) * far + Math.cos(at.yaw) * side), z = short(k[2] + Math.cos(at.yaw) * far - Math.sin(at.yaw) * side);
    const ground = groundBelow(x, z), y = short((ground > -Infinity ? ground : at.y) + rng.pick([0, 0, 0, rng.between(-2, 3)]));
    // Its whole way out, or the part of it that one tick covers.
    const t = rng.between(0, PUNCH_MS - 8), part = rng.chance(0.5) ? [null, null] : [weapons.gloveAt(t), weapons.gloveAt(t + 1000 * STEP)];
    return [k, [x, y, z, yaw(rng)], ...part];
  }, ([x, y, z, heading, pitch], [ox, oy, oz, oyaw], from, to) =>
    weapons.punchHits({ x, y, z, yaw: heading, pitch }, { x: ox, y: oy, z: oz, yaw: oyaw }, from ?? undefined, to ?? undefined));

  // Every table that explodes, at its own edges and anywhere in between and beyond. A bullet
  // does not explode: at no distance at all its answer is undefined, written here as NaN.
  const names = Object.keys(BLASTS);
  rec.record('blastDamage', 'exact', 440, (rng, i) => {
    const name = names[i % names.length], spec = BLASTS[name];
    const edges = [0, 2.5, spec.blast, ...(spec.rings ?? spec.falloff ?? []).map(([r]) => r), ...(spec.fade ? [spec.fade.core, weapons.TRIP] : [])];
    return [name, rng.pick([rng.pick(edges), rng.between(0, spec.blast * 1.2 + 1), rng.pick(edges) + rng.pick([-1e-9, 1e-9, 0.004])])];
  }, (name, d) => weapons.blastDamage(BLASTS[name], d) ?? NaN);

  // The Sonic Slash from anywhere a kart may stand or fly.
  const slasher = (rng) => { const k = kart(rng); return [k.x, k.y, k.z, k.yaw, k.grounded]; };
  rec.record('slashPath', 'close', 150, slasher,
    (x, y, z, heading, grounded) => sketch(weapons.slashPath({ x, y, z, yaw: heading, grounded })));
  // What a slash reads from its kart, and what it leaves changed. The rest of a kart belongs to the
  // physics, whose recordings list it in full.
  rec.record('slashKart', 'close', 120, (rng) => { const k = kart(rng); return [k.x, k.y, k.z, k.yaw, k.grounded, k.pitch, k.roll, k.dip, k.pitchV, k.rollV, k.hops]; },
    (x, y, z, heading, grounded, pitch, roll, dip, pitchV, rollV, hops) => {
      const k = { x, y, z, yaw: heading, grounded, pitch, roll, dip, pitchV, rollV, hops, climb: 1, hop: 1 }, path = weapons.slashKart(k);
      return [[k.x, k.y, k.z, k.pitch, k.roll, k.dip, k.pitchV, k.rollV, k.hops, k.climb, k.hop], path.length];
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
