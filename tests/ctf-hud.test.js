import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Announcer, RANK, flagBanner, objective, mvp, byKills } from '../public/js/ctf-hud.js';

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

test('the objective is a few words, says why a carrier cannot score, and is gone when there is no news', () => {
  const at = (own, enemy, carrying, phase = 'playing') => objective({ phase, team: 'red', carrying, own, enemy });
  const home = [0, 0, 0, 0, 0, 0], held = [1, 0, 0, 0, 2, 0], down = [2, 0, 0, 0, 0, 9];
  assert.equal(at(home, held, true).mode, 'go');
  assert.match(at(held, held, true).text, /Get our flag back first/);
  assert.match(at(down, held, true).text, /go home first · 9s/);
  assert.match(at([3, 0, 0, 0, 0, 0], held, true).text, /on its way/);
  assert.equal(at(home, home, false), null);
  assert.match(at(held, home, false).text, /Get our flag back/);
  assert.match(at(down, home, false).text, /Touch our flag · 9s/);
  for (const own of [home, held, down]) for (const enemy of [home, held, down]) for (const carrying of [true, false]) {
    assert.ok((at(own, enemy, carrying)?.text ?? '').length <= 36, 'short enough to read while driving');
  }
  assert.equal(at(home, home, false, 'ended'), null);
});

test('flag events read correctly from both sides and for a spectator', () => {
  const say = (e, v = view) => flagBanner(e, v);
  assert.equal(say({ a: 'taken', tm: 'blue', p: 1 }).text, 'YOU HAVE THE FLAG!');
  assert.equal(say({ a: 'taken', tm: 'red', p: 2 }).text, 'FLAG STOLEN!');
  assert.equal(say({ a: 'dropped', tm: 'red', p: 2 }).text, 'OUR FLAG DROPPED!');
  assert.equal(say({ a: 'dropped', tm: 'red', p: 2, c: 1 }).text, undefined, 'the elimination banner covers it');
  assert.equal(say({ a: 'returned', tm: 'red', p: 3 }).text, 'FLAG SAVED!');
  assert.match(say({ a: 'captured', tm: 'blue', p: 3 }).text, /RED SCORES/);
  assert.equal(say({ a: 'captured', tm: 'red', p: 2 }).sound, 'concede');
  assert.equal(say({ a: 'blocked', tm: 'red', p: 3 }), null, 'only the blocked driver is told');
  assert.equal(say({ a: 'taken', tm: 'blue', p: 1 }, { ...view, myId: 0, myTeam: null }).text, 'BLUE FLAG STOLEN!');
});

test('the MVP is the driver who did most for the objective', () => {
  const list = [{ id: 1, c: 0, r: 1, k: 4, as: 0 }, { id: 2, c: 2, r: 0, k: 0, as: 0 }];
  assert.equal(mvp(list).id, 2);
  assert.equal(mvp([{ c: 0, r: 0, k: 0, as: 0 }]), null);
});

test('the scoreboard puts the most kills first and settles ties', () => {
  const row = (id, k, c = 0, r = 0, as = 0, d = 0) => ({ id, k, c, r, as, d });
  const list = [row(1, 2, 3), row(2, 9), row(3, 2, 3, 1), row(4, 0, 0, 0, 0, 4), row(5, 0, 0, 0, 0, 1), row(6, 0, 0, 0, 2, 9)];
  assert.deepEqual(list.sort(byKills).map((p) => p.id), [2, 3, 1, 6, 5, 4]);
});
