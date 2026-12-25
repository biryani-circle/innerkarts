// What the HUD says about the match. No page access here, so the tests can check every message.
import { FLAG } from '../../shared/ctf.js';

const MIN_SHOW_MS = 900; // a banner is readable for this long before an equal one takes over
export const RANK = { note: 0, personal: 1, objective: 2, match: 3, system: 9 };

// One banner at a time. More important news interrupts, equal news waits its turn,
// lesser news is skipped, and the same words never show twice in a row.
export class Announcer {
  constructor(render) {
    this.render = render; // called with the banner to show, or null to hide it
    this.current = null;
    this.queue = [];
  }

  push(item, now) {
    this.tick(now);
    const { current } = this;
    if ([current, ...this.queue].some((o) => o && o.text === item.text && o.sub === item.sub)) return;
    if (!current || item.rank > current.rank) {
      this.queue = this.queue.filter((o) => o.rank >= item.rank);
      this.show(item, now);
    } else if (item.rank === current.rank && this.queue.length < 3) this.queue.push(item);
  }

  show(item, now) {
    this.current = item && { ...item, from: now, until: now + item.ms };
    this.render(this.current);
  }

  tick(now) {
    const c = this.current;
    if (c && (now >= c.until || (this.queue.length && now - c.from >= MIN_SHOW_MS))) this.show(this.queue.shift() || null, now);
  }

  clear() {
    this.queue = [];
    if (this.current) this.show(null, 0);
  }
}

const TEAM = { red: 'Red', blue: 'Blue' };
const other = (team) => (team === 'red' ? 'blue' : 'red');

export function flagStatus([state, , , , , seconds], carrier) {
  switch (state) {
    case FLAG.HOME: return 'At base';
    case FLAG.CARRIED: return 'Stolen · ' + carrier;
    case FLAG.DROPPED: return `Dropped · ${seconds}s`;
    default: return 'Returning';
  }
}

// The one thing this driver should do now. own and enemy are flag rows from the snapshot.
export function objective({ phase, team, carrying, own, enemy, nameOf }) {
  if (phase === 'waiting') return { text: 'Warm up while we wait for a driver on each team' };
  if (phase === 'countdown') return { text: `You are on the ${TEAM[team]} team: steal the ${TEAM[other(team)]} flag` };
  if (phase !== 'playing' && phase !== 'overtime') return null;
  const away = own[0] !== FLAG.HOME;
  if (carrying) {
    if (!away) return { text: 'Bring the flag to your base!', mode: 'go' };
    const why = own[0] === FLAG.CARRIED ? `${nameOf(own[4])} has our flag` : own[0] === FLAG.DROPPED ? 'our flag is on the ground' : 'our flag is on its way back';
    return { text: `Can't score yet: ${why}`, mode: 'blocked' };
  }
  if (own[0] === FLAG.CARRIED) return { text: `Our flag is stolen! Stop ${nameOf(own[4])}`, mode: 'alert' };
  if (own[0] === FLAG.DROPPED) return { text: `Touch our flag to return it · ${own[5]}s`, mode: 'alert' };
  if (enemy[0] === FLAG.CARRIED) return { text: `Protect ${nameOf(enemy[4])}, who has the enemy flag` };
  if (enemy[0] === FLAG.DROPPED) return { text: `Pick up the enemy flag · ${enemy[5]}s` };
  return { text: `Steal the ${TEAM[other(team)]} flag` };
}

// Banner for a flag event as seen by a driver of myTeam, or by a spectator when it is null.
// The name of the sound is included. Returns null when nobody needs a banner.
export function flagBanner(e, { myId, myTeam, nameOf, teamOf }) {
  const mine = e.tm === myTeam, who = e.p ? nameOf(e.p) : '';
  const flag = !myTeam ? `${e.tm} flag`.toUpperCase() : mine ? 'OUR FLAG' : 'ENEMY FLAG';
  const tone = !myTeam ? 'plain' : mine ? 'bad' : 'good';
  switch (e.a) {
    case 'taken':
      return { text: mine ? 'OUR FLAG HAS BEEN STOLEN!' : `${flag} PICKED UP!`, tone, sound: mine ? 'alarm' : 'flag',
        sub: e.p === myId ? 'Bring it to your base' : mine ? `Stop ${who}` : myTeam ? `Protect ${who}` : who };
    case 'dropped':
      if (e.c) return { sound: 'drop' }; // the elimination banner says it
      return { text: `${flag} HAS BEEN DROPPED!`, tone, sound: 'drop', sub: mine ? 'Touch it to return it' : myTeam ? 'Pick it up' : who };
    case 'returned':
      return { text: `${flag} HAS BEEN RETURNED!`, tone: !myTeam ? 'plain' : mine ? 'good' : 'bad', sound: 'return', sub: who ? 'by ' + who : '' };
    case 'captured': {
      const team = teamOf(e.p);
      return { text: 'FLAG CAPTURED!', sub: `${team.toUpperCase()} TEAM SCORES! · ${who}`, tone: team, sound: !myTeam || team === myTeam ? 'capture' : 'concede', rank: RANK.match };
    }
    case 'blocked':
      return e.p === myId ? { text: "CAN'T SCORE YET!", sub: 'Our flag has to be home first', tone: 'bad', sound: 'denied' } : null;
  }
  return null;
}

// Objective play decides the match, so it weighs more than wrecks.
export function mvp(list) {
  const worth = (p) => p.c * 5 + p.r * 2 + p.k + p.as * 0.5;
  const best = list.reduce((a, b) => (!a || worth(b) > worth(a) ? b : a), null);
  return best && worth(best) > 0 ? best : null;
}
