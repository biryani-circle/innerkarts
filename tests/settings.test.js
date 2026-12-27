import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSettings, saveSettings } from '../public/js/settings.js';
import { Stats, meter, verdict } from '../public/js/stats.js';

// What settings.js uses of the browser
function browser(saved, search = '') {
  const store = new Map(saved === undefined ? [] : [['innerkarts-settings', JSON.stringify(saved)]]);
  globalThis.location = { search };
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
}

test('a new player gets no numbers on screen, and sound effects and engines at full volume', () => {
  browser();
  const s = loadSettings();
  assert.equal(s.stats, false);
  assert.deepEqual([s.volume, s.effects, s.engine], [70, 100, 100]);
});

test('a player from before these settings keeps their own and gets the new defaults', () => {
  browser({ volume: 35, quality: 'low', camera: 'close', shake: false, minimap: true });
  assert.deepEqual(loadSettings(), { volume: 35, effects: 100, engine: 100, quality: 'low', camera: 'close', shake: false, minimap: false, stats: false });
  // The frame rate could be chosen once. Whoever saved one is not left with a setting that does nothing.
  browser({ volume: 35, fps: 'max', stats: true });
  assert.deepEqual(loadSettings(), { volume: 35, effects: 100, engine: 100, quality: 'auto', camera: 'far', shake: true, minimap: false, stats: true });
});

test('the mini-map starts off, and stays on for whoever switches it on', () => {
  browser();
  assert.equal(loadSettings().minimap, false);
  saveSettings({ ...loadSettings(), minimap: true });
  assert.equal(loadSettings().minimap, true);
});

test('the numbers switch and the volumes are remembered', () => {
  browser();
  saveSettings({ ...loadSettings(), stats: true, effects: 40, engine: 0 });
  const s = loadSettings();
  assert.equal(s.stats, true);
  assert.deepEqual([s.volume, s.effects, s.engine], [70, 40, 0]);
});

test('saved values that make no sense are ignored', () => {
  for (const bad of [{ stats: 'yes' }, { stats: 1 }, { stats: null }, { effects: '50' }, { engine: null }, { engine: true }]) {
    browser(bad);
    const s = loadSettings();
    assert.equal(s.stats, false, JSON.stringify(bad));
    assert.deepEqual([s.effects, s.engine], [100, 100], JSON.stringify(bad));
  }
  // Every volume stays between silent and full
  browser({ volume: 400, effects: -5, engine: 101 });
  const s = loadSettings();
  assert.deepEqual([s.volume, s.effects, s.engine], [100, 0, 100]);
});

test('the small display shows whole numbers, and a dash until the ping is known', () => {
  assert.deepEqual(meter(new Stats().read(0)), { fps: '0', ping: '–', level: '' });
  assert.deepEqual(meter({ fps: 59.6, ping: 41.4 }), { fps: '60', ping: '41', level: 'good' });
  assert.deepEqual(meter({ fps: 143.9, ping: 100 }), { fps: '144', ping: '100', level: 'good' });
  assert.equal(meter({ fps: 60, ping: 150 }).level, 'fair');
  assert.equal(meter({ fps: 60, ping: 201 }).level, 'bad');
  assert.deepEqual(meter({ fps: 2400, ping: 4321 }), { fps: '999', ping: '999', level: 'bad' }); // never wider than three digits
});

test('the small display follows what was measured', () => {
  const s = new Stats();
  for (let t = 0; t < 3000; t += 1000 / 60) s.frame(t, 1000 / 60);
  s.pong(2900, 2852, 2);
  assert.deepEqual(meter(s.read(3000)), { fps: '60', ping: '48', level: 'good' });
});

test('the server is too slow when a step takes most of its tick', () => {
  const s = { ...new Stats().read(0), server: 14 };
  assert.equal(verdict(s)[1], 'Server too slow'); // 60 steps a second leave 16.7 ms each
  assert.equal(verdict(s, 1000 / 30)[1], 'All good');
  assert.equal(verdict({ ...s, server: 5 })[1], 'All good');
});
