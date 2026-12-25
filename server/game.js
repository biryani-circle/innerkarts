import { BUILD } from './build.js';
import { cleanLook, presetLook, PRESETS, EMOTES, EMOTE_MS } from '../shared/garage.js';
import {
  ARENA, TEAMS, spawns, boxSpots, groundAt, blocked, solidAt, KILL_Y,
} from '../shared/map.js';
import { newKart, stepKart, collideKarts, freezeKart, knockKart, punchKart, punchSpin, passPunch, onRamp, crashDamage, ramming } from '../shared/physics.js';
import { FLAG_STATES, PHASES } from '../shared/ctf.js';
import { FlagManager } from './flags.js';
import { Match } from './match.js';
import { isSuperUser } from './super.js';
import { isSuperName } from '../shared/setup.js';
import { bodyDist2, bodiesTouch, KART_RADIUS } from '../shared/surfaces.js';
import {
  WEAPONS, WEAPON_LIST, PROJ, PROJ_KINDS, SEQ, MINE, DECOY, WRECK, STICKY, LETHAL, TRIP, TRAP_ARM_MS, SENTRY, GUN, STRIKE, MAX_HP, VIEW_DELAY_MS, MAX_VIEW_DELAY_MS, MAX_CATCH_UP_MS, shotLaunch, advanceProjectile, hitsTerrain, settle, sentrySpot, blastDamage, chargePower, ballLaunch, volleyPower, flyShot, lobLaunch, orbitBall, SLASH, slashKart, slashHits, FIRE, inFire, fireRadius, burnRate, PUNCH, gloveAt, punchHits, KART_LENGTH,
} from '../shared/weapons.js';
import { HITS, rollMix, SMALL_STRIKE, SMALL_FIRE, FREEZE_BURST, PUNCH_BURST, OPENS, ICE_POOL, FREEZE_RAY, LOOSE_MINES, MIX_NUKE, NUKE_CORE, BURST_SENTRY_MS, MIXES, mixOf } from '../shared/mixes.js';
import { BotBrain, DUMMIES, TeamPlan, BOT_LEVELS, pickStyle } from './bots.js';

export { WEAPONS, WEAPON_LIST };

const BOT_NAMES = ['Nimbus', 'Zephyr', 'Cirrus', 'Gusty', 'Squall', 'Mistral', 'Comet', 'Bolt',
  'Sirocco', 'Tempest', 'Drizzle', 'Haze', 'Stratus', 'Vortex', 'Breeze', 'Thunder',
  'Cumulus', 'Typhoon', 'Monsoon', 'Flurry', 'Blizzard', 'Cyclone', 'Aurora', 'Ember', 'Frosty', 'Rumble', 'Dusty', 'Hailey',
  'Misty', 'Sunny', 'Twister', 'Chinook', 'Solstice', 'Rainy', 'Eclipse', 'Glacier'];

const RESPAWN_MS = 3000;
const SPAWN_GUARD_MS = 2500;
const MAX_DUMMIES = 8; // per super user, the oldest makes way
const ASSIST_MS = 6000; // damage this recent earns credit for a wreck
const BOX_RESPAWN_MS = 7000;
const TICK_MS = 1000 / 30;
// Positions kept for judging shots: the longest catch-up plus the view delay
const TRAIL = Math.ceil((MAX_CATCH_UP_MS + MAX_VIEW_DELAY_MS) / TICK_MS) + 2;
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
function aroundEdge(x, y, z, tx, ty, tz, least = STOREY) {
  if (y > ty) [x, y, z, tx, ty, tz] = [tx, ty, tz, x, y, z]; // the same way back
  if (ty - y < least) return false;
  const d = Math.hypot(tx - x, tz - z) || 1, ox = (x - tx) / d * OVERHANG, oz = (z - tz) / d * OVERHANG;
  for (const [bx, bz] of [[x, z], [x + ox, z + oz]]) for (const top of [ty, ty + RAIL]) {
    if (los(x, y, z, bx, y, bz) && los(bx, y, bz, bx, top, bz) && los(bx, top, bz, tx, top, tz) && los(tx, top, tz, tx, ty, tz)) return true;
  }
  return false;
}

// Which shot an impact belongs to. If it hit before anyone was told about it, also where it
// came from, so other players still see it fly.
const side = (team) => team === 'red' ? 0 : 1; // tm in events, which decides their color on each screen
// fx: a mixed shot, whose own blast must not be drawn
const shotInfo = (s) => ({ i: s.id, o: s.owner, n: s.tag, tm: side(s.team), ...(s.fx ? { fx: HITS.indexOf(s.fx) + 1 } : {}), ...(s.from ? { a: s.from, ki: PROJ_KINDS.indexOf(s.kind) } : {}) });

const KART_HEIGHT = 2.2;
// How far a kart is from a blast at p, along the ground and in height. round: a true sphere around p,
// measured to the nearest point of the whole kart, from its wheels to the driver's head.
const blastReach = (spec, p, k) => {
  const up = p.y - k.y;
  return [
    spec.fromBody ? Math.max(0, Math.sqrt(bodyDist2(k, p)) - KART_RADIUS) : Math.hypot(k.x - p.x, k.z - p.z),
    (spec.round ? Math.max(0, -up, up - KART_HEIGHT) : Math.abs(up - 0.6)) / (spec.tall || 1),
  ];
};
// Does it reach a kart from where it stuck? Past a bump in the ground and around the edge of a platform
// it does, through a wall, a floor or a roof it does not.
const stuckSees = (p, k) => los(p.x, p.y, p.z, k.x, k.y + 0.6, k.z) || los(p.x, p.y + 0.5, p.z, k.x, k.y + 0.8, k.z)
  || aroundEdge(p.x, p.y, p.z, k.x, k.y + 0.6, k.z, 0);

