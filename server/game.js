import { BUILD } from './build.js';
import { cleanLook, presetLook, PRESETS, EMOTES, EMOTE_MS } from '../shared/garage.js';
import {
  ARENA, TEAMS, spawns, boxSpots, groundAt, blocked, solidAt, KILL_Y,
} from '../shared/map.js';
import { newKart, stepKart, collideAll, freezeKart, knockKart, ramming } from '../shared/physics.js';
import { FLAG_STATES, PHASES } from '../shared/ctf.js';
import { FlagManager } from './flags.js';
import { Match } from './match.js';
import { isSuperUser } from './super.js';
import { isSuperName } from '../shared/setup.js';
import { bodyDist2, bodiesTouch, KART_RADIUS } from '../shared/surfaces.js';
import {
  WEAPONS, WEAPON_LIST, PROJ, PROJ_KINDS, SEQ, MINE, DECOY, WRECK, STICKY, TRAP_ARM_MS, SENTRY, GUN, STRIKE, MAX_HP, VIEW_DELAY_MS, MAX_VIEW_DELAY_MS, MAX_CATCH_UP_MS, shotLaunch, advanceProjectile, hitsTerrain, blastDamage, chargePower, volleyPower, flyShot, lobLaunch, orbitBall, SLASH, slashKart, slashHits,
} from '../shared/weapons.js';
import {
  STEP, TICK_MS, SNAPSHOT_EVERY, SNAPSHOT_MS, INPUT_QUEUE, OWED_MAX, INPUT_HOLD_MS, BATCH_MAX, RAM_TRAIL,
  BOT_THINK_EVERY, BOT_STEP, ticksIn,
} from '../shared/net.js';
import { BotBrain, TeamPlan, BOT_LEVELS, pickStyle } from './bots.js';

export { WEAPONS, WEAPON_LIST };

const BOT_NAMES = ['Nimbus', 'Zephyr', 'Cirrus', 'Gusty', 'Squall', 'Mistral', 'Comet', 'Bolt',
  'Sirocco', 'Tempest', 'Drizzle', 'Haze', 'Stratus', 'Vortex', 'Breeze', 'Thunder'];

const RESPAWN_MS = 3000;
const SPAWN_GUARD_MS = 2500;
const ASSIST_MS = 6000; // damage this recent earns credit for a wreck
const BOX_RESPAWN_MS = 7000;
const ROSTER_MS = 1000; // between two scoreboards, when nothing else sent one
const FIRE_WAIT_MS = 250; // a shot waits this long for the drive commands sent before it
const PING_GAP_MS = 200; // a connection gets an answer to a ping this often at most
// Positions kept for judging shots: the longest catch-up plus the view delay
const TRAIL = ticksIn(MAX_CATCH_UP_MS + MAX_VIEW_DELAY_MS) + 2;
// A shot catches up with the shooter's screen in slices this long, each judged against where
// the other karts were at that moment. No finer than the updates the shooter drew them from.
const CATCH_UP_SLICE_MS = SNAPSHOT_MS;
// The real clock and the even one may be this far apart before the even one starts over.
const CLOCK_JUMP_MS = 100;
const LONGEST_TICK_MS = 100; // shots and flags never move by more time than this at once
// The share of a gap that is closed in one tick, by something that closes 63% of it in ms
const follow = (ms) => 1 - Math.exp(-TICK_MS / ms);
const CLOCK_FOLLOW = follow(1650); // the even clock, toward the real one
const LOAD_FOLLOW = follow(650); // the average time a tick takes, toward the last one
const STILL = { throttle: 0, steer: 0 };
const axis = (v) => Math.max(-1, Math.min(1, v));
const other = (t) => (t === 'red' ? 'blue' : 'red');
const r2 = (v) => Math.round(v * 100) / 100;
const dist2 = (a, b) => (a.x - b.x) ** 2 + (a.z - b.z) ** 2;

// Clear line between two points, ignoring the last unit so karts touching cover still count.
function los(ax, ay, az, bx, by, bz) {
  const d = Math.hypot(bx - ax, by - ay, bz - az);
  const n = Math.ceil(d);
  for (let i = 1; i < n; i++) {
    const t = i / n;
    if (solidAt(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t)) return false;
  }
  return true;
}

// Can a blast get from one level to another around the edge between them? A rail along the edge
// does not stop it, even one that hangs out over the wall. A floor or roof does.
const STOREY = 3, RAIL = 4, OVERHANG = 2;
function aroundEdge(x, y, z, tx, ty, tz) {
  if (y > ty) [x, y, z, tx, ty, tz] = [tx, ty, tz, x, y, z]; // the same way back
  if (ty - y < STOREY) return false;
  const d = Math.hypot(tx - x, tz - z) || 1, ox = (x - tx) / d * OVERHANG, oz = (z - tz) / d * OVERHANG;
  for (const [bx, bz] of [[x, z], [x + ox, z + oz]]) for (const top of [ty, ty + RAIL]) {
    if (los(x, y, z, bx, y, bz) && los(bx, y, bz, bx, top, bz) && los(bx, top, bz, tx, top, tz) && los(tx, top, tz, tx, ty, tz)) return true;
  }
  return false;
}

// Which shot an impact belongs to. If it hit before anyone was told about it, also where it
// came from, so other players still see it fly.
const shotInfo = (s) => ({ i: s.id, o: s.owner, n: s.tag, ...(s.from ? { a: s.from, ki: PROJ_KINDS.indexOf(s.kind), tm: s.team === 'red' ? 0 : 1 } : {}) });

export class Game {
  constructor({ teamSize = 4, capLimit = 3, matchSeconds = 480, bots = true, botCount = null, botLevel = 'normal', alwaysRun = false, items = null,
    countdownSeconds = 0, overtimeSeconds = 120, flagReturnSeconds = 20 } = {}) {
    this.alwaysRun = alwaysRun;
    // Optional restricted drop pool for calibration sessions
    this.itemPool = items && items.length ? items.filter((w) => WEAPON_LIST.includes(w)) : WEAPON_LIST;
    if (!this.itemPool.length) this.itemPool = WEAPON_LIST;
    this.teamSize = teamSize;
    this.capLimit = capLimit;
    this.botsEnabled = bots;
    this.botCount = botCount; // exact number of bots, or null to fill both teams up to teamSize
    this.levels = {};
    this.plans = {};
    for (const t of TEAMS) {
      this.levels[t] = BOT_LEVELS[botLevel[t] || botLevel] || BOT_LEVELS.normal;
      this.plans[t] = new TeamPlan(this, t, this.levels[t]);
    }
    this.players = new Map();
    this.watchers = new Set(); // sockets of spectators, who have no kart
    this.nextId = 1;
    this.events = [];
    this.clock = 0; // set by the first tick
    this.ticks = 0;
    this.pinged = new WeakMap(); // connection -> when its last ping was answered
    this.missed = new WeakMap(); // connection -> events it still has to get
    this.stepMs = 0; // how long a tick takes to work out, on average
    this.lastRoster = 0;
    this.flags = new FlagManager(this, flagReturnSeconds * 1000);
    this.match = new Match(this, { matchMs: matchSeconds * 1000, overtimeMs: overtimeSeconds * 1000, countdownMs: countdownSeconds * 1000 });
    this.resetMatch();
    this.balanceBots();
  }

  get phase() { return this.match.phase; }
  get startT() { return this.match.startT; }
  get matchMs() { return this.match.matchMs; }

  // ---------- players ----------

