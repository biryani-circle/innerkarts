// The server's time on this screen, and how far in the past the other karts are drawn.
import { VIEW_DELAY_MS, MAX_VIEW_DELAY_MS } from '../../shared/weapons.js';
import { SNAPSHOT_MS } from '../../shared/net.js';

const WINDOW = 3000; // ms of updates to judge the connection by

// Where a value belongs in a list sorted upward
function place(sorted, v) {
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < v) lo = mid + 1; else hi = mid; }
  return lo;
}

export class ServerClock {
  constructor() { this.reset(); }
  reset() { this.offset = null; this.delay = VIEW_DELAY_MS; this.arrivals = []; this.sorted = []; this.target = 0; this.want = VIEW_DELAY_MS; }

  // st: the server's time when it sent this update
  arrived(now, st) {
    // The same updates twice: in the order they came, to drop the old ones, and by how far the
    // server's clock seemed ahead, kept sorted so nothing has to be sorted 64 times a second
    const list = this.arrivals, sorted = this.sorted, off = st - now;
    list.push([now, off]);
    sorted.splice(place(sorted, off), 0, off);
    while (now - list[0][0] > WINDOW) sorted.splice(place(sorted, list.shift()[1]), 1);
    // The quickest update shows the real time best. All others only waited somewhere on the way.
    this.target = sorted.at(-1);
    // 95 in 100 updates waited no longer than this
    const late = this.target - sorted[sorted.length - 1 - Math.floor((sorted.length - 1) * 0.95)];
    // Keep enough updates in hand that the next one is nearly always here before it is needed
    this.want = Math.min(MAX_VIEW_DELAY_MS, Math.max(VIEW_DELAY_MS, SNAPSHOT_MS + late + 10));
    if (this.offset === null || Math.abs(this.target - this.offset) > 150) this.offset = this.target;
  }

  // Move there slowly, so the other karts never visibly speed up or slow down
  tick(dt) {
    const toward = (from, to, step) => from + Math.max(-step, Math.min(step, to - from));
    if (this.offset !== null) this.offset = toward(this.offset, this.target, dt * 30);
    this.delay = toward(this.delay, this.want, dt * (this.want > this.delay ? 80 : 20));
  }

  at(now) { return now + (this.offset || 0); }
}
