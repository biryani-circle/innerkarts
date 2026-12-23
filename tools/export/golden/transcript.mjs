// Whole matches played on the JavaScript server, written down message for message, for
// sim/tests/transcript.rs to play again on the Rust one and compare.
//
// A recording is a list of rows, one line each, in the order things happened:
//
//   ["game", options, seed]    new Game(options), with Math.random seeded like server/simtest.js
//   ["connect", c]             socket c opens
//   ["send", c, text]          socket c sends this text
//   ["drive", c, q, s, n, throttle, steer]   socket c sends {"t":"input", ...} with these
//   ["close", c]               socket c closes
//   ["congest", c, yes]        socket c has, or no longer has, too much waiting to be written
//   ["reset"]                  game.resetMatch(), as a room does that has emptied
//   ["tick", n]                n ticks, the clock moving on by TICK_MS before each
//   ["got", c, frame]          socket c was sent this because of the row above. c is a list
//                              when several sockets were sent the same, one after another
//   ["snaps", d, e, others]    then every socket was sent a snapshot: see below
//   ["whole", c, frame]        and this is the one socket c got, in full
//
// The clock starts at 1e9 and only ticks move it. Rows of what was sent follow the row that
// caused it, in the order it was sent. Written out in full, the snapshots alone would fill
// megabytes, so the snapshots of one tick make one "snaps" row: d is a checksum over each
// socket's number and the checksum of everything in its snapshot that is a whole number
// (see `digest`), which the Rust test computes the same way. e is the snapshot's events in
// full, left out when there are none, and others holds the events of any socket that got a
// different list because it had missed some. Positions are checked by the events, which
// carry plenty, and by one snapshot in FULL_EVERY per socket that is written out whole.
//
// The drivers in a recording are driven by the bots' own brains (server/bots.js), which
// know how to fight and how to carry a flag home. But they drive like people do: through
// `input` and `fire` messages on a socket. The game they play has no bots in it, and their
// dice are not the game's. Only the messages are written down, so the Rust test needs no
// brain: it sends the same text at the same tick.
import { Game } from '../../../server/game.js';
import { BotBrain, BOT_LEVELS } from '../../../server/bots.js';
import { WEAPONS, WEAPON_LIST } from '../../../shared/weapons.js';
import { TICK_MS, BOT_THINK_EVERY, BOT_STEP, TICK_HZ } from '../../../shared/net.js';

const FULL_EVERY = 512; // one whole snapshot in this many, per socket: every eight seconds
const START = 1e9;

const lcg = (seed) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);

// Everything in a snapshot that is a whole number, as one line of text, hashed. The same
// function is in sim/tests/transcript.rs: change both or neither.
export function digestText(m) {
  const parts = [m.ph, m.w ?? '-', m.tl, m.sc[0], m.sc[1], '|'];
  for (const p of m.p) parts.push(p[0], p[5], p[6], p[7], p[8], p[9], p[10], ';');
  parts.push('|');
  for (const f of m.f) parts.push(f[0], f[4], f[5], ';');
  parts.push('|', m.b, '|');
  for (const r of m.r) parts.push(r[0], r[1], r[8], r[9], r[10], r[11], r[12], r.length > 13 ? 1 : 0, ';');
  parts.push('|');
  for (const t of m.m) parts.push(t[0], t[4], t[5], t[6], ';');
  parts.push('|');
  for (const g of m.g) parts.push(g[0], g[4], ';');
  parts.push('|', m.e.length);
  if (m.self) parts.push('|', m.self.q, m.self.ack, m.self.gives, m.self.owed, m.self.kart.grounded ? 1 : 0, m.self.kart.hops);
  return parts.join(',');
}

export function digest(m) {
  let hash = 2166136261;
  for (const c of digestText(m)) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619) >>> 0;
  return hash;
}

// One game on a clock of its own, and a record of everything that goes in and comes out.
class Stage {
  constructor(options, seed) {
    this.now = START;
    this.real = { now: Date.now, random: Math.random };
    this.dice = lcg(seed);
    // Whatever is not the game rolls these: the brains that stand in for people.
    Math.random = lcg(seed ^ 0x5eed);
    Date.now = () => this.now;
    this.rows = [['game', options, seed]];
    this.inbox = [];
    this.socks = new Map();
    this.seen = new Map();
    this.counts = {};
    this.game = this.asGame(() => new Game({ bots: false, ...options }));
  }

  // Runs something of the game's with the game's dice, as the Rust game has its own.
  asGame(run) {
    const others = Math.random;
    Math.random = this.dice;
    try { return run(); } finally { Math.random = others; this.game && (this.game.stepMs = 0); }
  }

