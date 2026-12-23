// CTF bot brains. TeamPlan hands out jobs (attack, defend, escort, return, hunt, kill, camp) from the
// state of the match and each driver's personality. BotBrain drives: waypoint navigation, limited sight, fights, dodging and pickup use.
import { boxSpots, waypoints, wpEdges, groundAt, blocked, solidAt, flagBases, spawns, lineClear } from '../shared/map.js';
import { WEAPONS, PROJ, GUN, STRIKE, lobRange, lobTime, chargePower, volleyPower, chargeTime, SLASH, slashPath, slashHits } from '../shared/weapons.js';
import { MAX_SPEED, PACE } from '../shared/physics.js';
import { isScoring } from '../shared/ctf.js';
import { portalExit } from '../shared/portal.js';

// think: seconds between decisions. react: ms before a newly seen kart or shot registers.
// aim: steering error in radians. pace: top throttle. slew: how fast the wheel turns.
// lead: share of target movement anticipated. dodge: chance to evade a shot. box: detour for a pickup.
export const BOT_LEVELS = {
  easy: { think: 0.9, react: 750, aim: 0.24, pace: 0.8, slew: 5, lead: 0, dodge: 0, box: 14, sight: 45, plan: 4000 },
  normal: { think: 0.5, react: 380, aim: 0.1, pace: 0.94, slew: 9, lead: 0.6, dodge: 0.35, box: 30, sight: 65, plan: 1200, tactics: true },
  hard: { think: 0.25, react: 170, aim: 0.03, pace: 1, slew: 16, lead: 1, dodge: 0.85, box: 40, sight: 85, plan: 500, tactics: true },
  // The same kart, items and eyes as everyone else. What makes it hard is teamwork: expert drivers share
  // what they see, rush the flag together, and escort whoever has it (up to that many).
  extreme: { think: 0.14, react: 140, aim: 0.02, pace: 1, slew: 18, lead: 1, dodge: 0.95, box: 70, sight: 90, plan: 250, tactics: true, expert: true, escort: 3 },
};
const CALL_MS = 2500; // how long a teammate's sighting is still worth acting on

// Personalities. Level sets how well a bot drives and shoots, style sets what it wants.
// free: job when nothing urgent is going on. cost: units added to a job, so negative means keen.
// reach: how far away a fight still tempts it. box: how far it goes for a pickup.
// fear: how wide it steers around danger. reckless: trades its own life for a kill.
export const BOT_STYLES = {
  runner: { label: 'Runner', free: 'attack', cost: { defend: 60, hunt: 10 }, reach: 0.55, box: 0.7, fear: 1.6 },
  hunter: { label: 'Hunter', free: 'kill', cost: { hunt: -50, defend: 50, return: 25 }, reach: 1.7, box: 1.6, fear: 0, reckless: true },
  guard: { label: 'Guard', free: 'defend', cost: { defend: -90, return: -30, escort: 40 }, reach: 0.9, box: 1.1, fear: 1 },
  camper: { label: 'Camper', free: 'camp', cost: { defend: -40, hunt: 10, escort: 30 }, reach: 1, box: 1.4, fear: 1 },
  allround: { label: 'All-rounder', free: 'attack', cost: {}, reach: 1, box: 1.3, fear: 1 },
};
// Every team gets a scorer, a guard and a killer before a camper or an all-rounder joins in.
export function pickStyle(used) {
  const count = (s) => used.filter((u) => u === s).length;
  const extra = Math.random() < 0.5 ? ['camper', 'allround'] : ['allround', 'camper'];
  return ['runner', 'guard', 'hunter', ...extra].reduce((a, b) => (count(b) < count(a) ? b : a));
}

export { lineClear };

const N = waypoints.length;
const adj = Array.from({ length: N }, () => []);
const drops = new Set();
for (const [a, b, lane, transition] of wpEdges) {
  const d = Math.hypot(waypoints[a].x - waypoints[b].x, waypoints[a].z - waypoints[b].z);
  adj[a].push([b, d, lane]);
  if (transition === 'drop') drops.add(a * N + b);
  else adj[b].push([a, d, lane]);
}

const BOOST_TURNS = [0, 0.12, -0.12, 0.25, -0.25, 0.4, -0.4, 0.6, -0.6];
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const LANES = [...new Set(wpEdges.map((e) => e[2]).filter(Boolean))];
const HUNT = new Set(['heavy', 'rocket', 'frost', 'burst', 'minigun', 'orbit', 'sticky', 'cannon', 'shield', 'sentry', 'airstrike', 'slash']);
const SHOT = { heavy: 'heavy', rocket: 'rocket', frost: 'frost', burst: 'bullet' };
const RANGE = { heavy: 45, rocket: 45, frost: 45, burst: 40 };
// Home, or on its way there with nobody able to touch it
const safe = (flag) => flag.state !== 'carried' && flag.state !== 'dropped';
const other = (team) => (team === 'red' ? 'blue' : 'red');
const gap = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

// Shortest driving distance between every pair of waypoints. One-way drops keep their direction.
const ROUTE = adj.map((_, from) => {
  const row = new Array(N).fill(Infinity), open = new Set([from]);
  row[from] = 0;
  for (const u of open) {
    open.delete(u);
    for (const [v, d] of adj[u]) if (row[u] + d < row[v]) { row[v] = row[u] + d; open.add(v); }
  }
  return row;
});
function closest(p) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < N; i++) {
    const w = waypoints[i], d = (w.x - p.x) ** 2 + (w.z - p.z) ** 2 + ((w.y - p.y) * 4) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}
// Approximate road distance, good enough to compare options
function travel(a, b) {
  const i = closest(a), j = closest(b), straight = gap(a, b);
  if (i === j) return straight;
  return Math.max(straight, ROUTE[i][j] + (gap(a, waypoints[i]) + gap(b, waypoints[j])) * 0.5);
}

function clearShot(a, b) {
  const d = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z), n = Math.ceil(d);
  for (let i = 1; i < n; i++) {
    const t = i / n;
    if (solidAt(a.x + (b.x - a.x) * t, a.y + 1 + (b.y - a.y) * t, a.z + (b.z - a.z) * t)) return false;
  }
  return true;
}