  makePlayer(name, team, bot) {
    return {
      id: this.nextId++, name, team, bot, ws: null,
      kart: newKart(0, 50, 0, 0), hp: MAX_HP, alive: false, respawnAt: 0, spawnSeq: 0,
      weapon: null, ammo: 0, pickupId: 0, lastSeq: -1, cdUntil: 0, charge: null, action: null,
      shieldUntil: 0, guarded: false, frozenUntil: 0, awayUntil: 0,
      kills: 0, deaths: 0, caps: 0, returns: 0, assists: 0, carrying: null, lastAttacker: 0, lastAttackT: 0, hurtBy: new Map(),
    };
  }

  // A chosen team is granted while the sides stay even, counting the bots that can make up the difference.
  pickTeam(pref) {
    const humans = { red: 0, blue: 0 };
    for (const p of this.players.values()) if (!p.bot) humans[p.team]++;
    if (pref === 'red' || pref === 'blue') {
      const room = humans[other(pref)] + 1; // an even match without any bots
      const limit = !this.botsEnabled ? room : this.botCount === null ? Math.max(room, this.teamSize) : room + this.botCount;
      if (humans[pref] < limit) return pref;
    }
    if (humans.red !== humans.blue) return humans.red < humans.blue ? 'red' : 'blue';
    return Math.random() < 0.5 ? 'red' : 'blue';
  }

  // The first visitor to an idle server gets a full match, not one whose clock already ran down.
  wake() {
    if (this.alwaysRun || this.occupied()) return;
    this.events = [];
    this.resetMatch();
  }