export class Game {
  constructor({ teamSize = 4, capLimit = 10, matchSeconds = 0, bots = true, botCount = null, botLevel = 'normal', botStyles = null, alwaysRun = false, items = null, random = false,
    countdownSeconds = 0, overtimeSeconds = 120, flagReturnSeconds = 20 } = {}) {
    this.alwaysRun = alwaysRun;
    this.random = random; // the Randomizer: every pickup gets a mix
    // Optional restricted drop pool for calibration sessions
    this.itemPool = items && items.length ? items.filter((w) => WEAPON_LIST.includes(w)) : WEAPON_LIST;
    if (!this.itemPool.length) this.itemPool = WEAPON_LIST;
    this.teamSize = teamSize;
    this.capLimit = capLimit;
    this.botsEnabled = bots;
    this.botCount = botCount; // exact number of bots, or null to fill both teams up to teamSize
    this.botStyles = botStyles?.length ? botStyles : null; // the kinds of bots that may join, or null for all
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
    this.missed = new WeakMap(); // connection -> events it still has to get
    this.stepMs = 0; // how long a tick takes to work out, on average
    this.lastRoster = 0;
    this.flags = new FlagManager(this, flagReturnSeconds * 1000);
    this.match = new Match(this, { matchMs: matchSeconds * 1000 || Infinity, overtimeMs: overtimeSeconds * 1000, countdownMs: countdownSeconds * 1000 });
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
      weapon: null, mix: null, using: null, ammo: 0, pickupId: 0, lastSeq: -1, cdUntil: 0, charge: null, action: null,
      shieldUntil: 0, guarded: false, frozenUntil: 0, awayUntil: 0, bladeUntil: 0,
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
    this.sendTo(p, { t: 'welcome', arena: ARENA, build: BUILD, id: p.id, team, capLimit: this.capLimit, su: p.superUser, random: this.random });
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
    if (this.botsKicked === id) this.botsKicked = 0; // whoever kicked them has left
    for (const d of [...this.players.values()]) if (d.dummy === id) this.removePlayer(d.id, true);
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

  // Debugging: an enemy half a kart length in front of the super user. kind: see DUMMIES.
  // It never shoots, but takes hits, slides and falls like any kart. A wreck is not replaced.
  spawnDummy(p, now, kind = 'still') {
    if (!Object.hasOwn(DUMMIES, kind)) return;
    if (!p.alive || !this.match.live) return;
    const k = p.kart, sx = Math.sin(k.yaw), sz = Math.cos(k.yaw), players = [...this.players.values()];
    // Right in front, or just past whoever is there already
    let spot = null;
    for (let n = 0; n < 4 && !spot; n++) {
      const d = (1.5 + 1.25 * n) * KART_LENGTH, x = k.x + sx * d, z = k.z + sz * d, y = groundAt(x, z, k.y + 3);
      if (y === -Infinity || k.y - y > 4 || blocked(x, z, y, k.yaw) || !los(k.x, k.y + 0.9, k.z, x, y + 0.9, z)) break;
      if (!players.some((o) => o.alive && o !== p && dist2(o.kart, { x, z }) < 16 && Math.abs(o.kart.y - y) < 2)) spot = { x, y, z };
    }
    if (!spot) {
      this.sendTo(p, { t: 'noroom' });
      return;
    }
    const mine = players.filter((o) => o.dummy === p.id);
    if (mine.length >= MAX_DUMMIES) this.removePlayer(mine[0].id, true);
    const e = this.makePlayer(DUMMIES[kind].name, other(p.team), true);
    e.dummy = p.id;
    e.look = presetLook(Object.keys(PRESETS)[0]);
    this.players.set(e.id, e);
    this.sendLooks(null, e);
    this.spawn(e);
    e.kart = newKart(spot.x, spot.y, spot.z, k.yaw);
    e.shieldUntil = 0; // can be hit at once
    e.guarded = false;
    e.brain = DUMMIES[kind].brain(this, e, p);
    this.sendRoster();
  }

  // Debugging, on and off: every bot goes, spawned enemies too, and stays away. The next time the usual ones return.
  kickBots(p) {
    this.botsKicked = this.botsKicked ? 0 : p.id;
    if (this.botsKicked) for (const b of [...this.players.values()]) if (b.bot) this.removePlayer(b.id, true);
    this.balanceBots();
    this.sendRoster();
    this.sendTo(p, { t: 'bots', kicked: !!this.botsKicked });
  }

  botsWanted() {
    const humans = { red: 0, blue: 0 };
    for (const p of this.players.values()) if (!p.bot) humans[p.team]++;
    const want = { red: 0, blue: 0 };
    if (!this.botsEnabled || this.botsKicked) return want;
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
      const members = [...this.players.values()].filter((p) => p.team === team && !p.dummy);
      const want = wanted[team];
      // Remove from the end, so a bot holding the flag goes last
      const bots = members.filter((p) => p.bot).sort((a, b) => !!b.carrying - !!a.carrying);
      while (bots.length > want) this.removePlayer(bots.pop().id, true);
      while (bots.length < want) {
        const used = new Set([...this.players.values()].map((p) => p.name));
        const name = BOT_NAMES.find((n) => !used.has(n)) || 'Bot' + this.nextId;
        const b = this.makePlayer(name, team, true);
        b.brain = new BotBrain(this, b, this.levels[team], pickStyle(bots.map((o) => o.brain.style.name), this.botStyles));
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
    // Every spot is taken in a big game: line up on open, level ground around them
    if (bestD < 9) {
      const level = (x, z, y) => groundAt(x, z, y + 1) === y;
      let near = Infinity;
      for (const s of spawns[p.team]) for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) {
        const x = s.x + i * 3, z = s.z + j * 3, far = i * i + j * j;
        if (far >= near || blocked(x, z, s.y, s.yaw) || alive.some((o) => dist2(o.kart, { x, z }) < 9)) continue;
        if (![[0, 0], [2.5, 0], [-2.5, 0], [0, 2.5], [0, -2.5]].every(([a, b]) => level(x + a, z + b, s.y))) continue;
        near = far;
        best = { ...s, x, z };
      }
    }
    p.kart = newKart(best.x, best.y, best.z, best.yaw);
    p.trail = [];
    p.hp = MAX_HP;
    p.alive = true;
    this.cancelActions(p);
    p.weapon = null;
    p.ammo = 0;
    p.awayUntil = p.bladeUntil = 0;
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
    if (p.bot) p.brain?.reset();
    else this.sendTo(p, { t: 'respawn', x: best.x, y: best.y, z: best.z, yaw: best.yaw, seq: p.spawnSeq });
  }

  onMessage(p, m) {
    const now = Date.now();
    switch (m.t) {
      case 'input': {
        if (!p.alive || m.q !== p.spawnSeq) return;
        if (!Number.isSafeInteger(m.s) || m.s <= p.lastInput ||
            !Number.isFinite(m.throttle) || !Number.isFinite(m.steer)) return;
        p.lastInput = m.s;
        const axis = x => Math.max(-1, Math.min(1, x));
        p.controls.push({ s: m.s, time: now, throttle: axis(m.throttle), steer: axis(m.steer) });
        // Commands describe intent only. Backlogs cannot buy extra simulation time.
        if (p.controls.length > 6) { p.controls.shift(); p.owed = Math.max(0, p.owed - 1); }
        break;
      }
      // Fire edges: d = 1 press, 0 release; s = fire sequence; w = pickup id; c = cancel.
      // i = last drive command sent before it, v = the server time on the driver's screen.
      case 'fire': {
        if (!Number.isInteger(m.s) || m.s <= p.lastSeq) return;
        p.lastSeq = m.s;
        // Shoot from the pose the driver saw: wait until the commands sent before it have run
        if (p.fires.length < 32) p.fires.push({ ...m, until: now + 250 });
        else if (m.d === 1) this.refuse(p, m.s);
        this.flushFires(p, now);
        break;
      }
      case 'ping': // the super user's stats
        if (p.superUser && Number.isFinite(m.c)) this.sendTo(p, { t: 'pong', c: m.c, ms: r2(this.stepMs) });
        break;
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
        p.fires.push({ t: 'give', w: m.w, x: m.x, i: m.i, until: now + 250 });
        this.flushFires(p, now);
        break;
      case 'dummy': // in line with the drive commands, so it appears where the driver saw the empty spot
        if (!p.superUser || p.fires.length >= 64) return;
        p.fires.push({ t: 'dummy', k: m.k, i: m.i, until: now + 250 });
        this.flushFires(p, now);
        break;
      case 'bots': if (p.superUser) this.kickBots(p); break;
      case 'reset': if (p.alive && this.match.live) this.kill(p, null, 'reset'); break;
    }
  }

  // x: the mix, null for none. Left out, the game decides as for a loot box.
  give(p, w, now, x) {
    p.gives = (p.gives || 0) + 1;
    if (!p.alive || p.carrying || !this.match.live || p.frozenUntil > now || !WEAPON_LIST.includes(w)) return;
    this.cancelActions(p);
    this.giveWeapon(p, w, now, x === undefined ? undefined : mixOf(w, x));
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
    if (m.d === 1) this.press(p, m.s);
    else this.release(p, !!m.c, m.h);
  }

  flushFires(p, now) {
    while (p.fires.length) {
      const m = p.fires[0];
      // Wait for the drive commands before it, unless they never came
      if (Number.isSafeInteger(m.i) && m.i > p.ack && m.i <= p.lastInput && now < m.until) return;
      // Rounds of the last press still leaving the kart. Another weapon waits for them.
      if (m.t === 'give' && ['burst', 'cannon', 'mine'].includes(p.action?.w)) return;
      p.fires.shift();
      if (m.t === 'give') this.give(p, m.w, now, m.x);
      else if (m.t === 'dummy') this.spawnDummy(p, now, m.k);
      else this.fire(p, m, now);
    }
  }

  // ---------- match ----------

  resetMatch() {
    const now = Date.now();
    for (const p of [...this.players.values()]) if (p.dummy) this.removePlayer(p.id, true);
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
    this.fires = []; // burning ground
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
    p.weapon = p.mix = null;
    p.ammo = 0;
    p.charge = null;
    p.action = null;
  }

  cancelActions(p) {
    p.glove = null;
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
  press(p, seq = 0) {
    const now = Date.now();
    if (!this.canUse(p, now)) { this.refuse(p, seq); return; }
    this.dropGuard(p);
    p.shotSeq = seq;
    p.shotN = 0;
    const w = p.weapon, def = WEAPONS[w], mix = p.using = p.mix; // using: the mix of what it fires, also once the weapon is spent
    const k = p.kart;
    const shoot = () => this.events.push({ k: 'shoot', w, p: p.id, x: r2(k.x), z: r2(k.z) });

    if (def.family === 'lob') {
      p.charge = { t0: now - p.lag };
      this.events.push({ k: 'charge', p: p.id });
      return;
    }
    if (def.family === 'seq') {
      // The gun spins up from the moment the driver pressed
      p.action = { w, t0: w === 'minigun' ? now - Math.min(p.lag, SEQ.minigunStartup) : now, next: now, i: 0, mix };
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
      this.dropMine(p, now, true, mix?.open);
      this.spend(p);
      return;
    }
    if (w === 'powerpunch') {
      this.spend(p);
      this.punch(p, now);
      return;
    }
    if (w === 'slash') {
      this.spend(p);
      this.slash(p, now);
      const cuts = (p.cuts || 0) + 1, left = (mix?.times ?? 1) - cuts;
      if (left > 0 && p.alive) { // a new pickup as far as the browser is concerned
        this.giveWeapon(p, w, now, mix);
        p.cuts = cuts;
        p.ammo = left;
        p.cdUntil = p.awayUntil;
      }
      return;
    }
    shoot();
    this.spend(p);
    this.spawnShots(p, w);
  }

  // held: how long the driver's own browser says it was, in seconds. Used unless it is far off, since
  // the time between two messages wobbles.
  release(p, cancel = false, held) {
    if (!p.charge) {
      if (!cancel && p.weapon && !p.action) this.refuse(p, p.shotSeq); // ice or a flag ended the aiming first
      return;
    }
    if (cancel || !p.alive || !this.match.live) { p.charge = null; return; }
    const own = Math.max(0, Date.now() - p.lag - p.charge.t0) / 1000;
    this.throwLob(p, Number.isFinite(held) && Math.abs(held - own) < 0.2 ? held : own);
  }

  throwLob(p, heldS) {
    const now = Date.now();
    const w = p.weapon, k = p.kart;
    const power = chargePower(heldS, w);
    p.charge = null;
    if (p.using?.carpet) { // from the near end to the far one
      this.events.push({ k: 'shoot', w: 'airstrike', p: p.id, x: r2(k.x), z: r2(k.z) });
      this.spend(p);
      for (let i = 0, n = p.using.carpet; i < n; i++) {
        const s = lobLaunch(k, volleyPower(power, n - 1 - i), 'cannon');
        this.callStrike({ x: s.x + s.vx * s.time, y: k.y, z: s.z + s.vz * s.time, vx: s.vx, vz: s.vz, owner: p.id, team: p.team }, now, { ...SMALL_STRIKE, delayMs: 500 + i * 300 });
      }
      return;
    }
    if (w === 'cannon') {
      p.action = { w, t0: now, next: now, i: 0, power, mix: p.using, volley: { dealt: new Map() } };
      return;
    }
    this.events.push({ k: 'shoot', w, p: p.id, x: r2(k.x), z: r2(k.z) });
    const s = lobLaunch(k, power, w);
    // Everyone is warned about the zone before the first rocket falls
    if (w === 'airstrike') this.events.push({ k: 'zone', p: p.id, tm: side(p.team), x: r2(s.x + s.vx * s.time), z: r2(s.z + s.vz * s.time), until: Math.round(now - (p.lag || 0) + s.time * 1000) + STRIKE.delayMs + STRIKE.ms });
    this.spend(p);
    this.spawnProj(p, w, s.x, s.y, s.z, s.vx, s.vy, s.vz, null, s.arm, w === 'airstrike' ? s.time : undefined);
  }

  slash(p, now) {
    const path = slashKart(p.kart);
    p.awayUntil = now + SLASH.awayMs; // nothing touches it until it is back
    p.bladeUntil = p.awayUntil + SLASH.guardMs; // and spikes lose to the blade for a moment longer
    this.events.push({ k: 'slash', p: p.id, d: path.filter((_, i) => i % 5 === 0 || i === path.length - 1).map((at) => at.map(r2)) });
    for (const e of this.players.values()) {
      if (!e.alive || e.team === p.team) continue;
      const spiky = e.action?.w === 'orbit', poses = this.poses(e, p, now);
      if (poses.some((o) => slashHits(path, o))) this.damage(e, MAX_HP, p.id, 'slash');
      if (spiky && !e.alive && p.alive && this.onTop(p.kart, poses.at(-1))) this.impale(p, e); // as the driver saw it
    }
    for (const pr of this.projectiles) this.shakeOff(p, pr, now);
  }

  // A straight shot that was already on its way when a driver slashed has lost them: once they are back it
  // flies past from behind, instead of catching up along the very line they took.
  // fired: when the shooter let go of it
  shakeOff(p, pr, fired) {
    if (p.team === pr.team || pr.stuck || PROJ[pr.kind].grav || fired > p.awayUntil) return;
    const k = p.kart;
    if ((pr.x - k.x) * pr.vx + (pr.z - k.z) * pr.vz < 0 && (pr.x - k.x) * Math.sin(k.yaw) + (pr.z - k.z) * Math.cos(k.yaw) < 0) (pr.lost ||= new Set()).add(p.id);
  }

  // The driver has pressed a Sonic Slash that waits for the drive commands before it. It is already gone.
  leaving(p) { return p.weapon === 'slash' && p.fires?.length > 0 && p.fires.some((m) => m.d === 1 && m.w === p.pickupId) && this.canUse(p, Date.now()); }

  // Everyone right in front goes flying. Only the fall can wreck them.
  punch(p, now) {
    p.glove = { t0: now, ms: 0, at: gloveAt(0), flight: { by: p.id, team: p.team, hit: new Set() }, mix: p.using?.punch };
    this.events.push({ k: 'punch', p: p.id, x: r2(p.kart.x), z: r2(p.kart.z) });
    this.updateGlove(p, now);
  }

  // Moves the glove on and throws whoever it touches, where the puncher sees them
  updateGlove(p, now) {
    const { t0, ms: was, at, flight } = p.glove, ms = now - t0, to = p.alive ? gloveAt(ms) : null, k = p.kart;
    if (to === null) { p.glove = null; return; }
    const far = was < PUNCH.outMs && ms >= PUNCH.outMs ? gloveAt(PUNCH.outMs) : to; // it may be on its way back already
    Object.assign(p.glove, { ms, at: to });
    for (const e of this.players.values()) {
      if (!e.alive || e.team === p.team || flight.hit.has(e.id) || Math.max(e.shieldUntil, e.awayUntil) > now) continue;
      const seen = this.seenKart(e, p, now - (p.lag || 0));
      if (!punchHits(k, seen, at, far)) continue;
      // Punched again while still flying or sliding from the last one: a combo, whoever threw them
      e.combo = e.flight && e.kart.slideT > 0 ? (e.combo || 1) + 1 : 1;
      // A punch from further away has less force left for a crash
      const gap = Math.max(0, Math.sqrt(dist2(k, seen)) - KART_LENGTH);
      this.sendFlying(e, { yaw: k.yaw, spin: punchSpin(k, seen), power: 1 }, flight, now, 0.3 * gap);
      this.events.push({ k: 'slam', p: p.id, v: e.id, ...(e.combo > 1 ? { c: e.combo } : {}) });
      const by = { owner: p.id, team: p.team }, { x, y, z } = e.kart;
      if (p.glove.mix === 'strike') e.marked = { fx: 'strike', by }; // goes off where the flight ends
      else if (p.glove.mix === 'mines') e.marked = { drops: LOOSE_MINES.most, by, at: { x, y, z } };
    }
  }

  sendFlying(e, { yaw, spin, power }, flight, now, way) {
    if (!e.flight || !(e.kart.slideT > 0)) e.combo = 1;
    const ramp = r2(onRamp(e.kart, yaw));
    punchKart(e.kart, yaw, spin, power, ramp);
    e.flight = flight;
    e.thrown = { x: e.kart.x, z: e.kart.z, way };
    flight.hit.add(e.id); // one punch throws nobody twice
    e.lastAttacker = flight.by; // a fall soon after counts as a wreck
    e.lastAttackT = now;
    e.hurtBy.set(flight.by, now);
    if (!e.bot) this.sendTo(e, { t: 'punch', yaw, spin, power, ramp });
  }

  // How far a punched kart has come, and what slamming into something costs it
  flown(e) { return e.thrown.way + Math.sqrt(dist2(e.kart, e.thrown)); }
  crash(e, into) {
    const cost = e.flight ? crashDamage(into, this.flown(e)) : 0;
    if (cost) this.damage(e, cost, e.flight.by, 'powerpunch');
  }

  // A punched kart knocks away whoever it slams into, and those knock away the next. Both get hurt.
  updateFlights(now) {
    for (const s of this.players.values()) {
      if (!s.flight) continue;
      if (!s.alive || s.kart.slideT <= 0) {
        s.flight = null;
        const m = s.marked;
        s.marked = null;
        if (m?.fx) this.unleash(m.fx, s.kart.x, s.kart.y + 0.6, s.kart.z, m.by);
        continue;
      }
      if (s.marked?.drops && Math.sqrt(dist2(s.kart, s.marked.at)) > LOOSE_MINES.every) {
        this.looseMine({ ...s.marked.at, ...s.marked.by }, now); // where it just was, so it does not set it off itself
        s.marked.at = { x: s.kart.x, y: s.kart.y, z: s.kart.z };
        s.marked.drops--;
      }
      for (const e of this.players.values()) {
        // It flies up to half a kart length high, which still counts as hitting the kart below
        if (!e.alive || s.flight.team === e.team || s.flight.hit.has(e.id) || Math.max(e.shieldUntil, e.awayUntil) > now) continue;
        if (Math.abs(e.kart.y - s.kart.y) > 2.7 || !bodiesTouch(s.kart, e.kart, 0.3)) continue;
        const pass = passPunch(s.kart, e.kart);
        if (!pass) continue;
        const { flight } = s;
        this.sendFlying(e, pass, flight, now, this.flown(s));
        this.events.push({ k: 'slam', p: flight.by, v: e.id });
        this.crash(e, pass.into);
        this.crash(s, pass.into);
        if (!s.alive) break;
      }
    }
  }

  // Burning ground where a Molotov broke
  // size: how big next to a real one. ice: a pool of ice instead.
  ignite(pr, now, { size = 1, ms = FIRE.ms, ice = false } = {}) {
    const y = groundAt(pr.x, pr.z, pr.y + 0.5);
    if (y === -Infinity) return;
    this.fires.push({ id: this.nextId++, owner: pr.owner, team: pr.team, x: pr.x, y, z: pr.z, until: now + ms, caught: null, ...(size !== 1 ? { size } : {}), ...(ice ? { ice } : {}) });
    this.events.push({ k: 'ignite', tm: side(pr.team), x: r2(pr.x), y: r2(y), z: r2(pr.z), ...(ice ? { ice: 1 } : {}) });
  }

  updateFires(dt, now) {
    this.fires = this.fires.filter((f) => now < f.until);
    for (const f of this.fires) f.caught ??= new Set([...this.players.values()].filter((p) => p.alive && inFire(f, p.kart)).map((p) => p.id));
    this.updateIce(dt, now);
    for (const p of this.players.values()) {
      const b = p.burn ||= { due: 0, ticks: 0, left: 0, inside: 0, hits: 0, taken: 0, after: 0, deep: false };
      if (!p.alive) for (const f of this.fires) f.caught.delete(p.id);
      if (!p.alive || p.shieldUntil > now) { b.due = b.ticks = b.left = b.inside = b.hits = b.taken = 0; b.deep = false; continue; }
      // Molotov fires add up. The Randomizer's small ones, which come in bunches, burn as one.
      let by = null, rate = 0, top = 0, small = 0;
      for (const f of this.fires) {
        if (f.team === p.team || f.ice) continue;
        if (!inFire(f, p.kart)) { f.caught?.delete(p.id); continue; } // out, so coming back is its own choice
        if (Math.hypot(p.kart.x - f.x, p.kart.z - f.z) < fireRadius(f) * FIRE.outer.from) b.deep = true;
        const r = burnRate(f, p.kart, f.caught?.has(p.id));
        if (f.size) small = Math.max(small, r); else rate += r;
        if (r > top) { top = r; by = f; }
      }
      rate += small;
      if (!by) { // cools down in about the time it took to heat up
        b.due = b.inside = 0;
        b.ticks = Math.max(0, b.ticks - 2 * dt);
        if (!b.ticks) { b.hits = b.taken = 0; b.deep = false; }
        if (b.left > 0 && now >= b.next) { // still alight
          b.left--;
          b.next += FIRE.after.gap * 1000;
          const { dmg } = FIRE.after;
          this.damage(p, Math.round(dmg * (b.after + 1)) - Math.round(dmg * b.after++), b.owner, 'molotov');
        }
        continue;
      }
      b.inside += dt;
      b.after = 0;
      b.left = Math.max(b.left, Math.min(FIRE.after.hits, 1 + Math.floor(b.inside / FIRE.after.per)));
      b.next = now + FIRE.after.gap * 1000;
      b.owner = by.owner;
      b.due += rate * dt;
      for (let gap; p.alive && b.due >= (gap = Math.max(FIRE.min, FIRE.gap * FIRE.quicken ** b.ticks)); b.ticks++) {
        b.due -= gap;
        const total = (!b.deep && FIRE.outer.taken[b.hits]) || Math.round(FIRE.dmg * (b.hits + 1)), hurt = total - b.taken;
        b.hits++;
        b.taken = total;
        this.damage(p, hurt, by.owner, 'molotov');
      }
    }
  }

  // Frostbite for everyone in a pool of ice, and whoever stays is frozen for as long as it is there
  updateIce(dt, now) {
    if (!this.fires.some((f) => f.ice)) return;
    for (const p of this.players.values()) {
      const pool = p.alive && p.shieldUntil <= now && p.awayUntil <= now && this.fires.find((f) => f.ice && f.team !== p.team && inFire(f, p.kart));
      if (!pool) { p.chill = 0; continue; }
      if (!(p.kart.coldT > 0)) this.events.push({ k: 'cold', v: p.id });
      p.kart.coldT = ICE_POOL.biteS;
      p.lastAttacker = pool.owner;
      p.lastAttackT = now;
      p.chill = (p.chill || 0) + dt;
      if (p.chill >= ICE_POOL.solidS && pool.until - now > 200) this.freeze(p, pool.until - now);
    }
  }

  // ---------- the Randomizer ----------

  // What a mixed weapon does at a spot, see HITS. by: whose it is. target: the kart it hit directly.
  unleash(fx, x, y, z, by, { target = null, kind = null, dir = null } = {}) {
    const now = Date.now(), { owner, team } = by, at = { x, y, z, owner, team };
    const foes = (r) => [...this.players.values()].filter((e) => e.alive && e.team !== team && Math.max(e.shieldUntil, e.awayUntil) <= now
      && (e === target || (Math.hypot(e.kart.x - x, e.kart.y + 0.6 - y, e.kart.z - z) < r && los(x, y, z, e.kart.x, e.kart.y + 0.6, e.kart.z))));
    if (fx === 'nuke') this.explode(x, y, z, owner, team, MIX_NUKE, 'heavy', target);
    else if (fx === 'lob') this.explode(x, y, z, owner, team, PROJ.sticky, 'sticky', target);
    else if (fx === 'shell') this.explode(x, y, z, owner, team, PROJ.shell, 'cannon', target);
    else if (fx === 'strike') this.callStrike({ ...at, vx: dir?.x ?? 0, vz: dir?.z ?? 1 }, now, SMALL_STRIKE);
    else if (fx === 'strikes') for (let i = 0; i < 5; i++) { // one in the middle and four around it
      const a = i * Math.PI / 2 + Math.PI / 4, r = i < 4 ? 10 : 0;
      this.callStrike({ ...at, x: x + Math.cos(a) * r, z: z + Math.sin(a) * r, vx: dir?.x ?? 0, vz: dir?.z ?? 1 }, now, SMALL_STRIKE);
    }
    else if (fx === 'sentries') for (let i = 0; i < 3; i++) {
      const a = i * Math.PI * 2 / 3, X = x + Math.cos(a) * 4, Z = z + Math.sin(a) * 4;
      this.deploySentry(los(x, y + 0.5, z, X, y + 0.5, Z) ? { ...at, x: X, z: Z } : at, now, BURST_SENTRY_MS);
    }
    else if (fx === 'mines') for (let i = 0; i < LOOSE_MINES.count; i++) {
      const a = i * 2.4, r = LOOSE_MINES.radius * Math.sqrt(i / (LOOSE_MINES.count - 1)), X = x + Math.cos(a) * r, Z = z + Math.sin(a) * r;
      if (!i || los(x, y + 0.5, z, X, y + 0.5, Z)) this.looseMine({ ...at, x: X, z: Z }, now);
    }
    else if (fx === 'fire') this.ignite(at, now, SMALL_FIRE);
    else if (fx === 'ice') this.ignite(at, now, { ms: ICE_POOL.ms, ice: true });
    else if (fx === 'sentry') this.deploySentry(at, now);
    else if (fx === 'lay') this.lay(at, now);
    else if (fx === 'freeze') {
      this.events.push({ k: 'shatter', x: r2(x), y: r2(y - 0.6), z: r2(z) });
      for (const e of foes(FREEZE_BURST.radius)) {
        this.damage(e, FREEZE_BURST.dmg, owner, 'frost');
        this.freeze(e, PROJ.frost.freeze);
      }
    } else if (fx === 'punch') {
      const flight = { by: owner, team, hit: new Set() };
      if (kind !== 'bullet') this.events.push({ k: 'explode', x: r2(x), y: r2(y), z: r2(z), r: 4 });
      for (const e of foes(kind === 'bullet' ? PUNCH_BURST.bullet : PUNCH_BURST.radius)) {
        const dx = e.kart.x - x, dz = e.kart.z - z;
        const yaw = kind === 'bullet' && dir ? Math.atan2(dir.x, dir.z) : Math.atan2(dx, dz);
        // The further from the burst, the weaker the punch
        const power = kind === 'bullet' ? 0.8 : e === target ? 1 : 1 - (1 - PUNCH_BURST.keep) * Math.min(1, Math.hypot(dx, e.kart.y + 0.6 - y, dz) / PUNCH_BURST.radius);
        this.sendFlying(e, { yaw, spin: (Math.random() < 0.5 ? -2 : 2) * power, power: r2(power) }, flight, now, 0);
        this.events.push({ k: 'slam', p: 0, v: e.id });
      }
    } else if (fx === 'scatter') for (let i = 0; i < 5; i++) {
      const a = i * Math.PI * 0.4 + Math.random(), v = 9 + Math.random() * 6;
      this.addShot({ kind: 'sticky', how: 'sticky', ...at, y: y + 0.6, vx: Math.sin(a) * v, vy: 34, vz: Math.cos(a) * v });
    }
  }

  // A shot that nobody pressed for. Its tag matches none that a browser drew by itself.
  addShot({ kind, how, owner, team, x, y, z, vx = 0, vy = 0, vz = 0, ...rest }) {
    const id = this.nextId++;
    const pr = { id, kind, owner, team, how, tag: -id, x, y, z, vx, vy, vz, life: PROJ[kind].life, stuck: false, volley: null, arm: 0, from: [r2(x), r2(y), r2(z)], fx: null, free: true, ...rest };
    this.projectiles.push(pr);
    return pr;
  }

  looseMine({ x, y, z, owner, team }, now) {
    const g = groundAt(x, z, y + 0.5);
    if (g > -Infinity && !blocked(x, z, g)) this.mines.push({ id: this.nextId++, owner, team, x, y: g, z, armAt: now + TRAP_ARM_MS, expire: now + LOOSE_MINES.ms, decoy: false });
  }

  // What the rounds of a mixed Machine Gun do besides their damage
  sear(p, e, mix, rounds) {
    const now = Date.now();
    if (!e.alive || Math.max(e.shieldUntil, e.awayUntil) > now) return;
    if (mix.gun === 'burn') {
      const b = e.burn;
      if (!b) return; // made with the first tick
      if (!(b.left > 0)) { b.after = 0; b.next = now + FIRE.after.gap * 1000; }
      b.left = FIRE.after.hits;
      b.owner = p.id;
      return;
    }
    if (!(e.kart.coldT > 0)) this.events.push({ k: 'cold', v: e.id, ray: 1 });
    e.kart.coldT = Math.max(e.kart.coldT, FREEZE_RAY.biteS);
    if (e.frozenUntil > now) return;
    e.rayed = (now - (e.rayedAt || 0) < 500 ? e.rayed : 0) + rounds / GUN.rate;
    e.rayedAt = now;
    if (e.rayed >= FREEZE_RAY.solidS) { e.rayed = 0; this.freeze(e, PROJ.frost.freeze); }
  }

  // A Lob-Grenuke that lies there from the start
  lay({ x, y, z, owner, team }, now) {
    const g = groundAt(x, z, y + 0.5);
    if (g === -Infinity) return;
    this.addShot({ kind: 'sticky', how: 'sticky', owner, team, x, y: g + 0.3, z, stuck: true, fuseAt: now + STICKY.quietMs + STICKY.fuseMs });
    this.events.push({ k: 'stick', x: r2(x), y: r2(g), z: r2(z) });
  }

  // A ball around a mixed Spiky goes off on e. Without a number it is the closest one left.
  touchOff(p, e, now, i = null) {
    const a = p.action, k = p.kart;
    a.used ||= 0;
    a.met ||= new Map();
    if (now < (a.met.get(e.id) ?? 0)) return;
    const ball = (n) => orbitBall(k.x, k.y, k.z, now - a.t0, n);
    if (i === null) for (let n = 0, best = Infinity; n < SEQ.orbitBalls; n++) {
      if (a.used >> n & 1) continue;
      const d = dist2(ball(n), e.kart);
      if (d < best) { best = d; i = n; }
    }
    if (i === null || a.used >> i & 1) return;
    a.used |= 1 << i;
    a.met.set(e.id, now + 700);
    this.unleash(a.mix.touch, e.kart.x, e.kart.y + 0.6, e.kart.z, { owner: p.id, team: p.team }, { dir: { x: k.vx, z: k.vz } });
  }

  // middle: only the shot straight ahead
  spawnShots(p, kind, middle = false) {
    for (const s of middle ? [shotLaunch(p.kart, kind)[1]] : shotLaunch(p.kart, kind)) this.spawnProj(p, kind, s.x, s.y, s.z, s.vx, s.vy, s.vz);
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
      x, y, z, vx, vy, vz, life, stuck: false, volley, arm, mix: p.using, fx: kind === 'sentry' ? null : p.using?.hit ?? null,
      from: [r2(x), r2(y), r2(z)], // the muzzle, until everyone has been told about this shot
    };
    // Replay the time the shot already flew on the shooter's screen, against
    // where the other karts were on that screen at each moment.
    const now = Date.now();
    for (const e of this.players.values()) if (e.awayUntil > now - MAX_CATCH_UP_MS) this.shakeOff(e, pr, now - (p.lag || 0));
    for (let left = p.lag || 0; left > 0; left -= TICK_MS) {
      if (this.stepShot(pr, Math.min(left, TICK_MS) / 1000, now, now - Math.max(0, left - TICK_MS))) return;
    }
    this.projectiles.push(pr);
  }

  updateActions(now) {
    for (const p of this.players.values()) {
      if (p.glove) this.updateGlove(p, now);
      const a = p.action;
      if (!a) continue;
      const k = p.kart;
      if (a.w === 'burst') {
        // Heading is sampled for each volley, so turning while it runs sprays the shots
        while (now >= a.next && a.i < WEAPONS.burst.count) {
          this.spawnShots(p, 'bullet', a.mix?.single);
          this.events.push({ k: 'shoot', w: a.mix?.single ? 'powerpunch' : 'burst', p: p.id, x: r2(k.x), z: r2(k.z) });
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
          this.dropMine(p, a.next, false, a.mix?.drop);
          a.i++;
          a.next += SEQ.mineGap;
        }
        p.ammo = WEAPONS.mine.count - a.i;
        if (a.i >= WEAPONS.mine.count) this.spend(p);
      } else if (a.w === 'shield' || a.w === 'orbit') {
        const end = a.t0 + WEAPONS[a.w].count * 1000;
        p.ammo = Math.max(0, Math.ceil((end - now) / 1000));
        if (now >= end) this.spend(p);
        else if (!a.mix?.touch) p.ram = { how: a.w, at: now };
        if (p.action && a.w === 'orbit') this.orbitContacts(p, now - a.t0, now);
        if (p.action && a.mix?.trail && now >= a.next) {
          a.next = now + a.mix.gap;
          this.unleash(a.mix.trail, k.x - Math.sin(k.yaw) * 3, k.y + 0.3, k.z - Math.cos(k.yaw) * 3, { owner: p.id, team: p.team });
        }
      } else if (a.w === 'cannon') {
        while (now >= a.next && a.i < SEQ.cannonBalls) {
          this.events.push({ k: 'shoot', w: 'cannon', p: p.id, x: r2(k.x), z: r2(k.z) });
          const s = ballLaunch(k, a.power, a.i, a.mix?.fires);
          this.spawnProj(p, a.mix?.fires ?? 'shell', s.x, s.y, s.z, s.vx, s.vy, s.vz, a.volley, s.arm);
          a.i++;
          a.next += SEQ.cannonGap;
        }
        if (a.i === SEQ.cannonBalls) this.spend(p);
      }
    }
  }

  // mix: what the Randomizer drops instead of a mine, or what is inside its box
  dropMine(p, t, decoy = false, mix = null) {
    if (mix === 'box') { decoy = true; mix = null; }
    const k = p.kart;
    const fx = Math.sin(k.yaw), fz = Math.cos(k.yaw);
    const mx = k.x - fx * 2.8, mz = k.z - fz * 2.8;
    // Mines fall to the ground. A fake box floats where it is let go.
    const g = decoy && !k.grounded ? k.y : groundAt(mx, mz, k.y + 0.5);
    if (g > -Infinity && mix === 'lay') this.lay({ x: mx, y: g, z: mz, owner: p.id, team: p.team }, Date.now());
    else if (g > -Infinity) {
      this.mines.push({ id: this.nextId++, owner: p.id, team: p.team, x: mx, y: g, z: mz, armAt: t + TRAP_ARM_MS, expire: t + 40000, decoy, open: mix });
    }
    this.events.push({ k: 'shoot', w: decoy ? 'decoy' : 'mine', p: p.id, x: r2(k.x), z: r2(k.z) });
  }

  // Does a katana driver come out right on top of this kart? More than touching: well inside it.
  onTop(k, o) {
    return Math.abs(k.y - o.y) < 1.6 && bodiesTouch(k, o, -KART_RADIUS);
  }
  // Whoever comes out on top of a Spiky dies with it.
  impale(p, spiky) {
    p.awayUntil = p.bladeUntil = 0;
    this.damage(p, MAX_HP, spiky.id, 'orbit');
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
        if (p.action.mix) { this.touchOff(p, e, now, i); continue; }
        const clash = e.action?.w === 'orbit';
        this.damage(e, MAX_HP, p.id, 'orbit');
        if (!p.alive) return; // cut by a katana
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
    this.fireAt({ id: p.id, owner: p.id, team: p.team, x: k.x, y: k.y + 1.7, z: k.z }, p.action, rounds, 'minigun', p.action.mix && { ...p.action.mix, by: p });
  }

  // A mixed sentry fires a boxing glove or a snowball at the closest enemy, a little ahead of where they are
  sentryShot(s, now) {
    if (now < s.next) return;
    const e = this.gunTarget(s, SENTRY.range);
    if (!e) return;
    s.next = now + s.mix.gap;
    const kind = s.mix.shoot, { speed } = PROJ[kind], k = e.kart, y = k.y + 0.8 - s.y;
    const t = Math.hypot(k.x - s.x, y, k.z - s.z) / speed, dx = k.x + (k.vx || 0) * t * 0.8 - s.x, dz = k.z + (k.vz || 0) * t * 0.8 - s.z, d = Math.hypot(dx, y, dz) || 1;
    this.addShot({ kind, how: kind, fx: s.mix.hit ?? null, owner: s.owner, team: s.team, x: s.x + dx / d, y: s.y + y / d, z: s.z + dz / d, vx: dx / d * speed, vy: y / d * speed, vz: dz / d * speed });
    this.events.push({ k: 'aim', i: s.id, x: r2(k.x), z: r2(k.z) }, { k: 'shoot', w: s.mix.hit === 'punch' ? 'powerpunch' : kind, p: 0, x: r2(s.x), z: r2(s.z) });
  }

  gunTarget(gun, range) {
    let best = null, bd = range;
    for (const e of this.players.values()) {
      if (!e.alive || e.team === gun.team || e.awayUntil > Date.now()) continue;
      const d = Math.hypot(e.kart.x - gun.x, e.kart.y + 0.9 - gun.y, e.kart.z - gun.z);
      if (d > bd || !los(gun.x, gun.y, gun.z, e.kart.x, e.kart.y + 0.9, e.kart.z)) continue;
      best = e; bd = d;
    }
    return best;
  }

  // Hits the closest enemy in view of a gun. tally carries the part of a health point left over.
  fireAt(gun, tally, rounds, how, mix = null) {
    const { range, power: full } = how === 'sentry' ? SENTRY : GUN, power = full * (mix?.power ?? 1), best = this.gunTarget(gun, range);
    if (!best) return;
    this.events.push({ k: 'tracer', p: gun.id, v: best.id, a: [r2(gun.x), r2(gun.y), r2(gun.z)],
      b: [r2(best.kart.x), r2(best.kart.y + 0.9), r2(best.kart.z)], ...(mix ? { m: mix.gun } : {}) });
    if (mix) this.sear(mix.by, best, mix, rounds);
    const due = (tally.rest || 0) + rounds * power;
    tally.rest = due % 100;
    if (due >= 100) this.damage(best, Math.floor(due / 100), gun.owner, how);
  }

  deploySentry(pr, now, ms = SENTRY.lifeMs) {
    const at = sentrySpot(pr);
    if (!at) return;
    const mix = pr.mix?.shoot ? pr.mix : null;
    this.sentries.push({ mix, next: 0, id: this.nextId++, owner: pr.owner, team: pr.team, x: at.x, y: at.y, z: at.z,
      from: now + SENTRY.startMs, expire: now + ms, due: 0 });
    this.events.push({ k: 'deploy', x: r2(at.x), y: r2(at.g), z: r2(at.z) });
  }

  updateSentries(dt, now) {
    for (const s of this.sentries) {
      if (now < s.from) continue;
      if (s.mix) { this.sentryShot(s, now); continue; }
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

  // The call came through: rockets fall on the ground around it, spread over the whole circle.
  // Browsers get every landing spot and time up front, so they can mark and draw them on time.
  callStrike(pr, now, over = null) {
    const { radius, spread, rockets, delayMs, ms } = { ...STRIKE, ...over }, turn = Math.random() * 6.28;
    const order = Array.from({ length: rockets }, (_, i) => i);
    for (let i = rockets - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const drops = [];
    order.forEach((n, i) => {
      const r = (radius - 1.5) * ((n + 0.5) / rockets) ** spread, a = turn + n * 2.4;
      const x = pr.x + Math.cos(a) * r, z = pr.z + Math.sin(a) * r, y = groundAt(x, z, 200);
      if (y > -Infinity) drops.push([r2(x), r2(y), r2(z), Math.round(now + delayMs + i * ms / (rockets - 1))]);
    });
    this.strikes.push({ x: pr.x, z: pr.z, radius, owner: pr.owner, team: pr.team, drops, fx: pr.fx });
    const y = groundAt(pr.x, pr.z, 200);
    this.events.push({ k: 'strike', tm: side(pr.team), yaw: r2(Math.atan2(pr.vx, pr.vz)), x: r2(pr.x), y: r2(y > -Infinity ? y : pr.y), z: r2(pr.z), until: now + delayMs + ms, d: drops, ...(pr.fx ? { fx: HITS.indexOf(pr.fx) + 1 } : {}), ...(over?.radius ? { r: radius } : {}) });
  }

  updateStrikes(now) {
    for (const s of this.strikes) {
      while (s.drops.length && s.drops[0][3] <= now) {
        const [x, y, z] = s.drops.shift();
        if (s.fx) this.unleash(s.fx, x, y + 0.4, z, s);
        else this.explode(x, y + 0.4, z, s.owner, s.team, STRIKE, 'airstrike');
      }
    }
    this.strikes = this.strikes.filter((s) => s.drops.length);
  }

  freeze(t, ms) {
    const now = Date.now();
    // Another hit does not freeze it for longer
    if (!t.alive || t.shieldUntil > now || t.awayUntil > now || t.frozenUntil > now) return;
    t.frozenUntil = now + ms;
    freezeKart(t.kart, ms / 1000);
    t.charge = null;
    if (t.action?.w === 'orbit') this.spend(t); // ice knocks the spikes off
    this.events.push({ k: 'freeze', v: t.id, ...(ms === PROJ.frost.freeze ? {} : { d: Math.round(ms) }) });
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
    const mine = recent(p).slice(0, 1).concat(p.trail.slice(-4));
    const reach = how === 'orbit' ? 2.6 : 1.2;
    const near = recent(e).some((o) => mine.some((k) => Math.abs(k.y - o.y) < 2.2 && bodiesTouch(k, o, reach)));
    if (near && los(p.kart.x, p.kart.y + 0.8, p.kart.z, e.kart.x, e.kart.y + 0.8, e.kart.z)) this.runOver(e, p, how);
  }

  runOver(t, e, how) {
    if (how === 'orbit' && e.action?.mix?.touch) { this.touchOff(e, t, Date.now()); return; }
    if (how === 'ram') {
      t.frozenUntil = t.kart.iceT = 0;
      if (!t.bot) this.sendTo(t, { t: 'freeze', d: 0 });
      this.events.push({ k: 'shatter', v: t.id, x: r2(t.kart.x), y: r2(t.kart.y), z: r2(t.kart.z) });
    }
    this.damage(t, MAX_HP, e.id, how);
  }

  updateContacts(now) {
    const ALL_BALLS = (1 << SEQ.orbitBalls) - 1;
    for (const t of this.players.values()) {
      if (!t.alive || t.shieldUntil > now || t.awayUntil > now) continue;
      for (const e of this.players.values()) {
        if (!e.alive || e.team === t.team) continue;
        const star = e.action?.w === 'shield' && e.shieldUntil > now;
        // Spikes reach past the bodywork, but nobody slips in between them either
        const spiky = e.action?.w === 'orbit' && t.action?.w !== 'orbit' && !(e.action.mix && (e.action.used === ALL_BALLS || t.frozenUntil > now));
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
    if (!t.alive || t.shieldUntil > now || t.awayUntil > now || this.leaving(t)) return;
    if (how === 'orbit' && t.bladeUntil > now) {
      const spiky = this.players.get(attackerId);
      if (spiky?.action?.w !== 'orbit') return;
      // It drove onto the exit while the blade was away
      const both = now - t.awayUntil < 50 && this.onTop(t.kart, spiky.kart);
      this.damage(spiky, MAX_HP, t.id, 'slash');
      if (both && !spiky.alive) this.impale(t, spiky);
      return;
    }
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
      const [gap, rise] = blastReach(spec, { x, y, z }, e.kart), ey = e.kart.y + 0.6;
      let d = Math.hypot(gap, rise);
      const direct = target instanceof Set ? target.has(e) : e === target;
      if (!direct && d <= radius && !(spec.round ? stuckSees({ x, y, z }, e.kart) : los(x, y, z, e.kart.x, ey, e.kart.z))) {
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
        if (!p.alive || p.weapon || p.carrying || p.dummy) continue;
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

  giveWeapon(p, w, now = Date.now(), mix = this.random ? rollMix(w) : null) {
    p.kart.orbitT = p.kart.starT = 0;
    p.weapon = w;
    p.mix = mix;
    p.ammo = WEAPONS[w].count;
    if (mix?.times) p.ammo = mix.times;
    p.cuts = 0;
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
    const land = (x, y, z, target = null) => {
      this.events.push({ k: 'spark', x: r2(x), y: r2(y), z: r2(z), c: 0, ...shotInfo(pr) });
      if (pr.kind === 'heavy') { // it is still a nuke
        this.explode(x, y, z, pr.owner, pr.team, NUKE_CORE, 'heavy', target);
        this.events.push({ k: 'explode', x: r2(x), y: r2(y), z: r2(z), r: NUKE_CORE.blast });
      }
      this.unleash(pr.fx, x, y, z, pr, { target, kind: pr.kind, dir: { x: pr.vx, z: pr.vz } });
    };
    const boom = (x, y, z, target) => pr.fx ? land(x, y, z, target instanceof Set ? [...target][0] : target) : this.explode(x, y, z, pr.owner, pr.team, d, pr.how, target, pr);
    if (pr.stuck) {
      // Measured exactly like the blast, so whoever is inside the lethal core dies
      let near = false;
      for (const e of this.players.values()) {
        if (!e.alive || e.team === pr.team || e.shieldUntil > now || e.awayUntil > now) continue;
        const k = e.kart, gap = Math.hypot(...blastReach(d, pr, k));
        if (gap > TRIP || !stuckSees(pr, k)) continue;
        if (gap <= LETHAL) near = true;
        else {
          // One heading straight for the core does not start the timer: it is about to die there. Everyone else
          // does, parked or driving.
          const v2 = k.vx ** 2 + k.vz ** 2, t = Math.max(0, ((pr.x - k.x) * k.vx + (pr.z - k.z) * k.vz) / (v2 || 1));
          const passes = Math.hypot(...blastReach(d, pr, { ...k, x: k.x + k.vx * t, z: k.z + k.vz * t }));
          if (pr.tripAt === undefined && (v2 < 9 || passes > LETHAL)) {
            pr.tripAt = when + STICKY.tripMs;
            this.events.push({ k: 'trip', i: pr.id });
          }
        }
      }
      if (when < Math.min(pr.fuseAt, pr.tripAt ?? Infinity) && !near) return false;
      boom(pr.x, pr.y, pr.z);
      return true;
    }
    // Swept movement in short steps so fast or small shots cannot skip thin walls
    const time = Math.min(dt, pr.life);
    const n = Math.max(1, Math.ceil(Math.hypot(pr.vx, pr.vy, pr.vz) * time / 0.3));
    const h = time / n;
    const shooter = pr.free ? null : this.players.get(pr.owner), seen = new Map();
    const ended = (x, y, z, c) => this.events.push({ k: 'spark', x: r2(x), y: r2(y), z: r2(z), c, ...shotInfo(pr) });
    for (let i = 0; i < n; i++) {
      const px = pr.x, py = pr.y, pz = pr.z;
      flyShot(pr, pr.kind, h);
      pr.life -= h;
      pr.arm -= h;

      let target = null;
      if (d.r > 0 && pr.arm <= 0) {
        for (const e of this.players.values()) {
          if (!e.alive || e.team === pr.team || e.awayUntil > now || pr.lost?.has(e.id) || (!d.grav && this.leaving(e))) continue;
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
        if (pr.kind === 'airstrike') this.callStrike(pr, now, pr.mix?.rockets && { rockets: pr.mix.rockets });
        return true;
      }
      if (d.stick && hitWorld) {
        // Whoever it lands next to dies at once, judged where the thrower sees them, like a direct hit
        const at = { x: px, y: py, z: pz }, under = new Set();
        for (const e of this.players.values()) {
          if (!e.alive || e.team === pr.team || e.shieldUntil > now || e.awayUntil > now) continue;
          const k = seen.get(e) || this.seenKart(e, shooter, when);
          if (Math.hypot(...blastReach(d, at, k)) <= LETHAL && stuckSees(at, k)) under.add(e);
        }
        if (under.size) { boom(px, py, pz, under); return true; }
        // It stays where it hit, on the ground or up on a wall
        Object.assign(pr, { x: px, y: py, z: pz, vx: 0, vy: 0, vz: 0, stuck: true, fuseAt: when + STICKY.quietMs + STICKY.fuseMs });
        this.events.push({ k: 'stick', x: r2(px), y: r2(py), z: r2(pz) });
        return false;
      }
      if (pr.fx) {
        if (hitWorld) land(px, py, pz); else land(pr.x, pr.y, pr.z, target);
        return true;
      }
      if (pr.kind === 'molotov') {
        if (hitWorld) Object.assign(pr, { x: px, y: py, z: pz });
        ended(pr.x, pr.y, pr.z, 0);
        this.ignite(pr, now);
        if (target) this.damage(target, d.dmg, pr.owner, pr.how);
        return true;
      }
      if (pr.kind === 'sentry') {
        if (!settle(pr, { x: px, y: py, z: pz })) { pr.bounced = true; continue; }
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
          if (m.open) { if (dist2(e.kart, m) < OPENS ** 2 && Math.abs(e.kart.y - m.y) < 4) { hit = e; break; } continue; }
          if (m.decoy && e.action?.w === 'shield') continue; // stars pass through without setting it off
          // A fake box triggers where a real one would be collected, a mine when the kart touches it
          const near = m.decoy ? dist2(e.kart, m) < 2.7 ** 2 : bodyDist2(e.kart, m) < (KART_RADIUS + MINE.r) ** 2;
          if (near && Math.abs(e.kart.y - m.y) < 1.6) { hit = e; break; }
        }
      }
      if (hit && m.open) {
        this.events.push({ k: 'explode', x: r2(m.x), y: r2(m.y + 0.5), z: r2(m.z), r: 1.5 });
        this.unleash(m.open, m.x, m.y + 0.5, m.z, m);
      } else if (hit) this.explode(m.x, m.y + 0.5, m.z, m.owner, m.team, m.decoy ? DECOY : MINE, m.decoy ? 'decoy' : 'mine', hit);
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
    this.stepMs += (performance.now() - began - this.stepMs) * 0.05;
  }

  step() {
    const now = Date.now();
    // Timers fire unevenly (15 ms apart on Windows) but every tick moves the karts equally far.
    // This even clock follows the real one slowly, so positions and their times always agree.
    const last = this.clock || now - TICK_MS, next = last + TICK_MS;
    this.clock = Math.abs(now - next) > 100 ? now : next + (now - next) * 0.02;
    const dt = Math.max(0, Math.min(0.1, (this.clock - last) / 1000));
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
    const still = { throttle: 0, steer: 0 };
    const drivers = [];
    for (const p of all) {
      if (!p.alive) continue;
      let inp = still;
      if (p.bot) {
        if (playing && p.frozenUntil <= now) inp = p.brain.update(dt, now);
      } else {
        // A late command was already covered by repeating the one before it. Skip it,
        // or every network hiccup would leave the kart that much further behind.
        while (p.owed > 0 && p.controls.length > 1) { p.ack = p.controls.shift().s; p.owed--; }
        if (p.controls.length) {
          p.held = p.controls.shift();
          p.ack = p.held.s;
        } else if (p.held && now - p.held.time < 250) p.owed = Math.min(8, p.owed + 1);
        else p.owed = 0;
        if (p.held && now - p.held.time < 250 && playing && p.frozenUntil <= now) inp = p.held;
      }
      drivers.push([p, inp]);
    }
    for (let i = 0; i < 2; i++) {
      for (const [p, inp] of drivers) if (p.alive) stepKart(p.kart, inp, 1 / 60, p.flight && ((into) => this.crash(p, into)));
      // Measure the incoming ram before collision response removes the impact speed.
      if (playing) { this.updateContacts(now); this.updateFlights(now); }
      const alive = all.filter((p) => p.alive);
      const before = new Map(alive.map((p) => [p, { vx: p.kart.vx, vz: p.kart.vz }]));
      for (const p of alive) {
        collideKarts(p.kart, alive.filter((o) => o !== p && (o.team === p.team || !(ramming(p.kart) || ramming(o.kart))))
          .map((o) => ({ x: o.kart.x, y: o.kart.y, z: o.kart.z, ...before.get(o) })));
      }
    }

    for (const p of all) {
      if (!p.alive && playing && now >= p.respawnAt) {
        if (p.dummy) { this.removePlayer(p.id, true); this.sendRoster(); } else this.spawn(p);
      }
      if (p.alive && p.kart.y < KILL_Y) this.kill(p, null, 'fell');
      if (p.alive && blocked(p.kart.x, p.kart.z, p.kart.y) && p.kart.y < -3) this.kill(p, null, 'fell');
    }

    for (const p of all) {
      const { x, y, z, yaw } = p.kart;
      p.trail.push({ t: this.clock, x, y, z, yaw });
      if (p.trail.length > TRAIL) p.trail.shift();
    }

    if (playing) {
      for (const p of all) if (p.fires.length) this.flushFires(p, now);
      this.updateActions(now);
      this.updateProjectiles(dt, now);
      this.updateSentries(dt, now);
      this.updateStrikes(now);
      this.updateFires(dt, now);
      if (this.match.scoring) this.updateFlags(now, dt);
      this.match.judge(now);
      if (this.match.live) this.updateBoxes(now);
    } else this.flags.settle(now);

    this.broadcastSnapshot(now);
    if (now - this.lastRoster > 1000) this.sendRoster();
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
        id: p.id, name: p.name, team: p.team, bot: p.bot, st: p.brain?.style?.label, k: p.kills, d: p.deaths, c: p.caps, r: p.returns, as: p.assists,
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
        | (p.frozenUntil > now ? 16 : 0) | (orbit ? 32 : 0) | (p.charge ? 64 : 0) | (p.action ? 128 : 0) | (p.burn?.left > 0 ? 256 : 0) | (k.coldT > 0 ? 512 : 0);
      ps.push([p.id, r2(k.x), r2(k.y), r2(k.z), Math.round(k.yaw * 1000) / 1000, Math.max(0, Math.ceil(p.hp)), fl,
        p.weapon ? WEAPON_LIST.indexOf(p.weapon) + 1 : 0, p.ammo,
        p.alive ? 0 : Math.max(0, Math.ceil((p.respawnAt - now) / 1000)),
        p.pickupId, orbit ? now - p.action.t0 : 0, ...(p.weapon && p.mix ? [orbit ? (HITS.indexOf(p.mix.touch) + 1) * 32 + (p.action.used || 0) : 0, MIXES[p.weapon].indexOf(p.mix) + 1] : [])]);
    }
    const snapshot = {
      t: 's', st: r2(this.clock), ph: PHASES.indexOf(this.phase), w: this.match.winner, tl: this.match.timeLeft(now),
      sc: [this.score.red, this.score.blue],
      p: ps,
      f: TEAMS.map((t) => { const f = this.flags[t]; return [FLAG_STATES.indexOf(f.state), r2(f.x), r2(f.y), r2(f.z), f.carrier, this.flags.returnsIn(t, now)]; }),
      b: this.boxes.map((b) => (b.active ? 1 : 0)).join(''),
      r: this.projectiles.filter((r) => r.kind !== 'airstrike').map((r) => [r.id, PROJ_KINDS.indexOf(r.kind), r2(r.x), r2(r.y), r2(r.z), r2(r.vx), r2(r.vy), r2(r.vz), r.stuck ? 1 : 0, r.team === 'red' ? 0 : 1, r.owner, r.tag, (r.arm > 0 ? 1 : 0) + 2 * (HITS.indexOf(r.fx) + 1), ...(r.from ? [r.from] : [])]),
      m: this.mines.map((m) => [m.id, r2(m.x), r2(m.y), r2(m.z), m.team === 'red' ? 0 : 1, now >= m.armAt ? 1 : 0, m.decoy ? 1 : 0]),
      g: this.sentries.map((s) => [s.id, r2(s.x), r2(s.y), r2(s.z), s.team === 'red' ? 0 : 1]),
      h: this.fires.map((f) => [f.id, r2(f.x), r2(f.y), r2(f.z), f.team === 'red' ? 0 : 1, f.until, ...(f.size || f.ice ? [f.size || 1, f.ice ? 1 : 0] : [])]),
      e: this.events,
    };
    // Encode the shared part once, then add each driver's own state to it
    const text = JSON.stringify(snapshot);
    for (const p of this.players.values()) {
      if (p.bot || p.ws?.readyState !== 1) continue;
      if (this.congested(p.ws)) continue;
      const self = { q: p.spawnSeq, ack: p.ack, gives: p.gives || 0, owed: p.owed || 0, kart: p.kart, frozen: Math.max(0, p.frozenUntil - now), ...(p.mix ? { mix: p.mix.key } : {}) };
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