// Hold time that lands a lob roughly d units ahead on flat ground (same launch as lobLaunch).
function lobHold(d, speed, w) {
  const charge = chargeTime(w);
  let best = 0, err = Infinity;
  for (let p = 0; p <= 1.001; p += 0.025) {
    // A volley is centred on its target
    const full = chargePower(p * charge, w), power = w === 'cannon' ? volleyPower(full, 1.5) : full, e = Math.abs(lobRange(power) + speed * (charge * p + lobTime(power)) - d);
    if (e < err) { err = e; best = p; }
  }
  return best * charge * 1000;
}

// Boxes no road leads to, on ledges a kart can only drop onto or reverse up. Bots leave them alone unless they are up there.
export const perched = boxSpots.map((b) => !waypoints.some((w) => Math.hypot(w.x - b.x, w.z - b.z) < 60 && lineClear(w.x, w.y, w.z, b.x, b.z)));

function nearestWp(x, y, z, needClear) {
  const order = waypoints
    .map((w, i) => ({ i, d: (w.x - x) ** 2 + (w.z - z) ** 2 + ((w.y - y) * 4) ** 2 }))
    .sort((a, b) => a.d - b.d);
  if (needClear) {
    for (const o of order.slice(0, 5)) {
      const w = waypoints[o.i];
      if (lineClear(x, y, z, w.x, w.z)) return o.i;
    }
  }
  return order[0].i;
}

function findPath(from, to, lane, danger) {
  const dist = new Array(N).fill(Infinity), prev = new Array(N).fill(-1), done = new Array(N).fill(false);
  dist[from] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < N; i++) if (!done[i] && (u < 0 || dist[i] < dist[u])) u = i;
    if (u < 0 || dist[u] === Infinity || u === to) break;
    done[u] = true;
    for (const [v, d, l] of adj[u]) {
      const w = d * (l && lane && l !== lane ? 1.9 : 1) + (danger ? danger[v] : 0);
      if (dist[u] + w < dist[v]) { dist[v] = dist[u] + w; prev[v] = u; }
    }
  }
  const path = [];
  for (let u = to; u >= 0; u = prev[u]) { path.unshift(u); if (u === from) break; }
  return path[0] === from ? path : [to];
}

// Places to lie in wait: tucked beside cover, with a clear shot at a road the enemy
// uses to reach this base. Worked out once per team from the map itself.
const hides = {};
export function hideouts(team) {
  if (hides[team]) return hides[team];
  const base = flagBases[team], from = closest(flagBases[other(team)]), traffic = new Map();
  for (const lane of LANES) for (const i of findPath(from, closest(base), lane)) traffic.set(i, (traffic.get(i) || 0) + 1);
  const roads = [...traffic].map(([i, n]) => ({ ...waypoints[i], n }));
  const found = [];
  for (const w of waypoints) {
    if (w.x * base.x < 0 && Math.abs(w.x) > 30) continue; // stay out of the enemy half
    for (let a = 0; a < 6.28; a += 0.524) for (const r of [6, 11]) {
      const s = { x: w.x + Math.sin(a) * r, z: w.z + Math.cos(a) * r };
      s.y = groundAt(s.x, s.z, w.y);
      if (Math.abs(s.y - w.y) > 0.5 || blocked(s.x, s.z, s.y) || !lineClear(w.x, w.y, w.z, s.x, s.z)) continue;
      let open = 0, room = true;
      for (let b = 0; b < 6.28; b += 0.524) {
        const near = { x: s.x + Math.sin(b) * 3, z: s.z + Math.cos(b) * 3 };
        if (Math.abs(groundAt(near.x, near.z, s.y) - s.y) > 1) room = false; // space to turn around
        if (clearShot(s, { x: s.x + Math.sin(b) * 14, y: s.y, z: s.z + Math.cos(b) * 14 })) open++;
      }
      if (!room) continue;
      let view = 0, face = null, top = 0;
      for (const t of roads) {
        const d = gap(s, t);
        if (d < 12 || d > 45 || Math.abs(t.y - s.y) > 2.5 || !clearShot(s, t)) continue;
        view += t.n;
        if (t.n / d > top) { top = t.n / d; face = Math.atan2(t.x - s.x, t.z - s.z); }
      }
      if (view) found.push({ ...s, face, score: Math.min(view, 6) - open * 0.7, home: gap(s, base) < 45 });
    }
  }
  const out = [];
  for (const home of [true, false]) {
    for (const s of found.filter((f) => f.home === home).sort((a, b) => b.score - a.score)) {
      if (out.filter((o) => o.home === home).length >= 8) break;
      if (out.every((o) => gap(o, s) > 12)) out.push(s);
    }
  }
  return (hides[team] = out);
}

// Shares the work between the bots of one team. Humans choose for themselves,
// but a human guarding the base or holding the flag counts.
export class TeamPlan {
  constructor(game, team, level) {
    this.g = game;
    this.team = team;
    this.level = level;
    this.next = 0;
    this.key = '';
    this.sight = new Map(); // enemy id -> where a teammate last saw it
    hideouts(team);
  }

  // Enemies the team saw a moment ago within reach of a place
  near(at, reach, now) {
    const out = [];
    for (const [id, s] of this.sight) {
      const e = this.g.players.get(id);
      if (e?.alive && e.team !== this.team && now - s.t < CALL_MS && gap(s, at) < reach) out.push({ ...s, id });
    }
    return out;
  }