  done() {
    Date.now = this.real.now;
    Math.random = this.real.random;
    return this.rows;
  }

  connect(c) {
    const sock = { readyState: 1, bufferedAmount: 0, player: null, send: (text) => this.inbox.push([c, JSON.parse(text)]) };
    this.socks.set(c, sock);
    this.rows.push(['connect', c]);
    return sock;
  }

  send(c, message) {
    const text = typeof message === 'string' ? message : JSON.stringify(message);
    this.rows.push(['send', c, text]);
    this.deliver(c, text);
  }

  // An `input` message, written down by its numbers alone: there are thousands.
  drive(c, q, s, n, throttle, steer) {
    this.rows.push(['drive', c, q, s, n, throttle, steer]);
    this.deliver(c, JSON.stringify({ t: 'input', q, s, n, throttle, steer }));
  }

  // The dispatch of ws.on('message') in server/index.js.
  deliver(c, text) {
    const sock = this.socks.get(c), match = this.game;
    this.asGame(() => {
      let msg;
      try { msg = JSON.parse(text); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'join') {
        if (sock.player) return;
        match.watchers.delete(sock);
        sock.player = match.addHuman(sock, msg.name, msg.team, msg.look, msg.login);
      } else if (msg.t === 'spectate') {
        if (match.watchers.has(sock)) return;
        if (sock.player) match.removePlayer(sock.player.id);
        sock.player = null;
        match.addWatcher(sock);
      } else if (sock.player) match.onMessage(sock.player, msg);
      else if (msg.t === 'ping' && match.watchers.has(sock)) match.onPing(sock, msg);
    });
    this.flush();
  }

  // ws.on('close') in server/index.js.
  close(c) {
    const sock = this.socks.get(c);
    this.rows.push(['close', c]);
    sock.readyState = 3;
    this.asGame(() => {
      this.game.watchers.delete(sock);
      if (sock.player) this.game.removePlayer(sock.player.id);
    });
    this.socks.delete(c);
    this.flush();
  }

  congest(c, yes) {
    this.socks.get(c).bufferedAmount = yes ? 1e5 : 0;
    this.rows.push(['congest', c, yes]);
  }

  reset() {
    this.rows.push(['reset']);
    this.asGame(() => this.game.resetMatch());
    this.flush();
  }

  tick() {
    this.now += TICK_MS;
    const last = this.rows.at(-1);
    if (last[0] === 'tick') last[1]++;
    else this.rows.push(['tick', 1]);
    this.asGame(() => this.game.tick());
    this.flush();
  }

  // Writes down what the sockets were sent since the last row, in the order it was sent.
  flush() {
    const frames = this.inbox.splice(0);
    for (let i = 0; i < frames.length; i++) {
      const [c, frame] = frames[i];
      this.counts[frame.t] = (this.counts[frame.t] || 0) + 1;
      if (frame.t === 'welcome') frame.build = 'golden'; // the fingerprint of shared/ is not the match
      if (frame.t !== 's') {
        // A roster or a look goes to everyone: one row, with all their numbers
        const text = JSON.stringify(frame), last = this.rows.at(-1);
        if (i > 0 && last[0] === 'got' && frames[i - 1][1].t !== 's' && JSON.stringify(last[2]) === text) last[1] = [last[1], c].flat();
        else this.rows.push(['got', c, frame]);
        continue;
      }
      // A snapshot goes to everyone in one go: all of them make one row
      let end = i;
      while (end < frames.length && frames[end][1].t === 's') end++;
      this.snapshots(frames.slice(i, end));
      for (let j = i + 1; j < end; j++) this.counts.s++;
      i = end - 1;
    }
  }

  snapshots(sent) {
    const [, first] = sent[0], events = JSON.stringify(first.e), others = {};
    for (const e of first.e) { const key = `${e.k} ${[e.how, e.a, e.w].find((v) => typeof v === 'string') ?? ''}`.trim(); this.counts[key] = (this.counts[key] || 0) + 1; }
    let hash = 2166136261;
    for (const [c, frame] of sent) {
      for (const ch of `${c}:${digest(frame)};`) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0;
      if (JSON.stringify(frame.e) !== events) others[c] = frame.e; // it had some catching up to do
    }
    const row = ['snaps', hash];
    if (first.e.length || Object.keys(others).length) row.push(first.e);
    if (Object.keys(others).length) row.push(others);
    this.rows.push(row);
    for (const [c, frame] of sent) {
      const n = this.seen.get(c) || 0;
      this.seen.set(c, n + 1);
      // Staggered, so that at any moment some socket's whole snapshot is not long ago
      if ((n + c * 37) % FULL_EVERY === 0) this.rows.push(['whole', c, frame]);
    }
  }

