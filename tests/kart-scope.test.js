import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { WIDTH, measure, analyze, wHolds } from '../extension/motion.js';
import { withDuration } from '../extension/webm.js';

const file = name => readFileSync(new URL('../extension/' + name, import.meta.url), 'utf8');

test('motion scale and reliability on a translated scene, standstill and gaps', () => {
  const h = 108;
  const frame = Uint8Array.from({ length: WIDTH * h }, (_, i) => Math.sin(i * 7 + i * i) * 105 + 120);
  const moving = new Uint8Array(frame.length);
  moving.set(frame.subarray(0, frame.length - 3 - 4 * WIDTH), 3 + 4 * WIDTH);
  assert.equal(measure(frame, moving, h, 50, 1920).speed, 1000);
  assert.equal(measure(frame, frame, h, 50, 1920).speed, 0);
  assert.equal(measure(frame, moving, h, 200, 1920), null);
  frame.fill(100);
  assert.equal(measure(frame, frame, h, 50, 1920), null);
});

test('acceleration is a slope in pixels per second squared, preserving missing data', () => {
  const samples = [0,50,100,150,200,250,300].map(t => ({ t, speed: t / 2 }));
  assert.equal(analyze(samples)[3].acceleration, 500);
  samples[2].speed = null;
  assert.equal(analyze(samples)[2].speed, null);
  assert.equal(analyze(samples)[1].acceleration, null);
});

test('input is limited to gameplay keys and releases on blur and detach', () => {
  const listeners = new Map(), events = [];
  let receive;
  const page = {
    window: { addEventListener: (type, fn, opts) => {
      listeners.set(type, fn);
      opts.signal.addEventListener('abort', () => listeners.delete(type));
    } },
    location: new URL('https://smashkarts.io/'), AbortController, performance,
    chrome: { runtime: { sendMessage: async e => events.push(e), onMessage: {
      addListener: fn => { receive = fn; }, removeListener: () => { receive = null; }
    } } }
  };
  vm.runInNewContext(file('inputs.js'), page);
  receive({ type: 'attach' }, {}, () => {});
  const down = (code, extra = {}) => listeners.get('keydown')({ isTrusted: true, code, composedPath: () => [{}], ...extra });
  down('KeyW', { composedPath: () => [{ closest: () => true }] });
  down('KeyW', { ctrlKey: true });
  down('KeyW', { isTrusted: false });
  down('KeyX');
  down('KeyW');
  down('KeyW', { repeat: true });
  down('KeyD');
  listeners.get('blur')();
  down('KeyW');
  receive({ type: 'detach' }, {}, () => {});
  assert.equal(listeners.size, 0);
  assert.deepEqual(events.map(e => e.code + e.down), ['KeyWtrue','KeyDtrue','KeyWfalse','KeyDfalse','KeyWtrue']);
  assert.deepEqual(wHolds(events.map((e, t) => ({ ...e, t })), 9), [{start:0,end:2},{start:4,end:9}]);
});

test('action rejects local and unrelated pages, starts on the game and stops on second click', async () => {
  let click, open = false, recording = false, badge, finished, captureId;
  const pages = [], ignore = () => {};
  const chrome = {
    runtime: {
      getURL: path => 'chrome-extension://test/' + path,
      getContexts: async () => open ? [{}] : [],
      onMessage: { addListener: fn => { finished = fn; } },
      sendMessage: async msg => {
        if (msg.type === 'start') recording = true;
        if (msg.type === 'stop') recording = false;
        return { active: recording };
      }
    },
    action: { onClicked: { addListener: fn => { click = fn; } }, setBadgeText: ({text}) => { badge = text; },
      setBadgeBackgroundColor: ignore, setTitle: ignore },
    offscreen: { createDocument: () => { open = true; }, closeDocument: () => { open = false; } },
    scripting: { executeScript: ignore },
    tabs: { onRemoved: {addListener:ignore}, onUpdated: {addListener:ignore},
      sendMessage: async () => ({ready:true}), create: ({url}) => pages.push(url) },
    tabCapture: { getMediaStreamId: ({targetTabId}) => { captureId = targetTabId; return 'stream'; } }
  };
  vm.runInNewContext(file('worker.js'), { chrome, URL });
  for (const url of ['http://localhost:3000', 'https://fakesmashkarts.io', 'https://smashkarts.io.example.com']) {
    await click({id:2, url});
    assert.equal(open, false);
    assert.equal(captureId, undefined);
  }
  const tab = { id:5, url:'https://smashkarts.io/' };
  await click(tab);
  assert.equal(captureId, 5);
  assert.equal(recording, true);
  assert.equal(badge, 'REC');
  await click(tab);
  assert.equal(recording, false);
  finished({ type:'finished', tabId:5 }, { url:chrome.runtime.getURL('capture.html') }, ignore);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(open, false);
  assert.equal(badge, '');
  assert.equal(pages.at(-1), chrome.runtime.getURL('review.html'));
});

