import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../server/game.js';
import { PERKS, drawPerk, nextStreak } from '../shared/perks.js';
import { PORTAL, portalExit } from '../shared/portal.js';
import { WEAPONS, BOX_ITEMS } from '../shared/weapons.js';
import { TEAMS, flagBases, spawns, waypoints, groundAt, blocked, lineClear, BOUNDS } from '../shared/map.js';
import { newKart } from '../shared/physics.js';
import { cleanLook } from '../shared/garage.js';

function match(t, options = {}) {
  let now = 1e9;
  t.mock.method(Date, 'now', () => now);
  const log = [];
  const game = new Game({ bots: false, capLimit: 99, matchSeconds: 9999, ...options });
  game.broadcastSnapshot = () => { log.push(...game.events); game.events = []; };
  const join = (team) => { const p = game.addHuman(null, team, team); p.shieldUntil = 0; return p; };
  const red = join('red'), blue = join('blue');
  game.boxes = [];
  const tick = (n = 1) => { for (let i = 0; i < n; i++) { now += 1000 / 30; game.tick(); } };
  const wreck = (v, by, how = 'rocket') => { game.kill(v, by, how); game.spawn(v); v.shieldUntil = 0; };
  const perks = (p) => log.concat(game.events).filter((e) => e.k === 'perk' && e.p === p.id && e.a === 'earned');
  const press = (p) => game.onMessage(p, { t: 'fire', d: 1, s: p.lastSeq + 1, w: p.pickupId });
  return { game, red, blue, tick, wreck, perks, press, log, wait: (ms) => { now += ms; }, now: () => now };
}
// A spot and heading with a working exit
const OPEN = (() => {
  for (const w of waypoints) for (let yaw = 0; yaw < 6.28; yaw += 0.2) {
    const k = { ...newKart(w.x, w.y, w.z, yaw) };
    if (!blocked(w.x, w.z, w.y) && portalExit(k)) return k;
  }
  return null;
})();

test('perk tables only name real items, and every weight can be drawn', () => {
  for (const { items } of [...PERKS.streaks, PERKS.capture, PERKS.comeback]) {
    for (const w of Object.keys(items)) assert.ok(WEAPONS[w], w);
    const seen = new Set(Array.from({ length: 200 }, (_, i) => drawPerk(items, i / 200)));
    assert.deepEqual([...seen].sort(), Object.keys(items).sort());
  }
  assert.deepEqual([0, 3, 5, 8, 12].map(nextStreak), [3, 5, 8, 12, 0]);
  assert.ok(!BOX_ITEMS.includes('portal'), 'never in a loot box');
});

test('each streak milestone pays once, and dying starts over', (t) => {
  const { red, blue, wreck, perks } = match(t);
  for (let i = 1; i <= 15; i++) {
    wreck(blue, red);
    assert.equal(perks(red).length, PERKS.streaks.filter((s) => s.at <= i).length, `after ${i}`);
  }
  wreck(red, blue);
  assert.equal(red.streak, 0);
  for (let i = 0; i < 2; i++) wreck(blue, red);
  assert.equal(perks(red).length, 4);
  wreck(blue, red);
  assert.equal(perks(red).length, 5);
});

test('accidents, teammates and late hits after death are not eliminations', (t) => {
  const { game, red, blue, wreck, perks } = match(t);
  const mate = game.addHuman(null, 'mate', 'red', cleanLook());
  for (let i = 0; i < 5; i++) { wreck(blue, null, 'fell'); wreck(mate.team === 'red' ? mate : blue, mate.team === 'red' ? red : null); }
  assert.equal(red.streak, 0);
  game.kill(red, blue, 'rocket');
  game.kill(blue, red, 'rocket'); // red's shot lands after red is gone
  assert.equal(red.streak, 0);
  assert.equal(perks(red).length, 0);
});

test('a comeback perk arrives with the respawn, and cannot be farmed', (t) => {
  const { game, red, blue, wreck, perks, tick, wait } = match(t);
  for (let i = 0; i < 9; i++) wreck(red, null, 'reset'); // giving up does not count
  for (let i = 0; i < 9; i++) wreck(red, blue); // nor does dying at once
  assert.equal(perks(red).length, 0);
  for (let i = 0; i < 2; i++) { wait(6000); wreck(red, blue); }
  assert.equal(perks(red).length, 0);
  wait(6000);
  game.kill(red, blue, 'rocket');
  assert.equal(perks(red).length, 0, 'not while dead');
  wait(3100);
  tick(2);
  assert.ok(red.alive);
  assert.equal(perks(red).length, 1);
  assert.ok(red.weapon in PERKS.comeback.items);
  // A wreck in between starts the count again
  for (let i = 0; i < 2; i++) { wait(6000); wreck(red, blue); }
  wreck(blue, red);
  for (let i = 0; i < 2; i++) { wait(6000); wreck(red, blue); }
  assert.equal(perks(red).length, 1);
});

test('only a real capture pays, once, after the flag is gone from the kart', (t) => {
  const { game, red, perks, tick } = match(t);
  const put = (at) => { red.kart = Object.assign(newKart(at.x, groundAt(at.x, at.z, 50), at.z, 0), { carry: red.kart.carry }); };
  put(flagBases.red); tick(5);
  assert.equal(perks(red).length, 0);
  put(flagBases.blue); tick();
  assert.equal(red.carrying, 'blue');
  put(flagBases.red); tick(10);
  assert.equal(red.caps, 1);
  assert.equal(perks(red).length, 1);
  assert.ok(red.weapon in PERKS.capture.items);
  assert.equal(game.score.red, 1);
});