  update(now) {
    const g = this.g, own = g.flags[this.team], enemy = g.flags[other(this.team)];
    const alive = [...g.players.values()].filter((p) => p.alive && p.team === this.team);
    // Flag news is announced to everyone, so a plan can follow it after a short delay
    const key = [own.state, enemy.state, own.carrier, enemy.carrier, alive.length].join();
    if (key !== this.key) { this.key = key; this.next = Math.min(this.next, now + this.level.react); }
    if (now < this.next) return;
    this.next = now + this.level.plan;

    const free = alive.filter((p) => p.bot && !p.carrying);
    const take = (count, job, cost) => {
      while (count-- > 0 && free.length) {
        // Prefer whoever already has the job, so bots do not keep swapping
        const score = (p) => cost(p) + (p.brain.style.cost[job] || 0) - (p.brain.job === job ? 15 : 0);
        const best = free.reduce((a, b) => (score(b) < score(a) ? b : a));
        free.splice(free.indexOf(best), 1);
        best.brain.setJob(job);
      }
    };
    const base = flagBases[this.team];
    const n = free.length;
    const carrier = alive.find((p) => p.carrying);
    const lead = g.score[this.team] - g.score[other(this.team)];
    // The closing stage: little time left, or a side one capture from winning
    const late = isScoring(g.phase) && (g.matchMs - (now - g.startT) < 90000 || (g.capLimit > 1 && Math.max(...Object.values(g.score)) >= g.capLimit - 1));

    if (own.state === 'dropped') take(n > 3 ? 2 : 1, 'return', (p) => travel(p.kart, own));
    if (own.state === 'carried') {
      take(carrier ? Math.ceil(n * 0.75) : Math.ceil(n / 2), 'hunt', (p) => travel(p.kart, own) - (p.weapon ? 20 : 0));
    }
    if (carrier && this.level.tactics) take(this.level.escort ?? (n > 3 ? 2 : 1), 'escort', (p) => travel(p.kart, carrier.kart));
    if (safe(own)) {
      let guards = n < 2 ? 0 : n < 5 ? 1 : 2;
      if (this.level.tactics) {
        if (carrier) guards++;
        if (late && lead > 0) guards++;
        if (late && lead < 0) guards = 0;
        // Enemies closing in on the flag bring one more driver home
        if (this.level.expert && n > 2 && !guards && this.near(base, 45, now).length) guards = 1;
        guards -= alive.filter((p) => !p.bot && gap(p.kart, base) < 25).length;
      }
      take(guards, 'defend', (p) => travel(p.kart, base) - (['mine', 'decoy', 'sentry'].includes(p.weapon) ? 25 : 0));
    }
    // Everyone left follows their own nature, as long as somebody goes for the flag
    const first = Math.floor(Math.random() * LANES.length);
    const push = late && lead < 0 ? 'attack' : null;
    // Experts put the match before their own taste: those without a task go for the flag together
    const rush = this.level.expert && !carrier && safe(own);
    const jobs = free.map((p) => push || (rush ? 'attack' : p.brain.style.free));
    if (free.length && !carrier && !jobs.includes('attack')) {
      const i = free.findIndex((p) => p.brain.style.free === 'kill');
      jobs[Math.max(0, i)] = 'attack';
    }
    free.forEach((p, i) => {
      if (p.brain.job !== jobs[i]) p.brain.lane = LANES[(first + i) % LANES.length];
      p.brain.setJob(jobs[i]);
    });
  }
}

export class BotBrain {
  constructor(game, p, level = BOT_LEVELS.normal, style = 'allround') {
    this.g = game;
    this.p = p;
    this.level = level;
    this.style = { name: style, ...BOT_STYLES[style] };
    this.job = 'attack';
    this.mark = 0; // the one enemy a hunter is after. It survives dying.
    this.markT = this.killsAt = this.deathsAt = 0;
    this.nerve = 0.75 + Math.random() * 0.5; // how eagerly this driver picks fights
    this.reset();
  }

  reset() {
    this.path = [];
    this.pi = 0;
    this.goal = null;
    this.goalKey = '';
    this.chaseId = 0;
    this.thinkT = 0;
    this.repathT = 0;
    this.losT = 0;
    this.direct = false;
    this.segStart = null;
    this.cornerSlow = false;
    this.stuckT = 0;
    this.reverseT = 0;
    this.patrol = null;
    this.patrolT = 0;
    this.spot = null;
    this.spotT = 0;
    this.lane = LANES[Math.floor(Math.random() * LANES.length)];
    this.seen = new Map(); // enemy id -> { since, last }
    this.box = -1;
    this.fightT = 0;
    this.bored = 0;
    this.wheel = 0;
    this.wobble = this.wobbleTo = this.wobbleT = 0;
    this.lined = 0;
    this.judged = new Map(); // projectile id -> evade or not
    this.evade = null;
    this.moved = null;
  }

  // Somewhere else all of a sudden: the old route means nothing here
  replan() {
    this.path = [];
    this.pi = 0;
    this.segStart = this.moved = this.patrol = null;
    this.repathT = this.losT = this.thinkT = 0;
  }

  setJob(job) {
    if (job === this.job) return;
    this.job = job;
    this.thinkT = Math.min(this.thinkT, this.level.react / 1000);
  }

  // Bots know what a driver could: karts in view, plus the flag carriers everyone sees on the map.
  look(now) {
    const k = this.p.kart, range = this.level.sight;
    for (const e of this.g.players.values()) {
      if (e.team === this.p.team) continue;
      const d = gap(e.kart, k);
      const off = Math.abs(wrap(Math.atan2(e.kart.x - k.x, e.kart.z - k.z) - k.yaw));
      const visible = e.alive && (d < 14 || (d < range && off < 1.5 && clearShot(k, e.kart)));
      const s = this.seen.get(e.id);
      if (!e.alive) this.seen.delete(e.id);
      else if (visible) {
        if (s && now - s.last < 2000) s.last = now;
        else this.seen.set(e.id, { since: now, last: now });
        this.g.plans[this.p.team].sight.set(e.id, { x: e.kart.x, y: e.kart.y, z: e.kart.z, t: now });
      }
    }
  }

  // Enemies noticed long enough ago to react to
  enemies(now) {
    const out = [];
    for (const [id, s] of this.seen) {
      const e = this.g.players.get(id);
      if (e?.alive && now - s.since >= this.level.react && now - s.last < 900) out.push(e);
    }
    return out;
  }

  deadly(e, now) {
    return e.action && (e.action.w === 'shield' || e.action.w === 'orbit') && this.p.shieldUntil <= now;
  }

  pickTarget(now) {
    const p = this.p, k = p.kart;
    let best = null, bs = Infinity;
    for (const e of this.enemies(now)) {
      const d = gap(e.kart, k);
      let score = d + Math.abs(wrap(Math.atan2(e.kart.x - k.x, e.kart.z - k.z) - k.yaw)) * 8;
      if (e.carrying) score -= 30;
      if (e.id === this.chaseId) score -= 10;
      if (e.id === this.mark) score -= 40;
      if (e.id === p.lastAttacker) score -= 8;
      if (this.level.tactics) {
        score += e.hp * 0.12;
        if (e.frozenUntil > now) score -= 25;
        if (e.shieldUntil > now) score += 60;
      }
      if (score < bs) { bs = score; best = e; }
    }
    return best;
  }

