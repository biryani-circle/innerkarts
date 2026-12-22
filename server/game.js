import { BUILD } from './build.js';
import { cleanLook, presetLook, PRESETS, EMOTES, EMOTE_MS } from '../shared/garage.js';
import {
  ARENA, TEAMS, spawns, flagBases, boxSpots, groundAt, blocked, solidAt, KILL_Y,
} from '../shared/map.js';
import { newKart, stepKart, collideKarts, freezeKart, ramming } from '../shared/physics.js';
import { bodyDist2, bodiesTouch, KART_RADIUS } from '../shared/surfaces.js';
import {
  WEAPONS, WEAPON_LIST, PROJ, PROJ_KINDS, SEQ, MINE, DECOY, WRECK, STICKY, TRAP_ARM_MS, SENTRY, GUN, STRIKE, MAX_HP, VIEW_DELAY_MS, MAX_CATCH_UP_MS, shotLaunch, advanceProjectile, hitsTerrain, chargePower, volleyPower, flyShot, settleSticky, lobLaunch, orbitBall,
} from '../shared/weapons.js';
import { BotBrain, TeamPlan, BOT_LEVELS, pickStyle } from './bots.js';

export { WEAPONS, WEAPON_LIST };

const BOT_NAMES = ['Nimbus', 'Zephyr', 'Cirrus', 'Gusty', 'Squall', 'Mistral', 'Comet', 'Bolt',
  'Sirocco', 'Tempest', 'Drizzle', 'Haze', 'Stratus', 'Vortex', 'Breeze', 'Thunder'];

const RESPAWN_MS = 3000;
const FLAG_RETURN_MS = 20000;
const BOX_RESPAWN_MS = 7000;
const DROP_LOCK_MS = 1000;
const TICK_MS = 1000 / 30;
// Positions kept for judging shots: the longest catch-up plus the view delay
const TRAIL = Math.ceil((MAX_CATCH_UP_MS + VIEW_DELAY_MS) / TICK_MS) + 2;
const HOME_RADIUS = ARENA === 'showdown' ? 6.6 : 3.4;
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

export class Game {
  constructor({ teamSize = 4, capLimit = 3, matchSeconds = 480, bots = true, botCount = null, botLevel = 'normal', alwaysRun = false, items = null } = {}) {
    this.alwaysRun = alwaysRun;
    // Optional restricted drop pool for calibration sessions
    this.itemPool = items && items.length ? items.filter((w) => WEAPON_LIST.includes(w)) : WEAPON_LIST;
    if (!this.itemPool.length) this.itemPool = WEAPON_LIST;
    this.teamSize = teamSize;
    this.capLimit = capLimit;
    this.matchMs = matchSeconds * 1000;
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
    this.lastTick = Date.now();
    this.lastRoster = 0;
    this.resetMatch();
    this.balanceBots();
  }

  // ---------- players ----------

  makePlayer(name, team, bot) {
    return {
      id: this.nextId++, name, team, bot, ws: null,
      kart: newKart(0, 50, 0, 0), hp: MAX_HP, alive: false, respawnAt: 0, spawnSeq: 0,
      weapon: null, ammo: 0, pickupId: 0, lastSeq: -1, cdUntil: 0, charge: null, action: null,
      shieldUntil: 0, frozenUntil: 0,
      kills: 0, deaths: 0, caps: 0, carrying: null, lastAttacker: 0, lastAttackT: 0,
    };
  }

  pickTeam(pref) {
    const humans = { red: 0, blue: 0 }, total = { red: 0, blue: 0 };
    for (const p of this.players.values()) { total[p.team]++; if (!p.bot) humans[p.team]++; }
    if (this.botCount !== null && (pref === 'red' || pref === 'blue')) return pref; // bots even out the teams
    if ((pref === 'red' || pref === 'blue') && humans[pref] <= humans[other(pref)]) return pref;
    if ((pref === 'red' || pref === 'blue') && humans[pref] < this.teamSize) return pref;
    if (humans.red !== humans.blue) return humans.red < humans.blue ? 'red' : 'blue';
    return Math.random() < 0.5 ? 'red' : 'blue';
  }

