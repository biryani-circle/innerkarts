import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Pacer } from '../public/js/pacer.js';

// The same uneven numbers on every run
function random(seed) {
  return () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

// The times a screen of this refresh rate calls back at, each up to `jitter` ms early or late
function screen(hz, { seconds = 20, jitter = 1, from = 1000, seed = hz } = {}) {
  const rnd = random(seed), times = [];
  for (let i = 0; i < seconds * hz; i++) times.push(from + i * 1000 / hz + jitter * (2 * rnd() - 1));
  return times;
}

function drawn(pacer, times) { return times.filter((t) => pacer.draw(t)); }
function perSecond(times) { return 1000 * (times.length - 1) / (times.at(-1) - times[0]); }
function gaps(times) { return times.slice(1).map((t, i) => t - times[i]); }

test('a 60 Hz screen never loses a frame', () => {
  for (const hz of [59.94, 60, 60.1, 62]) for (const jitter of [0, 1]) {
    const times = screen(hz, { seconds: 120, jitter });
    assert.equal(drawn(new Pacer(60), times).length, times.length, `${hz} Hz, ${jitter} ms uneven`);
  }
});

test('a faster screen is held to 60 frames a second', () => {
  for (const hz of [75, 90, 120, 144, 165, 240]) {
    const fps = perSecond(drawn(new Pacer(60), screen(hz)));
    assert.ok(Math.abs(fps - 60) < 1, `${hz} Hz drew ${fps.toFixed(2)} a second`);
  }
});

test('120 and 240 Hz screens draw at an even beat', () => {
  for (const [hz, every] of [[120, 2], [240, 4]]) {
    const times = screen(hz, { jitter: hz === 240 ? 0.5 : 1 }), frames = drawn(new Pacer(60), times);
    assert.ok(frames.every((t, i) => t === times[i * every]), `${hz} Hz draws every ${every}th callback`);
  }
});

test('a 144 Hz screen waits two or three refreshes, never more', () => {
  const waits = gaps(drawn(new Pacer(60), screen(144, { jitter: 0 }))).map((ms) => Math.round(ms * 144 / 1000));
  assert.deepEqual([...new Set(waits)].sort(), [2, 3]);
});

test('a slow screen or a struggling machine draws on every callback', () => {
  for (const hz of [30, 45, 50]) {
    const times = screen(hz, { jitter: 3 });
    assert.equal(drawn(new Pacer(60), times).length, times.length, `${hz} a second`);
  }
});

test('a hidden tab is not caught up on', () => {
  for (const hz of [60, 144]) {
    const pacer = new Pacer(60), before = screen(hz, { seconds: 2 }), after = screen(hz, { seconds: 2, from: before.at(-1) + 5000 });
    drawn(pacer, before);
    const frames = drawn(pacer, after);
    assert.equal(frames[0], after[0], 'draws as soon as the tab is back');
    assert.ok(Math.min(...gaps(frames)) > 11, `${hz} Hz: no burst of frames`);
    assert.ok(Math.abs(perSecond(frames) - 60) < 1, `${hz} Hz: back to 60`);
  }
});

test('max draws everything, and the target can change while playing', () => {
  const times = screen(144, { seconds: 4 }), pacer = new Pacer('max');
  assert.equal(drawn(pacer, times).length, times.length);
  pacer.set('60'); // the value of the setting, as the form gives it
  assert.ok(Math.abs(perSecond(drawn(pacer, screen(144, { seconds: 4, from: 6000 }))) - 60) < 1);
  pacer.set('max');
  assert.ok(pacer.draw(0) && pacer.draw(1));
});
