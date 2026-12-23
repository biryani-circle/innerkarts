import { stepKart, collideKarts } from '../../shared/physics.js';
import { slashKart } from '../../shared/weapons.js';
import { settle } from './follow.js';
import { STEP, TICK_MS, BATCH_MAX, PENDING_MAX, SLASH_GIVE_UP } from '../../shared/net.js';

const DRAWN = ['x', 'y', 'z', 'yaw', 'pitch', 'roll', 'dip'];
const neutral = { throttle: 0, steer: 0 };
const SETTLE = 24; // how fast a correction is eased in: within a fifth of a second

// Drives the kart on this screen at once, one command for every step, and keeps each command
// until the server has run it. Replaying never repeats audio or fire edges.
export class Prediction {
  constructor(q, send) {
    this.q = q;
    this.send = send;
    this.sequence = 0;
    this.pending = [];
    this.unsent = 0; // commands at the end of pending that still have to go out
    this.owed = 0; // steps the server already made up while commands were late
    this.before = null; // the pose one step ago, to draw between steps
    this.hop = null; // a Sonic Slash the server has not confirmed yet
    this.behind = 0; // how far the drawn pose trails the newest step, in ms
    // The kart is drawn this far from where it is, shrinking. A correction never shows as a jump.
    this.offset = Object.fromEntries(DRAWN.map((key) => [key, 0]));
    this.drift = { ...this.offset }; // how fast each of those is changing
    this.acc = 0; // seconds driven that did not fill a step yet
    this.news = null; // the newest state from the server, until the next frame takes it in
    this.asOf = -Infinity; // the server's time of the state taken in last
  }

  // How much of the next step has gone by, 0..1
  get part() { return this.acc / STEP; }

  // The server's state of this kart at its time st. Several can arrive between two frames:
  // only the newest counts, and replaying from each of them would be work for nothing.
  heard(self, st) { if (self.q === this.q) this.news = { self, st }; }

  // All that one drawn frame does to the kart: take in the server's newest word, then make the
  // steps that fit into `seconds`. others: the karts to bump into, the same for both, so that a
  // touch is replayed the way it was predicted. each(ev, was): called after every step with what
  // happened and the kart before it. Returns how far off the prediction was.
  frame(kart, input, others, seconds, playing, each) {
    const news = this.news;
    this.news = null;
    if (news) this.asOf = news.st;
    const error = news ? this.reconcile(kart, news.self, others, playing) : 0;
    for (this.acc += seconds; this.acc >= STEP; this.acc -= STEP) {
      const ev = this.advance(kart, input, others);
      each?.(ev, this.before);
    }
    this.flush(); // before anything fired in this frame, which names the last command sent
    return error;
  }

  // One step. The caller flushes once it has made all the steps of a frame.
  advance(kart, input, others) {
    this.before = { ...kart };
    const ev = stepKart(kart, input, STEP);
    collideKarts(kart, others, STEP);
    this.command(input);
    return ev;
  }

  command(input) {
    const last = this.pending.at(-1);
    // One message says the same controls several times, so different ones start a new message
    if (this.unsent && (last.throttle !== input.throttle || last.steer !== input.steer)) this.flush();
    this.pending.push({ s: ++this.sequence, throttle: input.throttle, steer: input.steer });
    if (this.pending.length > PENDING_MAX) this.pending.shift();
    this.held = input;
    if (++this.unsent === BATCH_MAX) this.flush(); // all that one message may hold
  }

  // Sends the commands made since the last time: n of them, the last numbered s.
  flush() {
    if (!this.unsent) return;
    const { s, throttle, steer } = this.pending.at(-1);
    this.send({ t: 'input', q: this.q, s, n: this.unsent, throttle, steer });
    this.unsent = 0;
  }

  // Returns the path. The kart is drawn at the far end at once instead of sliding there.
  slash(kart) {
    const path = slashKart(kart);
    this.hop = { n: kart.hops, s: this.sequence };
    this.before = { ...kart };
    return path;
  }

  // Returns how far off the prediction was.
  reconcile(kart, self, others, playing) {
    if (self.q !== this.q) return 0;
    this.pending = this.pending.filter((cmd) => cmd.s > self.ack);
    this.owed = self.owed || 0;
    // The server is ahead of all that was sent. Catch up once and stay there, or the kart would
    // jump ahead with every update and slide back in between.
    if (playing && this.held) while (this.pending.length < this.owed) this.command(this.held);
    this.flush();
    const corrected = { ...self.kart };
    let elapsed = 0;
    const replay = (cmd) => {
      stepKart(corrected, playing && elapsed >= self.frozen ? cmd : neutral, STEP);
      collideKarts(corrected, others, STEP);
      elapsed += TICK_MS;
    };
    // Repeat a slash at the same command, until the server has done it or clearly refused it
    if (this.hop && (corrected.hops >= this.hop.n || self.ack > this.hop.s + SLASH_GIVE_UP)) this.hop = null;
    let hop = this.hop;
    const jump = () => { if (hop) slashKart(corrected); hop = null; };
    // The server repeated the last command for the late ones and will skip as many, so running
    // them here as well would throw the kart forward and back again.
    for (const cmd of this.pending.slice(this.owed)) {
      if (hop && cmd.s > hop.s) jump();
      replay(cmd);
    }
    jump();
    if (this.before) for (const key of DRAWN) this.before[key] += corrected[key] - kart[key];
    // Keep visual interpolation separate from gameplay, and snap large warps.
    const smooth = Math.hypot(kart.x - corrected.x, kart.z - corrected.z, kart.y - corrected.y) < 4;
    for (const key of DRAWN) this.offset[key] = smooth ? this.offset[key] + kart[key] - corrected[key] : 0;
    if (!smooth) for (const key of DRAWN) this.drift[key] = 0;
    const error = Math.hypot(kart.x - corrected.x, kart.z - corrected.z);
    Object.assign(kart, corrected);
    return error;
  }

  // How far this kart runs ahead of the server's clock on screen, in ms.
  // age: time since the newest snapshot, by that same clock.
  lead(age) {
    return Math.max(0, Math.max(0, this.pending.length - this.owed) * TICK_MS - this.behind - age);
  }

  // part: how much of the next step has gone by, 0..1. Screens rarely refresh in time with
  // the steps, so drawing only finished ones makes the kart and its camera stutter.
  pose(kart, dt, part = 1) {
    const pose = { ...kart }, back = 1 - part;
    this.behind = this.before ? back * TICK_MS : 0;
    if (this.before) for (const key of DRAWN) {
      let d = kart[key] - this.before[key];
      if (key === 'yaw') d = Math.atan2(Math.sin(d), Math.cos(d));
      pose[key] -= d * back;
    }
    settle(this.offset, this.drift, SETTLE, dt);
    for (const key of DRAWN) pose[key] += this.offset[key];
    return pose;
  }
}