  // login: the name and password of the super user, who drives under the other name
  addHuman(ws, name, pref, look, login) {
    name = String(name || '').replace(/[<>&"]/g, '').trim().slice(0, 16) || 'Racer';
    if (isSuperName(name)) name = 'Racer'; // nobody gets to see the login name
    this.wake();
    const team = this.pickTeam(pref);
    const p = this.makePlayer(name, team, false);
    p.ws = ws;
    p.superUser = isSuperUser(login?.name, login?.password);
    p.look = cleanLook(look);
    this.players.set(p.id, p);
    this.balanceBots();
    this.sendTo(p, { t: 'welcome', arena: ARENA, build: BUILD, id: p.id, team, capLimit: this.capLimit, su: p.superUser });
    this.sendLooks(ws, p);
    this.spawn(p);
    this.events.push({ k: 'join', n: name, tm: team });
    this.sendRoster();
    return p;
  }

  removePlayer(id, silent = false) {
    const p = this.players.get(id);
    if (!p) return;
    this.flags.drop(p);
    this.cancelActions(p);
    this.players.delete(id);
    if (!silent) {
      this.events.push({ k: 'leave', n: p.name, tm: p.team });
      this.balanceBots();
      this.sendRoster();
    }
  }

  // Send each livery once on entry, before the roster creates the models.
  sendLooks(ws, newcomer) {
    for (const driver of this.players.values()) {
      if (!driver.look) continue;
      const msg = { t: 'look', id: driver.id, look: driver.look };
      if (driver === newcomer) this.broadcast(msg);
      else this.sendTo({ ws }, msg);
    }
  }

  addWatcher(ws) {
    this.wake();
    this.watchers.add(ws);
    this.sendTo({ ws }, { t: 'welcome', arena: ARENA, build: BUILD, id: 0, team: null, capLimit: this.capLimit });
    this.sendLooks(ws);
    this.sendRoster();
  }

  botsWanted() {
    const humans = { red: 0, blue: 0 };
    for (const p of this.players.values()) if (!p.bot) humans[p.team]++;
    const want = { red: 0, blue: 0 };
    if (!this.botsEnabled) return want;
    if (this.botCount === null) {
      for (const t of TEAMS) want[t] = Math.max(0, this.teamSize - humans[t]);
    } else {
      for (let i = 0; i < this.botCount; i++) want[humans.red + want.red <= humans.blue + want.blue ? 'red' : 'blue']++;
    }
    return want;
  }

  balanceBots() {
    const wanted = this.botsWanted();
    for (const team of TEAMS) {
      const members = [...this.players.values()].filter((p) => p.team === team);
      const want = wanted[team];
      // Remove from the end, so a bot holding the flag goes last
      const bots = members.filter((p) => p.bot).sort((a, b) => !!b.carrying - !!a.carrying);
      while (bots.length > want) this.removePlayer(bots.pop().id, true);
      while (bots.length < want) {
        const used = new Set([...this.players.values()].map((p) => p.name));
        const name = BOT_NAMES.find((n) => !used.has(n)) || 'Bot' + this.nextId;
        const b = this.makePlayer(name, team, true);
        b.brain = new BotBrain(this, b, this.levels[team], pickStyle(bots.map((o) => o.brain.style.name)));
        const karts = Object.keys(PRESETS);
        b.look = presetLook(karts[Math.floor(Math.random() * karts.length)]);
        this.players.set(b.id, b);
        this.sendLooks(null, b);
        this.spawn(b);
        bots.push(b);
      }
    }
  }

  spawn(p) {
    const now = Date.now();
    this.flags.drop(p); // a flag must not vanish with the old kart
    const alive = [...this.players.values()].filter((o) => o.alive && o !== p);
    let best = null, bestD = -1;
    for (const s of spawns[p.team]) {
      let d = Infinity;
      for (const o of alive) d = Math.min(d, dist2(s, o.kart));
      d += Math.random() * 4;
      if (d > bestD) { bestD = d; best = s; }
    }
    p.kart = newKart(best.x, best.y, best.z, best.yaw);
    p.trail = [];
    p.hp = MAX_HP;
    p.alive = true;
    this.cancelActions(p);
    p.weapon = null;
    p.ammo = 0;
    p.awayUntil = 0;
    p.shieldUntil = now + SPAWN_GUARD_MS;
    p.guarded = true;
    p.hurtBy.clear();
    p.lastAttacker = 0;
    p.spawnSeq++;
    p.controls = [];
    p.gives = (p.gives || 0) + (p.fires?.filter((m) => m.t === 'give').length || 0);
    p.fires = [];
    p.owed = 0;
    p.lag = 0;
    p.held = null;
    p.ack = p.lastInput = 0;
    if (p.bot) p.brain.reset();
    else this.sendTo(p, { t: 'respawn', x: best.x, y: best.y, z: best.z, yaw: best.yaw, seq: p.spawnSeq });
  }

  onMessage(p, m) {
    const now = Date.now();
    switch (m.t) {
      case 'input': {
        if (!p.alive || m.q !== p.spawnSeq) return;
        if (!Number.isSafeInteger(m.s) || m.s <= p.lastInput ||
            !Number.isFinite(m.throttle) || !Number.isFinite(m.steer)) return;
        this.queueCommands(p, m, now);
        break;
      }
      // Fire edges: d = 1 press, 0 release; s = fire sequence; w = pickup id; c = cancel.
      // i = last drive command sent before it, v = the server time on the driver's screen.
      case 'fire': {
        if (!Number.isInteger(m.s) || m.s <= p.lastSeq) return;
        p.lastSeq = m.s;
        // Shoot from the pose the driver saw: wait until the commands sent before it have run
        if (p.fires.length < 32) p.fires.push({ ...m, until: now + FIRE_WAIT_MS });
        else if (m.d === 1) this.refuse(p, m.s);
        this.flushFires(p, now);
        break;
      }
      case 'ping': this.onPing(p.ws, m); break;
      case 'ram': this.claimRam(p, m.v, now); break;
      case 'emote':
        if (!this.match.live || !p.alive || now < (p.nextEmote ?? 0)) return;
        if (!Number.isInteger(m.index) || !EMOTES[m.index]) return;
        p.nextEmote = now + EMOTE_MS;
        this.events.push({ k: 'emote', p: p.id, index: m.index });
        break;
      case 'give': // debugging: a super user takes any weapon
        // In line with the shots before it, or it would take the weapon of a shot that is still waiting
        if (!p.superUser || p.fires.length >= 64) return;
        p.fires.push({ t: 'give', w: m.w, i: m.i, until: now + FIRE_WAIT_MS });
        this.flushFires(p, now);
        break;
      case 'reset': if (p.alive && this.match.live) this.kill(p, null, 'reset'); break;
    }
  }

  // One message carries the commands of one frame: n of them, the last numbered s, all with
  // the same controls. Each moves the kart by one step.
  queueCommands(p, m, now) {
    const sent = Number.isSafeInteger(m.n) ? Math.max(1, Math.min(BATCH_MAX, m.n)) : 1;
    const fresh = Math.min(sent, m.s - p.lastInput); // the rest arrived before
    const throttle = axis(m.throttle), steer = axis(m.steer);
    for (let s = m.s - fresh + 1; s <= m.s; s++) p.controls.push({ s, time: now, throttle, steer });
    p.lastInput = m.s;
    // Commands describe intent only. Backlogs cannot buy extra simulation time.
    while (p.controls.length > INPUT_QUEUE) { p.controls.shift(); p.owed = Math.max(0, p.owed - 1); }
  }

  // Anyone connected may time the trip to the server and back, a spectator too.
  // ms in the answer: how long the server works on one tick.
  onPing(ws, m) {
    const now = Date.now();
    if (!ws || !Number.isFinite(m.c) || now - (this.pinged.get(ws) ?? -Infinity) < PING_GAP_MS) return;
    this.pinged.set(ws, now);
    this.sendTo({ ws }, { t: 'pong', c: m.c, ms: r2(this.stepMs) });
  }

  give(p, w, now) {
    p.gives = (p.gives || 0) + 1;
    if (!p.alive || p.carrying || !this.match.live || p.frozenUntil > now || !WEAPON_LIST.includes(w)) return;
    this.cancelActions(p);
    this.giveWeapon(p, w, now);
  }

  // The shooter's screen already shows this shot. Tell it to take the shot back.
  refuse(p, s) {
    if (!p.bot) this.sendTo(p, { t: 'nofire', s });
  }

  fire(p, m, now) {
    if (m.w !== p.pickupId) {
      if (m.d === 1) this.refuse(p, m.s);
      return;
    }
    if (p.carrying) {
      if (m.d === 1 && p.alive && this.match.live && p.frozenUntil <= now) this.flags.drop(p);
      return;
    }
    p.view = Number.isFinite(m.b) ? Math.max(VIEW_DELAY_MS, Math.min(MAX_VIEW_DELAY_MS, m.b)) : VIEW_DELAY_MS;
    p.lag = Number.isFinite(m.v) ? Math.max(0, Math.min(MAX_CATCH_UP_MS, now - m.v)) : 0;
    if (m.d === 1) this.press(p, m.s, Number.isFinite(m.v));
    else this.release(p, !!m.c);
  }

  flushFires(p, now) {
    while (p.fires.length) {
      const m = p.fires[0];
      // Wait for the drive commands before it, unless they never came
      if (Number.isSafeInteger(m.i) && m.i > p.ack && m.i <= p.lastInput && now < m.until) return;
      // Rounds of the last press still leaving the kart. Another weapon waits for them.
      if (m.t === 'give' && ['burst', 'cannon', 'mine'].includes(p.action?.w)) return;
      p.fires.shift();
      if (m.t === 'give') this.give(p, m.w, now);
      else this.fire(p, m, now);
    }
  }

  // ---------- match ----------

  resetMatch() {
    const now = Date.now();
    this.score = { red: 0, blue: 0 };
    this.flags.reset();
    this.match.begin(now);
    this.boxes = boxSpots.map((b) => ({ x: b.x, y: b.y, z: b.z, active: true, t: 0 }));
    this.clearField();
    for (const t of TEAMS) this.plans[t].next = 0;
    for (const p of this.players.values()) {
      p.kills = p.deaths = p.caps = p.returns = p.assists = 0;
      p.alive = false; // so nobody avoids where a kart stood in the last match
    }
    for (const p of this.players.values()) this.spawn(p);
    if (this.phase === 'playing') this.events.push({ k: 'start' });
  }

  clearField() {
    this.projectiles = [];
    this.mines = []; // also holds fake loot boxes, marked with decoy
    this.sentries = [];
    this.strikes = [];
  }

  onMatchEnd(winner) {
    for (const p of this.players.values()) this.cancelActions(p);
    this.clearField(); // nothing moves any more, so shots would hang in the air
    this.events.push({ k: 'end', w: winner });
    this.sendRoster(); // final results
  }

  // The flag owns the use button. Already activated sequences finish.
  onFlagTaken(p) {
    if (!p.action) this.spend(p);
    p.pickupId++;
    this.dropGuard(p);
  }

  // Returns true once the match is decided, so nothing else can score.
  onCapture(p) {
    p.caps++;
    this.score[p.team]++;
    this.sendRoster();
    this.match.judge(Date.now());
    return !this.match.scoring;
  }

  // Spawn protection is for getting away, not for attacking or stealing behind it.
  dropGuard(p) {
    if (!p.guarded) return;
    p.guarded = false;
    p.shieldUntil = 0;
  }

  // ---------- items: one pickup, one action ----------
  // empty -> ready -> (charging | executing) -> empty

  spend(p) {
    p.kart.orbitT = p.kart.starT = 0;
    p.weapon = null;
    p.ammo = 0;
    p.charge = null;
    p.action = null;
  }

  cancelActions(p) {
    p.kart.orbitT = p.kart.starT = 0;
    p.charge = null;
    p.action = null;
    p.kart.iceT = 0;
    p.frozenUntil = 0;
  }

  canUse(p, now) {
    return p.alive && !p.carrying && p.weapon && this.match.live && !p.action && !p.charge
      && now >= p.cdUntil && p.frozenUntil <= now;
  }

  // seq tags the projectiles, so the shooter's browser can match them to the ones it drew.
  // timed: the browser also releases a lob at full charge by itself.
  press(p, seq = 0, timed = false) {
    const now = Date.now();
    if (!this.canUse(p, now)) { this.refuse(p, seq); return; }
    this.dropGuard(p);
    p.shotSeq = seq;
    p.shotN = 0;
    const w = p.weapon, def = WEAPONS[w];
    const k = p.kart;
    const shoot = () => this.events.push({ k: 'shoot', w, p: p.id, x: r2(k.x), z: r2(k.z) });

    if (def.family === 'lob') {
      p.charge = { t0: now - p.lag, timed };
      this.events.push({ k: 'charge', p: p.id });
      return;
    }
    if (def.family === 'seq') {
      // The gun spins up from the moment the driver pressed
      p.action = { w, t0: w === 'minigun' ? now - Math.min(p.lag, SEQ.minigunStartup) : now, next: now, i: 0 };
      if (w === 'shield') {
        p.shieldUntil = now + def.count * 1000;
        k.starT = def.count;
      }
      if (w === 'orbit') {
        k.orbitT = SEQ.orbitMs / 1000;
      }
      shoot();
      return;
    }
    if (w === 'decoy') {
      this.dropMine(p, now, true);
      this.spend(p);
      return;
    }
    if (w === 'slash') {
      this.spend(p);
      this.slash(p, now);
      return;
    }
    shoot();
    this.spend(p);
    this.spawnShots(p, w);
  }

  release(p, cancel = false) {
    if (!p.charge) {
      if (!cancel && p.weapon && !p.action) this.refuse(p, p.shotSeq); // ice or a flag ended the aiming first
      return;
    }
    if (cancel || !p.alive || !this.match.live) { p.charge = null; return; }
    this.throwLob(p, Math.max(0, Date.now() - p.lag - p.charge.t0) / 1000);
  }

  throwLob(p, heldS) {
    const now = Date.now();
    const w = p.weapon, k = p.kart;
    const power = chargePower(heldS, w);
    p.charge = null;
    if (w === 'cannon') {
      p.action = { w, t0: now, next: now, i: 0, power, volley: { dealt: new Map() } };
      return;
    }
    this.events.push({ k: 'shoot', w, p: p.id, x: r2(k.x), z: r2(k.z) });
    const s = lobLaunch(k, power);
    this.spend(p);
    this.spawnProj(p, w, s.x, s.y, s.z, s.vx, s.vy, s.vz, null, s.arm, w === 'airstrike' ? s.time : undefined);
  }

  slash(p, now) {
    const path = slashKart(p.kart);
    p.awayUntil = now + SLASH.awayMs; // nothing touches it until it is back
    this.events.push({ k: 'slash', p: p.id, d: path.filter((_, i) => i % 5 === 0 || i === path.length - 1).map((at) => at.map(r2)) });
    for (const e of this.players.values()) {
      if (e.alive && e.team !== p.team && this.poses(e, p, now).some((o) => slashHits(path, o))) this.damage(e, MAX_HP, p.id, 'slash');
    }
  }

  spawnShots(p, kind) {
    for (const s of shotLaunch(p.kart, kind)) this.spawnProj(p, kind, s.x, s.y, s.z, s.vx, s.vy, s.vz);
  }

  spawnProj(p, kind, x, y, z, vx, vy, vz, volley = null, arm = 0, life = PROJ[kind].life) {
    const d = PROJ[kind];
    const how = { bullet: 'burst', shell: 'cannon' }[kind] || kind;
    // The muzzle sits ahead of the kart. Pull it back if a wall is in between, so
    // a shot fired point blank hits that wall instead of starting behind it.
    const mx = x - p.kart.x, mz = z - p.kart.z, y0 = p.kart.y + 0.9, my = y - y0, steps = Math.ceil(Math.hypot(mx, mz) / 0.2);
    for (let i = 0; i <= steps && !d.through; i++) {
      if (!solidAt(p.kart.x + mx * i / steps, y0 + my * i / steps, p.kart.z + mz * i / steps)) continue;
      const t = Math.max(0, i - 1) / steps;
      x = p.kart.x + mx * t;
      y = y0 + my * t;
      z = p.kart.z + mz * t;
      break;
    }
    const pr = {
      id: this.nextId++, kind, owner: p.id, team: p.team, how, tag: (p.shotSeq || 0) * 64 + (p.shotN = (p.shotN || 0) + 1),
      x, y, z, vx, vy, vz, life, stuck: false, volley, arm,
      from: [r2(x), r2(y), r2(z)], // the muzzle, until everyone has been told about this shot
    };
    // Replay the time the shot already flew on the shooter's screen, against
    // where the other karts were on that screen at each moment.
    const now = Date.now();
    for (let left = p.lag || 0; left > 0; left -= CATCH_UP_SLICE_MS) {
      const slice = Math.min(left, CATCH_UP_SLICE_MS);
      if (this.stepShot(pr, slice / 1000, now, now - (left - slice))) return;
    }
    this.projectiles.push(pr);
  }

  updateActions(now) {
    for (const p of this.players.values()) {
      const cap = WEAPONS[p.weapon]?.autoAt;
      if (p.charge && cap && now - p.charge.t0 >= cap * 1000 + (p.charge.timed ? MAX_CATCH_UP_MS + 100 : 0)) this.throwLob(p, cap);
      const a = p.action;
      if (!a) continue;
      const k = p.kart;
      if (a.w === 'burst') {
        // Heading is sampled for each volley, so turning while it runs sprays the shots
        while (now >= a.next && a.i < WEAPONS.burst.count) {
          this.spawnShots(p, 'bullet');
          this.events.push({ k: 'shoot', w: 'burst', p: p.id, x: r2(k.x), z: r2(k.z) });
          a.i++;
          a.next += SEQ.burstGap;
        }
        p.ammo = WEAPONS.burst.count - a.i;
        if (a.i >= WEAPONS.burst.count) this.spend(p);
      } else if (a.w === 'minigun') {
        const elapsed = Math.max(0, now - a.t0 - SEQ.minigunStartup);
        const rounds = Math.min(WEAPONS.minigun.count, Math.floor(elapsed * GUN.rate / 1000));
        // Batch only rounds due this tick, so the HUD and damage use the same clock.
        // They are spent whether or not there is anyone to hit.
        if (rounds > a.i) this.gunTrace(p, rounds - a.i);
        a.i = rounds;
        p.ammo = WEAPONS.minigun.count - rounds;
        if (!p.ammo) this.spend(p);
      } else if (a.w === 'mine') {
        while (now >= a.next && a.i < WEAPONS.mine.count) {
          this.dropMine(p, a.next);
          a.i++;
          a.next += SEQ.mineGap;
        }
        p.ammo = WEAPONS.mine.count - a.i;
        if (a.i >= WEAPONS.mine.count) this.spend(p);
      } else if (a.w === 'shield' || a.w === 'orbit') {
        const end = a.t0 + WEAPONS[a.w].count * 1000;
        p.ammo = Math.max(0, Math.ceil((end - now) / 1000));
        if (now >= end) this.spend(p);
        else p.ram = { how: a.w, at: now };
        if (p.action && a.w === 'orbit') this.orbitContacts(p, now - a.t0, now);
      } else if (a.w === 'cannon') {
        while (now >= a.next && a.i < SEQ.cannonBalls) {
          this.events.push({ k: 'shoot', w: 'cannon', p: p.id, x: r2(k.x), z: r2(k.z) });
          const s = lobLaunch(k, volleyPower(a.power, a.i));
          this.spawnProj(p, 'shell', s.x, s.y, s.z, s.vx, s.vy, s.vz, a.volley, s.arm);
          a.i++;
          a.next += SEQ.cannonGap;
        }
        if (a.i === SEQ.cannonBalls) this.spend(p);
      }
    }
  }

  dropMine(p, t, decoy = false) {
    const k = p.kart;
    const fx = Math.sin(k.yaw), fz = Math.cos(k.yaw);
    const mx = k.x - fx * 2.8, mz = k.z - fz * 2.8;
    // Mines fall to the ground. A fake box floats where it is let go.
    const g = decoy && !k.grounded ? k.y : groundAt(mx, mz, k.y + 0.5);
    if (g > -Infinity) {
      this.mines.push({ id: this.nextId++, owner: p.id, team: p.team, x: mx, y: g, z: mz, armAt: t + TRAP_ARM_MS, expire: t + 40000, decoy });
    }
    this.events.push({ k: 'shoot', w: decoy ? 'decoy' : 'mine', p: p.id, x: r2(k.x), z: r2(k.z) });
  }

  orbitContacts(p, el, now) {
    const k = p.kart;
    for (let i = 0; i < SEQ.orbitBalls; i++) {
      const b = orbitBall(k.x, k.y, k.z, el, i);
      for (const e of this.players.values()) {
        if (!e.alive || e.team === p.team) continue;
        if (e.shieldUntil > now) continue;
        if (Math.abs(e.kart.y + 0.6 - b.y) > 2 || !this.poses(e, p, now).some((o) => bodyDist2(o, b) < 2.2 * 2.2)) continue;
        if (!los(k.x, k.y + 0.8, k.z, e.kart.x, e.kart.y + 0.8, e.kart.z)) continue;
        const clash = e.action?.w === 'orbit';
        this.damage(e, MAX_HP, p.id, 'orbit');
        if (clash) {
          this.damage(p, MAX_HP, e.id, 'orbit');
          return;
        }
      }
    }
  }

  // Where a kart is, and where the driver ramming it saw it. Contact counts for either,
  // so what looks like a hit on the attacker's screen is one.
  poses(e, attacker, now) {
    const seen = this.seenKart(e, attacker, now - (attacker.lag || 0));
    return seen === e.kart ? [seen] : [e.kart, seen];
  }

  // A swivelling gun tracks the closest unobstructed enemy in any direction.
  gunTrace(p, rounds) {
    const k = p.kart;
    this.fireAt({ id: p.id, owner: p.id, team: p.team, x: k.x, y: k.y + 1.7, z: k.z }, p.action, rounds, 'minigun');
  }

  // Hits the closest enemy in view of a gun. tally carries the part of a health point left over.
  fireAt(gun, tally, rounds, how) {
    let best = null, bd = GUN.range;
    for (const e of this.players.values()) {
      if (!e.alive || e.team === gun.team || e.awayUntil > Date.now()) continue;
      const d = Math.hypot(e.kart.x - gun.x, e.kart.y + 0.9 - gun.y, e.kart.z - gun.z);
      if (d > bd || !los(gun.x, gun.y, gun.z, e.kart.x, e.kart.y + 0.9, e.kart.z)) continue;
      best = e; bd = d;
    }
    if (!best) return;
    this.events.push({ k: 'tracer', p: gun.id, v: best.id, a: [r2(gun.x), r2(gun.y), r2(gun.z)],
      b: [r2(best.kart.x), r2(best.kart.y + 0.9), r2(best.kart.z)] });
    const due = (tally.rest || 0) + rounds * GUN.power;
    tally.rest = due % 100;
    if (due >= 100) this.damage(best, Math.floor(due / 100), gun.owner, how);
  }

  deploySentry(pr, now) {
    const g = groundAt(pr.x, pr.z, pr.y + 0.5);
    if (g === -Infinity) return;
    this.sentries.push({ id: this.nextId++, owner: pr.owner, team: pr.team, x: pr.x, y: Math.max(g, pr.y - 1) + SENTRY.height, z: pr.z,
      from: now + SENTRY.startMs, expire: now + SENTRY.lifeMs, due: 0 });
    this.events.push({ k: 'deploy', x: r2(pr.x), y: r2(g), z: r2(pr.z) });
  }

  updateSentries(dt, now) {
    for (const s of this.sentries) {
      if (now < s.from) continue;
      s.due += dt * GUN.rate;
      const rounds = Math.floor(s.due);
      // Rounds do not build up while there is nothing to shoot
      s.due -= rounds;
      if (rounds) this.fireAt(s, s, rounds, 'sentry');
    }
    this.sentries = this.sentries.filter((s) => {
      if (now < s.expire) return true;
      this.events.push({ k: 'spark', x: r2(s.x), y: r2(s.y), z: r2(s.z), c: 0 });
      return false;
    });
  }

  // The flare landed: rockets fall on the ground around it, spread over the whole circle.
  // Browsers get every landing spot and time up front, so they can mark and draw them on time.
  callStrike(pr, now) {
    const { radius, rockets, delayMs, ms } = STRIKE, turn = Math.random() * 6.28;
    const order = Array.from({ length: rockets }, (_, i) => i);
    for (let i = rockets - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const drops = [];
    order.forEach((n, i) => {
      const r = (radius - 1.5) * Math.sqrt((n + 0.5) / rockets), a = turn + n * 2.4;
      const x = pr.x + Math.cos(a) * r, z = pr.z + Math.sin(a) * r, y = groundAt(x, z, 200);
      if (y > -Infinity) drops.push([r2(x), r2(y), r2(z), Math.round(now + delayMs + i * ms / (rockets - 1))]);
    });
    this.strikes.push({ x: pr.x, z: pr.z, owner: pr.owner, team: pr.team, drops });
    const y = groundAt(pr.x, pr.z, 200);
    this.events.push({ k: 'strike', x: r2(pr.x), y: r2(y > -Infinity ? y : pr.y), z: r2(pr.z), until: now + delayMs + ms, d: drops });
  }

  updateStrikes(now) {
    for (const s of this.strikes) {
      while (s.drops.length && s.drops[0][3] <= now) {
        const [x, y, z] = s.drops.shift();
        this.explode(x, y + 0.4, z, s.owner, s.team, STRIKE, 'airstrike');
      }
    }
    this.strikes = this.strikes.filter((s) => s.drops.length);
  }

  freeze(t, ms) {
    const now = Date.now();
    if (!t.alive || t.shieldUntil > now || t.awayUntil > now) return;
    t.frozenUntil = now + ms;
    freezeKart(t.kart, ms / 1000);
    t.charge = null;
    if (t.action?.w === 'orbit') this.spend(t); // ice knocks the spikes off
    this.events.push({ k: 'freeze', v: t.id });
    if (!t.bot) this.sendTo(t, { t: 'freeze', d: ms });
  }

  // Resolve lethal contact before ordinary kart separation.
  // A driver's screen showed them running an enemy over. It counts if the two karts were
  // about that close, so a wreck on that screen does not come back to life.
  claimRam(p, id, now) {
    const e = this.players.get(id);
    if (!p.alive || !e?.alive || e.team === p.team || e.shieldUntil > now || e.awayUntil > now || !this.match.live) return;
    const how = p.ram && now - p.ram.at < 350 ? p.ram.how : e.frozenUntil > now ? 'ram' : null;
    if (!how || (how === 'orbit' && e.action?.w === 'orbit')) return;
    const recent = (o) => [o.kart, ...o.trail.filter((s) => now - s.t < MAX_CATCH_UP_MS + (p.view || VIEW_DELAY_MS) + 100)];
    const mine = recent(p).slice(0, 1).concat(p.trail.slice(-RAM_TRAIL));
    const reach = how === 'orbit' ? 2.6 : 1.2;
    const near = recent(e).some((o) => mine.some((k) => Math.abs(k.y - o.y) < 2.2 && bodiesTouch(k, o, reach)));
    if (near && los(p.kart.x, p.kart.y + 0.8, p.kart.z, e.kart.x, e.kart.y + 0.8, e.kart.z)) this.runOver(e, p, how);
  }

  runOver(t, e, how) {
    if (how === 'ram') {
      t.frozenUntil = t.kart.iceT = 0;
      if (!t.bot) this.sendTo(t, { t: 'freeze', d: 0 });
      this.events.push({ k: 'shatter', v: t.id, x: r2(t.kart.x), y: r2(t.kart.y), z: r2(t.kart.z) });
    }
    this.damage(t, MAX_HP, e.id, how);
  }

  updateContacts(now) {
    for (const t of this.players.values()) {
      if (!t.alive || t.shieldUntil > now || t.awayUntil > now) continue;
      for (const e of this.players.values()) {
        if (!e.alive || e.team === t.team) continue;
        const star = e.action?.w === 'shield' && e.shieldUntil > now;
        // Spikes reach past the bodywork, but nobody slips in between them either
        const spiky = e.action?.w === 'orbit' && t.action?.w !== 'orbit';
        if (!star && !spiky && t.frozenUntil <= now) continue;
        // Judged by the bodies, so nose and tail count as soon as they touch
        if (Math.abs(e.kart.y - t.kart.y) > 1.6 || !this.poses(t, e, now).some((o) => bodiesTouch(e.kart, o, 0.3))) continue;
        this.runOver(t, e, star ? 'shield' : spiky ? 'orbit' : 'ram');
        break;
      }
    }
  }

  damage(t, amt, attackerId, how) {
    const now = Date.now();
    if (!t.alive || t.shieldUntil > now || t.awayUntil > now) return;
    if (t.action?.w === 'orbit' && amt < MAX_HP) {
      // A tenth is blocked. Tallied across hits, so health stays a whole number.
      const spared = (t.action.spared || 0) + amt;
      t.action.spared = spared % 10;
      amt -= Math.floor(spared / 10);
    }
    t.hp -= amt;
    if (attackerId && attackerId !== t.id) { t.lastAttacker = attackerId; t.lastAttackT = now; t.hurtBy.set(attackerId, now); }
    this.events.push({ k: 'hit', v: t.id, a: attackerId || 0 });
    if (t.hp <= 0) this.kill(t, this.players.get(attackerId), how);
  }

  knock(t, vx, vy, vz) {
    if (!t.alive || Math.max(t.shieldUntil, t.awayUntil) > Date.now()) return;
    knockKart(t.kart, vx, vy, vz);
    if (!t.bot) {
      this.sendTo(t, { t: 'kb', vx: r2(vx), vy: r2(vy), vz: r2(vz) });
    }
  }

  // shot is the projectile that went off, so browsers that already drew the blast skip it
  explode(x, y, z, ownerId, team, spec, how, target = null, shot = null) {
    const radius = spec.blast;
    if (!spec.silent) this.events.push({ k: 'explode', x: r2(x), y: r2(y), z: r2(z), r: radius, w: how, ...(shot ? shotInfo(shot) : {}) });
    for (const e of this.players.values()) {
      if (!e.alive || e.team === team) continue;
      const dx = e.kart.x - x, dy = e.kart.y + 0.6 - y, dz = e.kart.z - z;
      const gap = spec.fromBody ? Math.max(0, Math.sqrt(bodyDist2(e.kart, { x, z })) - KART_RADIUS) : Math.hypot(dx, dz);
      const rise = Math.abs(dy) / (spec.tall || 1), ey = e.kart.y + 0.6;
      let d = Math.hypot(gap, rise);
      const direct = e === target;
      if (!direct && d <= radius && !los(x, y, z, e.kart.x, ey, e.kart.z)) {
        // A tall blast climbs the wall it hit and spills over the edge, or down it. The bend costs reach.
        if (!spec.tall || !aroundEdge(x, y, z, e.kart.x, ey, e.kart.z)) continue;
        d = gap + rise;
      }
      if (!direct && d > radius) continue;
      const f = Math.min(1, Math.max(0, (d - 2.5) / (radius - 2.5)));
      let damage = direct ? spec.dmg : blastDamage(spec, d);
      // Splash from one volley does not add up: each kart takes the strongest of it
      const dealt = direct ? null : shot?.volley?.dealt;
      if (dealt) {
        const had = dealt.get(e) || 0;
        dealt.set(e, Math.max(had, damage));
        damage = Math.max(0, damage - had);
      }
      const hd = Math.hypot(dx, dz) || 1;
      const kick = (spec.kick ?? (how === 'cannon' ? 2 : 12)) * (1 - f * 0.5);
      this.knock(e, dx / hd * kick, kick * 0.6, dz / hd * kick);
      if (damage) this.damage(e, damage, ownerId, how);
      if (spec.wreck && !e.alive) this.explode(e.kart.x, e.kart.y + 0.6, e.kart.z, ownerId, team, WRECK, how);
    }
  }

  kill(v, attacker, how) {
    if (!v.alive) return;
    const now = Date.now();
    if (!attacker && v.lastAttacker && now - v.lastAttackT < ASSIST_MS) {
      const la = this.players.get(v.lastAttacker);
      if (la && la.team !== v.team) attacker = la;
    }
    const k = v.kart;
    v.alive = false;
    v.hp = 0;
    v.deaths++;
    v.respawnAt = now + RESPAWN_MS;
    this.cancelActions(v);
    v.weapon = null;
    v.ammo = 0;
    v.killedBy = attacker && attacker !== v ? attacker.id : 0; // hunters want revenge
    v.lastAttacker = 0;
    if (attacker && attacker !== v) attacker.kills++;
    for (const [id, t] of v.hurtBy) {
      const helper = this.players.get(id);
      if (helper && helper !== attacker && helper.team !== v.team && now - t < ASSIST_MS) helper.assists++;
    }
    v.hurtBy.clear();
    this.events.push({
      k: 'kill', a: attacker && attacker !== v ? attacker.id : 0, v: v.id, how,
      x: r2(k.x), y: r2(Math.max(k.y, KILL_Y)), z: r2(k.z), ...(v.carrying ? { f: v.carrying } : {}),
    });
    this.flags.drop(v, true);
  }

  updateFlags(now, dt) { this.flags.update(now, dt); }

  // ---------- simulation ----------

  updateBoxes(now) {
    for (const b of this.boxes) {
      if (!b.active) { if (now >= b.t) b.active = true; continue; }
      for (const p of this.players.values()) {
        if (!p.alive || p.weapon || p.carrying) continue;
        if (dist2(p.kart, b) > 2.7 * 2.7 || Math.abs(p.kart.y - b.y) > 2.5) continue;
        const pool = this.itemPool;
        let r = Math.random() * pool.reduce((s, w) => s + WEAPONS[w].weight, 0);
        let w = pool[0];
        for (const n of pool) { r -= WEAPONS[n].weight; if (r <= 0) { w = n; break; } }
        this.giveWeapon(p, w, now);
        b.active = false;
        b.t = now + BOX_RESPAWN_MS;
        this.events.push({ k: 'box', p: p.id, w });
        break;
      }
    }
  }

  giveWeapon(p, w, now = Date.now()) {
    p.kart.orbitT = p.kart.starT = 0;
    p.weapon = w;
    p.ammo = WEAPONS[w].count;
    p.pickupId++;
    p.charge = null;
    p.action = null;
    p.cdUntil = now;
  }

  // Where a shooter saw this kart: people see others slightly late, bots do not.
  seenKart(e, shooter, when) {
    if (!shooter || shooter.bot || !e.trail?.length) return e.kart;
    const at = when - (shooter.view || VIEW_DELAY_MS);
    let i = e.trail.length - 1;
    while (i > 0 && e.trail[i].t > at) i--;
    const a = e.trail[i], b = e.trail[i + 1] || a;
    const f = b.t > a.t ? Math.min(1, Math.max(0, (at - a.t) / (b.t - a.t))) : 0;
    const turn = Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw));
    const seen = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f, yaw: a.yaw + turn * f };
    return dist2(seen, e.kart) > 36 ? e.kart : seen; // moved by a respawn, not by driving
  }

