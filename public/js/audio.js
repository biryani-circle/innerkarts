// Shortest time between two of the same sound, in seconds. Several at once only add up to noise.
const GAPS = { gun: 0.045, explode: 0.05, boom: 0.08, hit: 0.07, bump: 0.18, land: 0.15, tick: 0.03, beep: 0.03, crackle: 0.11, mist: 0.09, count: 0.4 };

// Make one seamless loop of exhaust pulses. Each pulse dies away at both
// ends, with slightly different timing and strength on each firing.
function motorBuffer(ctx) {
  const pulses = Array.from({ length: 110 }, () => Math.round(ctx.sampleRate / (33 + Math.random() * 8)));
  const buffer = ctx.createBuffer(1, pulses.reduce((sum, n) => sum + n, 0), ctx.sampleRate);
  const samples = buffer.getChannelData(0);
  let start = 0;
  for (const length of pulses) {
    const strength = 0.6 + Math.random() * 0.4;
    for (let i = 0; i < length; i++) {
      const phase = 2 * Math.PI * i / length;
      const envelope = 0.5 - 0.5 * Math.cos(phase);
      samples[start + i] = strength * envelope *
        (0.75 * Math.sin(2 * phase) + 0.25 * Math.sin(5 * phase));
    }
    start += length;
  }
  return buffer;
}

function loop(ctx, buffer, output) {
  const source = ctx.createBufferSource(), level = ctx.createGain();
  source.buffer = buffer;
  source.loop = true;
  level.gain.value = 0;
  source.connect(level).connect(output);
  source.start();
  return { rate: source.playbackRate, gain: level.gain };
}

// A short attack and a fade to silence keep impacts and beeps from clicking.
function envelope(gain, t, dur, vol, attack = Math.min(0.006, dur * 0.15)) {
  gain.setValueAtTime(0, t);
  gain.linearRampToValueAtTime(vol, t + attack);
  gain.exponentialRampToValueAtTime(vol * 0.01, t + dur);
  gain.linearRampToValueAtTime(0, t + dur + 0.01);
}

