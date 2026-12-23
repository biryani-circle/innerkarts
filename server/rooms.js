// Private games, each with its own rules, reached through a link with ?room=CODE.
import { randomInt } from 'node:crypto';
import { cleanSetup } from '../shared/setup.js';
import { Game } from './game.js';

const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ23456789'; // no vowels or look-alikes
const EMPTY_MS = 10 * 60 * 1000;

export class Rooms {
  constructor({ max = 40, items = null, pacing = {}, perks } = {}) {
    this.max = max;
    this.items = items;
    this.perks = perks; // left out: on, unless only some items are in play
    this.pacing = pacing; // countdown, overtime and flag timers, shared by every room
    this.all = new Map(); // code -> { code, setup, game, usedAt }
  }

  create(raw) {
    this.sweep();
    if (this.all.size >= this.max) return null;
    const setup = cleanSetup(raw);
    let code;
    do code = Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]).join(''); while (this.all.has(code));
    const game = new Game({
      ...this.pacing,
      capLimit: setup.captures, matchSeconds: setup.minutes * 60,
      bots: setup.bots > 0, botCount: setup.bots, botLevel: setup.level, items: this.items, perks: this.perks,
    });
    const room = { code, setup, game, usedAt: Date.now() };
    this.all.set(code, room);
    return room;
  }

  find(code) {
    return this.all.get(String(code || '').toUpperCase()) || null;
  }

  tick() {
    for (const room of this.all.values()) if (room.game.occupied()) { room.usedAt = Date.now(); room.played = true; room.game.tick(); }
    this.sweep();
  }

  // A link stays valid for a while after everyone leaves
  sweep() {
    for (const room of this.all.values()) {
      if (room.game.occupied()) continue;
      if (Date.now() - room.usedAt > EMPTY_MS) this.all.delete(room.code);
      else if (room.played) { room.played = false; room.game.resetMatch(); }
    }
  }
}