  seconds(s, each = () => {}) {
    for (let i = 0; i < Math.round(s * TICK_HZ); i++) { each(i); this.tick(); }
  }
}

// Someone at a browser, played by a bot's brain. It sees the game as a bot does and acts on
// it as a person does: one `input` per tick, and `fire` for the use button.
class Pilot {
  constructor(stage, c, { name, team, level = 'hard', job = null, login = null, look = undefined, lag = 0, view = undefined, arsenal = null }) {
    Object.assign(this, { stage, c, job, lag, view, arsenal });
    this.sock = stage.connect(c);
    stage.send(c, { t: 'join', name, team, look, login: login ?? undefined });
    this.p = this.sock.player;
    const hands = new Proxy(stage.game, {
      get: (game, key) => (key === 'press' ? () => this.fire(1) : key === 'release' ? () => this.fire(0) : Reflect.get(game, key)),
    });
    this.brain = new BotBrain(hands, this.p, BOT_LEVELS[level]);
    if (job) this.brain.setJob(job);
    this.q = -1;
    this.s = this.shots = this.ticks = 0;
    this.next = { give: START + 700, press: Infinity, release: Infinity, weapon: 0 };
  }

  fire(d, extra = {}) {
    const m = { t: 'fire', d, s: ++this.shots, w: this.p.pickupId, i: this.s, ...extra };
    if (this.lag) m.v = this.stage.now - this.lag;
    if (this.view) m.b = this.view;
    this.stage.send(this.c, m);
  }

  // Before each tick: what this driver's browser would send in the frame.
  act() {
    const { stage, p, brain } = this, now = stage.now, game = stage.game;
    if (!this.sock.player || !p.alive) return;
    if (p.spawnSeq !== this.q) { // a new life, as `respawn` tells a browser
      this.q = p.spawnSeq;
      this.s = this.ticks = 0;
      brain.reset();
      if (this.job) brain.setJob(this.job);
    }
    // A brain decides on every fourth tick, and a browser sends the commands of one frame
    // in one message: four steps with the wheel held where the brain left it.
    if (this.ticks++ % BOT_THINK_EVERY === 0) {
      const driving = game.match.live && p.frozenUntil <= now;
      const { throttle, steer } = driving ? brain.update(BOT_STEP, now) : { throttle: 0, steer: 0 };
      if (!this.sock.player || !p.alive || p.spawnSeq !== this.q) return; // it got itself wrecked
      this.s += BOT_THINK_EVERY;
      stage.drive(this.c, this.q, this.s, BOT_THINK_EVERY, Math.round(throttle * 1000) / 1000, Math.round(steer * 1000) / 1000);
    }
    // A browser that sees its kart run someone over says so, and the server decides
    const spikes = p.action?.w === 'orbit' || p.action?.w === 'shield';
    for (const e of game.players.values()) {
      if (!e.alive || e.team === p.team || !(spikes || e.frozenUntil > now)) continue;
      if (Math.hypot(e.kart.x - p.kart.x, e.kart.z - p.kart.z) < 4.5) stage.send(this.c, { t: 'ram', v: e.id });
    }
    if (this.arsenal && this.sock.player && p.alive) this.cycle(now);
  }

  // Takes every weapon in turn and uses it, whether or not anyone is there to hit.
  cycle(now) {
    const { p, next, arsenal } = this;
    if (now >= next.release) { next.release = Infinity; if (p.charge) this.fire(0); }
    if (now >= next.press) {
      next.press = Infinity;
      if (p.weapon && !p.action && !p.charge) {
        this.fire(1);
        if (WEAPONS[p.weapon]?.family === 'lob') next.release = now + 120 + 190 * (next.weapon % 5);
      }
    }
    if (now >= next.give && !p.weapon && !p.action && !p.charge && !p.carrying) {
      const w = arsenal[next.weapon++ % arsenal.length];
      this.stage.send(this.c, { t: 'give', w, i: this.s });
      next.give = now + 1300;
      next.press = now + 260;
    }
  }
}

const SUPER = { name: 'superuser', password: 'super user' };
const base = { teamSize: 4, capLimit: 3, matchSeconds: 480, countdownSeconds: 0, overtimeSeconds: 120, flagReturnSeconds: 20, alwaysRun: false, items: null };