  // Move one projectile and resolve what it hits. Returns true once it is gone.
  // when is the moment being simulated, earlier than now while a shot catches up.
  stepShot(pr, dt, now, when) {
    const d = PROJ[pr.kind];
    const boom = (x, y, z, target) => this.explode(x, y, z, pr.owner, pr.team, d, pr.how, target, pr);
    if (pr.stuck) {
      const sets = (k) => {
        const gap = Math.sqrt(bodyDist2(k, pr)) - KART_RADIUS;
        const leaving = (k.vx * (k.x - pr.x) + k.vz * (k.z - pr.z)) / (Math.hypot(k.x - pr.x, k.z - pr.z) || 1) > 3;
        return (when >= pr.liveAt && gap < STICKY.near) || (leaving && gap < STICKY.reach);
      };
      const near = [...this.players.values()].some((e) => e.alive && e.team !== pr.team && e.shieldUntil <= now && e.awayUntil <= now
        && Math.abs(e.kart.y - pr.y) < 2 && sets(e.kart) && los(pr.x, pr.y + 0.5, pr.z, e.kart.x, e.kart.y + 0.8, e.kart.z));
      if (when < pr.fuseAt && !near) return false;
      boom(pr.x, pr.y, pr.z);
      return true;
    }
    // Swept movement in short steps so fast or small shots cannot skip thin walls
    const time = Math.min(dt, pr.life);
    const n = Math.max(1, Math.ceil(Math.hypot(pr.vx, pr.vy, pr.vz) * time / 0.3));
    const h = time / n;
    const shooter = this.players.get(pr.owner), seen = new Map();
    const ended = (x, y, z, c) => this.events.push({ k: 'spark', x: r2(x), y: r2(y), z: r2(z), c, ...shotInfo(pr) });
    for (let i = 0; i < n; i++) {
      const px = pr.x, py = pr.y, pz = pr.z;
      flyShot(pr, pr.kind, h);
      pr.life -= h;
      pr.arm -= h;

      let target = null;
      if (d.r > 0 && pr.arm <= 0) {
        for (const e of this.players.values()) {
          if (!e.alive || e.team === pr.team || e.awayUntil > now) continue;
          const k = seen.get(e) || seen.set(e, this.seenKart(e, shooter, when)).get(e);
          if (bodyDist2(k, pr) < d.r * d.r && Math.abs(k.y + 0.6 - pr.y) < 1.8) { target = e; break; }
        }
      }
      const hitWorld = d.through ? false : d.grav ? hitsTerrain(pr, py) : solidAt(pr.x, pr.y, pr.z);
      if (hitWorld) target = null;
      if (!target && !hitWorld) {
        if (pr.life >= 1e-8 && pr.y >= KILL_Y) continue;
        // Snowballs break up at the end of their flight
        if (pr.kind === 'frost') ended(pr.x, pr.y, pr.z, 1);
        if (pr.kind === 'airstrike') { ended(pr.x, pr.y, pr.z, 0); this.callStrike(pr, now); }
        return true;
      }
      if (d.stick && hitWorld) {
        // It stays where it hit, on the ground or up on a wall
        Object.assign(pr, { x: px, y: py, z: pz, vx: 0, vy: 0, vz: 0, stuck: true, fuseAt: when + STICKY.quietMs + STICKY.fuseMs, liveAt: when + STICKY.armMs });
        this.events.push({ k: 'stick', x: r2(px), y: r2(py), z: r2(pz) });
        return false;
      }
      if (pr.kind === 'sentry') {
        pr.x = px; pr.y = py; pr.z = pz;
        this.deploySentry(pr, now);
        return true;
      }
      if (d.blast) {
        if (hitWorld) boom(px, py, pz);
        else boom(pr.x, pr.y, pr.z, target);
      } else {
        ended(pr.x, pr.y, pr.z, pr.kind === 'frost' ? 1 : 0);
        if (target) {
          this.damage(target, d.dmg, pr.owner, pr.how);
          if (d.freeze) this.freeze(target, d.freeze);
        }
      }
      return true;
    }
    return false;
  }