test('streaming WebM gains a duration without modifying payload or duplicating duration', async () => {
  const blob = new Blob([Buffer.from('1a45dfa38018538067ff1549a966872ad7b1830f42401654ae6b80', 'hex')]);
  const patched = await withDuration(blob, 2750);
  const bytes = Buffer.from(await patched.arrayBuffer());
  assert.equal(bytes[14], 0x92);
  assert.equal(bytes.readDoubleBE(25), 2750);
  assert.equal(bytes.subarray(33).toString('hex'), '1654ae6b80');
  assert.equal(await withDuration(patched, 42), patched);
});

test('offscreen capture saves the selected tab only, with aligned keys, samples and a video', async () => {
  let listener, saved, finished, trackStopped = false, ticks = 10;
  const track = { stop: () => { trackStopped = true; } };
  const stream = { getVideoTracks: () => [track] };
  const runtime = {
    onMessage: { addListener: fn => { listener = fn; } },
    sendMessage: async m => { finished = m; }
  };
  const pixels = Uint8Array.from({length:192 * 108 * 4}, (_, i) => Math.sin(i*i) * 120 + 128);
  let frames = 0;
  class Reader {
    readable = { getReader: () => ({
      read: async () => frames >= 6 ? { done:true } : { done:false, value: {
        timestamp: 50000 * frames++, displayWidth:192, displayHeight:108, close() {}
      } },
      cancel() {}
    }) };
  }
  class Recorder {
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable({ data: new Blob(['mock media']) });
      this.onstop();
    }
  }
  const deps = {
    WIDTH, measure, analyze, withDuration, Blob, setTimeout, clearTimeout,
    session: async (op, run) => { saved = run; },
    performance: { timeOrigin:4000, now: () => ticks },
    navigator: { mediaDevices: { getUserMedia: async options => {
      assert.equal(options.audio, false);
      assert.equal(options.video.mandatory.chromeMediaSource, 'tab');
      assert.equal(options.video.mandatory.chromeMediaSourceId, 'test');
      return stream;
    } } },
    chrome: { runtime }, MediaRecorder: Recorder, MediaStreamTrackProcessor: Reader,
    OffscreenCanvas: class { getContext() { return { drawImage() {}, getImageData: () => ({data:pixels}) }; } }
  };
  vm.runInNewContext(file('capture.js').replace(/^import .*$/gm,''), deps);
  const message = (type, props = {}, sender = {}) => listener({target:'recorder', type, ...props}, sender, () => {});
  await new Promise(resolve => listener({target:'recorder',type:'start',tabId:1,id:'test'}, {}, resolve));
  ticks += 500;
  message('key', {code:'KeyW',at:4110,down:true}, {tab:{id:2}, frameId:0});
  message('key', {code:'KeyW',at:4210,down:true}, {tab:{id:1}, frameId:0});
  message('stop', {tabId:2});
  assert.equal(trackStopped, false);
  await new Promise(resolve => setImmediate(resolve));
  message('stop');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(trackStopped, true);
  assert.equal(finished.type, 'finished');
  assert.equal(finished.error, '');
  assert.equal(saved.duration, 500);
  assert.equal(saved.events.length, 1);
  assert.equal(saved.events[0].t, 200);
  assert.equal(saved.samples.length, 5);
  assert.equal(saved.samples[1].speed, 0);
  assert.equal(saved.blob.type, 'video/webm');
});
