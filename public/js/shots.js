// Every projectile on this driver's screen. Your own shots start here at once and
// hand over to the server's copy when it arrives. Impacts show the moment they
// happen on screen, while damage stays the server's decision.
import { PROJ, PROJ_KINDS, STICKY, MAX_CATCH_UP_MS, flyShot, hitsTerrain, settle } from '../../shared/weapons.js';
import { HITS } from '../../shared/mixes.js';
import { solidAt } from '../../shared/map.js';
import { bodyDist2 } from '../../shared/surfaces.js';

const UNCONFIRMED_MS = 1200; // the server refused this shot
const CONFIRM_MS = 450;      // the server disagrees about an impact
const NEAR = 14, EASE_IN = 36;
const ghost = (tag) => 'g' + tag;

export class Shots {
  constructor() { this.clear(); }

  clear() {
    this.live = new Map();
    this.shown = new Map(); // impacts already on screen, by id and tag
    this.goneUntil = 0;
    this.tracers = []; // shots of others that hit before the first update about them
  }

  // Draw a shot before the server knows about it. clock is server time on this screen.
  // fx: a Randomizer shot, whose effect the server will tell about
  launch(kind, state, tag, team, clock, fx = null) {
    this.live.set(ghost(tag), { ...state, kind, tag, team, fx, own: true, ghost: true, born: clock, t: clock, life: PROJ[kind].life, stuck: 0, off: null });
  }

  // The server refused the press with this number, so nobody else will ever see its shots
  refuse(press) {
    for (const [key, s] of this.live) if (s.ghost && Math.floor(s.tag / 64) === press) this.live.delete(key);
  }

  // e: an impact that came with the muzzle it was fired from
  trace(e, clock) {
    const kind = PROJ_KINDS[e.ki], [x, y, z] = e.a, way = Math.hypot(e.x - x, e.y - y, e.z - z);
    this.tracers.push({ kind, team: e.tm, fx: HITS[e.fx - 1] ?? null, stuck: 0, tracer: true, a: { x, y, z }, b: { x: e.x, y: e.y, z: e.z }, vx: e.x - x, vy: e.y - y, vz: e.z - z,
      born: clock, ms: Math.min(120, way / (PROJ[kind].speed || 40) * 1000), draw: { x, y, z } });
  }

  sync(rows, st, myId, myTeam) {
    const seen = new Set();
    for (const [id, ki, x, y, z, vx, vy, vz, stuck, team, owner, tag, bits, from] of rows) {
      const arm = bits & 1, fx = HITS[(bits >> 1) - 1] ?? null;
      seen.add(id);
      const own = owner === myId;
      let s = this.live.get(id);
      if (!s) {
        const early = own && this.live.get(ghost(tag));
        if (early) this.live.delete(ghost(tag));
        s = early || { kind: PROJ_KINDS[ki], team, own, tag, off: null };
        // Glide from where it was drawn to where the server has it
        if (early?.draw) s.off = { ...early.draw };
        // A shot of someone else starts at the muzzle and quickly catches up with the server
        else if (from && !own) s.off = { x: from[0], y: from[1], z: from[2] };
        s.enemy = !own && team !== myTeam;
        s.ghost = false;
        s.id = id;
        if (s.enemy && st < this.goneUntil) this.loses(s);
        this.live.set(id, s);
      }
      if (stuck && !s.stuck) s.stuckAt = st;
      Object.assign(s, { x, y, z, vx, vy, vz, stuck, arm, fx, t: st });
    }
    for (const [key, s] of this.live) if (!s.ghost && !seen.has(key)) this.live.delete(key);
  }

  // I just slashed to k. The straight shots behind me have lost me, exactly as on the server.
  dodge(k, until) {
    this.exit = k;
    this.goneUntil = until;
    for (const s of this.live.values()) if (s.enemy) this.loses(s);
  }
  loses(s) {
    const k = this.exit, dx = s.x - k.x, dz = s.z - k.z;
    if (!PROJ[s.kind].grav && dx * s.vx + dz * s.vz < 0 && dx * Math.sin(k.yaw) + dz * Math.cos(k.yaw) < 0) s.lost = true;
  }

  // The server ended a shot. Returns true when its impact was already drawn here.
  ended(e, myId) {
    const mine = e.o === myId;
    if (mine) this.live.delete(ghost(e.n));
    return this.shown.has(e.i) || (mine && this.shown.has(ghost(e.n)));
  }

