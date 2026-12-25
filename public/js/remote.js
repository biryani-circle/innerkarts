// Another driver's kart on this screen: the positions the server sent for it, and where to
// draw it at any moment in between and shortly after.
import { turn, settle } from './follow.js';

export const BUFFER_MS = 1000; // how far back positions are kept
// A kart whose next position is late carries on by itself, slowing to a stop over this long.
// That takes it as far as half of it at full speed would.
const COAST_MS = 200;
// Positions arrive rounded, so two neighbours give a noisy speed. It is measured over this much of the path.
const SPEED_MS = 80;
const SETTLE = 20; // how fast a kart that coasted eases back onto its real path: in a quarter of a second
const SNAP = 12; // further off than this the connection was gone for too long: it is put there at once
const DRAWN = ['x', 'y', 'z', 'yaw'];

// Did a kart get from a to b by a respawn or a Sonic Slash instead of driving?
const jumped = (a, b) => b.hop || Math.hypot(b.x - a.x, b.z - a.z) > 15;

export class Track {
  constructor() {
    this.buf = [];
    this.off = { x: 0, y: 0, z: 0, yaw: 0 }; // drawn this far from the path, shrinking
    this.drift = { x: 0, y: 0, z: 0, yaw: 0 }; // and how fast that is changing
    this.last = null; // the frame before
  }

  // Where the server last had the kart
  get newest() { return this.buf.at(-1); }

  // The kart as mine bumps into it: where the server last had it, and how fast it was going
  // there, from the update before. A bump passes speed on by how hard it is, so without the
  // speed two karts that meet would be worked out as one driving into a parked one.
  get bumper() {
    const at = this.buf.at(-1), was = this.buf.at(-2);
    if (!at) return null;
    const s = was && !at.hop && at.t > was.t ? 1000 / (at.t - was.t) : 0;
    return { x: at.x, y: at.y, z: at.z, vx: s ? (at.x - was.x) * s : 0, vz: s ? (at.z - was.z) * s : 0 };
  }

  // t: the server's time for this position. hop: it got there by a Sonic Slash.
  push(t, x, y, z, yaw, hop = false) {
    const buf = this.buf;
    if (buf.length && t <= buf.at(-1).t) buf.length = 0; // the server's clock started over
    buf.push({ t, x, y, z, yaw, hop });
    while (t - buf[0].t > BUFFER_MS) buf.shift();
  }

  // Speed and turning over the stretch of driving that ends at position i
  speed(i) {
    const buf = this.buf, b = buf[i];
    let j = i;
    while (j > 0 && b.t - buf[j].t < SPEED_MS && !jumped(buf[j - 1], buf[j])) j--;
    const a = buf[j], s = (b.t - a.t) / 1000;
    if (!s) return { vx: 0, vz: 0, spin: 0 };
    return { vx: (b.x - a.x) / s, vz: (b.z - a.z) / s, spin: turn(b.yaw - a.yaw) / s };
  }

  // Is there a respawn or a slash among the positions after time t?
  jumpedSince(t) {
    const buf = this.buf;
    for (let i = buf.length - 1; i > 0 && buf[i].t > t; i--) if (jumped(buf[i - 1], buf[i])) return true;
    return false;
  }

  // Where the positions known now put the kart at time t
  at(t) {
    const buf = this.buf, end = buf.at(-1);
    if (t <= buf[0].t) return { ...buf[0], vx: 0, vz: 0 };
    if (t >= end.t) return this.coast(t - end.t);
    let i = buf.length - 2;
    while (buf[i].t > t) i--;
    const a = buf[i], b = buf[i + 1], { vx, vz } = this.speed(i + 1);
    if (jumped(a, b)) return { ...b, vx: 0, vz: 0 };
    const f = (t - a.t) / (b.t - a.t);
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f, yaw: a.yaw + turn(b.yaw - a.yaw) * f, vx, vz };
  }

  // The next position is ms late. Carry on the way the kart was going instead of freezing,
  // ever slower, because the longer the wait the less that guess is worth.
  coast(ms) {
    const end = this.buf.at(-1), { vx, vz, spin } = this.speed(this.buf.length - 1);
    const m = Math.min(ms, COAST_MS), s = (m - m * m / (2 * COAST_MS)) / 1000;
    // It still counts as driving at its old speed, or its body would dip as if it had braked
    return { x: end.x + vx * s, y: end.y, z: end.z + vz * s, yaw: end.yaw + spin * s, vx, vz };
  }

  // Where to draw the kart at time t, dt seconds after the frame before. Null before the first position.
  sample(t, dt) {
    if (!this.buf.length) return null;
    const pose = this.at(t), last = this.last, off = this.off;
    // Positions came in after the kart coasted, and it is not quite where they put it.
    // Start from where it was drawn and ease over, instead of jumping there.
    if (last?.coasted && this.newest.t !== last.end) {
      const real = this.at(last.t);
      for (const key of DRAWN) off[key] += last.pose[key] - real[key];
      off.yaw = turn(off.yaw);
      if (this.jumpedSince(last.end) || Math.hypot(off.x, off.y, off.z) > SNAP) for (const key of DRAWN) off[key] = this.drift[key] = 0;
    }
    this.last = { t, end: this.newest.t, coasted: t > this.newest.t, pose: { ...pose } };
    settle(off, this.drift, SETTLE, dt);
    for (const key of DRAWN) pose[key] += off[key];
    return pose;
  }
}

// When a kart's saw blades started to turn, by the server's clock. Every update says for how
// long they have turned. The first answer is kept, so that updates which travelled unevenly
// or were sent a little late do not make the blades stutter. was: the answer so far.
export function spinStart(was, st, turnedMs) {
  const start = st - turnedMs;
  return Math.abs(start - was) < 100 ? was : start;
}