test('the capture that ends the match gives nothing, and a new match starts clean', (t) => {
  const { game, red, blue, perks, wreck } = match(t, { capLimit: 1 });
  for (let i = 0; i < 4; i++) wreck(blue, red);
  const before = perks(red).length;
  game.onCapture(red);
  assert.equal(game.phase, 'ended');
  assert.equal(perks(red).length, before);
  game.resetMatch();
  assert.deepEqual([red.streak, red.perk, red.weapon, red.comeback], [0, null, null, false]);
});

test('a perk waits behind a held item and the flag, and runs out when unused', (t) => {
  const { game, red, blue, tick, wait, wreck, log } = match(t);
  game.giveWeapon(red, 'rocket');
  for (let i = 0; i < 3; i++) wreck(blue, red);
  tick();
  assert.equal(red.weapon, 'rocket', 'the item in hand is not replaced');
  assert.ok(red.perk);
  game.spend(red);
  red.carrying = 'blue';
  game.perks.update(Date.now());
  assert.equal(red.weapon, null);
  red.carrying = null;
  tick();
  assert.ok(red.weapon in PERKS.streaks[0].items);
  assert.ok(game.perks.view(red, Date.now())[3] > 0);
  const pid = red.pickupId;
  wait(PERKS.holdMs);
  tick();
  assert.equal(red.weapon, null);
  assert.ok(red.pickupId > pid, 'a late press cannot use the next item');
  assert.ok(log.some((e) => e.a === 'expired' && e.p === red.id));
  // An ordinary pickup never runs out
  game.giveWeapon(red, 'rocket');
  wait(PERKS.holdMs * 2);
  tick();
  assert.equal(red.weapon, 'rocket');
});

test('the better of two waiting perks is kept', (t) => {
  const { game, red, now } = match(t);
  game.giveWeapon(red, 'rocket');
  game.perks.award(red, { title: 'x', items: { portal: 1 } }, now());
  game.perks.award(red, { title: 'x', items: { frost: 1 } }, now());
  assert.equal(red.perk.w, 'portal');
});

test('every portal exit is open ground on the roads, away from flags and spawns', () => {
  let found = 0;
  for (const w of waypoints) for (let yaw = 0.05; yaw < 6.28; yaw += 0.35) {
    const k = { x: w.x, y: w.y, z: w.z, yaw }, e = portalExit(k);
    if (!e) continue;
    found++;
    assert.ok(!blocked(e.x, e.z, e.y) && Math.abs(groundAt(e.x, e.z, e.y) - e.y) < 0.01);
    assert.ok(e.x > BOUNDS.x0 && e.x < BOUNDS.x1 && e.z > BOUNDS.z0 && e.z < BOUNDS.z1);
    const d = Math.hypot(e.x - k.x, e.z - k.z);
    assert.ok(d >= PORTAL.near - 1e-6 && d <= PORTAL.range + 1e-6);
    for (const team of TEAMS) {
      assert.ok(Math.hypot(e.x - flagBases[team].x, e.z - flagBases[team].z) >= PORTAL.base - 1e-6);
      for (const s of spawns[team]) assert.ok(Math.hypot(e.x - s.x, e.z - s.z) >= PORTAL.spawn - 1e-6);
    }
    assert.ok(waypoints.some((o) => lineClear(e.x, e.y, e.z, o.x, o.z)), 'can drive away');
  }
  assert.ok(found > 50, String(found));
  assert.equal(portalExit({ x: 0, y: 0, z: 5000, yaw: 0 }), null);
});

test('the portal gun jumps once, keeps the speed and is gone', (t) => {
  const { game, red, tick, press, log } = match(t);
  red.kart = { ...OPEN, vx: Math.sin(OPEN.yaw) * 20, vz: Math.cos(OPEN.yaw) * 20, speed: 20 };
  const e = portalExit(red.kart);
  game.giveWeapon(red, 'portal');
  press(red);
  assert.deepEqual([red.kart.x, red.kart.y, red.kart.z, red.kart.speed], [e.x, e.y, e.z, 20]);
  assert.equal(red.weapon, null);
  const at = { ...red.kart };
  for (let i = 0; i < 5; i++) press(red);
  assert.deepEqual(red.kart, at);
  tick(30);
  assert.ok(red.alive && !blocked(red.kart.x, red.kart.z, red.kart.y));
  assert.equal(log.concat(game.events).filter((x) => x.k === 'warp').length, 1);
});

test('no portal while carrying a flag, while frozen, or without an exit', (t) => {
  const { game, red, press, now } = match(t);
  const stay = () => { const { x, z } = red.kart; press(red); return red.kart.x === x && red.kart.z === z; };
  red.kart = { ...OPEN };
  game.giveWeapon(red, 'portal');
  game.flags.take(red, 'blue');
  assert.equal(red.weapon, null, 'the flag takes the place of the gun');
  game.giveWeapon(red, 'portal');
  assert.ok(stay());
  game.flags.reset();
  red.frozenUntil = now() + 1000;
  assert.ok(stay());
  red.frozenUntil = 0;
  game.giveWeapon(red, 'portal');
  red.shieldUntil = now() + 2000;
  red.guarded = true;
  red.kart.x = 5000;
  assert.ok(stay());
  assert.equal(red.weapon, 'portal', 'not used up');
  assert.ok(red.guarded, 'and spawn protection stays');
});

test('an exit is never beside another kart or a flag that is away', () => {
  const e = portalExit(OPEN), near = (o) => o && Math.hypot(o.x - e.x, o.z - e.z);
  const byKart = portalExit(OPEN, [], [e]), byFlag = portalExit(OPEN, [e]);
  assert.ok(!byKart || near(byKart) >= PORTAL.kart);
  assert.ok(!byFlag || near(byFlag) >= PORTAL.flag);
});
