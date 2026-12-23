import { stepKart, collideKarts } from '../../shared/physics.js';
import { slashKart } from '../../shared/weapons.js';

const DRAWN = ['x', 'y', 'z', 'yaw', 'pitch', 'roll', 'dip', 'sus', 'vy'];
const neutral = { throttle: 0, steer: 0 };

// One 30 Hz command spans two 60 Hz simulation steps. A partial pair stays
// local until both steps have run. Replaying never repeats audio or fire edges.
export class Prediction {
  constructor(q, send) {
    this.q = q;
    this.send = send;
    this.sequence = 0;
    this.pending = [];
    this.partial = null;
    this.owed = 0; // steps the server already made up while commands were late
    this.before = null; // the pose one step ago, to draw between steps
    this.hop = null; // a Sonic Slash the server has not confirmed yet
    this.behind = 0; // how far the drawn pose trails the newest step, in ms
    this.offset = { x: 0, y: 0, z: 0, yaw: 0 };
  }

  advance(kart, input, others) {
    this.before = { ...kart };
    const ev = stepKart(kart, this.partial || input, 1 / 60);
    collideKarts(kart, others);
    if (this.partial) {
      this.command(this.partial);
      this.partial = null;
    } else this.partial = input;
    return ev;
  }

  command(input) {
    const cmd = { t: 'input', q: this.q, s: ++this.sequence, throttle: input.throttle, steer: input.steer, drift: input.drift };
    this.pending.push(cmd);
    if (this.pending.length > 45) this.pending.shift();
    this.send(cmd);
    this.held = input;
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
    const corrected = { ...self.kart };
    let elapsed = 0;
    const replay = (cmd) => {
      stepKart(corrected, playing && elapsed >= self.frozen ? cmd : neutral, 1 / 60);
      collideKarts(corrected, others);
      elapsed += 1000 / 60;
    };
    // Repeat a slash at the same command, until the server has done it or clearly refused it
    if (this.hop && (corrected.hops >= this.hop.n || self.ack > this.hop.s + 10)) this.hop = null;
    let hop = this.hop;
    const jump = () => { if (hop) slashKart(corrected); hop = null; };
    // The server repeated the last command for the late ones and will skip as many, so running
    // them here as well would throw the kart forward and back again.
    for (const cmd of this.pending.slice(this.owed)) {
      if (hop && cmd.s > hop.s) jump();
      replay(cmd);
      replay(cmd);
    }
    jump();
    if (this.partial) replay(this.partial);
    if (this.before) for (const key of DRAWN) this.before[key] += corrected[key] - kart[key];
    // Keep visual interpolation separate from gameplay, and snap large warps.
    const smooth = Math.hypot(kart.x - corrected.x, kart.z - corrected.z, kart.y - corrected.y) < 4;
    for (const key of Object.keys(this.offset)) {
      this.offset[key] = smooth ? this.offset[key] + kart[key] - corrected[key] : 0;
    }
    const error = Math.hypot(kart.x - corrected.x, kart.z - corrected.z);
    Object.assign(kart, corrected);
    return error;
  }

  // How far this kart runs ahead of the server's clock on screen, in ms.
  // age: time since the newest snapshot, by that same clock.
  lead(age) {
    return Math.max(0, Math.max(0, this.pending.length - this.owed) * 1000 / 30 + (this.partial ? 1000 / 60 : 0) - this.behind - age);
  }

  // part: how much of the next step has gone by, 0..1. Screens rarely refresh in time with
  // the 60 Hz steps, so drawing only finished ones makes the kart and its camera stutter.
  pose(kart, dt, part = 1) {
    const pose = { ...kart }, back = 1 - part;
    this.behind = this.before ? back * 1000 / 60 : 0;
    if (this.before) for (const key of DRAWN) {
      let d = kart[key] - this.before[key];
      if (key === 'yaw') d = Math.atan2(Math.sin(d), Math.cos(d));
      pose[key] -= d * back;
    }
    const decay = Math.exp(-dt * 18);
    for (const key of Object.keys(this.offset)) pose[key] += this.offset[key] *= decay;
    return pose;
  }
}