// A whole match, two against two: boxes, fights, the flag, the final whistle, the results
// and the start of the next one.
function match(seed) {
  const stage = new Stage({ ...base, capLimit: 1, matchSeconds: 75, overtimeSeconds: 20, flagReturnSeconds: 6 }, seed);
  const pilots = [
    new Pilot(stage, 1, { name: 'Ada', team: 'red', lag: 60, view: 48 }),
    new Pilot(stage, 2, { name: 'Bo', team: 'blue', lag: 140, look: { hat: 'Crown', mode: 'wrap' } }),
    new Pilot(stage, 3, { name: 'Cy', team: 'red', job: 'kill' }),
    new Pilot(stage, 4, { name: 'Di', team: 'blue', level: 'normal', job: 'defend' }),
  ];
  stage.connect(9);
  stage.send(9, { t: 'spectate' });
  let ended = Infinity;
  for (let i = 0; i < 130 * TICK_HZ && i < ended + 15 * TICK_HZ; i++) {
    for (const pilot of pilots) pilot.act();
    stage.tick();
    if (ended === Infinity && stage.game.phase === 'ended') ended = i;
  }
  return stage;
}

// Two super users who take every weapon in turn and use it on each other.
function arsenal(seed) {
  const stage = new Stage({ ...base, capLimit: 9, flagReturnSeconds: 4 }, seed);
  const all = WEAPON_LIST, turned = [...all.slice(7), ...all.slice(0, 7)];
  const pilots = [
    new Pilot(stage, 1, { name: 'Ada', team: 'red', login: SUPER, job: 'kill', arsenal: all, lag: 90 }),
    new Pilot(stage, 2, { name: 'Bo', team: 'blue', login: SUPER, job: 'kill', arsenal: turned }),
    new Pilot(stage, 3, { name: 'Cy', team: 'blue', login: { name: 'superuser', password: 'guess' }, arsenal: all }),
  ];
  stage.seconds(55, () => { for (const pilot of pilots) pilot.act(); });
  return stage;
}

// One driver alone on one socket: out to the other flag and home with it, shooting on the
// way. Short, and with nobody else to send anything it can be played to a real server over
// a single WebSocket, where the order of messages is certain (tests/server-game.test.js).
function solo(seed) {
  const stage = new Stage({ ...base, capLimit: 1, matchSeconds: 120 }, seed);
  const pilot = new Pilot(stage, 1, { name: 'Solo', team: 'red', login: SUPER, arsenal: ['rocket', 'burst', 'sticky', 'mine', 'shield'] });
  for (let i = 0, ended = Infinity; i < 100 * TICK_HZ && i < ended + TICK_HZ; i++) {
    pilot.act();
    stage.tick();
    if (ended === Infinity && stage.game.phase === 'ended') ended = i;
  }
  return stage;
}

