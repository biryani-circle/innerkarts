// A match as bots see it, written down: what server/bots.js reads of a Game, as plain rows.
// brains.mjs records a real match this way and bots.mjs stages frozen ones.
// sim/tests/bots_stage/mod.rs reads the same rows.
//
//   d  drivers that are new or changed, each
//      [id, team, alive, hp, weapon, running, charging, carrying, cdUntil, shieldUntil,
//       frozenUntil, kills, deaths, caps, killedBy, lastAttacker, bot]
//   k  karts, each [id, x, y, z, yaw, vx, vz] and for a bot's own [..., speed, pitch, grounded]
//   f  both flags, each [state, carrier, x, y, z]
//   s  the score            m  [phase, matchMs, startT]
//   b  the loot boxes, a 1 for each that is active
//   x  shots in flight, each [id, team, stuck, x, z, vx, vz]
//   n, g  mines and sentries, each [team, x, z]
//   a, h  airstrikes, and burning ground and pools of ice, each [team, x, z, radius]
// Teams are 0 for red and 1 for blue. Nobody is 0 and nothing is null.
import { newKart } from '../../../shared/physics.js';
import { boxSpots } from '../../../shared/map.js';
import { fireRadius } from '../../../shared/weapons.js';

const TEAMS = ['red', 'blue'];
const bit = (v) => (v ? 1 : 0);

export const driverRow = (p) => [p.id, TEAMS.indexOf(p.team), bit(p.alive), p.hp, p.weapon ?? null, p.action?.w ?? null, bit(p.charge), bit(p.carrying),
  p.cdUntil, p.shieldUntil, p.frozenUntil, p.kills, p.deaths, p.caps, p.killedBy || 0, p.lastAttacker || 0, bit(p.bot)];
export const kartRow = (id, k, own) => [id, k.x, k.y, k.z, k.yaw, k.vx, k.vz, ...(own ? [k.speed, k.pitch, bit(k.grounded)] : [])];
const hazards = (list) => list.map((h) => [TEAMS.indexOf(h.team), h.x, h.z]);

// Everything but the karts, as the sections above.
export function worldRows(game) {
  return {
    d: [...game.players.values()].map(driverRow),
    f: TEAMS.map((t) => { const f = game.flags[t]; return [f.state, f.carrier || 0, f.x, f.y, f.z]; }),
    s: TEAMS.map((t) => game.score[t]),
    m: [game.phase, game.matchMs, game.startT],
    b: game.boxes.map((b) => bit(b.active)).join(''),
    x: game.projectiles.map((r) => [r.id, TEAMS.indexOf(r.team), bit(r.stuck), r.x, r.z, r.vx, r.vz]),
    n: hazards(game.mines), g: hazards(game.sentries),
    a: game.strikes.map((s) => [TEAMS.indexOf(s.team), s.x, s.z, s.radius]),
    h: game.fires.map((f) => [TEAMS.indexOf(f.team), f.x, f.z, fireRadius(f)]),
  };
}

// Math.random as the generator of server/simtest.js for the length of one call, and how
// many numbers were drawn.
export function chance(seed) {
  let drawn = 0;
  const random = () => { drawn++; return (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296; };
  return { random, drawn: () => drawn };
}
export function withChance(seed, fn) {
  const real = Math.random;
  Math.random = chance(seed >>> 0).random;
  try { return fn(); } finally { Math.random = real; }
}

// Something server/bots.js takes for a Game: the rows of a situation, with a brain for
// every bot hired in the order of the rows, as Game.balanceBots hires them.
export function staged(scene, { BotBrain, TeamPlan, pickStyle }, level) {
  const game = { players: new Map(), flags: {}, score: {}, plans: {}, projectiles: [], mines: [], sentries: [], strikes: [], fires: [],
    boxes: boxSpots.map((b) => ({ ...b, active: true })), phase: scene.m[0], matchMs: scene.m[1], startT: scene.m[2] };
  TEAMS.forEach((t, i) => {
    const [state, carrier, x, y, z] = scene.f[i];
    game.flags[t] = { state, carrier, x, y, z };
    game.score[t] = scene.s[i];
    game.plans[t] = new TeamPlan(game, t, level);
  });
  for (const [id, team, alive, hp, weapon, , , carrying, cdUntil, shieldUntil, frozenUntil, kills, deaths, caps, killedBy, lastAttacker, bot] of scene.d) {
    const [, x, y, z, yaw, vx, vz] = scene.k.find((row) => row[0] === id);
    const p = { id, team: TEAMS[team], bot: !!bot, alive: !!alive, hp, weapon, action: null, charge: null, carrying: carrying ? TEAMS[1 - team] : null,
      cdUntil, shieldUntil, frozenUntil, kills, deaths, caps, killedBy, lastAttacker, kart: { ...newKart(x, y, z, yaw), vx, vz } };
    if (p.bot) {
      const used = [...game.players.values()].filter((o) => o.bot && o.team === p.team).map((o) => o.brain.style.name);
      p.brain = new BotBrain(game, p, level, pickStyle(used));
    }
    game.players.set(id, p);
  }
  return game;
}