  // A hunter settles on one enemy: whoever killed it last, or else the biggest threat
  pickMark(now) {
    const p = this.p, foes = [...this.g.players.values()].filter((e) => e.team !== p.team);
    const killer = p.deaths > this.deathsAt && foes.find((e) => e.id === p.killedBy);
    if (killer) { this.mark = killer.id; this.markT = now + 35000; }
    else if (p.kills > this.killsAt || now > this.markT || !foes.some((e) => e.id === this.mark)) {
      const threat = (e) => e.kills + e.caps * 3 + (e.carrying ? 10 : 0) + Math.random() * 5;
      this.mark = foes.length ? foes.map((e) => [threat(e), e]).reduce((a, b) => (b[0] > a[0] ? b : a))[1].id : 0;
      this.markT = now + 35000;
    }
    this.killsAt = p.kills;
    this.deathsAt = p.deaths;
    return this.g.players.get(this.mark);
  }

  // Hold a hiding place for a while, then move to another before the enemy learns it
  lieInWait(now, home) {
    if (!this.spot || now > this.spotT || (home && !this.spot.home)) {
      const taken = [...this.g.players.values()].filter((m) => m.bot && m !== this.p && m.team === this.p.team).map((m) => m.brain.spot);
      const all = hideouts(this.p.team).filter((s) => s !== this.spot && !taken.includes(s) && (!home || s.home));
      if (!all.length) return null;
      this.spot = all[Math.floor(Math.random() * Math.min(all.length, home ? 5 : 10))];
      this.spotT = now + 9000 + Math.random() * 9000 + (travel(this.p.kart, this.spot) / MAX_SPEED) * 1500;
    }
    return this.spot;
  }

  // Head for the point on the carrier's way home that this kart reaches first
  intercept(c) {
    const k = this.p.kart, home = flagBases[c.team];
    if (!this.level.tactics || gap(c.kart, k) < 25) return null;
    const i = closest(c.kart), route = findPath(i, closest(home), null);
    for (const node of route) {
      const w = waypoints[node];
      if (travel(k, w) < ROUTE[i][node] * 0.9) return w;
    }
    return home;
  }

  // Enemies near a place, from this driver's eyes and the team's calls
  calls(at, reach, now) { return this.g.plans[this.p.team].near(at, reach, now); }

  patrolPoint(now, centre, spread, foes = []) {
    if (!this.patrol || now > this.patrolT || gap(this.patrol, centre) > 45) {
      let far = -1;
      for (let i = 0; i < 12; i++) {
        const a = Math.random() * 2 * Math.PI, r = 6 + Math.random() * spread;
        const pt = { x: centre.x + Math.sin(a) * r, z: centre.z + Math.cos(a) * r };
        pt.y = groundAt(pt.x, pt.z, centre.y);
        if (pt.y <= centre.y - 3 || blocked(pt.x, pt.z, pt.y)) continue;
        if (!foes.length) { this.patrol = pt; break; }
        // Of the places tried, the one furthest from any enemy
        const room = Math.min(...foes.map((f) => gap(f, pt)));
        if (room > far) { far = room; this.patrol = pt; }
      }
      this.patrol ??= centre;
      this.patrolT = now + 2500 + Math.random() * 3000;
    }
    return this.patrol;
  }

  chooseGoal(now) {
    const g = this.g, p = this.p, k = p.kart, smart = this.level.tactics;
    const mine = g.flags[p.team], theirs = g.flags[other(p.team)], base = flagBases[p.team];
    let goal = null, chase = 0, key = '';
    this.box = -1;

    if (p.carrying) {
      if (safe(mine) || !smart) { goal = base; key = 'home'; }
      else if (mine.state === 'dropped' && travel(k, mine) < 60) { goal = mine; key = 'ret'; }
      else {
        // Cannot score yet: stay on the move near the spawn instead of parking on the flag ring
        goal = travel(k, base) > 50 ? base : this.patrolPoint(now, spawns[p.team][0], 14, this.level.expert ? this.calls(k, 60, now) : []);
        key = 'wait' + this.patrolT;
      }
    } else {
      const holder = mine.state === 'carried' && g.players.get(mine.carrier);
      const friend = theirs.state === 'carried' && g.players.get(theirs.carrier);
      // Flags within reach matter more than the assigned job
      if (mine.state === 'dropped' && (this.job === 'return' || travel(k, mine) < 30)) { goal = mine; key = 'ret'; }
      else if (holder && (this.job === 'hunt' || gap(k, holder.kart) < 35)) {
        goal = this.intercept(holder);
        if (goal) key = 'cut' + Math.round(goal.x) + ',' + Math.round(goal.z); else { chase = holder.id; key = 'chase' + holder.id; }
      } else if (friend && friend !== p && (this.job === 'escort' || this.job === 'attack')) {
        // Ride beside the carrier, and clear the way home when well ahead
        chase = friend.id; key = 'esc' + friend.id;
      } else if (this.job === 'kill' || (this.style.free === 'kill' && theirs.state === 'carried')) {
        const mark = this.pickMark(now), trail = mark && this.g.plans[p.team].sight.get(mark.id);
        if (mark?.alive && this.armed() && this.enemies(now).includes(mark)) { chase = mark.id; key = 'kill' + mark.id; }
        else if (mark?.alive && trail && now - trail.t < 8000 && gap(trail, k) > 6) { goal = trail; key = 'track' + mark.id; }
        else if (theirs.state !== 'carried') { goal = theirs; key = 'att' + theirs.state; }
        else { goal = waypoints[closest({ x: 0, y: k.y, z: 0 })]; key = 'mid'; }
      } else if (this.job === 'defend' || this.job === 'camp' || theirs.state === 'carried') {
        const raider = this.level.expert && this.job === 'defend' && this.armed() && this.calls(base, 55, now)
          .filter((f) => Math.abs(f.y - k.y) < 6).sort((a, b) => gap(a, base) - gap(b, base))[0];
        if (raider) { goal = raider; key = 'track' + raider.id; }
        else {
          goal = this.lieInWait(now, this.job !== 'camp');
          key = goal ? 'hold' + this.spotT : 'pat' + this.patrolT;
          goal ??= this.patrolPoint(now, base, 18);
        }
      } else { goal = theirs; key = 'att' + theirs.state; }

      const urgent = key === 'ret' || key.startsWith('chase') || (theirs.state === 'dropped' && gap(k, theirs) < 30);

      // Arm up on the way when the detour is short. Teammates do not race for the same box.
      if (!p.weapon && !urgent) {
        const to = goal || g.players.get(chase).kart, direct = travel(k, to);
        const taken = new Set();
        for (const m of g.players.values()) if (m !== p && m.bot && m.team === p.team && m.alive) taken.add(m.brain.box);
        let best = this.level.box * this.style.box * (this.job === 'defend' ? 1.6 : 1);
        g.boxes.forEach((b, i) => {
          if (!b.active || taken.has(i) || gap(b, k) > 60) return;
          if (perched[i] && !lineClear(k.x, k.y, k.z, b.x, b.z)) return;
          const extra = travel(k, b) + travel(b, to) - direct;
          if (extra < best) { best = extra; this.box = i; }
        });
        if (this.box >= 0) { goal = g.boxes[this.box]; chase = 0; key = 'box' + this.box; }
      }

      const foe = this.pickTarget(now);
      if (foe && key !== 'ret') {
        const d = gap(foe.kart, k), near = Math.abs(foe.kart.y - k.y) < 3 && lineClear(k.x, k.y, k.z, foe.kart.x, foe.kart.z);
        const frozen = smart && foe.frozenUntil - now > (d / MAX_SPEED) * 1000 && foe.shieldUntil <= now;
        const armed = this.armed(), marked = foe.id === this.mark && this.style.reckless;
        // Spikes and stars only last seconds, so an expert spends them on somebody
        const hot = this.level.expert && ['shield', 'orbit'].includes(p.action?.w);
        const reach = hot ? 55 : (this.job === 'attack' ? 24 : 38) * this.nerve * this.style.reach;
        if (frozen && near && d < 40) { chase = foe.id; goal = null; key = 'ram' + foe.id; }
        else if (armed && near && (d < reach || foe.carrying) && now > this.bored) {
          if (!this.fightT) this.fightT = now;
          // Do not circle one kart forever while there is a job to do
          if (now - this.fightT > 6000 && !foe.carrying && !marked) { this.bored = now + 4000; this.fightT = 0; }
          else { chase = foe.id; goal = null; key = 'hunt' + foe.id; }
        } else if (now > this.bored) this.fightT = 0;
      }
    }

    // Some kills are worth dying for: a marked enemy, or the thief about to get home with the flag
    const prey = chase && g.players.get(chase);
    this.reckless = !!prey && prey.team !== p.team && ((this.style.reckless && prey.id === this.mark)
      || (prey.carrying && travel(prey.kart, flagBases[prey.team]) < 70));
    this.chaseId = chase;
    this.goal = goal;
    if (key !== this.goalKey) { this.goalKey = key; this.repathT = 0; this.losT = 0; }
  }

