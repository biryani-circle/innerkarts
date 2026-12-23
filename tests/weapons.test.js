import { ARENA } from '../shared/map.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../server/game.js';
import { WEAPONS, chargeTime, lobRange, CHARGE_FULL, chargePower, lobPath } from '../shared/weapons.js';

// Drive the game on a fake clock at 30 Hz.
function setup() {
  let now = 1e12;
  const real = Date.now;
  Date.now = () => now;
  const game = new Game({ bots: false, alwaysRun: true, matchSeconds: 9999, capLimit: 99 });
  const sent = [];
  const p = game.addHuman({ readyState: 1, send: (m) => sent.push(JSON.parse(m)) }, 'Tester', 'blue');
  p.shieldUntil = 0;
  // Clear lane on the blue side, facing the middle
  Object.assign(p.kart, { x: 90, y: 0, z: ARENA === 'showdown' ? 30 : 0, yaw: -Math.PI / 2, vx: 0, vz: 0 });
  let seq = 0;
  const fire = (d, extra = {}) => game.onMessage(p, { t: 'fire', d, s: ++seq, w: p.pickupId, ...extra });
  const run = (ms) => { for (let t = 0; t < ms; t += 1000 / 30) { now += 1000 / 30; game.tick(); } };
  const give = (w) => { game.giveWeapon(p, w); now += 300; };
  const spawned = [];
  const orig = game.spawnProj.bind(game);
  game.spawnProj = (...a) => { spawned.push(a[1]); return orig(...a); };
  return { game, p, fire, run, give, spawned, sent, restore: () => { Date.now = real; }, get now() { return now; } };
}

test('one tap of the burst gun fires nine volleys of three and spends one pickup', () => {
  const t = setup();
  t.give('burst');
  t.fire(1); t.fire(0);
  t.run(100);
  assert.equal(t.p.weapon, 'burst', 'slot stays busy while the sequence runs');
  t.run(2000);
  assert.equal(t.spawned.filter((k) => k === 'bullet').length, 27);
  assert.equal(t.p.weapon, null);
  t.restore();
});

test('stale pickup ids and repeated sequence numbers are ignored', () => {
  const t = setup();
  t.give('heavy');
  t.game.onMessage(t.p, { t: 'fire', d: 1, s: 1, w: t.p.pickupId - 1 });
  assert.equal(t.p.weapon, 'heavy');
  t.game.onMessage(t.p, { t: 'fire', d: 1, s: 5, w: t.p.pickupId });
  assert.equal(t.p.weapon, null);
  t.give('heavy');
  t.game.onMessage(t.p, { t: 'fire', d: 1, s: 5, w: t.p.pickupId });
  assert.equal(t.p.weapon, 'heavy', 'sequence 5 was already used');
  t.restore();
});

test('lobs charge on press, throw on release, and a late release cannot spend the next item', () => {
  const t = setup();
  t.give('sticky');
  t.fire(1);
  t.run(500);
  assert.ok(t.p.charge);
  t.fire(0);
  assert.equal(t.p.weapon, null);
  assert.deepEqual(t.spawned, ['sticky']);
  t.give('sticky');
  t.game.onMessage(t.p, { t: 'fire', d: 0, s: 99, w: t.p.pickupId - 1 });
  assert.equal(t.p.weapon, 'sticky');
  t.restore();
});

test('holding at full range waits for release and death cancels aiming', () => {
  const t = setup();
  t.give('cannon');
  t.fire(1);
  t.run(CHARGE_FULL * 1000 + 1200);
  assert.ok(t.p.charge);
  assert.deepEqual(t.spawned, []);
  t.fire(0, { c: 1 });
  assert.equal(t.p.charge,null);
  t.give('sticky');
  t.fire(1);
  t.game.kill(t.p, null, 'reset');
  assert.equal(t.p.charge, null);
  t.restore();
});

test('tap fires four cannonballs in sequence with no jitter, steering redirects later balls', () => {
  const t = setup();
  t.give('cannon');
  t.fire(1); t.fire(0);
  t.run(190);
  const [first, second] = t.game.projectiles;
  assert.ok(Math.abs(first.vz) < 1e-9 && Math.abs(second.vz) < 1e-9);
  assert.ok(Math.abs(second.vx) > Math.abs(first.vx), 'each ball goes further than the last');
  t.p.kart.yaw = 0;
  t.run(305);
  assert.deepEqual(t.spawned,Array(4).fill('shell'));
  assert.ok(t.game.projectiles.at(-1).vz > 0);
  assert.equal(t.p.weapon, null);
  assert.ok(lobRange(0) < 11 && lobRange(1) > 75);
  assert.equal(chargePower(9),1);
  t.restore();
});

test('Machine Gun counter drains 175 rounds at 50 per second', () => {
  const t = setup();
  t.give('minigun');
  t.fire(1); t.fire(0);
  t.run(1150);
  assert.ok(Math.abs(t.p.ammo - 125) <= 2, `ammo ${t.p.ammo}`);
  t.run(2700);
  assert.equal(t.p.weapon, null);
  t.restore();
});

test('the aim preview ends where the thrown bomb sticks', () => {
  const t = setup();
  const k = { ...t.p.kart };
  t.give('sticky');
  t.fire(1);
  t.run(450);
  const held = (t.now - t.p.charge.t0) / 1000;
  const preview = lobPath(k, chargePower(held, 'sticky'), 'sticky');
  t.fire(0);
  t.run(3000);
  const stuck = t.game.projectiles.find((pr) => pr.kind === 'sticky' && pr.stuck)
    || t.sent.flatMap((m) => m.e || []).find((e) => e.k === 'stick');
  assert.ok(stuck, 'bomb stuck somewhere');
  const end = preview[preview.length - 1];
  assert.ok(Math.hypot(stuck.x - end[0], stuck.z - end[2]) < 2.5, `preview ${end} vs ${stuck.x},${stuck.z}`);
  t.restore();
});

test('every pickup has a family the server handles', () => {
  for (const [name, w] of Object.entries(WEAPONS)) {
    assert.ok(['shot', 'seq', 'lob', 'warp'].includes(w.family), name);
    assert.ok(w.count >= 1 && (name === 'portal' ? w.weight === 0 : w.weight > 0), name);
  }
});

test('a full Lob-Grenuke throw goes 5% less far than the other lobs', () => {
  const far = (w) => lobRange(chargePower(9, w));
  assert.ok(Math.abs(far('sticky') - far('cannon') * 0.95) < 1e-9 && far('sentry') === far('cannon'));
  assert.equal(chargePower(0, 'sticky'), 0);
});

test('the Lob-Grenuke auto-launches once at full charge', () => {
  const t = setup();
  t.give('sticky');
  t.fire(1);
  t.run(800);
  assert.ok(t.p.charge);
  t.run(400);
  assert.equal(t.p.weapon, null);
  t.fire(0);
  assert.deepEqual(t.spawned, ['sticky']);
  t.restore();
});

test('the Airstrike aim moves out 10% slower to the same maximum', () => {
  assert.ok(Math.abs(CHARGE_FULL / chargeTime('airstrike') - 0.9) < 1e-9);
  assert.equal(chargeTime('cannon'), CHARGE_FULL);
  assert.ok(chargePower(0.5, 'airstrike') < chargePower(0.5, 'cannon'));
  assert.equal(chargePower(9, 'airstrike'), chargePower(9, 'cannon'));
});
