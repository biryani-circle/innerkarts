// The kart's motor: a small four-stroke. A rounded tone for the exhaust, the same tone an octave down for
// the uneven beat of a single cylinder, and a breath of filtered noise in time with it. Nothing is a loop
// of a recording, so there is no seam to hear.
const IDLE = 38, TOP = 74; // firing rate in Hz
const REACH = 13; // speed at which the revs have made about two thirds of the way up

// Each overtone is much weaker than the one below, which is what keeps it from buzzing
const TONE = [0, 1, 0.52, 0.3, 0.16, 0.09, 0.05, 0.03];

// The revs that belong to a speed: quick to rise when pulling away, then nearly flat, like a belt drive.
export const targetRevs = (speed, load = 0, air = false) =>
  IDLE + (TOP - IDLE) * (1 - Math.exp(-Math.abs(speed) / REACH)) + load * 5 + (air ? 7 : 0);

export class Engine {
  constructor(ctx, out, noise) {
    this.ctx = ctx;
    this.revs = IDLE;
    this.load = 0;
    const wave = ctx.createPeriodicWave(new Float32Array(TONE.length), new Float32Array(TONE));
    const osc = (ratio, gain, to) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.setPeriodicWave(wave);
      o.frequency.value = IDLE * ratio;
      g.gain.value = gain;
      o.connect(g).connect(to);
      o.start();
      return { o, ratio };
    };
    this.volume = ctx.createGain();
    this.volume.gain.value = 0;
    this.muffler = ctx.createBiquadFilter();
    this.muffler.type = 'lowpass';
    this.muffler.frequency.value = 260;
    this.muffler.Q.value = 0.4;
    this.muffler.connect(this.volume).connect(out);
    // Slightly apart in pitch, so the sound moves by itself instead of droning
    this.voices = [osc(2, 0.5, this.muffler), osc(2.012, 0.34, this.muffler), osc(1, 0.42, this.muffler)];

    const air = ctx.createBufferSource(), band = ctx.createBiquadFilter(), puff = ctx.createGain();
    air.buffer = noise;
    air.loop = true;
    band.type = 'bandpass';
    band.frequency.value = 330;
    band.Q.value = 0.7;
    puff.gain.value = 0.1;
    air.connect(band).connect(puff).connect(this.muffler);
    this.voices.push(osc(1, 0.09, puff.gain)); // the breath comes in puffs
    air.start();
  }

  // Once per frame. The revs have weight: they climb faster than they fall and never jump.
  update(dt, speed, on, load = 0, air = false) {
    const t = this.ctx.currentTime, to = on ? targetRevs(speed, load, air) : IDLE;
    this.revs += (to - this.revs) * (1 - Math.exp(-dt / (to > this.revs ? 0.2 : 0.42)));
    this.load += (load - this.load) * (1 - Math.exp(-dt / 0.16));
    const wander = 1 + 0.008 * Math.sin(t * 2.3) + 0.005 * Math.sin(t * 5.9 + 1);
    for (const { o, ratio } of this.voices) o.frequency.setTargetAtTime(this.revs * ratio * wander, t, 0.03);
    const up = (this.revs - IDLE) / (TOP - IDLE);
    this.muffler.frequency.setTargetAtTime(240 + 260 * up + 210 * this.load, t, 0.08);
    this.volume.gain.setTargetAtTime(on ? 0.037 + 0.015 * this.load - 0.006 * up : 0, t, on ? 0.1 : 0.18);
  }
}
