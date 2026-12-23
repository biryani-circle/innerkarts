// Hands out perks: works out who earned one, keeps it until the driver's hands are free, and takes it
// back when it is not used in time. See shared/perks.js for the numbers.
import { PERKS, drawPerk, perkRank } from '../shared/perks.js';

export class Perks {
  constructor(game, config = PERKS) {
    this.game = game;
    this.config = config;
  }

  // At the start of a match
  reset(p) {
    p.streak = p.unlucky = 0;
    p.comeback = false;
    this.clear(p);
  }

  clear(p) {
    p.perk = null; // waiting: { w, until }
    p.perkPid = -1; // pickup id of a perk in hand
    p.perkUntil = 0;
  }

  get open() { return !!this.config && this.game.match.scoring; }

  award(p, { title, items }, now) {
    let w = drawPerk(items, Math.random());
    // Only one can wait. The better of the two is kept, with its time topped up.
    if (p.perk && perkRank(p.perk.w) > perkRank(w)) w = p.perk.w;
    p.perk = { w, until: now + this.config.storeMs };
    this.game.events.push({ k: 'perk', a: 'earned', p: p.id, w, why: title });
  }

  // attacker is the credited enemy, or null
  onKill(v, attacker, now) {
    if (this.open) {
      const lived = now - (v.bornAt ?? now) >= (this.config.comeback.minLifeMs);
      if (attacker && lived && ++v.unlucky >= this.config.comeback.deaths) { v.unlucky = 0; v.comeback = true; }
      // A shot that lands after its owner's own death does not start their next streak
      if (attacker?.alive) {
        attacker.unlucky = 0;
        attacker.streak++;
        const prize = this.config.streaks.find((s) => s.at === attacker.streak);
        if (prize) this.award(attacker, prize, now);
      }
    }
    v.streak = 0;
    this.clear(v);
  }

  onCapture(p, now) {
    if (!this.open) return;
    p.unlucky = 0;
    this.award(p, this.config.capture, now);
  }

  onSpawn(p, now) {
    p.bornAt = now;
    this.clear(p);
    if (!p.comeback) return;
    p.comeback = false;
    if (this.open) this.award(p, this.config.comeback, now);
  }

  update(now) {
    if (!this.open) return;
    for (const p of this.game.players.values()) {
      if (!p.alive) continue;
      const lost = (w) => this.game.events.push({ k: 'perk', a: 'expired', p: p.id, w });
      if (p.perkPid === p.pickupId && p.weapon) {
        if (now >= p.perkUntil && !p.action && !p.charge) {
          lost(p.weapon);
          this.game.spend(p);
          p.pickupId++; // a press on its way must not reach the next item
        }
      } else p.perkPid = -1;
      if (!p.perk) continue;
      if (now >= p.perk.until) { lost(p.perk.w); p.perk = null; continue; }
      if (p.weapon || p.action || p.charge || p.carrying) continue;
      const { w } = p.perk;
      p.perk = null;
      this.game.giveWeapon(p, w, now);
      p.perkPid = p.pickupId;
      p.perkUntil = now + this.config.holdMs;
      this.game.events.push({ k: 'perk', a: 'ready', p: p.id, w });
    }
  }

  // What the driver's own screen needs: streak, waiting perk and its seconds, seconds left on the one in hand
  view(p, now) {
    const left = (t) => Math.max(0, Math.ceil((t - now) / 1000));
    return [p.streak, p.perk ? p.perk.w : '', p.perk ? left(p.perk.until) : 0, p.perkPid === p.pickupId && p.weapon && !p.action ? left(p.perkUntil) : 0];
  }
}
