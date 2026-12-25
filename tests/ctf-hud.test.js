import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Announcer, RANK, flagStatus, flagBanner, objective, mvp } from '../public/js/ctf-hud.js';

const names = { 1: 'Ann', 2: 'Bo', 3: 'Cy' }, teams = { 1: 'red', 2: 'blue', 3: 'red' };
const view = { myId: 1, myTeam: 'red', nameOf: (id) => names[id], teamOf: (id) => teams[id] };

test('banners never repeat, wait their turn and give way to bigger news', () => {
  const shown = [];
  const a = new Announcer((b) => shown.push(b?.text ?? null));
  const say = (text, rank, now, ms = 2000) => a.push({ text, rank, ms }, now);
  say('taken', RANK.objective, 0);
  say('taken', RANK.objective, 100);
  say('wreck', RANK.personal, 200);
  say('dropped', RANK.objective, 300);
  assert.deepEqual(shown, ['taken'], 'no duplicate, and small news is skipped');
  a.tick(1000);
  assert.equal(shown.at(-1), 'dropped');
  say('captured', RANK.match, 1100);
  assert.equal(shown.at(-1), 'captured', 'interrupts at once');
  a.tick(3200);
  assert.equal(shown.at(-1), null, 'and leaves nothing stale behind');
  say('taken', RANK.objective, 3300);
  assert.equal(shown.at(-1), 'taken', 'the same event may happen again later');
});

test('each flag state has its own words', () => {
  assert.deepEqual([0, 1, 2, 3, 4].map((s) => flagStatus([s, 0, 0, 0, 2, 14], 'Bo')),
    ['At base', 'Stolen · Bo', 'Dropped · 14s', 'Returning', 'Returning']);
});

test('the objective says why a carrier cannot score', () => {
  const at = (own, enemy, carrying, phase = 'playing') => objective({ phase, team: 'red', carrying, own, enemy, nameOf: view.nameOf });
  const home = [0, 0, 0, 0, 0, 0], held = [1, 0, 0, 0, 2, 0], down = [2, 0, 0, 0, 0, 9];
  assert.equal(at(home, held, true).mode, 'go');
  assert.match(at(held, held, true).text, /Can't score yet: Bo has our flag/);
  assert.match(at(down, held, true).text, /on the ground/);
  assert.match(at([3, 0, 0, 0, 0, 0], held, true).text, /on its way/);
  assert.match(at(home, home, false).text, /Steal the Blue flag/);
  assert.match(at(down, home, false).text, /return it · 9s/);
  assert.equal(at(home, home, false, 'ended'), null);
});

test('flag events read correctly from both sides and for a spectator', () => {
  const say = (e, v = view) => flagBanner(e, v);
  assert.equal(say({ a: 'taken', tm: 'blue', p: 1 }).text, 'ENEMY FLAG PICKED UP!');
  assert.equal(say({ a: 'taken', tm: 'red', p: 2 }).text, 'OUR FLAG HAS BEEN STOLEN!');
  assert.equal(say({ a: 'dropped', tm: 'red', p: 2 }).text, 'OUR FLAG HAS BEEN DROPPED!');
  assert.equal(say({ a: 'dropped', tm: 'red', p: 2, c: 1 }).text, undefined, 'the elimination banner covers it');
  assert.equal(say({ a: 'returned', tm: 'red', p: 3 }).text, 'OUR FLAG HAS BEEN RETURNED!');
  assert.match(say({ a: 'captured', tm: 'blue', p: 3 }).sub, /RED TEAM SCORES/);
  assert.equal(say({ a: 'captured', tm: 'red', p: 2 }).sound, 'concede');
  assert.equal(say({ a: 'blocked', tm: 'red', p: 3 }), null, 'only the blocked driver is told');
  assert.equal(say({ a: 'taken', tm: 'blue', p: 1 }, { ...view, myId: 0, myTeam: null }).text, 'BLUE FLAG PICKED UP!');
});

test('the MVP is the driver who did most for the objective', () => {
  const list = [{ id: 1, c: 0, r: 1, k: 4, as: 0 }, { id: 2, c: 2, r: 0, k: 0, as: 0 }];
  assert.equal(mvp(list).id, 2);
  assert.equal(mvp([{ c: 0, r: 0, k: 0, as: 0 }]), null);
});