  updateProjectiles(dt, now) {
    const shots = this.projectiles;
    this.projectiles = [];
    for (const pr of shots) if (!this.stepShot(pr, dt, now, now)) this.projectiles.push(pr);

    const keepM = [];
    for (const m of this.mines) {
      if (now > m.expire) { this.events.push({ k: 'explode', x: r2(m.x), y: r2(m.y), z: r2(m.z), r: 1.5 }); continue; }
      let hit = null;
      if (now >= m.armAt) {
        for (const e of this.players.values()) {
          if (!e.alive || e.team === m.team || e.awayUntil > now) continue;
          if (m.decoy && e.action?.w === 'shield') continue; // stars pass through without setting it off
          // A fake box triggers where a real one would be collected, a mine when the kart touches it
          const near = m.decoy ? dist2(e.kart, m) < 2.7 ** 2 : bodyDist2(e.kart, m) < (KART_RADIUS + MINE.r) ** 2;
          if (near && Math.abs(e.kart.y - m.y) < 1.6) { hit = e; break; }
        }
      }
      if (hit) this.explode(m.x, m.y + 0.5, m.z, m.owner, m.team, m.decoy ? DECOY : MINE, m.decoy ? 'decoy' : 'mine', hit);
      else keepM.push(m);
    }
    this.mines = keepM;
  }