// People coming and going, and everything a socket can say that is not driving well.
function lobby(seed) {
  const stage = new Stage({ ...base, countdownSeconds: 2, matchSeconds: 5, overtimeSeconds: 3 }, seed);
  const say = (c, m) => stage.send(c, m);
  stage.connect(1);
  for (const text of ['', '{', 'null', '[1]', '7', '{"t":7}', '{"t":"ping","c":1}', '{"t":"input","q":1,"s":1,"throttle":1,"steer":0}']) say(1, text);
  say(1, { t: 'spectate' });
  say(1, { t: 'spectate' });
  say(1, { t: 'ping', c: 5 });
  say(1, { t: 'ping', c: 6 });
  stage.seconds(0.5);
  say(1, { t: 'ping', c: 7.25 });
  say(1, { t: 'ping', c: 'x' });
  // The lone spectator takes the wheel: the match starts over for them, and waits for a rival
  say(1, { t: 'join', name: ' <b>Ada & "Bo"</b>  ', team: 'blue', look: { hat: 'Crown', face: 'Crown', trim: 7, mode: 'wrap', image: 'x' } });
  say(1, { t: 'join', name: 'again' });
  stage.seconds(0.6);
  stage.connect(2);
  say(2, { t: 'join', name: 'superuser', team: 'blue', login: { name: 'SuperUser', password: 'wrong' } });
  stage.seconds(0.5);
  stage.connect(3);
  say(3, { t: 'join', name: 12345678901234567890, team: 'purple', look: 'hat' });
  stage.connect(4);
  say(4, { t: 'join', team: 'red', name: 'a name that is far too long', login: SUPER });
  stage.connect(5);
  say(5, { t: 'spectate' });
  // The countdown: nobody drives yet, emotes and resets wait for the match
  const drive = (c, s, extra = {}) => say(c, { t: 'input', q: stage.socks.get(c).player.spawnSeq, s, throttle: 1, steer: 0.3, ...extra });
  let s = 0;
  stage.seconds(1, () => { drive(1, ++s); say(1, { t: 'emote', index: 1 }); });
  say(1, { t: 'reset' });
  stage.seconds(1.2, () => drive(1, ++s));
  // Playing. Commands in batches, late, stale, twice, out of range and for another life
  for (let i = 0; i < 60; i++) {
    if (i % 4 === 0) { s += 4; drive(1, s, { n: 4 }); }
    if (i === 10) { drive(3, 3, { n: 99 }); drive(3, 3, { n: 2 }); drive(3, 2); drive(3, 9.5); drive(3, 10, { throttle: 7, steer: -7 }); drive(3, 11, { throttle: 'full' }); }
    if (i === 12) say(3, { t: 'input', q: 99, s: 50, throttle: 1, steer: 0 });
    if (i === 20) { say(1, { t: 'emote', index: 2 }); say(1, { t: 'emote', index: 1 }); say(3, { t: 'emote', index: 99 }); say(3, { t: 'emote', index: 0.5 }); say(4, { t: 'emote', index: 0 }); }
    if (i === 30) { say(2, { t: 'give', w: 'heavy' }); say(4, { t: 'give', w: 'nonsense' }); say(4, { t: 'give', w: 'rocket', i: 0 }); }
    if (i === 34) { say(4, { t: 'fire', d: 1, s: 1, w: 0 }); say(4, { t: 'fire', d: 1, s: 1.5, w: 1 }); say(4, { t: 'fire', d: 1, s: 2, w: stage.socks.get(4).player.pickupId, v: stage.now - 120, b: 500 }); say(4, { t: 'fire', d: 0, s: 3, w: stage.socks.get(4).player.pickupId }); say(4, { t: 'fire', d: 0, s: 2, w: 1 }); }
    if (i === 40) { say(3, { t: 'ram', v: 1 }); say(3, { t: 'ram', v: 'x' }); say(3, { t: 'ram' }); say(3, { t: 'reset' }); say(3, { t: 'reset' }); say(5, { t: 'reset' }); say(2, { t: 'nothing' }); }
    // A spectator and a driver fall behind: they are sent no positions for a while, and
    // then everything that happened meanwhile at once
    if (i === 44) { stage.congest(5, true); stage.congest(4, true); }
    if (i === 46) say(2, { t: 'emote', index: 3 });
    if (i === 50) say(1, { t: 'reset' });
    if (i === 56) { stage.congest(5, false); stage.congest(4, false); }
    stage.tick();
  }
  say(2, { t: 'spectate' });
  stage.seconds(0.3);
  say(2, { t: 'join', name: 'Back', team: 'red' });
  stage.close(5);
  stage.seconds(1);
  // One side leaves: the other waits, and the match is called off after ten seconds
  stage.close(4);
  stage.seconds(0.4);
  say(2, { t: 'spectate' });
  stage.seconds(3.5);
  // The time runs out level: overtime, a draw, the results, and the next match's countdown
  stage.connect(6);
  say(6, { t: 'join', name: 'Late', team: 'red' });
  stage.seconds(11);
  stage.seconds(13);
  stage.close(1);
  stage.close(3);
  stage.close(6);
  stage.close(2);
  // Nobody is left: the room starts over, and the next visitor finds a fresh match
  stage.seconds(0.2);
  stage.reset();
  stage.connect(7);
  say(7, { t: 'join', name: 'Next' });
  stage.seconds(0.3);
  return stage;
}

// Each scenario with the seed it is played from in each arena. The seeds are picked for
// what happens in the match: run `node tools/export-golden.mjs` to see the tally.
const SCENARIOS = {
  match: { play: match, seeds: { showdown: 10, stormspire: 10 } },
  arsenal: { play: arsenal, seeds: { showdown: 1, stormspire: 5 } },
  lobby: { play: lobby, seeds: { showdown: 1, stormspire: 1 } },
  solo: { play: solo, seeds: { showdown: 1, stormspire: 4 } },
};

// One recording, as arena-worker.mjs wants it: the file, and a line for the terminal.
export function record(arena, name, seed = SCENARIOS[name].seeds[arena]) {
  const stage = SCENARIOS[name].play(seed), rows = stage.done();
  const counts = Object.entries(stage.counts).sort().map(([k, n]) => `${k} ${n}`).join(', ');
  return { file: { suite: `transcript-${name}`, arena, script: rows }, summary: () => `${rows.length} rows: ${counts}` };
}