  armed() {
    return HUNT.has(this.p.weapon) || ['shield', 'orbit', 'minigun'].includes(this.p.action?.w);
  }

  goalPos() {
    if (this.chaseId) {
      const c = this.g.players.get(this.chaseId);
      return c && c.alive ? c.kart : null;
    }
    return this.goal;
  }

  // Extra route cost near known enemies and visible enemy mines
  danger(now) {
    if (!this.level.tactics || this.reckless) return null;
    const p = this.p, cost = new Array(N).fill(0), fear = p.carrying ? 3 : 0.8 * this.style.fear;
    const seen = this.enemies(now), traps = this.g.mines.filter((m) => m.team !== p.team);
    // With the flag on board, an expert plans around what the whole team can see
    const known = this.level.expert && p.carrying ? this.calls(p.kart, 120, now).filter((c) => !seen.some((e) => e.id === c.id)) : [];
    const foes = [...seen, ...known.map((c) => ({ kart: c }))];
    for (let i = 0; i < N; i++) {
      for (const e of foes) cost[i] += Math.max(0, 24 - gap(e.kart, waypoints[i])) * fear;
      for (const s of this.g.sentries) if (s.team !== p.team) cost[i] += Math.max(0, GUN.range - gap(s, waypoints[i]));
      for (const s of this.g.strikes) if (s.team !== p.team && gap(s, waypoints[i]) < STRIKE.radius) cost[i] += 60;
      for (const m of traps) if (gap(m, waypoints[i]) < 5) cost[i] += 30;
    }
    return cost;
  }

  update(dt, now) {
    const p = this.p, k = p.kart, lv = this.level;
    this.thinkT -= dt;
    if (this.thinkT <= 0) {
      this.thinkT = lv.think * (0.8 + Math.random() * 0.4);
      this.look(now);
      this.chooseGoal(now);
    }
    if (lv.dodge) this.watchShots(now);
    // Hands are never perfectly steady: drift smoothly around the intended line
    this.wobbleT -= dt;
    if (this.wobbleT <= 0) { this.wobbleT = 0.3 + Math.random() * 0.5; this.wobbleTo = (Math.random() * 2 - 1) * lv.aim; }
    this.wobble += (this.wobbleTo - this.wobble) * Math.min(1, dt * 5);

    const gp = this.goalPos();
    if (!gp) { this.thinkT = 0; return { throttle: 0.4, steer: 0 }; }

    // Hopelessly wedged: respawn, as a human would with R
    if (!this.moved || gap(this.moved, k) > 5 || this.goalKey.startsWith('pat') || this.goalKey.startsWith('wait') || this.parked) this.moved = { x: k.x, z: k.z, t: now };
    if (now - this.moved.t > 9000) { this.moved = null; this.g.kill(p, null, 'reset'); return { throttle: 0, steer: 0 }; }

    const gd = Math.hypot(gp.x - k.x, gp.z - k.z);
    this.parked = !this.chaseId && gp.face !== undefined && gd < (this.parked ? 6 : 3.5);
    if (this.parked) {
      const inp = this.park(gp.face, now);
      this.combat(now, inp);
      return inp;
    }
    this.losT -= dt;
    if (this.losT <= 0) {
      this.losT = 0.2;
      this.direct = gd < 50 && Math.abs(gp.y - k.y) < 2.5 && lineClear(k.x, k.y, k.z, gp.x, gp.z);
    }

    let tx, tz;
    this.cornerSlow = false;
    if (this.direct || gd < 3) {
      tx = gp.x; tz = gp.z;
      if (this.chaseId && gp.vx !== undefined) {
        const t = this.leadTime(gd);
        tx += gp.vx * t; tz += gp.vz * t;
        // An escort drives alongside so it does not shove the carrier
        if (this.goalKey.startsWith('esc') && gd < 12) {
          const side = p.id % 2 ? 5 : -5;
          tx += Math.sin(gp.yaw) * 6 + Math.cos(gp.yaw) * side;
          tz += Math.cos(gp.yaw) * 6 - Math.sin(gp.yaw) * side;
        }
      }
    } else {
      this.repathT -= dt;
      if (this.repathT <= 0 || this.pi >= this.path.length) {
        this.repathT = 1.2;
        const s = nearestWp(k.x, k.y, k.z, true);
        const e = nearestWp(gp.x, gp.y, gp.z, false);
        const lane = p.carrying ? null : this.lane, danger = this.danger(now), on = this.segment();
        // Part way along a road, carry on unless turning back is really shorter.
        // Starting over from the closest point would swing the kart round every time.
        if (on && gap(k, waypoints[on.b]) + ROUTE[on.b][e] <= gap(k, waypoints[s]) + ROUTE[s][e] + 8) {
          this.path = [on.a, ...findPath(on.b, e, lane, danger)];
          this.pi = 1;
        } else {
          this.path = findPath(s, e, lane, danger);
          this.pi = 0;
          this.segStart = { x: k.x, z: k.z };
        }
        // Skip nodes behind us if a later one is directly reachable
        while (this.pi + 1 < this.path.length) {
          const w = waypoints[this.path[this.pi + 1]];
          if (lineClear(k.x, k.y, k.z, w.x, w.z)) { this.pi++; this.segStart = { x: k.x, z: k.z }; } else break;
        }
      }
      ({ tx, tz } = this.pursue(gp));
    }
    ({ tx, tz } = this.avoid(tx, tz, now));

    const inp = this.steerTo(tx, tz, dt, gd);
    if (inp.throttle > 0) inp.throttle = Math.min(inp.throttle, lv.pace);
    this.wheel += clamp(inp.steer - this.wheel, -lv.slew * PACE * dt, lv.slew * PACE * dt);
    if (!this.careful) inp.steer = this.wheel;
    this.combat(now, inp);
    return inp;
  }