  addHuman(ws, name, pref, look) {
    name = String(name || '').replace(/[<>&"]/g, '').trim().slice(0, 16) || 'Racer';
    const team = this.pickTeam(pref);
    const p = this.makePlayer(name, team, false);
    p.ws = ws;
    p.look = cleanLook(look);
    this.players.set(p.id, p);
    this.balanceBots();
    this.sendTo(p, { t: 'welcome', arena: ARENA, build: BUILD, id: p.id, team, capLimit: this.capLimit });
    this.sendLooks(ws, p);
    this.spawn(p);
    this.events.push({ k: 'join', n: name, tm: team });
    this.sendRoster();
    return p;
  }

  removePlayer(id, silent = false) {
    const p = this.players.get(id);
    if (!p) return;
    if (p.carrying) this.dropFlag(p, false);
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
    p.carrying = null;
    p.shieldUntil = now + 2500;
    p.spawnSeq++;
    p.controls = [];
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
        if (!p.alive || m.q !== p.spawnSeq || this.phase !== 'playing') return;
        if (!Number.isSafeInteger(m.s) || m.s <= p.lastInput ||
            !Number.isFinite(m.throttle) || !Number.isFinite(m.steer)) return;
        p.lastInput = m.s;
        const axis = x => Math.max(-1, Math.min(1, x));
        p.controls.push({ s: m.s, time: now, throttle: axis(m.throttle), steer: axis(m.steer), drift: m.drift ? 1 : 0 });
        // Commands describe intent only. Backlogs cannot buy extra simulation time.
        if (p.controls.length > 4) p.controls.shift();
        break;
      }
      // Fire edges: d = 1 press, 0 release; s = fire sequence; w = pickup id; c = cancel.
      // i = last drive command sent before it, v = the server time on the driver's screen.
      case 'fire': {
        if (!Number.isInteger(m.s) || m.s <= p.lastSeq) return;
        p.lastSeq = m.s;
        // Shoot from the pose the driver saw: wait until the commands sent before it have run
        if (p.fires.length || (Number.isSafeInteger(m.i) && m.i > p.ack && m.i <= p.lastInput)) {
          if (p.fires.length < 8) p.fires.push({ ...m, until: now + 250 });
        } else this.fire(p, m, now);
        break;
      }
      case 'ram': this.claimRam(p, m.v, now); break;
      case 'emote':
        if (this.phase !== 'playing' || !p.alive || now < (p.nextEmote ?? 0)) return;
        if (!Number.isInteger(m.index) || !EMOTES[m.index]) return;
        p.nextEmote = now + EMOTE_MS;
        this.events.push({ k: 'emote', p: p.id, index: m.index });
        break;
      case 'reset': if (p.alive && this.phase === 'playing') this.kill(p, null, 'reset'); break;
    }
  }

  fire(p, m, now) {
    if (m.w !== p.pickupId) return;
    if (p.carrying) {
      if (m.d === 1 && p.alive && this.phase === 'playing' && p.frozenUntil <= now) this.dropFlag(p, false);
      return;
    }
    p.lag = Number.isFinite(m.v) ? Math.max(0, Math.min(MAX_CATCH_UP_MS, now - m.v)) : 0;
    if (m.d === 1) this.press(p, m.s, Number.isFinite(m.v));
    else this.release(p, !!m.c);
  }

  flushFires(p, now) {
    while (p.fires.length && (p.fires[0].i <= p.ack || now >= p.fires[0].until)) this.fire(p, p.fires.shift(), now);
  }

  // ---------- match ----------

  resetMatch() {
    const now = Date.now();
    this.score = { red: 0, blue: 0 };
    this.flags = {};
    for (const t of TEAMS) this.returnFlag(t, null, true);
    this.boxes = boxSpots.map((b) => ({ x: b.x, y: b.y, z: b.z, active: true, t: 0 }));
    this.projectiles = [];
    this.mines = []; // also holds fake loot boxes, marked with decoy
    this.sentries = [];
    this.strikes = [];
    this.phase = 'playing';
    for (const t of TEAMS) this.plans[t].next = 0;
    this.winner = null;
    this.startT = now;
    for (const p of this.players.values()) {
      p.kills = p.deaths = p.caps = 0;
      this.spawn(p);
    }
    this.events.push({ k: 'start' });
  }

  endMatch(winner) {
    this.phase = 'ended';
    this.winner = winner;
    this.restartAt = Date.now() + 12000;
    for (const p of this.players.values()) this.cancelActions(p);
    this.events.push({ k: 'end', w: winner });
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
    return p.alive && !p.carrying && p.weapon && this.phase === 'playing' && !p.action && !p.charge
      && now >= p.cdUntil && p.frozenUntil <= now;
  }

