// CTF bot brains: goal selection (attack / defend / chase carrier / escort / return flag),
// waypoint-graph navigation with lane preference, edge safety, and weapon use.
import { waypoints, wpEdges, groundAt, blocked, flagBases } from '../shared/map.js';
import { WEAPONS, LOB_GRAVITY, CHARGE_FULL } from '../shared/weapons.js';

const N = waypoints.length;
const adj = Array.from({ length: N }, () => []);
for (const [a, b, lane] of wpEdges) {
  const d = Math.hypot(waypoints[a].x - waypoints[b].x, waypoints[a].z - waypoints[b].z);
  adj[a].push([b, d, lane]);
  adj[b].push([a, d, lane]);
}

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const LANES = ['N', 'M', 'S'];
const HUNT = new Set(['heavy', 'rocket', 'frost', 'burst', 'minigun', 'orbit']);

// Hold time that lands a lob roughly d units ahead on flat ground (same launch as lobLaunch).
function lobHold(d) {
  let best = 0.15, err = Infinity;
  for (let p = 0.15; p <= 1.001; p += 0.025) {
    const h = 14 + 26 * p, vy = 9 + 7 * p;
    const t = (vy + Math.sqrt(vy * vy + 2 * LOB_GRAVITY * 1.6)) / LOB_GRAVITY;
    const e = Math.abs(1.8 + h * t - d);
    if (e < err) { err = e; best = p; }
  }
  return best * CHARGE_FULL * 1000;
}

// Can a kart drive straight from (x0,y0,z0) to (x1,z1) without falling or hitting walls?
export function lineClear(x0, y0, z0, x1, z1) {
  const dx = x1 - x0, dz = z1 - z0;
  const d = Math.hypot(dx, dz);
  if (d < 0.01) return true;
  const px = -dz / d, pz = dx / d;
  const n = Math.ceil(d);
  let y = y0;
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const x = x0 + dx * t, z = z0 + dz * t;
    const g = groundAt(x, z, y);
    if (g === -Infinity || g < y - 1.2) return false;
    for (const o of [-1.1, 1.1]) {
      const go = groundAt(x + px * o, z + pz * o, y);
      if (go === -Infinity || go < y - 1.2) return false;
    }
    if (blocked(x, z, g)) return false;
    y = g;
  }
  return true;
}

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

function findPath(from, to, lane) {
  const dist = new Array(N).fill(Infinity), prev = new Array(N).fill(-1), done = new Array(N).fill(false);
  dist[from] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < N; i++) if (!done[i] && (u < 0 || dist[i] < dist[u])) u = i;
    if (u < 0 || dist[u] === Infinity || u === to) break;
    done[u] = true;
    for (const [v, d, l] of adj[u]) {
      const w = d * (l && l !== lane ? 1.9 : 1);
      if (dist[u] + w < dist[v]) { dist[v] = dist[u] + w; prev[v] = u; }
    }
  }
  const path = [];
  for (let u = to; u >= 0; u = prev[u]) { path.unshift(u); if (u === from) break; }
  return path[0] === from ? path : [to];
}

export class BotBrain {
  constructor(game, p) {
    this.g = game;
    this.p = p;
    this.role = 'attacker';
    this.skill = 0.55 + Math.random() * 0.4;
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
    this.lane = LANES[Math.floor(Math.random() * 3)];
    this.aimJitter = (Math.random() - 0.5) * 0.2;
  }

  enemies() {
    return [...this.g.players.values()].filter((e) => e.alive && e.team !== this.p.team);
  }