export class Sfx {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.volume = 0.7;
    this.levels = { effects: 1, engine: 1 }; // parts of the volume, set apart
  }

  init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.effects = ctx.createGain(); // everything but my own engine
    const treble = ctx.createBiquadFilter();
    treble.type = 'highshelf';
    treble.frequency.value = 2200;
    treble.gain.value = -6;
    this.effects.connect(treble).connect(this.master);
    this.engineOut = ctx.createGain();
    this.engineOut.connect(this.master);
    this.applyVolume();
    document.addEventListener('visibilitychange', () => this.applyVolume());
    // Evens out a big fight instead of letting it clip
    const compressor = ctx.createDynamicsCompressor();
    compressor.attack.value = 0.001;
    this.master.connect(compressor).connect(ctx.destination);
    this.playedAt = {};

    const len = 3 * ctx.sampleRate;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    this.starAt = 0;
    this.starStep = 0;
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    this.motor = loop(ctx, motorBuffer(ctx), this.engineOut);
    const tyres = ctx.createBiquadFilter();
    tyres.type = 'lowpass';
    tyres.frequency.value = 650;
    tyres.Q.value = -4;
    tyres.connect(this.engineOut);
    this.road = loop(ctx, this.noiseBuf, tyres);
  }

  // A bright, racing arpeggio for as long as someone nearby is invincible
  star(vol) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (vol <= 0.03) {
      if (this.starVolume) {
        this.tone(1175, 0.12, 'sine', 0.07 * this.starVolume, 880);
        this.tone(784, 0.25, 'sine', 0.07 * this.starVolume, 392, 0.1);
      }
      this.starVolume = 0;
      return;
    }
    if (!this.starVolume) { this.starAt = now; this.starStep = 0; }
    this.starVolume = vol;
    this.starAt = Math.max(this.starAt, now - 0.05); // skip what a hidden tab missed
    while (this.starAt < now + 0.12) {
      const root = [349, 392, 440, 523][(this.starStep >> 3) % 4], n = this.starStep++ % 8;
      const f = root * [1, 1.5, 2, 2.5, 3, 2.5, 2, 1.5][n], at = Math.max(0, this.starAt - now);
      this.tone(f, 0.12, 'sine', 0.05 * vol, 0, at);
      if (n % 4 === 0) this.tone(root / 2, 0.18, 'triangle', 0.08 * vol, 0, at);
      this.starAt += 0.075;
    }
  }

  // Phones stop the sound for a call or another app, and only a touch may start it again
  wake() { if (this.ctx && this.ctx.state !== 'running') this.ctx.resume(); }

  applyVolume() {
    if (!this.master) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.muted || document.hidden ? 0 : this.volume * 0.58, t, 0.012);
    this.effects.gain.setTargetAtTime(this.levels.effects, t, 0.012);
    this.engineOut.gain.setTargetAtTime(this.levels.engine, t, 0.012);
  }

  setLevel(part, v) {
    this.levels[part] = v;
    this.applyVolume();
  }

  setVolume(v) {
    this.volume = v;
    this.muted = false;
    this.applyVolume();
  }

  toggleMute() {
    this.muted = !this.muted;
    this.applyVolume();
    return this.muted;
  }

  // Speed is relative to normal top speed. Extra load on takeoff settles
  // down at cruise. Impacts can fling a kart much faster than boost speed.
  engine(speed, powered, grounded) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const v = Math.min(1.5, speed);
    const moving = Math.min(1, Math.max(0, (v - 0.03) * 5));
    const load = powered && grounded ? 1 - 0.65 * Math.min(1, v * v) : 0;
    this.motor.rate.setTargetAtTime(0.72 + 0.47 * v + 0.16 * load, t, 0.11);
    this.motor.gain.setTargetAtTime(moving * (0.012 + 0.034 * load), t, 0.08);
    this.road.gain.setTargetAtTime(grounded ? 0.048 * v * moving : 0, t, 0.09);
  }

  tone(freq, dur, type = 'triangle', vol = 0.15, slideTo = 0, delay = 0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + delay;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    envelope(g.gain, t, dur, vol);
    o.connect(g).connect(this.effects);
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
    envelope(g.gain, t, dur, vol, dur * 0.4);
    s.connect(f).connect(g).connect(this.effects);
    s.start(t, Math.random() * 0.5);
    s.stop(t + dur + 0.02);
  }

  // Steel rings in tones that do not fit together, the high ones dying first
  steel(dur, vol, delay = 0) {
    [1250, 1920, 2840, 4060].forEach((f, i) => this.tone(f, dur / (1 + i * 0.45), 'sine', vol / (1 + i), f * 0.992, delay));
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
    envelope(g.gain, t, dur, vol);
    s.connect(f).connect(g).connect(this.effects);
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
      case 'explode': this.noise(0.8, 1050, 0.55 * vol); this.tone(96, 0.42, 'sine', 0.32 * vol, 38); break;
      case 'rocket': this.noise(0.4, 1800, 0.3 * vol); this.tone(420, 0.3, 'triangle', 0.05 * vol, 150); break;
      case 'gun': this.tone(180 + Math.random() * 40, 0.07, 'triangle', 0.08 * vol, 75); this.noise(0.055, 2400, 0.16 * vol); break;
      case 'pickup': tune([660, 990], 0.07, 0.18, 'sine', 0.1); break;
      case 'boost': this.swish(0.55, 230, 1150, 0.4 * vol); this.tone(125, 0.42, 'triangle', 0.09 * vol, 350); break;
      case 'shield': this.tone(400, 0.4, 'sine', 0.13 * vol, 1200); break;
      case 'mine': this.tone(140, 0.12, 'triangle', 0.14 * vol, 100); this.noise(0.055, 1600, 0.12 * vol); break;
      case 'jump': this.tone(210, 0.35, 'sine', 0.11 * vol, 560); this.swish(0.38, 450, 1300, 0.17 * vol); break;
      case 'hit': this.tone(160, 0.12, 'triangle', 0.15 * vol, 80); this.noise(0.09, 1350, 0.2 * vol); break;
      case 'kill': tune([880, 1320], 0.09, 0.21, 'triangle', 0.12); break;
      case 'flag': [523, 659, 784].forEach((f, i) => this.tone(f, 0.16, 'triangle', 0.18 * vol, 0, i * 0.08)); break;
      case 'alarm': tune([700, 500, 700, 500], 0.13, 0.16, 'triangle', 0.12); break;
      case 'capture': [523, 659, 784, 1046, 784, 1046].forEach((f, i) => this.tone(f, 0.2, 'triangle', 0.2 * vol, 0, i * 0.1)); break;
      case 'drop': this.tone(520, 0.28, 'triangle', 0.2 * vol, 180); this.noise(0.12, 700, 0.15 * vol, 0.2); break;
      case 'return': tune([392, 587, 784], 0.09, 0.18, 'sine', 0.2); break;
      case 'concede': tune([523, 440, 349, 262], 0.13, 0.22, 'triangle', 0.18); break;
      case 'denied': tune([220, 175], 0.13, 0.13, 'triangle', 0.12); break;
      case 'count': this.tone(660, 0.12, 'triangle', 0.2 * vol); break;
      case 'go': tune([880, 1320], 0.1, 0.32, 'triangle', 0.2); break;
      case 'warn': tune([880, 660, 880], 0.16, 0.15, 'triangle', 0.17); break;
      case 'victory': tune([523, 659, 784, 1046, 784, 1046, 1318], 0.13, 0.3, 'triangle', 0.2); break;
      case 'defeat': tune([392, 349, 311, 262], 0.22, 0.35, 'triangle', 0.18); break;
      case 'draw': tune([440, 523, 440], 0.18, 0.28, 'triangle', 0.17); break;
      case 'bump': this.noise(0.14, 720, 0.3 * vol); this.tone(100 + Math.random() * 20, 0.14, 'sine', 0.15 * vol, 60); break;
      case 'land': this.noise(0.18, 580, 0.26 * vol); this.tone(88, 0.16, 'sine', 0.1 * vol, 52); break;
      case 'heavy': this.noise(0.5, 700, 0.14 * vol); this.tone(110, 0.4, 'sine', 0.1 * vol, 55); break;
      case 'frost': this.tone(1800, 0.25, 'sine', 0.12 * vol, 900); this.noise(0.2, 6000, 0.08 * vol); break;
      case 'shatter': this.noise(0.35, 7000, 0.3 * vol); [2200, 1700, 2600].forEach((f, i) => this.tone(f, 0.12, 'triangle', 0.08 * vol, 0, i * 0.04)); break;
      case 'thaw': this.noise(0.18, 5200, 0.16 * vol); [1500, 2100].forEach((f, i) => this.tone(f, 0.07, 'triangle', 0.05 * vol, 0, i * 0.05)); break;
      case 'slash': // a sword drawn and swung: the swish, then the steel ringing on
        this.swish(0.2, 900, 4600, 0.53 * vol);
        this.steel(0.48, 0.055 * vol, 0.05); break;
      case 'cut': // and the blade going through a kart
        this.swish(0.13, 5000, 1200, 0.65 * vol);
        this.steel(0.3, 0.045 * vol, 0.02); this.tone(170, 0.14, 'triangle', 0.22 * vol, 60, 0.03); break;
      case 'punch': // the spring lets go
        this.tone(130, 0.22, 'triangle', 0.3 * vol, 640); this.swish(0.14, 500, 2600, 0.5 * vol); break;
      case 'pow': // and lands
        this.tone(150, 0.3, 'sine', 0.4 * vol, 38); this.noise(0.14, 1900, 0.5 * vol); this.noise(0.05, 4500, 0.2 * vol); break;
      case 'ignite': // glass breaks, then the fuel catches
        this.noise(0.14, 8000, 0.3 * vol); [2900, 3700, 2300].forEach((f, i) => this.tone(f, 0.09, 'triangle', 0.07 * vol, 0, i * 0.03));
        this.swish(0.7, 260, 900, 0.75 * vol, 0.05); break;
      case 'mist': this.noise(0.14, 5200, 0.12 * vol); break; // the Freeze Ray
      case 'crackle': this.noise(0.16, 500 + Math.random() * 500, 0.16 * vol); if (Math.random() < 0.5) this.noise(0.02, 6000, 0.25 * vol, Math.random() * 0.08); break;
      case 'saw': this.tone(90, 0.5, 'triangle', 0.1 * vol, 220); this.swish(0.38, 450, 1200, 0.2 * vol); break;
      case 'tick': this.tone(1050, 0.055, 'triangle', 0.1 * vol, 750); this.noise(0.03, 2800, 0.1 * vol); break;
      case 'beep': this.tone(1250, 0.065, 'sine', 0.12 * vol); break; // a Lob-Grenuke about to go off
      case 'boom': this.noise(1.1, 1100, 0.55 * vol); this.tone(85, 0.65, 'sine', 0.34 * vol, 32); this.noise(0.12, 3400, 0.2 * vol); break;
      case 'lob': this.tone(220, 0.18, 'sine', 0.2 * vol, 110); this.noise(0.12, 900, 0.15 * vol); break;
      case 'radio': // the key goes down, two beeps, static
        this.noise(0.03, 3000, 0.3 * vol); for (const d of [0.05, 0.16]) this.tone(1250, 0.07, 'triangle', 0.07 * vol, 0, d); this.noise(0.22, 2400, 0.12 * vol, 0.26); break;
      case 'spin': this.tone(150, 0.13, 'triangle', 0.07 * vol, 165); this.noise(0.1, 1900, 0.05 * vol); break;
      case 'strike': for (const d of [0, 0.3]) this.tone(620, 0.28, 'triangle', 0.1 * vol, 930, d); this.tone(1100, 0.9, 'sine', 0.07 * vol, 420, 0.25); break;
      case 'charge': this.tone(300, 1.1, 'triangle', 0.06 * vol, 900); break;
    }
  }
}
