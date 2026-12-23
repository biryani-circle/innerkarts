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

test('a new player gets 60 FPS and no numbers on screen', () => {
  browser();
  const s = loadSettings();
  assert.equal(s.fps, '60');
  assert.equal(s.stats, false);
});

test('a player from before these settings keeps their own and gets the new defaults', () => {
  browser({ volume: 35, quality: 'low', camera: 'close', shake: false, minimap: false });
  assert.deepEqual(loadSettings(), { volume: 35, quality: 'low', fps: '60', camera: 'close', shake: false, minimap: false, stats: false });
});

test('the frame rate and the numbers switch are remembered', () => {
  browser();
  saveSettings({ ...loadSettings(), fps: 'max', stats: true });
  const s = loadSettings();
  assert.equal(s.fps, 'max');
  assert.equal(s.stats, true);
});

test('saved values that make no sense are ignored', () => {
  for (const bad of [{ fps: 60 }, { fps: '144' }, { fps: null }, { stats: 'yes' }, { stats: 1 }]) {
    browser(bad);
    const s = loadSettings();
    assert.equal(s.fps, '60', JSON.stringify(bad));
    assert.equal(s.stats, false, JSON.stringify(bad));
  }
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
  const s = { ...new Stats().read(0), server: 6.5 };
  assert.equal(verdict(s)[1], 'Server too slow'); // 128 steps a second leave 7.8 ms each
  assert.equal(verdict(s, 1000 / 30)[1], 'All good');
  assert.equal(verdict({ ...s, server: 5 })[1], 'All good');
});
