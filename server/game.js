import {
  ARENA, TEAMS, spawns, flagBases, boxSpots, groundAt, blocked, solidAt, KILL_Y,
} from '../shared/map.js';
import { newKart, stepKart, collideKarts } from '../shared/physics.js';
import {
  WEAPONS, WEAPON_LIST, PROJ, PROJ_KINDS, SEQ, SENTRY, CHARGE_MAX, chargePower, lobLaunch, orbitBall,
} from '../shared/weapons.js';
import { BotBrain } from './bots.js';

export { WEAPONS, WEAPON_LIST };

const BOT_NAMES = ['Nimbus', 'Zephyr', 'Cirrus', 'Gusty', 'Squall', 'Mistral', 'Comet', 'Bolt',
  'Sirocco', 'Tempest', 'Drizzle', 'Haze', 'Stratus', 'Vortex', 'Breeze', 'Thunder'];

const RESPAWN_MS = 3000;
const FLAG_RETURN_MS = 20000;
const BOX_RESPAWN_MS = 7000;
const FREEZE_RAM_DMG = 70;
const other = (t) => (t === 'red' ? 'blue' : 'red');
const r2 = (v) => Math.round(v * 100) / 100;
const dist2 = (a, b) => (a.x - b.x) ** 2 + (a.z - b.z) ** 2;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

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
  constructor({ teamSize = 4, capLimit = 3, matchSeconds = 480, bots = true, alwaysRun = false, items = null } = {}) {
    this.alwaysRun = alwaysRun;
    // Optional restricted drop pool for calibration sessions
    this.itemPool = items && items.length ? items.filter((w) => WEAPONS[w]) : WEAPON_LIST;
    if (!this.itemPool.length) this.itemPool = WEAPON_LIST;
    this.teamSize = teamSize;
    this.capLimit = capLimit;
    this.matchMs = matchSeconds * 1000;
    this.botsEnabled = bots;
    this.players = new Map();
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
      kart: newKart(0, 50, 0, 0), hp: 100, alive: false, respawnAt: 0, spawnSeq: 0,
      weapon: null, ammo: 0, pickupId: 0, lastSeq: -1, cdUntil: 0, charge: null, action: null,
      shieldUntil: 0, boostUntil: 0, frozenUntil: 0,
      kills: 0, deaths: 0, caps: 0, carrying: null, lastAttacker: 0, lastAttackT: 0,
    };
  }

  pickTeam(pref) {
    const humans = { red: 0, blue: 0 }, total = { red: 0, blue: 0 };
    for (const p of this.players.values()) { total[p.team]++; if (!p.bot) humans[p.team]++; }
    if ((pref === 'red' || pref === 'blue') && humans[pref] <= humans[other(pref)]) return pref;
    if ((pref === 'red' || pref === 'blue') && humans[pref] < this.teamSize) return pref;
    if (humans.red !== humans.blue) return humans.red < humans.blue ? 'red' : 'blue';
    return Math.random() < 0.5 ? 'red' : 'blue';
  }

  addHuman(ws, name, pref) {
    name = String(name || '').replace(/[<>&"]/g, '').trim().slice(0, 16) || 'Racer';
    const team = this.pickTeam(pref);
    const p = this.makePlayer(name, team, false);
    p.ws = ws;
    this.players.set(p.id, p);
    this.balanceBots();
    this.sendTo(p, { t: 'welcome', arena: ARENA, id: p.id, team, capLimit: this.capLimit });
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
    this.sentries = this.sentries.filter((s) => s.owner !== id);
    this.players.delete(id);
    if (!silent) {
      this.events.push({ k: 'leave', n: p.name, tm: p.team });
      this.balanceBots();
      this.sendRoster();
    }
  }

  balanceBots() {
    for (const team of TEAMS) {
      const members = [...this.players.values()].filter((p) => p.team === team);
      const humans = members.filter((p) => !p.bot).length;
      const want = this.botsEnabled ? Math.max(0, this.teamSize - humans) : 0;
      const bots = members.filter((p) => p.bot);
      while (bots.length > want) this.removePlayer(bots.pop().id, true);
      while (bots.length < want) {
        const used = new Set([...this.players.values()].map((p) => p.name));
        const name = BOT_NAMES.find((n) => !used.has(n)) || 'Bot' + this.nextId;
        const b = this.makePlayer(name, team, true);
        b.brain = new BotBrain(this, b);
        this.players.set(b.id, b);
        this.spawn(b);
        bots.push(b);
      }
      bots.forEach((b, i) => { b.brain.role = i % 2 === 0 ? 'attacker' : 'defender'; });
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
    p.hp = 100;
    p.alive = true;
    this.cancelActions(p);
    p.weapon = null;
    p.ammo = 0;
    p.carrying = null;
    p.shieldUntil = now + 2500;
    p.spawnSeq++;
    p.boostUntil = 0;
    p.controls = [];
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
        p.controls.push({ s: m.s, time: now, throttle: axis(m.throttle), steer: axis(m.steer), drift: m.drift === true });
        // Commands describe intent only. Backlogs cannot buy extra simulation time.
        if (p.controls.length > 4) p.controls.shift();
        break;
      }
      // Fire edges: d = 1 press, 0 release; s = input sequence; w = pickup id; c = cancel
      case 'fire': {
        if (!Number.isInteger(m.s) || m.s <= p.lastSeq) return;
        p.lastSeq = m.s;
        if (m.w !== p.pickupId) return;
        if (m.d === 1) this.press(p);
        else this.release(p, !!m.c);
        break;
      }
      case 'reset': if (p.alive && this.phase === 'playing') this.kill(p, null, 'reset'); break;
    }
  }

  // ---------- match ----------

  resetMatch() {
    const now = Date.now();
    this.score = { red: 0, blue: 0 };
    this.flags = {};
    for (const t of TEAMS) this.returnFlag(t, null, true);
    this.boxes = boxSpots.map((b) => ({ x: b.x, y: b.y, z: b.z, active: true, t: 0 }));
    this.projectiles = [];
    this.mines = [];
    this.sentries = [];
    this.phase = 'playing';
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
    p.kart.orbitT = 0;
    p.weapon = null;
    p.ammo = 0;
    p.charge = null;
    p.action = null;
  }

  cancelActions(p) {
    p.kart.orbitT = 0;
    p.charge = null;
    p.action = null;
    p.frozenUntil = 0;
  }

  canUse(p, now) {
    return p.alive && p.weapon && this.phase === 'playing' && !p.action && !p.charge
      && now >= p.cdUntil && p.frozenUntil <= now;
  }

  press(p) {
    const now = Date.now();
    if (!this.canUse(p, now)) return;
    const w = p.weapon, def = WEAPONS[w];
    const k = p.kart;
    const fx = Math.sin(k.yaw), fz = Math.cos(k.yaw);
    const shoot = () => this.events.push({ k: 'shoot', w, p: p.id, x: r2(k.x), z: r2(k.z) });

    if (def.family === 'lob') {
      p.charge = { t0: now };
      this.events.push({ k: 'charge', p: p.id });
      return;
    }
    if (def.family === 'seq') {
      p.action = { w, t0: now, next: now, i: 0 };
      if (w === 'minigun') p.action.next = now + SEQ.minigunStartup;
      if (w === 'orbit') {
        p.action.hits = new Map();
        k.orbitT = SEQ.orbitMs / 1000;
      }
      shoot();
      return;
    }
    if (w === 'heavy') {
      this.spawnProj(p, 'heavy', k.x + fx * 2.4, k.y + 1.0, k.z + fz * 2.4, fx, 0, fz);
    } else if (w === 'rocket') {
      // Three parallel rockets from one activation, each with its own collision
      for (const side of [-1.1, 0, 1.1]) {
        this.spawnProj(p, 'rocket', k.x + fx * 2.2 + fz * side, k.y + 0.9, k.z + fz * 2.2 - fx * side, fx, 0, fz);
      }
    } else if (w === 'frost') {
      for (const a of [-0.09, 0, 0.09]) {
        const dx = Math.sin(k.yaw + a), dz = Math.cos(k.yaw + a);
        this.spawnProj(p, 'frost', k.x + dx * 2.2, k.y + 0.9, k.z + dz * 2.2, dx, 0, dz);
      }
    } else if (w === 'boost') {
      k.boostT = 3;
      if (!p.bot) this.sendTo(p, { t: 'boost', d: 3 });
      p.boostUntil = now + 3000;
    } else if (w === 'shield') {
      p.shieldUntil = now + 6000;
    }
    shoot();
    this.spend(p);
  }

  release(p, cancel = false) {
    if (!p.charge) return;
    if (cancel || !p.alive || this.phase !== 'playing') { p.charge = null; return; }
    this.throwLob(p, (Date.now() - p.charge.t0) / 1000);
  }

  throwLob(p, heldS) {
    const now = Date.now();
    const w = p.weapon, k = p.kart;
    const power = chargePower(heldS);
    p.charge = null;
    this.events.push({ k: 'shoot', w, p: p.id, x: r2(k.x), z: r2(k.z) });
    if (w === 'cannon') {
      p.action = { w, t0: now, next: now, i: 0, power };
      return;
    }
    const s = lobLaunch(k, power);
    this.spawnProj(p, w === 'sticky' ? 'sticky' : 'drone', s.x, s.y, s.z, s.vx, s.vy, s.vz, true);
    this.spend(p);
  }

  // dir (dx, dy, dz) is a unit vector unless raw = true, in which case it is a velocity
  spawnProj(p, kind, x, y, z, dx, dy, dz, raw = false) {
    const d = PROJ[kind];
    const sp = raw ? 1 : d.speed;
    const how = { bullet: 'burst', shell: 'cannon', drone: 'sentry' }[kind] || kind;
    this.projectiles.push({
      id: this.nextId++, kind, owner: p.id, team: p.team, how,
      x, y, z, vx: dx * sp, vy: dy * sp, vz: dz * sp, life: d.life, stuck: false,
    });
  }

  updateActions(now) {
    for (const p of this.players.values()) {
      if (p.charge && now - p.charge.t0 >= CHARGE_MAX * 1000) this.throwLob(p, CHARGE_MAX);
      const a = p.action;
      if (!a) continue;
      const k = p.kart;
      if (a.w === 'burst') {
        // Heading is sampled for each volley, so turning while it runs sprays the shots
        while (now >= a.next && a.i < WEAPONS.burst.count) {
          const fx = Math.sin(k.yaw), fz = Math.cos(k.yaw);
          for (const side of [-0.55, 0, 0.55]) {
            this.spawnProj(p, 'bullet', k.x + fx * 2 + fz * side, k.y + 0.9, k.z + fz * 2 - fx * side, fx, 0, fz);
          }
          this.events.push({ k: 'shoot', w: 'burst', p: p.id, x: r2(k.x), z: r2(k.z) });
          a.i++;
          a.next += SEQ.burstGap;
        }
        p.ammo = WEAPONS.burst.count - a.i;
        if (a.i >= WEAPONS.burst.count) this.spend(p);
      } else if (a.w === 'minigun') {
        // The HUD counter drains at a fixed rate; damage traces run on their own clock
        const run = Math.max(0, now - a.t0 - SEQ.minigunStartup);
        const drained = Math.min(WEAPONS.minigun.count, Math.floor((run * SEQ.minigunRate) / 1000));
        p.ammo = WEAPONS.minigun.count - drained;
        while (now >= a.next && a.next <= a.t0 + SEQ.minigunStartup + (WEAPONS.minigun.count * 1000) / SEQ.minigunRate) {
          this.gunTrace(p);
          a.next += SEQ.minigunTick;
        }
        if (drained >= WEAPONS.minigun.count) this.spend(p);
      } else if (a.w === 'mine') {
        while (now >= a.next && a.i < WEAPONS.mine.count) {
          this.dropMine(p, a.next);
          a.i++;
          a.next += SEQ.mineGap;
        }
        p.ammo = WEAPONS.mine.count - a.i;
        if (a.i >= WEAPONS.mine.count) this.spend(p);
      } else if (a.w === 'orbit') {
        const el = now - a.t0;
        p.ammo = Math.max(0, Math.ceil((SEQ.orbitMs - el) / 1000));
        this.orbitContacts(p, a, el, now);
        if (el >= SEQ.orbitMs) this.spend(p);
      } else if (a.w === 'cannon') {
        while (now >= a.next && a.i < WEAPONS.cannon.count) {
          // Slight spread so the four shells land apart
          const jitter = [[0, 0], [-0.05, -0.05], [0.05, 0.04], [0, 0.08]][a.i];
          const s = lobLaunch(k, Math.min(1, a.power + jitter[1]), jitter[0]);
          this.spawnProj(p, 'shell', s.x, s.y, s.z, s.vx, s.vy, s.vz, true);
          a.i++;
          a.next += SEQ.mortarGap;
        }
        p.ammo = WEAPONS.cannon.count - a.i;
        if (a.i >= WEAPONS.cannon.count) this.spend(p);
      }
    }
  }

  dropMine(p, t) {
    const k = p.kart;
    const fx = Math.sin(k.yaw), fz = Math.cos(k.yaw);
    const mx = k.x - fx * 2.8, mz = k.z - fz * 2.8;
    const g = groundAt(mx, mz, k.y + 0.5);
    if (g > -Infinity) {
      this.mines.push({ id: this.nextId++, owner: p.id, team: p.team, x: mx, y: g, z: mz, armAt: t + 700, expire: t + 40000 });
    }
    this.events.push({ k: 'shoot', w: 'mine', p: p.id, x: r2(k.x), z: r2(k.z) });
  }

  orbitContacts(p, a, el, now) {
    const k = p.kart;
    for (let i = 0; i < SEQ.orbitBalls; i++) {
      const b = orbitBall(k.x, k.y, k.z, el, i);
      for (const e of this.players.values()) {
        if (!e.alive || e.team === p.team) continue;
        if ((a.hits.get(e.id) || 0) > now) continue;
        if (dist2(e.kart, b) > 2.2 * 2.2 || Math.abs(e.kart.y + 0.6 - b.y) > 2) continue;
        a.hits.set(e.id, now + 500);
        const dx = e.kart.x - k.x, dz = e.kart.z - k.z, d = Math.hypot(dx, dz) || 1;
        this.knock(e, (dx / d) * 12, 6, (dz / d) * 12);
        this.damage(e, 25, p.id, 'orbit');
      }
    }
  }

  // Gatling: lock onto the nearest visible enemy in a forward cone, otherwise fire straight
  gunTrace(p) {
    const k = p.kart;
    const ox = k.x + Math.sin(k.yaw) * 1.6, oy = k.y + 1.0, oz = k.z + Math.cos(k.yaw) * 1.6;
    let best = null, bd = 40;
    for (const e of this.players.values()) {
      if (!e.alive || e.team === p.team) continue;
      const dx = e.kart.x - ox, dz = e.kart.z - oz, d = Math.hypot(dx, dz);
      if (d > bd || Math.abs(wrap(Math.atan2(dx, dz) - k.yaw)) > 0.6) continue;
      if (Math.abs(e.kart.y + 0.6 - oy) > 4) continue;
      if (!los(ox, oy, oz, e.kart.x, e.kart.y + 0.8, e.kart.z)) continue;
      best = e; bd = d;
    }
    if (!best) { this.hitscan(p, Math.sin(k.yaw), Math.cos(k.yaw), 6, 'minigun'); return; }
    this.events.push({ k: 'tracer', p: p.id, a: [r2(ox), r2(oy), r2(oz)], b: [r2(best.kart.x), r2(best.kart.y + 0.9), r2(best.kart.z)] });
    this.damage(best, 6, p.id, 'minigun');
  }

  hitscan(p, fx, fz, dmg, how) {
    const k = p.kart;
    const range = 42;
    const ox = k.x + fx * 1.6, oy = k.y + 1.0, oz = k.z + fz * 1.6;
    // How far before the ray hits the level
    let wallD = range;
    for (let d = 1; d <= range; d += 1) {
      if (solidAt(ox + fx * d, oy, oz + fz * d)) { wallD = d; break; }
    }
    let best = null, bestAlong = wallD;
    for (const e of this.players.values()) {
      if (!e.alive || e.team === p.team) continue;
      const dx = e.kart.x - ox, dz = e.kart.z - oz;
      const along = dx * fx + dz * fz;
      if (along < 0 || along > bestAlong) continue;
      const perp = Math.abs(dx * fz - dz * fx);
      if (perp > 1.6 + along * 0.05) continue;
      if (Math.abs(e.kart.y + 0.6 - oy) > 3) continue;
      best = e; bestAlong = along;
    }
    const end = best ? best.kart : { x: ox + fx * bestAlong, y: oy - 1, z: oz + fz * bestAlong };
    this.events.push({ k: 'tracer', p: p.id, a: [r2(ox), r2(oy), r2(oz)], b: [r2(end.x), r2(end.y + 0.9), r2(end.z)] });
    if (best) this.damage(best, dmg, p.id, how);
  }

  freeze(t, ms) {
    const now = Date.now();
    if (!t.alive || t.shieldUntil > now) return;
    t.frozenUntil = now + ms;
    t.boostUntil = t.kart.boostT = t.kart.speed = 0;
    t.kart.vx *= 0.2;
    t.kart.vz *= 0.2;
    t.charge = null;
    this.events.push({ k: 'freeze', v: t.id });
    if (!t.bot) this.sendTo(t, { t: 'freeze', d: ms });
  }

  // A frozen kart shatters when an enemy rams it at speed
  updateFrozen(now) {
    for (const t of this.players.values()) {
      if (!t.alive || t.frozenUntil <= now) continue;
      for (const e of this.players.values()) {
        if (!e.alive || e.team === t.team) continue;
        if (Math.hypot(e.kart.vx, e.kart.vz) < 9) continue;
        if (dist2(e.kart, t.kart) > 2.9 * 2.9 || Math.abs(e.kart.y - t.kart.y) > 1.6) continue;
        t.frozenUntil = 0;
        if (!t.bot) this.sendTo(t, { t: 'freeze', d: 0 });
        this.events.push({ k: 'shatter', v: t.id, x: r2(t.kart.x), y: r2(t.kart.y), z: r2(t.kart.z) });
        this.damage(t, FREEZE_RAM_DMG, e.id, 'ram');
        break;
      }
    }
  }

  damage(t, amt, attackerId, how) {
    const now = Date.now();
    if (!t.alive || t.shieldUntil > now) return;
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

  explode(x, y, z, ownerId, team, maxDmg, radius, how) {
    this.events.push({ k: 'explode', x: r2(x), y: r2(y), z: r2(z), r: radius });
    for (const e of this.players.values()) {
      if (!e.alive || e.team === team) continue;
      const dx = e.kart.x - x, dy = e.kart.y + 0.6 - y, dz = e.kart.z - z;
      const d = Math.hypot(dx, dy, dz);
      if (d > radius) continue;
      const f = d / radius;
      const hd = Math.hypot(dx, dz) || 1;
      const kick = radius > 6 ? 1.4 : 1;
      this.knock(e, (dx / hd) * 15 * kick * (1 - f * 0.5), 10 * kick * (1 - f * 0.4), (dz / hd) * 15 * kick * (1 - f * 0.5));
      this.damage(e, maxDmg * (1 - 0.65 * f), ownerId, how);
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
    const k = p.kart;
    const g = intoVoid ? -Infinity : groundAt(k.x, k.z, k.y + 0.5);
    if (g === -Infinity || g < k.y - 6) { this.returnFlag(team, null); return; }
    this.flags[team] = { state: 'dropped', x: k.x, y: g, z: k.z, carrier: 0, dropT: Date.now() };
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
        if (!p.alive || p.carrying) continue;
        if (dist2(p.kart, f) > 3.4 * 3.4 || Math.abs(p.kart.y - f.y) > 2.5) continue;
        if (p.team === team) {
          if (f.state === 'dropped') { this.returnFlag(team, p); break; }
        } else {
          this.flags[team] = { state: 'carried', x: p.kart.x, y: p.kart.y, z: p.kart.z, carrier: p.id, dropT: 0 };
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
      if (own.state !== 'home' || dist2(p.kart, base) > 4.2 * 4.2 || Math.abs(p.kart.y - base.y) > 2.5) continue;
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
        if (!p.alive || p.weapon) continue;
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
    p.kart.orbitT = 0;
    p.weapon = w;
    p.ammo = WEAPONS[w].count;
    p.pickupId++;
    p.charge = null;
    p.action = null;
    p.cdUntil = now + 250;
  }

  updateProjectiles(dt, now) {
    const keep = [];
    for (const pr of this.projectiles) {
      const d = PROJ[pr.kind];
      if (pr.stuck) {
        // Sticky bomb: proximity trigger once armed, with a backup fuse
        let boom = now >= pr.fuseAt;
        if (!boom && now >= pr.armAt) {
          for (const e of this.players.values()) {
            if (!e.alive || e.team === pr.team) continue;
            if ((e.kart.x - pr.x) ** 2 + (e.kart.y + 0.6 - pr.y) ** 2 + (e.kart.z - pr.z) ** 2 < 4.5 * 4.5) { boom = true; break; }
          }
        }
        if (boom) this.explode(pr.x, pr.y, pr.z, pr.owner, pr.team, d.dmg, d.blast, pr.how);
        else keep.push(pr);
        continue;
      }
      // Swept movement in short steps so fast or small shots cannot skip thin walls
      const travel = Math.hypot(pr.vx, pr.vy, pr.vz) * dt;
      const n = Math.max(1, Math.ceil(travel / 0.8));
      const h = dt / n;
      let done = false;
      for (let i = 0; i < n && !done; i++) {
        const px = pr.x, py = pr.y, pz = pr.z;
        pr.vy -= d.grav * h;
        pr.x += pr.vx * h; pr.y += pr.vy * h; pr.z += pr.vz * h;
        pr.life -= h;

        let target = null;
        if (d.r > 0) {
          for (const e of this.players.values()) {
            if (!e.alive || e.team === pr.team) continue;
            if (dist2(e.kart, pr) < d.r * d.r && Math.abs(e.kart.y + 0.6 - pr.y) < 1.8) { target = e; break; }
          }
        }
        const g = d.grav ? groundAt(pr.x, pr.z, py + 0.5) : -Infinity;
        const hitWorld = solidAt(pr.x, pr.y, pr.z) || (g > -Infinity && pr.y <= g);
        if (!target && !hitWorld) {
          if (pr.life <= 0 || pr.y < KILL_Y) {
            done = true;
            if (d.blast && pr.y > KILL_Y) this.explode(pr.x, pr.y, pr.z, pr.owner, pr.team, d.dmg, d.blast, pr.how);
          }
          continue;
        }
        done = true;
        if (d.deploy) {
          if (hitWorld) this.deploySentry(pr, px, py, pz, now);
          continue;
        }
        if (d.stick && hitWorld && !target) {
          pr.x = px; pr.y = py; pr.z = pz;
          pr.vx = pr.vy = pr.vz = 0;
          pr.stuck = true;
          pr.armAt = now + 400;
          pr.fuseAt = now + 3000;
          this.events.push({ k: 'stick', x: r2(px), y: r2(py), z: r2(pz) });
          done = false;
          break;
        }
        if (d.blast) this.explode(pr.x, pr.y, pr.z, pr.owner, pr.team, d.dmg, d.blast, pr.how);
        else {
          this.events.push({ k: 'spark', x: r2(pr.x), y: r2(pr.y), z: r2(pr.z), c: pr.kind === 'frost' ? 1 : 0 });
          if (target) {
            this.damage(target, d.dmg, pr.owner, pr.how);
            if (d.freeze) this.freeze(target, d.freeze);
          }
        }
      }
      if (!done) keep.push(pr);
    }
    this.projectiles = keep;

    const keepM = [];
    for (const m of this.mines) {
      if (now > m.expire) { this.events.push({ k: 'explode', x: r2(m.x), y: r2(m.y), z: r2(m.z), r: 1.5 }); continue; }
      let hit = false;
      if (now >= m.armAt) {
        for (const e of this.players.values()) {
          if (!e.alive || e.team === m.team) continue;
          if (dist2(e.kart, m) < 2.4 * 2.4 && Math.abs(e.kart.y - m.y) < 1.6) { hit = true; break; }
        }
      }
      if (hit) this.explode(m.x, m.y + 0.5, m.z, m.owner, m.team, 75, 4.5, 'mine');
      else keepM.push(m);
    }
    this.mines = keepM;
  }

  deploySentry(pr, x, y, z, now) {
    const g = groundAt(x, z, y + 1);
    if (g === -Infinity) return;
    this.sentries.push({
      id: this.nextId++, owner: pr.owner, team: pr.team, x, y: g + SENTRY.hover, z,
      until: now + SENTRY.life, next: now + 600, yaw: 0,
    });
    this.events.push({ k: 'deploy', x: r2(x), y: r2(g), z: r2(z) });
  }

  updateSentries(now) {
    this.sentries = this.sentries.filter((s) => {
      if (now >= s.until) { this.events.push({ k: 'explode', x: r2(s.x), y: r2(s.y), z: r2(s.z), r: 1.5 }); return false; }
      let best = null, bd = SENTRY.range;
      for (const e of this.players.values()) {
        if (!e.alive || e.team === s.team) continue;
        const d = Math.hypot(e.kart.x - s.x, e.kart.y + 0.8 - s.y, e.kart.z - s.z);
        if (d > bd || !los(s.x, s.y, s.z, e.kart.x, e.kart.y + 0.8, e.kart.z)) continue;
        best = e; bd = d;
      }
      if (best) {
        s.yaw = Math.atan2(best.kart.x - s.x, best.kart.z - s.z);
        if (now >= s.next) {
          // Keep the intended cadence across fractional ticks without banking shots while idle.
          s.next = (now - s.next < 1000/30 + 1 ? s.next : now) + SENTRY.gap;
          this.events.push({ k: 'tracer', p: s.owner, a: [r2(s.x), r2(s.y), r2(s.z)], b: [r2(best.kart.x), r2(best.kart.y + 0.9), r2(best.kart.z)] });
          this.damage(best, SENTRY.dmg, s.owner, 'sentry');
        }
      }
      return true;
    });
  }

  tick() {
    const now = Date.now();
    const dt = Math.min(0.1, (now - this.lastTick) / 1000);
    this.lastTick = now;
    // Nobody connected: hold the match at a fresh state instead of simulating bots for nobody
    if (!this.alwaysRun && ![...this.players.values()].some((p) => !p.bot)) {
      if (this.score.red || this.score.blue || now - this.startT > 5000) this.resetMatch();
      this.events = [];
      return;
    }
    if (this.phase === 'ended' && now >= this.restartAt) this.resetMatch();
    const playing = this.phase === 'playing';

    const all = [...this.players.values()];
    const still = { throttle: 0, steer: 0, drift: false };
    const drivers = [];
    for (const p of all) {
      if (!p.alive) continue;
      let inp = still;
      if (p.bot) {
        if (playing && p.frozenUntil <= now) inp = p.brain.update(dt, now);
      } else {
        if (p.controls.length) {
          p.held = p.controls.shift();
          p.ack = p.held.s;
        }
        if (p.held && now - p.held.time < 250 && playing && p.frozenUntil <= now) inp = p.held;
      }
      drivers.push([p, inp]);
    }
    for (let i = 0; i < 2; i++) {
      for (const [p, inp] of drivers) if (p.alive) stepKart(p.kart, inp, 1 / 60);
      // Measure the incoming ram before collision response removes the impact speed.
      if (playing) this.updateFrozen(now);
      const karts = all.filter(p => p.alive).map(p => p.kart);
      for (const kart of karts) collideKarts(kart, karts);
    }

    for (const p of all) {
      if (!p.alive && playing && now >= p.respawnAt) this.spawn(p);
      if (p.alive && p.kart.y < KILL_Y) this.kill(p, null, 'fell');
      if (p.alive && blocked(p.kart.x, p.kart.z, p.kart.y) && p.kart.y < -3) this.kill(p, null, 'fell');
    }

    if (playing) {
      this.updateBoxes(now);
      this.updateActions(now);
      this.updateProjectiles(dt, now);
      this.updateSentries(now);
      this.updateFlags(now);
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
  }

  sendRoster() {
    this.lastRoster = Date.now();
    this.broadcast({
      t: 'roster',
      list: [...this.players.values()].map((p) => ({
        id: p.id, name: p.name, team: p.team, bot: p.bot, k: p.kills, d: p.deaths, c: p.caps,
      })),
    });
  }

  broadcastSnapshot(now) {
    const ps = [];
    for (const p of this.players.values()) {
      const k = p.kart;
      const orbit = p.action && p.action.w === 'orbit';
      const fl = (p.alive ? 1 : 0) | (p.shieldUntil > now ? 2 : 0)
        | (p.boostUntil > now || k.boostT > 0 ? 4 : 0) | (p.carrying ? 8 : 0)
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
      r: this.projectiles.map((r) => [r.id, PROJ_KINDS.indexOf(r.kind), r2(r.x), r2(r.y), r2(r.z), r2(r.vx), r2(r.vy), r2(r.vz), r.stuck ? 1 : 0, r.team === 'red' ? 0 : 1]),
      m: this.mines.map((m) => [m.id, r2(m.x), r2(m.y), r2(m.z), m.team === 'red' ? 0 : 1, now >= m.armAt ? 1 : 0]),
      y: this.sentries.map((s) => [s.id, r2(s.x), r2(s.y), r2(s.z), r2(s.yaw), s.team === 'red' ? 0 : 1]),
      e: this.events,
    };
    for (const p of this.players.values()) {
      if (p.bot) continue;
      const self = { q: p.spawnSeq, ack: p.ack, kart: p.kart, frozen: Math.max(0, p.frozenUntil - now) };
      this.sendTo(p, { ...snapshot, self });
    }
    this.events = [];
  }
}
