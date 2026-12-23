// Owns both flags: who may touch them, how they fall and get home, and what counts as a capture.
import { TEAMS, flagBases, groundAt } from '../shared/map.js';
import { FLAG_MOVES, TAKE_RADIUS, CAPTURE_RADIUS, TOUCH_RADIUS, TOUCH_HEIGHT, RETURN_MS } from '../shared/ctf.js';
import { GRAVITY } from '../shared/physics.js';

const DROP_LOCK_MS = 1000; // before the driver who let go can pick it up again
const DROP_POP = 6; // upward speed of a dropped flag
const BLOCKED_MS = 4000; // between reminders that a capture is not possible yet
const dist2 = (a, b) => (a.x - b.x) ** 2 + (a.z - b.z) ** 2;

export class FlagManager {
  constructor(game, returnMs) {
    this.game = game;
    this.returnMs = returnMs;
    this.reset();
  }

  // A fresh match: no transition to check, both flags simply stand at home.
  reset() {
    for (const p of this.game.players.values()) this.detach(p);
    for (const team of TEAMS) this[team] = { state: 'home', ...flagBases[team], carrier: 0 };
  }

  move(team, state, rest = {}) {
    const f = this[team];
    if (!FLAG_MOVES[f.state].includes(state)) return false;
    // The object stays the same, so there is never more than one flag per team
    Object.assign(f, { state, carrier: 0, droppedBy: 0, dropT: 0, vy: 0, homeAt: 0 }, rest);
    return true;
  }

  detach(p) {
    p.carrying = null;
    p.kart.carry = 0;
  }

  announce(action, team, p, extra) {
    this.game.events.push({ k: 'flag', a: action, tm: team, p: p?.id ?? 0, ...extra });
  }

  take(p, team) {
    if (!p.alive || p.carrying || p.team === team) return false;
    const { x, y, z } = p.kart;
    if (!this.move(team, 'carried', { x, y, z, carrier: p.id })) return false;
    p.carrying = team;
    p.kart.carry = 1;
    this.game.onFlagTaken(p);
    this.announce('taken', team, p);
    return true;
  }

  // killed: the carrier was eliminated rather than letting go
  drop(p, killed = false) {
    const team = p.carrying;
    if (!team) return;
    const f = this[team], { x, y, z } = p.kart;
    this.detach(p);
    p.pickupId++; // a stale press cannot use the next item
    if (f.carrier !== p.id) return;
    const floor = groundAt(x, z, y + 0.5);
    if (floor === -Infinity) { this.sendHome(team, 'resetting'); return; } // over the clouds
    if (this.move(team, 'dropped', { x, y: Math.max(y, floor), z, floor, vy: DROP_POP, dropT: Date.now(), droppedBy: p.id })) {
      this.announce('dropped', team, p, killed ? { c: 1 } : {});
    }
  }

  // The flag counts as away until it has landed at its base.
  sendHome(team, state, by = null, silent = false) {
    if (!this.move(team, state, { ...flagBases[team], homeAt: Date.now() + RETURN_MS })) return false;
    if (by) by.returns++;
    if (!silent) this.announce('returned', team, by);
    return true;
  }

  returnsIn(team, now) {
    const f = this[team];
    return f.state === 'dropped' ? Math.max(0, Math.ceil((f.dropT + this.returnMs - now) / 1000)) : 0;
  }

  update(now, dt = 1 / 30) {
    for (const team of TEAMS) this.advance(team, now, dt);
    for (const team of TEAMS) this.touch(team, now);
    for (const p of this.game.players.values()) if (this.capture(p, now)) break;
  }

  // After the final whistle nobody can touch a flag, but one on its way home still lands.
  settle(now) {
    for (const team of TEAMS) if (this[team].homeAt && now >= this[team].homeAt) this.move(team, 'home');
  }

  advance(team, now, dt) {
    const f = this[team];
    if (f.state === 'carried') {
      const c = this.game.players.get(f.carrier);
      if (!c?.alive || c.carrying !== team) this.sendHome(team, 'resetting');
      else Object.assign(f, { x: c.kart.x, y: c.kart.y, z: c.kart.z });
    } else if (f.state === 'dropped') {
      if (f.y > f.floor || f.vy > 0) {
        f.vy -= GRAVITY * dt;
        f.y = Math.max(f.floor, f.y + f.vy * dt);
        if (f.y === f.floor) f.vy = 0;
      }
      if (now - f.dropT >= this.returnMs) this.sendHome(team, 'resetting');
    } else if (f.homeAt && now >= f.homeAt) this.move(team, 'home');
  }

  // The closest driver allowed to touch the flag gets it. Join order must not decide a tie.
  touch(team, now) {
    const f = this[team];
    if (f.state !== 'home' && f.state !== 'dropped') return;
    const radius = f.state === 'home' ? TAKE_RADIUS : TOUCH_RADIUS;
    let best = null, near = radius * radius;
    for (const p of this.game.players.values()) {
      const own = p.team === team;
      if (!p.alive || (own ? f.state === 'home' : p.carrying)) continue;
      if (f.droppedBy === p.id && now - f.dropT < DROP_LOCK_MS) continue;
      if (Math.abs(p.kart.y - f.y) > TOUCH_HEIGHT) continue;
      const d = dist2(p.kart, f);
      if (d < near || (d === near && (!best || own))) { near = d; best = p; }
    }
    if (!best) return;
    if (best.team === team) this.sendHome(team, 'returning', best);
    else this.take(best, team);
  }

  capture(p, now) {
    const enemy = p.carrying;
    if (!p.alive || !enemy || enemy === p.team || this[enemy].carrier !== p.id) return false;
    const base = flagBases[p.team];
    if (dist2(p.kart, base) > CAPTURE_RADIUS ** 2 || Math.abs(p.kart.y - base.y) > TOUCH_HEIGHT) return false;
    if (this[p.team].state !== 'home') {
      if (now >= (p.blockedUntil ?? 0)) {
        p.blockedUntil = now + BLOCKED_MS;
        this.announce('blocked', p.team, p);
      }
      return false;
    }
    if (!this.sendHome(enemy, 'resetting', null, true)) return false;
    this.detach(p);
    p.pickupId++;
    this.announce('captured', enemy, p);
    return this.game.onCapture(p);
  }
}