  // seq tags the projectiles, so the shooter's browser can match them to the ones it drew.
  // timed: the browser also releases a lob at full charge by itself.
  press(p, seq = 0, timed = false) {
    const now = Date.now();
    if (!this.canUse(p, now)) return;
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
    shoot();
    this.spend(p);
    this.spawnShots(p, w);
  }

  release(p, cancel = false) {
    if (!p.charge) return;
    if (cancel || !p.alive || this.phase !== 'playing') { p.charge = null; return; }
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
    this.spawnProj(p, w, s.x, s.y, s.z, s.vx, s.vy, s.vz, null, s.arm);
  }

  spawnShots(p, kind) {
    for (const s of shotLaunch(p.kart, kind)) this.spawnProj(p, kind, s.x, s.y, s.z, s.vx, s.vy, s.vz);
  }

  spawnProj(p, kind, x, y, z, vx, vy, vz, volley = null, arm = 0) {
    const d = PROJ[kind];
    const how = { bullet: 'burst', shell: 'cannon' }[kind] || kind;
    // The muzzle sits ahead of the kart. Pull it back if a wall is in between, so
    // a shot fired point blank hits that wall instead of starting behind it.
    const mx = x - p.kart.x, mz = z - p.kart.z, y0 = p.kart.y + 0.9, my = y - y0, steps = Math.ceil(Math.hypot(mx, mz) / 0.2);
    for (let i = 0; i <= steps; i++) {
      if (!solidAt(p.kart.x + mx * i / steps, y0 + my * i / steps, p.kart.z + mz * i / steps)) continue;
      const t = Math.max(0, i - 1) / steps;
      x = p.kart.x + mx * t;
      y = y0 + my * t;
      z = p.kart.z + mz * t;
      break;
    }
    const pr = {
      id: this.nextId++, kind, owner: p.id, team: p.team, how, tag: (p.shotSeq || 0) * 64 + (p.shotN = (p.shotN || 0) + 1),
      x, y, z, vx, vy, vz, life: d.life, stuck: false, volley, arm,
    };
    // Replay the time the shot already flew on the shooter's screen, against
    // where the other karts were on that screen at each moment.
    const now = Date.now();
    for (let left = p.lag || 0; left > 0; left -= TICK_MS) {
      if (this.stepShot(pr, Math.min(left, TICK_MS) / 1000, now, now - Math.max(0, left - TICK_MS))) return;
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
      if (!e.alive || e.team === gun.team) continue;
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
    if (!t.alive || t.shieldUntil > now) return;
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
    if (!p.alive || !e?.alive || e.team === p.team || e.shieldUntil > now || this.phase !== 'playing') return;
    const how = p.ram && now - p.ram.at < 350 ? p.ram.how : e.frozenUntil > now ? 'ram' : null;
    if (!how || (how === 'orbit' && e.action?.w === 'orbit')) return;
    const recent = (o) => [o.kart, ...o.trail.filter((s) => now - s.t < MAX_CATCH_UP_MS + VIEW_DELAY_MS + 100)];
    const mine = recent(p).slice(0, 1).concat(p.trail.slice(-4));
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
      if (!t.alive || t.shieldUntil > now) continue;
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
    if (!t.alive || t.shieldUntil > now) return;
    if (t.action?.w === 'orbit' && amt < MAX_HP) {
      // A tenth is blocked. Tallied across hits, so health stays a whole number.
      const spared = (t.action.spared || 0) + amt;
      t.action.spared = spared % 10;
      amt -= Math.floor(spared / 10);
    }
    t.hp -= amt;
    if (attackerId && attackerId !== t.id) { t.lastAttacker = attackerId; t.lastAttackT = now; }
    this.events.push({ k: 'hit', v: t.id, a: attackerId || 0 });
    if (t.hp <= 0) this.kill(t, this.players.get(attackerId), how);
  }

  knock(t, vx, vy, vz) {
    if (!t.alive || t.shieldUntil > Date.now()) return;
    const k = t.kart;
    k.vx += vx; k.vz += vz; k.vy = vy; k.grounded = false; k.speed *= 0.3;
    if (!t.bot) {
      this.sendTo(t, { t: 'kb', vx: r2(vx), vy: r2(vy), vz: r2(vz) });
    }
  }

  // shot is the projectile that went off, so browsers that already drew the blast skip it
  explode(x, y, z, ownerId, team, spec, how, target = null, shot = null) {
    const radius = spec.blast;
    if (!spec.silent) this.events.push({ k: 'explode', x: r2(x), y: r2(y), z: r2(z), r: radius, w: how, ...(shot ? { i: shot.id, o: shot.owner, n: shot.tag } : {}) });
    for (const e of this.players.values()) {
      if (!e.alive || e.team === team) continue;
      const dx = e.kart.x - x, dy = e.kart.y + 0.6 - y, dz = e.kart.z - z;
      const gap = spec.fromBody ? Math.max(0, Math.sqrt(bodyDist2(e.kart, { x, z })) - KART_RADIUS) : Math.hypot(dx, dz);
      const d = Math.hypot(gap, dy);
      const direct = e === target;
      if (!direct && (d > radius || !los(x, y, z, e.kart.x, e.kart.y + 0.6, e.kart.z))) continue;
      const f = Math.min(1, Math.max(0, (d - 2.5) / (radius - 2.5)));
      let damage = direct ? spec.dmg : spec.rings ? spec.rings.find(([r]) => d <= r)[1] : Math.round(spec.splash[0] + (spec.splash[1] - spec.splash[0]) * f);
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
    if (!attacker && v.lastAttacker && now - v.lastAttackT < 6000) {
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
    this.events.push({
      k: 'kill', a: attacker && attacker !== v ? attacker.id : 0, v: v.id, how,
      x: r2(k.x), y: r2(Math.max(k.y, KILL_Y)), z: r2(k.z),
    });
    if (v.carrying) this.dropFlag(v, how === 'fell');
  }

  // ---------- flags ----------

  returnFlag(team, by, silent = false) {
    const b = flagBases[team];
    this.flags[team] = { state: 'home', x: b.x, y: b.y, z: b.z, carrier: 0, dropT: 0 };
    if (!silent) this.events.push({ k: 'flag', a: 'returned', tm: team, p: by ? by.id : 0 });
  }

  dropFlag(p, intoVoid) {
    const team = p.carrying;
    p.carrying = null;
    p.pickupId++;
    const k = p.kart;
    const g = intoVoid ? -Infinity : groundAt(k.x, k.z, k.y + 0.5);
    if (g === -Infinity || g < k.y - 6) { this.returnFlag(team, null); return; }
    this.flags[team] = { state: 'dropped', x: k.x, y: g, z: k.z, carrier: 0, dropT: Date.now(), droppedBy: p.id };
    this.events.push({ k: 'flag', a: 'dropped', tm: team, p: p.id });
  }

  updateFlags(now) {
    for (const team of TEAMS) {
      const f = this.flags[team];
      if (f.state === 'carried') {
        const c = this.players.get(f.carrier);
        if (!c || !c.alive || c.carrying !== team) { this.returnFlag(team, null); continue; }
        f.x = c.kart.x; f.y = c.kart.y; f.z = c.kart.z;
        continue;
      }
      if (f.state === 'dropped' && now - f.dropT > FLAG_RETURN_MS) { this.returnFlag(team, null); continue; }
      for (const p of this.players.values()) {
        if (!p.alive || (p.carrying && p.team !== team)) continue;
        if (f.droppedBy === p.id && now - f.dropT < DROP_LOCK_MS) continue;
        const radius = f.state === 'home' ? HOME_RADIUS : 3.4;
        if (dist2(p.kart, f) > radius * radius || Math.abs(p.kart.y - f.y) > 2.5) continue;
        if (p.team === team) {
          if (f.state === 'dropped') { this.returnFlag(team, p); break; }
        } else {
          this.flags[team] = { state: 'carried', x: p.kart.x, y: p.kart.y, z: p.kart.z, carrier: p.id, dropT: 0 };
          // The flag owns the use button. Already activated sequences finish.
          if (!p.action) this.spend(p);
          p.pickupId++;
          p.carrying = team;
          this.events.push({ k: 'flag', a: 'taken', tm: team, p: p.id });
          break;
        }
      }
    }
    // Captures
    for (const p of this.players.values()) {
      if (!p.alive || !p.carrying) continue;
      const own = this.flags[p.team];
      const base = flagBases[p.team];
      if (own.state !== 'home' || dist2(p.kart, base) > Math.max(4.2, HOME_RADIUS) ** 2 || Math.abs(p.kart.y - base.y) > 2.5) continue;
      const enemy = p.carrying;
      p.carrying = null;
      p.caps++;
      this.score[p.team]++;
      this.returnFlag(enemy, null, true);
      this.events.push({ k: 'flag', a: 'captured', tm: enemy, p: p.id });
      if (this.score[p.team] >= this.capLimit) this.endMatch(p.team);
    }
  }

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
    const at = when - VIEW_DELAY_MS;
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
      const near = when >= pr.liveAt && [...this.players.values()].some((e) => e.alive && e.team !== pr.team && e.shieldUntil <= now
        && Math.abs(e.kart.y - pr.y) < 2 && bodyDist2(e.kart, pr) < (KART_RADIUS + STICKY.near) ** 2 && los(pr.x, pr.y + 0.5, pr.z, e.kart.x, e.kart.y + 0.8, e.kart.z));
      if (when < pr.fuseAt && !near) return false;
      boom(pr.x, pr.y, pr.z);
      return true;
    }
    // Swept movement in short steps so fast or small shots cannot skip thin walls
    const time = Math.min(dt, pr.life);
    const n = Math.max(1, Math.ceil(Math.hypot(pr.vx, pr.vy, pr.vz) * time / 0.3));
    const h = time / n;
    const shooter = this.players.get(pr.owner), seen = new Map();
    const ended = (x, y, z, c) => this.events.push({ k: 'spark', x: r2(x), y: r2(y), z: r2(z), c, i: pr.id, o: pr.owner, n: pr.tag });
    for (let i = 0; i < n; i++) {
      const px = pr.x, py = pr.y, pz = pr.z;
      flyShot(pr, pr.kind, h);
      pr.life -= h;
      pr.arm -= h;

      let target = null;
      if (d.r > 0 && pr.arm <= 0) {
        for (const e of this.players.values()) {
          if (!e.alive || e.team === pr.team) continue;
          const k = seen.get(e) || seen.set(e, this.seenKart(e, shooter, when)).get(e);
          if (bodyDist2(k, pr) < d.r * d.r && Math.abs(k.y + 0.6 - pr.y) < 1.8) { target = e; break; }
        }
      }
      const hitWorld = d.grav ? hitsTerrain(pr, py) : solidAt(pr.x, pr.y, pr.z);
      if (hitWorld) target = null;
      if (!target && !hitWorld) {
        if (pr.life >= 1e-8 && pr.y >= KILL_Y) continue;
        // Snowballs break up at the end of their flight
        if (pr.kind === 'frost') ended(pr.x, pr.y, pr.z, 1);
        return true;
      }
      if (d.stick && hitWorld) {
        if (!settleSticky(pr, px, py, pz)) { if (pr.life > 0 && py > KILL_Y) continue; return true; }
        Object.assign(pr, { x: px, y: py, z: pz, vx: 0, vy: 0, vz: 0, stuck: true, fuseAt: when + STICKY.fuseMs, liveAt: when + STICKY.armMs });
        this.events.push({ k: 'stick', x: r2(px), y: r2(py), z: r2(pz) });
        return false;
      }
      if (pr.kind === 'airstrike') {
        ended(px, py, pz, 0);
        this.callStrike(pr, now);
        return true;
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
          if (!e.alive || e.team === m.team) continue;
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
    const now = Date.now();
    const dt = Math.min(0.1, (now - this.lastTick) / 1000);
    this.lastTick = now;
    // Nobody connected: hold the match at a fresh state instead of simulating bots for nobody
    if (!this.alwaysRun && !this.occupied()) {
      if (this.score.red || this.score.blue || now - this.startT > 5000) this.resetMatch();
      this.events = [];
      return;
    }
    if (this.phase === 'ended' && now >= this.restartAt) this.resetMatch();
    const playing = this.phase === 'playing';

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
        } else if (p.held && now - p.held.time < 250) p.owed = Math.min(4, p.owed + 1);
        else p.owed = 0;
        if (p.held && now - p.held.time < 250 && playing && p.frozenUntil <= now) inp = p.held;
      }
      drivers.push([p, inp]);
    }
    for (let i = 0; i < 2; i++) {
      for (const [p, inp] of drivers) if (p.alive) stepKart(p.kart, inp, 1 / 60);
      // Measure the incoming ram before collision response removes the impact speed.
      if (playing) this.updateContacts(now);
      const alive = all.filter((p) => p.alive);
      for (const p of alive) collideKarts(p.kart, alive.filter((o) => o.team === p.team || !(ramming(p.kart) || ramming(o.kart))).map((o) => o.kart));
    }

    for (const p of all) {
      if (!p.alive && playing && now >= p.respawnAt) this.spawn(p);
      if (p.alive && p.kart.y < KILL_Y) this.kill(p, null, 'fell');
      if (p.alive && blocked(p.kart.x, p.kart.z, p.kart.y) && p.kart.y < -3) this.kill(p, null, 'fell');
    }

    for (const p of all) {
      const { x, y, z, yaw } = p.kart;
      p.trail.push({ t: now, x, y, z, yaw });
      if (p.trail.length > TRAIL) p.trail.shift();
    }

    if (playing) {
      for (const p of all) if (p.fires.length) this.flushFires(p, now);
      this.updateActions(now);
      this.updateProjectiles(dt, now);
      this.updateSentries(dt, now);
      this.updateStrikes(now);
      this.updateFlags(now);
      if (this.phase === 'playing') this.updateBoxes(now);
      if (this.phase === 'playing' && now - this.startT >= this.matchMs) {
        const s = this.score;
        this.endMatch(s.red === s.blue ? 'draw' : s.red > s.blue ? 'red' : 'blue');
      }
    }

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
        id: p.id, name: p.name, team: p.team, bot: p.bot, st: p.brain?.style.label, k: p.kills, d: p.deaths, c: p.caps,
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
      ps.push([p.id, r2(k.x), r2(k.y), r2(k.z), r2(k.yaw), Math.max(0, Math.ceil(p.hp)), fl,
        p.weapon ? WEAPON_LIST.indexOf(p.weapon) + 1 : 0, p.ammo,
        p.alive ? 0 : Math.max(0, Math.ceil((p.respawnAt - now) / 1000)),
        p.pickupId, orbit ? now - p.action.t0 : 0]);
    }
    const flagState = { home: 0, carried: 1, dropped: 2 };
    const tl = this.phase === 'playing'
      ? Math.max(0, Math.ceil((this.matchMs - (now - this.startT)) / 1000))
      : Math.max(0, Math.ceil((this.restartAt - now) / 1000));
    const snapshot = {
      t: 's', st: now, ph: this.phase === 'playing' ? 'p' : 'e', w: this.winner, tl,
      sc: [this.score.red, this.score.blue],
      p: ps,
      f: TEAMS.map((t) => { const f = this.flags[t]; return [flagState[f.state], r2(f.x), r2(f.y), r2(f.z), f.carrier]; }),
      b: this.boxes.map((b) => (b.active ? 1 : 0)).join(''),
      r: this.projectiles.map((r) => [r.id, PROJ_KINDS.indexOf(r.kind), r2(r.x), r2(r.y), r2(r.z), r2(r.vx), r2(r.vy), r2(r.vz), r.stuck ? 1 : 0, r.team === 'red' ? 0 : 1, r.owner, r.tag, r.arm > 0 ? 1 : 0]),
      m: this.mines.map((m) => [m.id, r2(m.x), r2(m.y), r2(m.z), m.team === 'red' ? 0 : 1, now >= m.armAt ? 1 : 0, m.decoy ? 1 : 0]),
      g: this.sentries.map((s) => [s.id, r2(s.x), r2(s.y), r2(s.z), s.team === 'red' ? 0 : 1]),
      e: this.events,
    };
    // Encode the shared part once, then add each driver's own state to it
    const text = JSON.stringify(snapshot);
    for (const p of this.players.values()) {
      if (p.bot || p.ws?.readyState !== 1) continue;
      const self = { q: p.spawnSeq, ack: p.ack, kart: p.kart, frozen: Math.max(0, p.frozenUntil - now) };
      p.ws.send(`${text.slice(0, -1)},"self":${JSON.stringify(self)}}`);
    }
    if (this.watchers.size) {
      for (const ws of this.watchers) if (ws.readyState === 1) ws.send(text);
    }
    this.events = [];
  }
}
