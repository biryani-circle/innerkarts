import { stepKart, collideKarts } from '../../shared/physics.js';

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
    this.offset = { x: 0, y: 0, z: 0, yaw: 0 };
  }

  advance(kart, input, others) {
    const ev = stepKart(kart, this.partial || input, 1 / 60);
    collideKarts(kart, others);
    if (this.partial) {
      const cmd = { t: 'input', q: this.q, s: ++this.sequence, ...this.partial };
      this.pending.push(cmd);
      if (this.pending.length > 45) this.pending.shift();
      this.send(cmd);
      this.partial = null;
    } else this.partial = input;
    return ev;
  }

  reconcile(kart, self, others, playing) {
    if (self.q !== this.q) return;
    this.pending = this.pending.filter((cmd) => cmd.s > self.ack);
    const corrected = { ...self.kart };
    let elapsed = 0;
    const replay = (cmd) => {
      stepKart(corrected, playing && elapsed >= self.frozen ? cmd : neutral, 1 / 60);
      collideKarts(corrected, others);
      elapsed += 1000 / 60;
    };
    for (const cmd of this.pending) {
      replay(cmd);
      replay(cmd);
    }
    if (this.partial) replay(this.partial);
    // Keep visual interpolation separate from gameplay, and snap large warps.
    const smooth = Math.hypot(kart.x - corrected.x, kart.z - corrected.z, kart.y - corrected.y) < 4;
    for (const key of Object.keys(this.offset)) {
      this.offset[key] = smooth ? this.offset[key] + kart[key] - corrected[key] : 0;
    }
    Object.assign(kart, corrected);
  }

  // How far this kart runs ahead of the server's clock on screen, in ms.
  // age: time since the newest snapshot, by that same clock.
  lead(age) {
    return Math.max(0, this.pending.length * 1000 / 30 + (this.partial ? 1000 / 60 : 0) - age);
  }

  pose(kart, dt) {
    const pose = { ...kart };
    const decay = Math.exp(-dt * 18);
    for (const key of Object.keys(this.offset)) pose[key] += this.offset[key] *= decay;
    return pose;
  }
}
