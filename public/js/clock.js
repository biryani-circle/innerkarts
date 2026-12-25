// The server's time on this screen, and how far in the past the other karts are drawn.
import { VIEW_DELAY_MS, MAX_VIEW_DELAY_MS } from '../../shared/weapons.js';

const WINDOW = 3000; // ms of updates to judge the connection by
const STEP = 1000 / 30; // time between two updates

export class ServerClock {
  constructor() { this.reset(); }
  reset() { this.offset = null; this.delay = VIEW_DELAY_MS; this.arrivals = []; this.target = 0; this.want = VIEW_DELAY_MS; }

  // st: the server's time when it sent this update
  arrived(now, st) {
    const list = this.arrivals;
    list.push([now, st - now]);
    while (now - list[0][0] > WINDOW) list.shift();
    // The quickest update shows the real time best. All others only waited somewhere on the way.
    this.target = list.reduce((a, [, off]) => Math.max(a, off), -Infinity);
    const waits = list.map(([, off]) => this.target - off).sort((a, b) => a - b);
    const late = waits[Math.floor((waits.length - 1) * 0.95)];
    // Keep enough updates in hand that the next one is nearly always here before it is needed
    this.want = Math.min(MAX_VIEW_DELAY_MS, Math.max(VIEW_DELAY_MS, STEP + late + 10));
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