  occupied() {
    return this.watchers.size > 0 || [...this.players.values()].some((p) => !p.bot);
  }

  tick() {
    const began = performance.now();
    this.step();
    this.stepMs += (performance.now() - began - this.stepMs) * LOAD_FOLLOW;
  }

  step() {
    const now = Date.now(), dt = this.advanceClock(now);
    this.ticks++;
    // Nobody connected: hold the match at a fresh state instead of simulating bots for nobody
    if (!this.alwaysRun && !this.occupied()) {
      if (this.score.red || this.score.blue || now - this.startT > 5000) this.resetMatch();
      this.events = [];
      return;
    }
    this.match.advance(now);
    const playing = this.match.live;
    if (playing) for (const t of TEAMS) this.plans[t].update(now);

    const all = [...this.players.values()];
    this.moveKarts(all, now, playing);
    for (const p of all) {
      if (!p.alive && playing && now >= p.respawnAt) this.spawn(p);
      if (p.alive && p.kart.y < KILL_Y) this.kill(p, null, 'fell');
      if (p.alive && blocked(p.kart.x, p.kart.z, p.kart.y) && p.kart.y < -3) this.kill(p, null, 'fell');
    }
    for (const p of all) this.remember(p);

    if (playing) {
      for (const p of all) if (p.fires.length) this.flushFires(p, now);
      this.updateActions(now);
      this.updateProjectiles(dt, now);
      this.updateSentries(dt, now);
      this.updateStrikes(now);
      if (this.match.scoring) this.updateFlags(now, dt);
      this.match.judge(now);
      if (this.match.live) this.updateBoxes(now);
    } else this.flags.settle(now);

    // Browsers hear about the ticks in between with the next update
    if (this.ticks % SNAPSHOT_EVERY) return;
    this.broadcastSnapshot(now);
    if (now - this.lastRoster > ROSTER_MS) this.sendRoster();
  }