  nearestEnemy(maxD) {
    const k = this.p.kart;
    let best = null, bd = maxD * maxD;
    for (const e of this.enemies()) {
      const d = (e.kart.x - k.x) ** 2 + (e.kart.z - k.z) ** 2;
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  }

  chooseGoal(now) {
    const g = this.g, p = this.p, k = p.kart;
    const me = p.team, en = me === 'red' ? 'blue' : 'red';
    const myF = g.flags[me], enF = g.flags[en];
    const myBase = flagBases[me];
    const d2 = (a) => (a.x - k.x) ** 2 + (a.z - k.z) ** 2;
    let goal = null, chase = 0, key = '';

    if (p.carrying) {
      goal = myBase; key = 'home';
    } else {
      if (myF.state === 'carried') {
        const c = g.players.get(myF.carrier);
        if (c && (this.role === 'defender' || d2(c.kart) < 70 * 70 || enF.state === 'home')) {
          chase = c.id; key = 'chase' + c.id;
        }
      }
      if (!chase && myF.state === 'dropped' && (this.role === 'defender' || d2(myF) < 60 * 60)) {
        goal = myF; key = 'ret';
      }
      if (!chase && !goal) {
        if (enF.state === 'carried') {
          const c = g.players.get(enF.carrier);
          if (this.role === 'attacker' && c && c !== p) { chase = c.id; key = 'esc' + c.id; }
        } else if (this.role === 'attacker') {
          goal = enF; key = 'att' + enF.state;
        }
      }
      if (!chase && !goal) {
        if (!this.patrol || now > this.patrolT) {
          const dir = me === 'red' ? 1 : -1;
          for (let i = 0; i < 10; i++) {
            const pt = { x: myBase.x + dir * (7 + Math.random() * 13), z: (Math.random() * 2 - 1) * 15 };
            pt.y = groundAt(pt.x, pt.z, myBase.y);
            if (pt.y > -Infinity && !blocked(pt.x, pt.z, pt.y)) { this.patrol = pt; break; }
          }
          this.patrolT = now + 4000 + Math.random() * 4000;
        }
        goal = this.patrol; key = 'pat' + this.patrolT;
      }
      // Opportunistic: hunt a nearby enemy when holding an offensive weapon
      if (!key.startsWith('chase') && HUNT.has(p.weapon) && !p.action) {
        const e = this.nearestEnemy(28);
        if (e && Math.abs(e.kart.y - k.y) < 2 && lineClear(k.x, k.y, k.z, e.kart.x, e.kart.z)) {
          chase = e.id; goal = null; key = 'hunt' + e.id;
        }
      }
      // Grab a nearby mystery box when empty-handed
      if (!chase && !p.weapon && key !== 'ret') {
        let bi = -1, bd = 22 * 22;
        g.boxes.forEach((b, i) => {
          if (!b.active || Math.abs(b.y - k.y) > 1.5) return;
          const d = d2(b);
          const ang = Math.abs(wrap(Math.atan2(b.x - k.x, b.z - k.z) - k.yaw));
          if (ang > 1.7 && d > 36) return;
          if (d < bd && lineClear(k.x, k.y, k.z, b.x, b.z)) { bd = d; bi = i; }
        });
        if (bi >= 0) { goal = g.boxes[bi]; key = 'box' + bi; }
      }
    }

    this.chaseId = chase;
    this.goal = goal;
    if (key !== this.goalKey) { this.goalKey = key; this.repathT = 0; this.losT = 0; }
  }

  goalPos() {
    if (this.chaseId) {
      const c = this.g.players.get(this.chaseId);
      return c && c.alive ? c.kart : null;
    }
    return this.goal;
  }

  update(dt, now) {
    const p = this.p, k = p.kart;
    this.thinkT -= dt;
    if (this.thinkT <= 0) {
      this.thinkT = 0.35 + Math.random() * 0.25;
      this.chooseGoal(now);
    }
    const gp = this.goalPos();
    if (!gp) { this.thinkT = 0; return { throttle: 0.4, steer: 0, drift: false }; }

    const gd = Math.hypot(gp.x - k.x, gp.z - k.z);
    this.losT -= dt;
    if (this.losT <= 0) {
      this.losT = 0.2;
      this.direct = gd < 50 && Math.abs(gp.y - k.y) < 2.5 && lineClear(k.x, k.y, k.z, gp.x, gp.z);
    }

    let tx, tz;
    this.cornerSlow = false;
    if (this.direct || gd < 3) {
      tx = gp.x; tz = gp.z;
      // Lead moving targets a little
      if (this.chaseId && gp.vx !== undefined) {
        const lead = Math.min(0.6, gd / 60);
        tx += gp.vx * lead; tz += gp.vz * lead;
      }
    } else {
      this.repathT -= dt;
      if (this.repathT <= 0 || this.pi >= this.path.length) {
        this.repathT = 1.2;
        const s = nearestWp(k.x, k.y, k.z, true);
        const e = nearestWp(gp.x, gp.y, gp.z, false);
        this.path = findPath(s, e, this.lane);
        this.pi = 0;
        this.segStart = { x: k.x, z: k.z };
        // Skip nodes behind us if a later one is directly reachable
        while (this.pi + 1 < this.path.length) {
          const w = waypoints[this.path[this.pi + 1]];
          if (lineClear(k.x, k.y, k.z, w.x, w.z)) { this.pi++; this.segStart = { x: k.x, z: k.z }; } else break;
        }
      }
      ({ tx, tz } = this.pursue(gp));
    }

    const inp = this.steerTo(tx, tz, dt, gd);
    this.combat(now, inp);
    return inp;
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
      const look = 4.5 + sp * 0.12;
      const remain = (1 - t) * L;
      const nb = this.pi + 1 < this.path.length ? waypoints[this.path[this.pi + 1]] : null;
      this.cornerSlow = false;
      if (nb && remain < 6 + sp * 0.45) {
        const turn = Math.abs(wrap(Math.atan2(nb.x - b.x, nb.z - b.z) - Math.atan2(sx, sz)));
        this.cornerSlow = turn > 0.6 && sp > 11;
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
    const diff = wrap(Math.atan2(tx - k.x, tz - k.z) - k.yaw);
    const ad = Math.abs(diff);
    let steer = clamp(-diff * 2.4, -1, 1);
    let throttle = 1;
    const sp = Math.hypot(k.vx, k.vz);
    if (ad > 1.3) throttle = 0.35;
    else if (ad > 0.6) throttle = sp > 15 ? 0 : 0.7;
    if (this.cornerSlow) throttle = Math.min(throttle, sp > 15 ? -0.4 : 0.2);
    if (goalDist < 5 && this.goalKey.startsWith('pat')) throttle = 0;

    // Edge safety: brake if the ground ahead disappears
    if (k.grounded) {
      // Reserve room for both tire slip and the motor's stopping distance.
      const look = 1.5 + sp * .12 + sp * sp / 100;
      const vx = sp > 1 ? k.vx / sp : Math.sin(k.yaw), vz = sp > 1 ? k.vz / sp : Math.cos(k.yaw);
      let y = k.y, cliff = false;
      for (let i = 1; i <= Math.ceil(look); i++) {
        const g = groundAt(k.x + vx * i, k.z + vz * i, y);
        if (g < y - 1.5) { cliff = true; break; }
        y = g;
      }
      if (cliff) {
        if (sp > 1 && k.speed < -1 && vx * Math.sin(k.yaw) + vz * Math.cos(k.yaw) < 0) {
          this.reverseT = 0;
          return { throttle: 1, steer, drift: false };
        }
        throttle = -.38;
        // Reversing flips steering, so this swings the nose toward the target (three-point turn)
        steer = clamp((k.speed > 0.5 ? -1 : 1) * diff * 4, -1, 1);
        this.stuckT = 0;
      }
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
      if (this.reverseT > 0) return { throttle: -.45, steer: -steer, drift: false };
    }
    if (throttle > 0 && sp < 1.5 && k.grounded) this.stuckT += dt;
    else this.stuckT = Math.max(0, this.stuckT - dt);
    if (this.stuckT > 1.0) { this.stuckT = 0; this.reverseT = 0.8; }

    return { throttle, steer, drift: ad > 0.9 && sp > 14 };
  }

  // Bots use the same press / release edges as humans.
  combat(now, inp) {
    const g = this.g, p = this.p, k = p.kart, w = p.weapon;
    if (p.charge) {
      if (now >= this.releaseAt) g.release(p);
      return;
    }
    if (!w || p.action || now < p.cdUntil) return;
    const e = this.nearestEnemy(60);
    let d = Infinity, ang = Math.PI, dy = 99;
    if (e) {
      d = Math.hypot(e.kart.x - k.x, e.kart.z - k.z);
      ang = Math.abs(wrap(Math.atan2(e.kart.x - k.x, e.kart.z - k.z) - k.yaw + this.aimJitter * 0.3));
      dy = Math.abs(e.kart.y - k.y);
    }
    const aimTol = 0.12 + (1 - this.skill) * 0.15;
    const ahead = (range, extra = 0) => e && d < range && ang < aimTol + extra && dy < 2.5;
    let fire = false;
    switch (w) {
      case 'heavy': fire = ahead(50, 0.08) && Math.random() < this.skill; break;
      case 'rocket': fire = ahead(42, 0.12) && Math.random() < this.skill; break;
      case 'frost': fire = ahead(36, 0.1); break;
      case 'burst': fire = ahead(30, 0.15); break;
      case 'minigun': fire = ahead(34, 0.45); break;
      case 'orbit': fire = e && d < 12 && dy < 2; break;
      case 'mine': {
        const nearOwnFlag = Math.hypot(flagBases[p.team].x - k.x, flagBases[p.team].z - k.z) < 14;
        fire = (e && d < 20 && ang > 2.3) || (nearOwnFlag && Math.random() < 0.01) || (p.carrying && e && d < 28 && ang > 2);
        break;
      }
      case 'sticky': case 'cannon': case 'sentry':
        if (ahead(w === 'sentry' ? 30 : 45, 0.2) && d > 8) {
          g.press(p);
          this.releaseAt = now + lobHold(d) * (0.9 + Math.random() * 0.2);
        } else if (w === 'sentry' && p.carrying && Math.random() < 0.02) {
          g.press(p);
          this.releaseAt = now + 200;
        }
        return;
      case 'boost': fire = k.grounded && Math.abs(inp.steer) < 0.15 && this.direct && Math.random() < (p.carrying ? 0.2 : 0.03); break;
      case 'shield': fire = (p.hp < 60 && e && d < 25) || (p.carrying && e && d < 18); break;
    }
    if (fire && WEAPONS[w]) g.press(p);
  }
}