  // Sit still in a hiding place. A kart cannot turn on the spot, so shuffle back and forth to face the road.
  park(face, now) {
    const k = this.p.kart, diff = wrap(face - k.yaw);
    this.wheel = 0;
    if (Math.abs(diff) > 0.3) this.shuffle = true;
    if (Math.abs(diff) < 0.1) this.shuffle = false;
    if (!this.shuffle) return { throttle: 0, steer: 0 };
    const way = now % 1400 < 700 ? 0.25 : -0.25;
    return { throttle: way, steer: clamp(-diff * 3, -1, 1) * (k.speed < 0 ? -1 : 1) };
  }

  // The road between two route points that this kart is driving along right now
  segment() {
    const a = this.path[this.pi - 1], b = this.path[this.pi], k = this.p.kart;
    if (a == null || b == null) return null;
    const A = waypoints[a], B = waypoints[b], L = gap(A, B) || 1;
    const along = ((k.x - A.x) * (B.x - A.x) + (k.z - A.z) * (B.z - A.z)) / L;
    const off = Math.abs((k.x - A.x) * (B.z - A.z) - (k.z - A.z) * (B.x - A.x)) / L;
    const low = Math.min(A.y, B.y) - 2, high = Math.max(A.y, B.y) + 2;
    return along > -2 && along < L && off < 7 && k.y > low && k.y < high ? { a, b } : null;
  }

  // Seconds of target movement to aim ahead
  leadTime(d) {
    const shot = PROJ[SHOT[this.p.weapon]];
    return (shot ? d / shot.speed : Math.min(0.6, d / 60)) * this.level.lead;
  }

  // Decide once per incoming shot whether this driver spots it in time
  watchShots(now) {
    const k = this.p.kart;
    for (const r of this.g.projectiles) {
      if (r.team === this.p.team || r.stuck || this.judged.has(r.id) || gap(r, k) > 45) continue;
      this.judged.set(r.id, Math.random() < this.level.dodge ? now + this.level.react : Infinity);
    }
    if (this.judged.size > 40) this.judged.clear();
  }

  // Bend the driving line around shots, mines and karts that kill on contact
  avoid(tx, tz, now) {
    if (!this.level.tactics) return { tx, tz };
    const p = this.p, k = p.kart, safe = p.shieldUntil > now;
    if (safe || this.reckless) return { tx, tz };
    const d = Math.hypot(tx - k.x, tz - k.z) || 1, dx = (tx - k.x) / d, dz = (tz - k.z) / d;
    // Under an airstrike, get out by the shortest way
    for (const s of this.g.strikes) {
      const from = gap(s, k);
      if (s.team === p.team || from > STRIKE.radius + 2) continue;
      const x = k.x + (k.x - s.x) / (from || 1) * 12, z = k.z + (k.z - s.z) / (from || 1) * 12;
      if (lineClear(k.x, k.y, k.z, x, z)) return { tx: x, tz: z };
    }
    let side = 0, push = 0;
    for (const r of this.g.projectiles) {
      if (!(this.judged.get(r.id) <= now)) continue;
      const rx = k.x - r.x, rz = k.z - r.z, vx = r.vx - k.vx, vz = r.vz - k.vz, v2 = vx * vx + vz * vz || 1;
      const t = (rx * vx + rz * vz) / v2;
      if (t < 0 || t > 0.9) continue;
      const mx = rx - vx * t, mz = rz - vz * t;
      if (Math.hypot(mx, mz) > 3.5) continue;
      side = mx * dz - mz * dx >= 0 ? 1 : -1; push = 7;
    }
    for (const m of this.g.mines) {
      if (m.team === p.team) continue;
      const rx = m.x - k.x, rz = m.z - k.z, ahead = rx * dx + rz * dz, across = rx * dz - rz * dx;
      if (ahead < 0 || ahead > 16 || ahead > d + 2 || Math.abs(across) > 3.4) continue;
      side = across > 0 ? -1 : 1; push = 5;
    }
    for (const e of this.enemies(now)) {
      const gapTo = gap(e.kart, k);
      if (gapTo > 20 || !this.deadly(e, now)) continue;
      const ax = (k.x - e.kart.x) / gapTo, az = (k.z - e.kart.z) / gapTo;
      const fx = k.x + (ax * 1.5 + dx) * 6, fz = k.z + (az * 1.5 + dz) * 6;
      if (lineClear(k.x, k.y, k.z, fx, fz)) return { tx: fx, tz: fz };
    }
    // A chased carrier weaves to spoil the aim behind it
    if (!push && p.carrying && this.enemies(now).some((e) => gap(e.kart, k) < 30)) {
      side = Math.sin(now / 350 + p.id) > 0 ? 1 : -1; push = 2.5;
    }
    if (!push) return { tx, tz };
    const ahead = Math.min(d, 9);
    for (const s of [side, -side]) {
      const x = k.x + dx * ahead + dz * s * push, z = k.z + dz * ahead - dx * s * push;
      if (lineClear(k.x, k.y, k.z, x, z)) return { tx: x, tz: z };
      if (push < 3) break;
    }
    return { tx, tz };
  }