  // Timers fire unevenly (15 ms apart on Windows) but every tick moves the karts equally far.
  // This even clock follows the real one slowly, so positions and their times always agree.
  // Returns the seconds it moved on by.
  advanceClock(now) {
    const last = this.clock || now - TICK_MS, next = last + TICK_MS;
    this.clock = Math.abs(now - next) > CLOCK_JUMP_MS ? now : next + (now - next) * CLOCK_FOLLOW;
    return Math.max(0, Math.min(LONGEST_TICK_MS, this.clock - last)) / 1000;
  }

  // One step for every kart, then what touching each other does to them.
  moveKarts(all, now, playing) {
    const drivers = all.filter((p) => p.alive).map((p) => [p, this.inputFor(p, now, playing)]);
    for (const [p, input] of drivers) if (p.alive) stepKart(p.kart, input, STEP);
    // Measure the incoming ram before collision response removes the impact speed.
    if (playing) this.updateContacts(now);
    const alive = all.filter((p) => p.alive), driver = new Map(alive.map((p) => [p.kart, p]));
    const bumps = (a, b) => driver.get(a).team === driver.get(b).team || !(ramming(a) || ramming(b));
    collideAll(alive.map((p) => p.kart), bumps, STEP);
  }

  // What steers a kart in this tick. Nobody drives outside a match or on ice.
  inputFor(p, now, playing) {
    const driving = playing && p.frozenUntil <= now;
    const input = p.bot ? this.botInput(p, now, driving) : this.nextCommand(p, now);
    return (driving && input) || STILL;
  }