  // me: my drawn kart or null. foes: drawn enemy karts. lead: how far my kart runs ahead of the server, ms.
  frame(clock, dt, me, foes, lead) {
    const hits = [];
    this.tracers = this.tracers.filter((s) => {
      const f = (clock - s.born) / s.ms;
      if (!(f < 1)) { hits.push({ ...s.b, kind: s.kind, fx: s.fx, team: s.team, own: false }); return false; }
      for (const k of ['x', 'y', 'z']) s.draw[k] = s.a[k] + (s.b[k] - s.a[k]) * Math.max(0, f);
      return true;
    });
    for (const [key, at] of this.shown) if (clock - at > 3000) this.shown.delete(key);
    for (const [key, s] of this.live) {
      if (s.ghost && clock - s.born > UNCONFIRMED_MS) { this.live.delete(key); continue; }
      const d = PROJ[s.kind], from = s.draw;
      if (s.ghost) this.fly(s, d, clock, key, hits);
      s.draw = s.ghost || s.stuck ? { x: s.x, y: s.y, z: s.z } : this.ahead(s, d, clock, me, lead);
      if (s.off) {
        // off starts as the old drawn position, then becomes a shrinking offset
        if (!s.glide) { s.glide = 1; for (const a of ['x', 'y', 'z']) s.off[a] -= s.draw[a]; }
        const k = Math.exp(-dt * (s.own ? 12 : 20));
        for (const a of ['x', 'y', 'z']) s.draw[a] += s.off[a] *= k;
      }
      if (s.popped !== undefined) {
        if (!s.ghost && clock - s.popped > CONFIRM_MS + lead) {
          s.popped = undefined;
          s.missed = true;
          this.shown.delete(key);
          this.shown.delete(ghost(s.tag));
        }
        else continue;
      }
      if (s.stuck || s.missed || s.lost || s.arm > 0 || !d.r || !(s.own || (s.enemy && s.near === 1 && !s.landed))) continue;
      this.touch(s, d, from || s.draw, s.own ? foes : me ? [me] : [], clock, key, hits);
    }
    return hits;
  }

  pop(s, key, at, clock, hits, victim) {
    s.popped = clock;
    this.shown.set(key, clock);
    if (s.own) this.shown.set(ghost(s.tag), clock);
    hits.push({ ...at, kind: s.kind, fx: s.fx, team: s.team, own: s.own, victim });
  }

  // Sweep the drawn path, so a fast shot cannot skip a kart between frames
  touch(s, d, a, karts, clock, key, hits) {
    const b = s.draw, n = Math.max(1, Math.min(40, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / 0.6)));
    for (let i = 1; i <= n; i++) {
      const p = { x: a.x + (b.x - a.x) * i / n, y: a.y + (b.y - a.y) * i / n, z: a.z + (b.z - a.z) * i / n };
      for (const k of karts) {
        // A little inside the server's radius, so a drawn hit is nearly always a real one
        if (bodyDist2(k, p) < (d.r * 0.9) ** 2 && Math.abs(k.y + 0.6 - p.y) < 1.6) return this.pop(s, key, p, clock, hits, k.id);
      }
    }
  }

  fly(s, d, clock, key, hits) {
    if (s.stuck || s.popped !== undefined) return;
    let left = Math.min(0.25, (clock - s.t) / 1000);
    s.t = clock;
    while (left > 1e-6) {
      const h = Math.min(left, 0.3 / Math.max(1, Math.hypot(s.vx, s.vy, s.vz)));
      const { x, y, z } = s;
      flyShot(s, s.kind, h);
      left -= h;
      s.life -= h;
      if (s.arm > 0) s.arm -= h;
      if (!d.through && (d.grav ? hitsTerrain(s, y) : solidAt(s.x, s.y, s.z))) {
        if (s.kind === 'sentry' && !settle(s, { x, y, z })) continue; // off a wall
        if (d.stick) {
          Object.assign(s, { x, y, z, vx: 0, vy: 0, vz: 0, stuck: 1, stuckAt: clock }); // on the ground or up on a wall
        } else { Object.assign(s, { x, y, z }); this.pop(s, key, { x, y, z }, clock, hits); }
        return;
      }
      if (s.life <= 0) { s.popped = clock; return; }
    }
  }

  // Where a server shot is now. An enemy shot closing in on me is drawn at the time my
  // own kart lives in, so it reaches me on screen when it really reaches me.
  ahead(s, d, clock, me, lead) {
    let ms = clock - s.t;
    if (s.enemy && me) {
      // Fully in my time by the distance it can cover during that lead, eased in before it
      lead = Math.min(MAX_CATCH_UP_MS, lead);
      const full = NEAR + (Math.hypot(s.vx, s.vz) + Math.hypot(me.vx || 0, me.vz || 0)) * lead / 1000;
      s.near = Math.min(1, Math.max(0, 1 - (Math.hypot(s.x - me.x, s.z - me.z) - full) / EASE_IN));
      ms += lead * s.near;
    }
    const e = Math.min(0.45, Math.max(0, ms / 1000));
    let at = { x: s.x, y: s.y, z: s.z };
    const fly = { ...at, vx: s.vx, vy: s.vy, vz: s.vz };
    s.landed = false;
    const steps = Math.ceil(Math.hypot(s.vx, s.vy, s.vz) * e / 0.4);
    for (let i = 1; i <= steps; i++) {
      flyShot(fly, s.kind, e / steps);
      const next = { x: fly.x, y: fly.y, z: fly.z };
      if (!d.through && solidAt(next.x, next.y, next.z)) { s.landed = true; break; } // never past the wall it is about to hit
      at = next;
    }
    return at;
  }

  visible() { return [...this.live.values(), ...this.tracers].filter((s) => s.draw && s.popped === undefined); }
}

// 0 until the dynamite starts ticking, 1 when it goes off
export const fuseProgress = (s, clock) => Math.min(1, Math.max(0, (clock - s.stuckAt - STICKY.quietMs) / STICKY.fuseMs));
