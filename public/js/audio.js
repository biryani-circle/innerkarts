import { Engine } from './engine.js';

// Shortest time between two of the same sound, in seconds. Several at once only add up to noise.
const GAPS = { gun: 0.045, explode: 0.05, boom: 0.08, hit: 0.07, bump: 0.18, land: 0.15, tick: 0.03, count: 0.4 };

// Tiny synthesized sound effects (no audio files needed).
export class Sfx {
  constructor() {
    this.ctx = null;
    this.muted = true; // until the player's setting says otherwise
    this.volume = 0.7;
  }

  init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.applyVolume();
    // Evens out a big fight instead of letting it clip
    this.master.connect(ctx.createDynamicsCompressor()).connect(ctx.destination);
    this.playedAt = {};

    const len = ctx.sampleRate;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    this.starAt = 0;
    this.starStep = 0;
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    this.motor = new Engine(ctx, this.master, this.noiseBuf);

    // Tire squeal while drifting
    const tires = ctx.createBufferSource(), band = ctx.createBiquadFilter();
    tires.buffer = this.noiseBuf;
    tires.loop = true;
    band.type = 'bandpass';
    band.frequency.value = 1500;
    band.Q.value = 5;
    this.skidG = ctx.createGain();
    this.skidG.gain.value = 0;
    tires.connect(band).connect(this.skidG).connect(this.master);
    tires.start();
  }

  skid(amount) {
    if (this.ctx) this.skidG.gain.setTargetAtTime(amount * 0.3, this.ctx.currentTime, 0.05);
  }

  // A bright, racing arpeggio for as long as someone nearby is invincible
  star(vol) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (vol <= 0.03) {
      if (this.starOn) { this.tone(1175, 0.12, 'triangle', 0.12, 880); this.tone(784, 0.25, 'triangle', 0.12, 392, 0.1); }
      this.starOn = false;
      return;
    }
    if (!this.starOn) { this.starOn = true; this.starAt = now; this.starStep = 0; }
    this.starAt = Math.max(this.starAt, now - 0.05); // skip what a hidden tab missed
    while (this.starAt < now + 0.12) {
      const root = [349, 392, 440, 523][(this.starStep >> 3) % 4], n = this.starStep++ % 8;
      const f = root * [1, 1.5, 2, 2.5, 3, 2.5, 2, 1.5][n], at = Math.max(0, this.starAt - now);
      this.tone(f, 0.09, 'square', 0.055 * vol, 0, at);
      this.tone(f * 2, 0.07, 'triangle', 0.06 * vol, 0, at + 0.02);
      if (n % 4 === 0) this.tone(root / 2, 0.14, 'triangle', 0.14 * vol, 0, at);
      this.starAt += 0.075;
    }
  }

  // 70% matches the original loudness
  applyVolume() {
    // A short glide, so switching the sound on or off does not click
    if (this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : (this.volume * 0.5) / 0.7, this.ctx.currentTime, 0.015);
  }

  setVolume(v) {
    this.volume = v;
    this.applyVolume();
  }

  setMuted(muted) {
    this.muted = muted;
    this.applyVolume();
  }

  // speed: of the wheels. load: 0..1, how hard the motor works, higher on a climb. In the air it revs freely.
  engine(dt, speed, on, load = 0, air = false) {
    if (this.ctx) this.motor.update(dt, speed, on, load, air);
  }

  tone(freq, dur, type = 'square', vol = 0.15, slideTo = 0, delay = 0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + delay;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  // Air rushing past a blade: a narrow band of noise that swells, sweeps and is gone
  swish(dur, from, to, vol, delay = 0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + delay, s = this.ctx.createBufferSource(), f = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    s.buffer = this.noiseBuf;
    f.type = 'bandpass';
    f.Q.value = 1.6;
    f.frequency.setValueAtTime(from, t);
    f.frequency.exponentialRampToValueAtTime(to, t + dur * 0.7);
    g.gain.setValueAtTime(0.001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + dur * 0.4);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f).connect(g).connect(this.master);
    s.start(t, Math.random() * 0.5);
    s.stop(t + dur + 0.02);
  }

  // Steel rings in tones that do not fit together, the high ones dying first
  steel(dur, vol, delay = 0) {
    [2790, 4130, 5710, 7480].forEach((f, i) => this.tone(f, dur / (1 + i * 0.45), i ? 'sine' : 'triangle', vol / (1 + i * 0.3), f * 0.992, delay));
  }

  noise(dur, freq, vol = 0.3, delay = 0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + delay;
    const s = this.ctx.createBufferSource();
    s.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(freq, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(60, freq * 0.15), t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f).connect(g).connect(this.master);
    s.start(t, Math.random() * 0.5);
    s.stop(t + dur + 0.02);
  }

  play(name, vol = 1) {
    if (!this.ctx || vol <= 0.02) return;
    const now = this.ctx.currentTime;
    if (now - (this.playedAt[name] ?? -1) < (GAPS[name] ?? 0.02)) return;
    this.playedAt[name] = now;
    const tune = (notes, step, dur, type, v) => notes.forEach((f, i) => this.tone(f, dur, type, v * vol, 0, i * step));
    switch (name) {
      case 'explode': this.noise(0.8, 900, 0.7 * vol); this.tone(90, 0.45, 'sine', 0.5 * vol, 30); break;
      case 'rocket': this.noise(0.4, 2400, 0.35 * vol); this.tone(500, 0.3, 'sawtooth', 0.05 * vol, 150); break;
      case 'gun': this.tone(180 + Math.random() * 40, 0.05, 'square', 0.07 * vol); this.noise(0.05, 4000, 0.12 * vol); break;
      case 'pickup': this.tone(660, 0.08, 'square', 0.1 * vol); this.tone(990, 0.14, 'square', 0.1 * vol, 0, 0.07); break;
      case 'boost': this.noise(0.6, 1200, 0.3 * vol); this.tone(180, 0.5, 'sawtooth', 0.08 * vol, 700); break;
      case 'shield': this.tone(400, 0.4, 'sine', 0.2 * vol, 1200); break;
      case 'mine': this.tone(140, 0.12, 'square', 0.15 * vol); break;
      case 'jump': this.tone(260, 0.35, 'sine', 0.22 * vol, 820); break;
      case 'hit': this.tone(160, 0.1, 'square', 0.18 * vol, 90); break;
      case 'kill': this.tone(880, 0.1, 'square', 0.12 * vol); this.tone(1320, 0.18, 'square', 0.12 * vol, 0, 0.09); break;
      case 'flag': [523, 659, 784].forEach((f, i) => this.tone(f, 0.16, 'triangle', 0.18 * vol, 0, i * 0.08)); break;
      case 'alarm': [700, 500, 700, 500].forEach((f, i) => this.tone(f, 0.12, 'square', 0.1 * vol, 0, i * 0.13)); break;
      case 'capture': [523, 659, 784, 1046, 784, 1046].forEach((f, i) => this.tone(f, 0.2, 'triangle', 0.2 * vol, 0, i * 0.1)); break;
      case 'drop': this.tone(520, 0.28, 'triangle', 0.2 * vol, 180); this.noise(0.12, 700, 0.15 * vol, 0.2); break;
      case 'return': tune([392, 587, 784], 0.09, 0.18, 'sine', 0.2); break;
      case 'concede': tune([523, 440, 349, 262], 0.13, 0.22, 'triangle', 0.18); break;
      case 'denied': tune([220, 175], 0.13, 0.13, 'square', 0.12); break;
      case 'count': this.tone(660, 0.12, 'triangle', 0.2 * vol); break;
      case 'go': tune([880, 1320], 0.1, 0.32, 'triangle', 0.2); break;
      case 'warn': tune([880, 660, 880], 0.16, 0.15, 'triangle', 0.17); break;
      case 'victory': tune([523, 659, 784, 1046, 784, 1046, 1318], 0.13, 0.3, 'triangle', 0.2); break;
      case 'defeat': tune([392, 349, 311, 262], 0.22, 0.35, 'triangle', 0.18); break;
      case 'draw': tune([440, 523, 440], 0.18, 0.28, 'triangle', 0.17); break;
      case 'bump': this.noise(0.12, 420, 0.4 * vol); this.tone(95, 0.12, 'sine', 0.25 * vol, 55); break;
      case 'land': this.noise(0.12, 500, 0.15 * vol); break;
      case 'heavy': this.noise(0.5, 700, 0.14 * vol); this.tone(110, 0.4, 'sine', 0.1 * vol, 55); break;
      case 'frost': this.tone(1800, 0.25, 'sine', 0.12 * vol, 900); this.noise(0.2, 6000, 0.08 * vol); break;
      case 'shatter': this.noise(0.35, 7000, 0.3 * vol); [2200, 1700, 2600].forEach((f, i) => this.tone(f, 0.12, 'triangle', 0.08 * vol, 0, i * 0.04)); break;
      case 'slash': // a sword drawn and swung: the swish, then the steel ringing on
        this.swish(0.2, 1300, 8500, 0.9 * vol);
        this.steel(0.65, 0.075 * vol, 0.05); break;
      case 'cut': // and the blade going through a kart
        this.swish(0.13, 9000, 1800, 1.1 * vol);
        this.steel(0.3, 0.06 * vol, 0.02); this.tone(170, 0.14, 'triangle', 0.3 * vol, 60, 0.03); break;
      case 'saw': this.tone(90, 0.5, 'sawtooth', 0.1 * vol, 220); break;
      case 'tick': this.tone(1900, 0.035, 'square', 0.16 * vol, 1300); this.noise(0.02, 7000, 0.12 * vol); break;
      case 'boom': this.noise(1.1, 1300, 0.8 * vol); this.tone(75, 0.8, 'sine', 0.65 * vol, 24); this.noise(0.12, 6000, 0.35 * vol); break;
      case 'lob': this.tone(220, 0.18, 'sine', 0.2 * vol, 110); this.noise(0.12, 900, 0.15 * vol); break;
      case 'spin': this.tone(150, 0.13, 'triangle', 0.07 * vol, 165); this.noise(0.1, 1900, 0.05 * vol); break;
      case 'strike': for (const d of [0, 0.3]) this.tone(620, 0.28, 'sawtooth', 0.1 * vol, 930, d); this.tone(1500, 0.9, 'sine', 0.09 * vol, 420, 0.25); break;
      case 'portal':
        this.tone(180, 0.55, 'sine', 0.3 * vol, 1400); this.tone(1400, 0.6, 'triangle', 0.12 * vol, 260, 0.12);
        this.noise(0.5, 3200, 0.14 * vol); [784, 1175, 1568].forEach((f, i) => this.tone(f, 0.22, 'sine', 0.09 * vol, 0, 0.3 + i * 0.06)); break;
      case 'perk': tune([523, 784, 1046, 1318], 0.07, 0.2, 'triangle', 0.16); break;
      case 'fade': tune([440, 330], 0.12, 0.2, 'sine', 0.12); break;
      case 'charge': this.tone(300, 1.1, 'triangle', 0.06 * vol, 900); break;
    }
  }
}
