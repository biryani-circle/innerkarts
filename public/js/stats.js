// Live numbers: is it the screen, the connection or the server?
// Every player may see FPS and ping; the super user gets the full panel.
const WINDOW = 3000; // ms that the numbers cover
const LATE = 50; // an update this much later than the quickest one counts as late

export class Stats {
  constructor() {
    this.frames = [];  // [time, ms]
    this.updates = []; // [time, delay, bytes]
    this.fixes = [];   // [time, distance]
    this.pings = [];   // [time, ms]
    this.server = null; // ms the server needs per step
  }

  static trim(list, now) { while (list.length && now - list[0][0] > WINDOW) list.shift(); }

  frame(now, ms) { if (ms < 1000) this.frames.push([now, ms]); } // longer: the tab was hidden
  // st: the server's clock when it sent the update
  update(now, st, bytes) { this.updates.push([now, now - st, bytes]); }
  corrected(now, distance) { if (distance > 0.05) this.fixes.push([now, distance]); }
  pong(now, sent, serverMs) { this.pings.push([now, now - sent]); this.server = serverMs; }

  read(now) {
    for (const list of [this.frames, this.updates, this.fixes, this.pings]) Stats.trim(list, now);
    const sum = (list) => list.reduce((a, b) => a + b, 0), most = (list) => list.reduce((a, b) => Math.max(a, b), 0);
    const times = this.frames.map((f) => f[1]), delays = this.updates.map((u) => u[1]), quick = Math.min(...delays);
    const span = this.updates.length > 1 ? (now - this.updates[0][0]) / 1000 : 0;
    const gaps = delays.slice(1).map((d, i) => Math.abs(d - delays[i]));
    return {
      fps: times.length ? 1000 * times.length / sum(times) : 0,
      slowest: most(times),
      ping: this.pings.length ? sum(this.pings.map((p) => p[1])) / this.pings.length : null,
      jitter: gaps.length ? sum(gaps) / gaps.length : 0,
      late: delays.length ? 100 * delays.filter((d) => d - quick > LATE).length / delays.length : 0,
      silence: this.updates.length ? now - this.updates.at(-1)[0] : 0,
      rate: span ? (this.updates.length - 1) / span : 0,
      kbps: span ? sum(this.updates.map((u) => u[2])) / 1024 / span : 0,
      fixes: this.fixes.length / (WINDOW / 1000),
      biggest: most(this.fixes.map((f) => f[1])),
      server: this.server,
    };
  }
}

// The likeliest reason for a kart that does not move evenly.
// tick: ms between two server steps. A step that takes most of it leaves no room to spare.
export function verdict(s, tick = 1000 / 128) {
  if (s.silence > 400) return ['bad', 'Connection stalled'];
  if (s.server > 0.75 * tick) return ['bad', 'Server too slow'];
  if (s.late > 5 || s.jitter > 25) return ['bad', 'Unsteady connection'];
  if (s.fps && s.fps < 30) return ['bad', 'Low FPS'];
  if (s.ping > 200) return ['fair', 'Far from the server'];
  if (s.fps && s.fps < 50) return ['fair', 'FPS a bit low'];
  return ['good', 'All good'];
}

export function rows(s, more = {}) {
  const n = (v, digits = 0) => v.toFixed(digits);
  return [
    ['FPS', n(s.fps)],
    ['Slowest frame', n(s.slowest) + ' ms'],
    ['Ping', s.ping === null ? '–' : n(s.ping) + ' ms'],
    ['Jitter', n(s.jitter) + ' ms'],
    ['Late / lost', n(s.late, 1) + '%'],
    ['Updates', n(s.rate) + ' /s'],
    ['Download', n(s.kbps) + ' KB/s'],
    ['Corrections', n(s.fixes, 1) + ' /s · ' + n(s.biggest, 1)],
    ['Unconfirmed', String(more.pending ?? 0)],
    ['Server step', s.server === null ? '–' : n(s.server, 1) + ' ms'],
    ['Draw calls', String(more.calls ?? 0)],
    ['Resolution', Math.round((more.pixels ?? 1) * 100) + '%'],
  ];
}

// The two numbers for the small display, and how good the ping is
export function meter(s) {
  const whole = (v) => String(Math.min(999, Math.round(v))); // three digits at most: the display has room for no more
  return {
    fps: whole(s.fps),
    ping: s.ping === null ? '–' : whole(s.ping),
    level: s.ping === null ? '' : s.ping > 200 ? 'bad' : s.ping > 100 ? 'fair' : 'good',
  };
}