  // A bot decides on every few ticks and holds the wheel where it left it in between.
  // Their turns are spread out, so they do not all think in the same tick.
  botInput(p, now, driving) {
    if (!driving) p.held = null;
    else if ((this.ticks + p.id) % BOT_THINK_EVERY === 0) p.held = p.brain.update(BOT_STEP, now);
    return p.held;
  }

  // Takes a driver's next command off the queue. Returns the one to drive by, if there is one.
  nextCommand(p, now) {
    // A late command was already covered by repeating the one before it. Skip it,
    // or every network hiccup would leave the kart that much further behind.
    while (p.owed > 0 && p.controls.length > 1) { p.ack = p.controls.shift().s; p.owed--; }
    if (p.controls.length) {
      p.held = p.controls.shift();
      p.ack = p.held.s;
      return p.held;
    }
    // Repeat the last one for a while. The driver is told, and does not run it again.
    const recent = p.held && now - p.held.time < INPUT_HOLD_MS;
    p.owed = recent ? Math.min(OWED_MAX, p.owed + 1) : 0;
    return recent ? p.held : null;
  }

  // Where the kart is now, kept for a while to judge shots by what their shooter saw.
  remember(p) {
    const { x, y, z, yaw } = p.kart;
    p.trail.push({ t: this.clock, x, y, z, yaw });
    if (p.trail.length > TRAIL) p.trail.shift();
  }

  // ---------- networking ----------

  sendTo(p, msg) {
    if (p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(msg));
  }

  broadcast(msg) {
    const s = JSON.stringify(msg);
    for (const p of this.players.values()) if (p.ws && p.ws.readyState === 1) p.ws.send(s);
    for (const ws of this.watchers) if (ws.readyState === 1) ws.send(s);
  }

  sendRoster() {
    this.lastRoster = Date.now();
    this.broadcast({
      t: 'roster',
      list: [...this.players.values()].map((p) => ({
        id: p.id, name: p.name, team: p.team, bot: p.bot, st: p.brain?.style.label, k: p.kills, d: p.deaths, c: p.caps, r: p.returns, as: p.assists,
      })),
    });
  }

  broadcastSnapshot(now) {
    const ps = [];
    for (const p of this.players.values()) {
      const k = p.kart;
      const orbit = p.action && p.action.w === 'orbit';
      const fl = (p.alive ? 1 : 0) | (p.shieldUntil > now ? 2 : 0)
        | (k.boostT > 0 ? 4 : 0) | (p.carrying ? 8 : 0)
        | (p.frozenUntil > now ? 16 : 0) | (orbit ? 32 : 0) | (p.charge ? 64 : 0) | (p.action ? 128 : 0);
      ps.push([p.id, r2(k.x), r2(k.y), r2(k.z), Math.round(k.yaw * 1000) / 1000, Math.max(0, Math.ceil(p.hp)), fl,
        p.weapon ? WEAPON_LIST.indexOf(p.weapon) + 1 : 0, p.ammo,
        p.alive ? 0 : Math.max(0, Math.ceil((p.respawnAt - now) / 1000)),
        p.pickupId, orbit ? now - p.action.t0 : 0]);
    }
    const snapshot = {
      t: 's', st: r2(this.clock), ph: PHASES.indexOf(this.phase), w: this.match.winner, tl: this.match.timeLeft(now),
      sc: [this.score.red, this.score.blue],
      p: ps,
      f: TEAMS.map((t) => { const f = this.flags[t]; return [FLAG_STATES.indexOf(f.state), r2(f.x), r2(f.y), r2(f.z), f.carrier, this.flags.returnsIn(t, now)]; }),
      b: this.boxes.map((b) => (b.active ? 1 : 0)).join(''),
      r: this.projectiles.map((r) => [r.id, PROJ_KINDS.indexOf(r.kind), r2(r.x), r2(r.y), r2(r.z), r2(r.vx), r2(r.vy), r2(r.vz), r.stuck ? 1 : 0, r.team === 'red' ? 0 : 1, r.owner, r.tag, r.arm > 0 ? 1 : 0, ...(r.from ? [r.from] : [])]),
      m: this.mines.map((m) => [m.id, r2(m.x), r2(m.y), r2(m.z), m.team === 'red' ? 0 : 1, now >= m.armAt ? 1 : 0, m.decoy ? 1 : 0]),
      g: this.sentries.map((s) => [s.id, r2(s.x), r2(s.y), r2(s.z), s.team === 'red' ? 0 : 1]),
      e: this.events,
    };
    // Encode the shared part once, then add each driver's own state to it
    const text = JSON.stringify(snapshot);
    for (const p of this.players.values()) {
      if (p.bot || p.ws?.readyState !== 1) continue;
      if (this.congested(p.ws)) continue;
      const self = { q: p.spawnSeq, ack: p.ack, gives: p.gives || 0, owed: p.owed || 0, kart: p.kart, frozen: Math.max(0, p.frozenUntil - now) };
      p.ws.send(`${this.caughtUp(p.ws, snapshot, text).slice(0, -1)},"self":${JSON.stringify(self)}}`);
    }
    if (this.watchers.size) {
      for (const ws of this.watchers) if (ws.readyState === 1 && !this.congested(ws)) ws.send(this.caughtUp(ws, snapshot, text));
    }
    this.events = [];
    for (const r of this.projectiles) r.from = null;
  }

  // A connection that cannot keep up would get older and older positions. Skip some
  // updates for it instead, but keep what happened in them.
  congested(ws) {
    if (!(ws.bufferedAmount > 32 * 1024)) return false;
    const kept = this.missed.get(ws) || [];
    if (kept.length < 500) kept.push(...this.events);
    this.missed.set(ws, kept);
    return true;
  }

  caughtUp(ws, snapshot, text) {
    const kept = this.missed.get(ws);
    if (!kept) return text;
    this.missed.delete(ws);
    return JSON.stringify({ ...snapshot, e: [...kept, ...snapshot.e] });
  }
}
