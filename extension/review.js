import { session } from './store.js';
import { wHolds } from './motion.js';
import { timeline } from './timeline.js';

const $ = selector => document.querySelector(selector);
const time = ms => (ms / 1000).toFixed(3) + 's';
function warn(text) {
  $('#warning').hidden = !text;
  $('#warning').textContent = text || '';
}

function csv(run) {
  const rows = [
    ...run.events.map(e => [e.t, e.down ? 'down' : 'up', e.code, '', '', '']),
    ...run.samples.map(s => [s.t, 'motion', '', s.speed, s.acceleration, s.matches])
  ];
  rows.sort((a, b) => a[0] - b[0]);
  let wStart = null;
  for (const row of rows) {
    if (row[2] === 'KeyW' && row[1] === 'down') wStart = row[0];
    row.push(wStart == null ? '' : row[0] - wStart);
    if (row[2] === 'KeyW' && row[1] === 'up') wStart = null;
  }
  return new Blob(['time_ms,event,key,screen_px_s,screen_px_s2,matched_blocks,w_elapsed_ms\r\n',
    rows.map(row => row.join(',')).join('\r\n')], { type: 'text/csv' });
}

function show(run) {
  $('main').hidden = $('#exports').hidden = false;
  const video = $('video');
  const file = 'kart-scope-' + Math.round(run.start);
  $('#date').textContent = new Date(run.start).toLocaleString();
  video.src = $('#download').href = URL.createObjectURL(run.blob);
  $('#download').download = file + '.webm';
  $('#csv').href = URL.createObjectURL(csv(run));
  $('#csv').download = file + '.csv';
  video.onerror = () => warn('The video could not be played. You can still download your files.');
  video.onloadedmetadata = () => {
    if (!Number.isFinite(video.duration)) {
      video.addEventListener('seeked', () => { video.currentTime = 0; }, { once: true });
      video.currentTime = 1e9;
    }
  };
  $('#frame').onclick = () => {
    if (video.readyState < 2 || video.seeking) return;
    const frame = document.createElement('canvas');
    frame.width = video.videoWidth;
    frame.height = video.videoHeight;
    frame.getContext('2d').drawImage(video, 0, 0);
    frame.toBlob(blob => {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = file + '-' + Math.round(video.currentTime * 1000) + 'ms.png';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    });
  };
  $('#clear').onclick = async () => {
    if (!confirm('Delete this recording and its input log from Chrome?')) return;
    const latest = await session('get');
    if (latest?.start === run.start) await session('delete');
    location.replace('review.html');
  };
  function seek(t) {
    video.pause();
    video.currentTime = Math.min(run.duration, Math.max(0, t)) / 1000;
    update();
  }
  $('#back').onclick = () => seek(video.currentTime * 1000 - 50);
  $('#forward').onclick = () => seek(video.currentTime * 1000 + 50);
  $('#rate').onchange = e => { video.playbackRate = Number(e.target.value); };

  const holds = wHolds(run.events, run.duration);
  const plot = timeline($('canvas'), $('#cursor'), run, holds, seek);
  $('#count').textContent = holds.length;
  if (!holds.length) $('#holds').textContent = 'No W presses recorded. Focus the game and press W after REC appears.';
  const deselect = () => $('#holds .selected')?.classList.remove('selected');
  $('#all').onclick = () => { deselect(); plot.window(0, run.duration); };
  holds.forEach(({ start, end }, i) => {
    const b = document.createElement('button');
    b.innerHTML = '<span>#' + (i + 1) + '</span><b>' + time(start) + '</b><span>' + time(end - start) + ' held</span>';
    b.onclick = () => {
      deselect();
      b.classList.add('selected');
      const from = Math.max(0, start - 400);
      plot.window(from, Math.min(run.duration, start + 3000));
      seek(from);
    };
    $('#holds').append(b);
  });

  const caps = [...document.querySelectorAll('kbd')];
  function update() {
    const t = Math.round(video.currentTime * 1000);
    $('#clock').textContent = time(t) + ' / ' + time(run.duration);
    plot.update(t);
    const hold = holds.find(h => t >= h.start && t < h.end);
    $('#held').textContent = hold ? 'W + ' + time(t - hold.start) : '';
    const keys = new Set();
    for (const event of run.events) {
      if (event.t > t) break;
      if (event.down) keys.add(event.code);
      else keys.delete(event.code);
    }
    for (const cap of caps) cap.classList.toggle('on', cap.dataset.code.split(' ').some(k => keys.has(k)));
    const s = run.samples.findLast(sample => sample.t <= t);
    const current = s && t - s.t < 150 ? s : null;
    $('#speed').textContent = current?.speed ?? '—';
    $('#accel').textContent = current?.acceleration ?? '—';
  }
  function follow() {
    update();
    if (!video.paused) requestAnimationFrame(follow);
  }
  video.onplay = follow;
  video.onseeked = video.onpause = video.ontimeupdate = update;
  update();
}

try {
  const run = await session('get');
  const error = new URLSearchParams(location.search).get('error');
  warn(error || run?.warning);
  if (run) show(run);
  else $('#welcome').hidden = false;
} catch (e) { warn('Unable to open your last run. ' + e.message); }
