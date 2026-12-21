import { measure, analyze, WIDTH } from './motion.js';
import { withDuration } from './webm.js';
import { session } from './store.js';

let active = null;
const now = () => performance.timeOrigin + performance.now();

async function track(run, track) {
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  const canvas = new OffscreenCanvas(WIDTH, 108);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let previous, last, initialStamp, offset, sourceWidth;
  try {
    while (!run.stopping) {
      const { value: frame, done } = await reader.read();
      if (done) break;
      try {
        const stamp = frame.timestamp / 1000;
        if (initialStamp == null) {
          initialStamp = stamp;
          offset = now() - run.start;
        }
        const t = Math.round(stamp - initialStamp + offset);
        if (previous && t - last < 44) continue;
        const height = Math.round(WIDTH * frame.displayHeight / frame.displayWidth);
        if (height !== canvas.height) canvas.height = height;
        ctx.drawImage(frame, 0, 0, WIDTH, height);
        const pixels = ctx.getImageData(0, 0, WIDTH, height).data;
        const gray = new Uint8Array(WIDTH * height);
        for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
          gray[i] = (pixels[j] * 3 + pixels[j + 1] * 6 + pixels[j + 2]) / 10;
        }
        if (previous) {
          const result = sourceWidth === frame.displayWidth && measure(previous, gray, height, t - last, sourceWidth);
          run.samples.push({ t: Math.round((last + t) / 2), speed: result?.speed ?? null, matches: result?.matches ?? 0 });
        }
        sourceWidth = frame.displayWidth;
        previous = gray;
        last = t;
      } finally { frame.close(); }
    }
  } finally { await reader.cancel(); }
}

function stop() {
  if (!active || active.stopping) return;
  active.stopping = true;
  active.duration = Math.round(now() - active.start);
  clearTimeout(active.timer);
  if (active.recorder.state !== 'inactive') active.recorder.stop();
}

async function start({ id, tabId }) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: id,
      maxWidth: 1920, maxHeight: 1080, maxFrameRate: 60 } }
  });
  const video = stream.getVideoTracks()[0];
  const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 6000000 });
  const chunks = [];
  const run = active = { tabId, recorder, start: now(), events: [], samples: [] };
  video.onended = stop;
  recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  recorder.onerror = () => { run.warning = 'Recording ended early.'; stop(); };
  recorder.onstop = async () => {
    stop();
    video.stop();
    let error = '';
    try {
      if (!chunks.length) throw new Error('No video frames received. Try a longer run.');
      const blob = await withDuration(new Blob(chunks, { type: 'video/webm' }), run.duration);
      const { start, duration, warning, events, samples } = run;
      await session('put', { start, duration, warning, events, samples: analyze(samples), blob });
    } catch (e) { error = 'Could not save the run. ' + e.message; }
    await chrome.runtime.sendMessage({ type: 'finished', tabId, error });
  };
  recorder.start(1000);
  run.timer = setTimeout(stop, 180000);
  track(run, video).catch(() => { run.warning = 'Motion tracking was interrupted. Video and controls are still available.'; });
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (msg.target !== 'recorder') return;
  if (sender.tab && (sender.tab.id !== active?.tabId || sender.frameId !== 0)) return;
  if (msg.type === 'start') {
    start(msg).then(() => respond({})).catch(e => respond({ error: e.message }));
    return true;
  }
  if (msg.type === 'stop' && (msg.tabId == null || msg.tabId === active?.tabId)) stop();
  if (msg.type === 'key' && active && !active.stopping) {
    const t = Math.max(0, Math.round(msg.at - active.start));
    active.events.push({ t, code: msg.code, down: msg.down });
  }
  respond({ active: !!active });
});