  // Pure pursuit along the current path segment so bots hold the lane centre line.
  pursue(gp) {
    const k = this.p.kart;
    const sp = Math.hypot(k.vx, k.vz);
    for (;;) {
      if (this.pi >= this.path.length) return { tx: gp.x, tz: gp.z };
      const a = this.pi > 0 ? waypoints[this.path[this.pi - 1]] : this.segStart;
      const b = waypoints[this.path[this.pi]];
      const sx = b.x - a.x, sz = b.z - a.z;
      const L = Math.hypot(sx, sz) || 1;
      const t = clamp(((k.x - a.x) * sx + (k.z - a.z) * sz) / (L * L), 0, 1);
      if (t > 1 - 2.5 / L || Math.hypot(b.x - k.x, b.z - k.z) < 3) { this.pi++; continue; }
      const look = 4.5 + sp / PACE * 0.12;
      const remain = (1 - t) * L;
      const nb = this.pi + 1 < this.path.length ? waypoints[this.path[this.pi + 1]] : null;
      this.cornerSlow = false;
      if (nb && remain < 6 + sp / PACE * 0.45) {
        const turn = Math.abs(wrap(Math.atan2(nb.x - b.x, nb.z - b.z) - Math.atan2(sx, sz)));
        this.cornerSlow = turn > 0.6 && sp > 11 * PACE;
      }
      if (look < remain) {
        return { tx: a.x + sx * t + (sx / L) * look, tz: a.z + sz * t + (sz / L) * look };
      }
      if (!nb) return { tx: b.x, tz: b.z };
      const nx = nb.x - b.x, nz = nb.z - b.z, nl = Math.hypot(nx, nz) || 1;
      const extra = Math.min(look - remain, 3);
      return { tx: b.x + (nx / nl) * extra, tz: b.z + (nz / nl) * extra };
    }
  }

  steerTo(tx, tz, dt, goalDist) {
    const k = this.p.kart;
    this.careful = false; // edge and stuck recovery need the wheel immediately
    const diff = wrap(Math.atan2(tx - k.x, tz - k.z) - k.yaw + this.wobble);
    const ad = Math.abs(diff);
    let steer = clamp(-diff * 2.4, -1, 1);
    let throttle = 1;
    const sp = Math.hypot(k.vx, k.vz);
    if (ad > 1.3) throttle = 0.35;
    else if (ad > 0.6) throttle = sp > 15 * PACE ? 0 : 0.7;
    if (this.cornerSlow) throttle = Math.min(throttle, sp > 15 * PACE ? -0.4 : 0.2);
    if (goalDist < 5 && this.goalKey.startsWith('pat')) throttle = 0;
    // A target inside the turning circle can only be orbited. Slow down until the kart turns tightly enough.
    const near = Math.hypot(tx - k.x, tz - k.z), radius = sp / (2.6 * PACE);
    if (near < 2 * radius && ad > 0.35) {
      const side = near * Math.abs(Math.sin(diff)), ahead = near * Math.cos(diff);
      if (Math.hypot(side - radius, ahead) < radius - 1) throttle = sp > 9 * PACE ? -0.4 : Math.min(throttle, 0.28);
    }
    // Roll up to a hiding place instead of overshooting it
    if (!this.chaseId && this.goal?.face !== undefined && sp > (4 + goalDist * 1.1) * PACE) throttle = -0.3;

    // A one-way drop from the flag lands on the court. Keep the normal
    // brake check for voids and unrelated ledges.
    const from = this.path[this.pi - 1], to = this.path[this.pi];
    const dropping = !this.direct && from != null && to != null && drops.has(from * N + to);
    // Edge safety: brake if the ground ahead disappears
    if (k.grounded) {
      // Reserve room for both tire slip and the motor's stopping distance.
      const pace = sp / PACE, look = 1.5 + pace * .2 + pace * pace / 75;
      const vx = sp > 1 ? k.vx / sp : Math.sin(k.yaw), vz = sp > 1 ? k.vz / sp : Math.cos(k.yaw);
      let y = k.y, cliff = false;
      for (let i = 1; i <= Math.ceil(look); i++) {
        const g = groundAt(k.x + vx * i, k.z + vz * i, y);
        if (g === -Infinity || (!dropping && g < y - 1.5)) { cliff = true; break; }
        y = g;
      }
      if (cliff) {
        this.careful = true;
        if (sp > 1 && k.speed < -1 && vx * Math.sin(k.yaw) + vz * Math.cos(k.yaw) < 0) {
          this.reverseT = 0;
          return { throttle: 1, steer };
        }
        throttle = -.38;
        // Reversing flips steering, so this swings the nose toward the target (three-point turn)
        // At speed, steer gently so the tires can still brake.
        const grip = sp > 6 * PACE ? 0.3 : 1;
        steer = clamp((k.speed > 0.5 ? -1 : 1) * diff * 4, -grip, grip);
        this.stuckT = 0;
      }
    }

    // Brakes do nothing during a boost. Steer for the heading nearest the target that still has ground.
    if (k.boostT > 0 && k.grounded && sp > 1) {
      const reach = sp * 0.55, want = k.yaw + clamp(diff, -0.6, 0.6);
      let best = null, far = 0;
      for (const turn of BOOST_TURNS) {
        const h = want + turn, hx = Math.sin(h), hz = Math.cos(h);
        let y = k.y, d = 2;
        for (; d < reach; d += 2) {
          const g = groundAt(k.x + hx * d, k.z + hz * d, y);
          if (g < y - 1.5) break;
          y = g;
        }
        if (d > far + 0.1) { far = d; best = h; }
        if (d >= reach) break;
      }
      this.careful = true;
      // Counter the sideways slide as well as the heading
      const slide = Math.atan2(k.vx, k.vz) - k.yaw;
      if (best !== null) steer = clamp(-(wrap(best - k.yaw) - 0.5 * wrap(slide)) * 2.4, -0.6, 0.6);
      return { throttle: 1, steer };
    }

    // Stuck recovery
    if (this.reverseT > 0) {
      this.reverseT -= dt;
      // Use a short, controlled reverse on a clear stretch, including on ramps.
      const clearance = 3 + Math.max(0,-k.speed) * .25;
      let y = k.y;
      for (let i=1; i<=Math.ceil(clearance); i++) {
        const g = groundAt(k.x - Math.sin(k.yaw)*i, k.z - Math.cos(k.yaw)*i, y);
        if (g < y - 1.5) { this.reverseT=0; break; }
        y = g;
      }
      if (this.reverseT > 0) { this.careful = true; return { throttle: -.45, steer: -steer }; }
    }
    if (throttle > 0 && sp < 1.5 && k.grounded) this.stuckT += dt;
    else this.stuckT = Math.max(0, this.stuckT - dt);
    if (this.stuckT > 1.0) { this.stuckT = 0; this.reverseT = 0.8; }

    return { throttle, steer };
  }

  // Whoever is easiest to hit from here, not just the kart being chased
  bestShot(foes, w, now) {
    if (!RANGE[w]) return null;
    const k = this.p.kart;
    let best = null, least = 0.35;
    for (const f of foes) {
      const d = gap(f.kart, k), t = this.leadTime(d);
      if (d > RANGE[w] || f.shieldUntil > now || Math.abs(f.kart.y - k.y) > 2.5) continue;
      const off = Math.abs(wrap(Math.atan2(f.kart.x + f.kart.vx * t - k.x, f.kart.z + f.kart.vz * t - k.z) - k.yaw)) - (f.carrying ? 0.05 : 0);
      if (off < least && clearShot(k, f.kart)) { least = off; best = f; }
    }
    return best;
  }

  // Jump when it saves a good stretch of road. Looked at now and then, as a driver would.
  shortcut(now) {
    const p = this.p, k = p.kart, goal = this.goalPos();
    if (now < (this.warpT ?? 0) || !goal || !k.grounded) return;
    this.warpT = now + 400;
    const to = portalExit(k);
    if (to && travel(to, goal) + 25 < travel(k, goal)) this.g.press(p);
  }

  // Bots use the same press and release edges as humans.
  combat(now, inp) {
    const g = this.g, p = this.p, k = p.kart, w = p.weapon, lv = this.level;
    if (p.charge) {
      if (now >= this.releaseAt) g.release(p);
      return;
    }
    if (p.carrying || !w || p.action || now < p.cdUntil) { this.lined = 0; return; }
    if (w === 'portal') { this.shortcut(now); return; }
    const foes = this.enemies(now);
    let e = foes.find((f) => f.id === this.chaseId) || foes.reduce((a, b) => (!a || gap(b.kart, k) < gap(a.kart, k) ? b : a), null);
    const theirs = g.flags[other(p.team)];
    if (lv.expert) e = this.bestShot(foes, w, now) || e;
    // The flag replaces a held pickup, but an effect that is already running carries on
    const grabbing = lv.tactics && theirs.state !== 'carried' && this.goalKey.startsWith('att') && gap(theirs, k) < 26;
    const d = e ? gap(e.kart, k) : Infinity, level = e && Math.abs(e.kart.y - k.y) < 2.5;
    const open = level && (e.shieldUntil <= now || !lv.tactics) && clearShot(k, e.kart);

    // Angle between the nose and where the target will be, and the error that still hits
    let off = Math.PI, behind = false, tol = 0;
    if (e) {
      const t = this.leadTime(d);
      off = Math.abs(wrap(Math.atan2(e.kart.x + e.kart.vx * t - k.x, e.kart.z + e.kart.vz * t - k.z) - k.yaw));
      behind = Math.abs(wrap(Math.atan2(e.kart.x - k.x, e.kart.z - k.z) - k.yaw)) > 2.2;
      tol = Math.atan((w === 'heavy' ? 4 : 2) / Math.max(d, 1)) + lv.aim * 0.6;
    }
    const aimed = open && off < tol;
    this.lined = aimed ? this.lined || now : 0;
    const steady = this.lined && now - this.lined >= lv.react * 0.35;

    let fire = false;
    switch (w) {
      case 'heavy': case 'rocket': case 'frost': case 'burst':
        // The shot follows the kart's tilt, so wait until it is level with the target
        fire = steady && d < RANGE[w] && Math.abs(e.kart.y - k.y + Math.tan(k.pitch) * d) < 2;
        break;
      case 'slash': {
        // Only along a line that cuts someone and comes out with ground to stop on
        if (!open || !steady || d > SLASH.range) break;
        const path = slashPath(k), [x, y, z] = path.at(-1);
        fire = slashHits(path, e.kart) && [0, 5, 10].every((far) => y - groundAt(x + Math.sin(k.yaw) * far, z + Math.cos(k.yaw) * far, y) < 4);
        break;
      }
      case 'minigun': fire = open && d < GUN.range * 0.8; break;
      case 'orbit': case 'shield': fire = (open && d < 16) || (grabbing && gap(theirs, k) < 14); break;
      case 'mine': case 'decoy': {
        const guard = (this.job === 'defend' && gap(flagBases[p.team], k) < 9) || (this.parked && !this.shuffle);
        fire = (e && behind && d < 22) || guard || (grabbing && gap(theirs, k) < 8);
        break;
      }
      case 'sentry': {
        // Guard the home flag, or throw it into a fight. The gun aims itself.
        const guard = (this.job === 'defend' && gap(flagBases[p.team], k) < 16) || (this.parked && !this.shuffle);
        if (!guard && !(open && d < 45 && off < 0.5)) return;
        g.press(p);
        this.releaseAt = now + (guard ? 100 : lobHold(Math.max(10, d * 0.8), k.speed, w));
        return;
      }
      case 'airstrike': case 'sticky': case 'cannon': {
        if (!open || off > tol + 0.12) return;
        // Aim at the spot the target reaches after the hold and the flight
        const t = (lobHold(d, k.speed, w) / 1000 + 0.9) * lv.lead, ahead = Math.hypot(e.kart.x + e.kart.vx * t - k.x, e.kart.z + e.kart.vz * t - k.z);
        if (ahead > 60 || ahead < 7) return;
        g.press(p);
        this.releaseAt = now + lobHold(ahead, k.speed, w) * (1 + this.wobble);
        return;
      }
    }
    if (fire) g.press(p);
  }
}
