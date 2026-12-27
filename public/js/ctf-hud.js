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

// The one thing this driver should do now, in a few words, or nothing while the flags are
// home. Who has a flag is written over their kart. own and enemy are flag rows from the snapshot.
export function objective({ phase, team, carrying, own, enemy }) {
  if (phase === 'waiting') return { text: 'Waiting for a driver on each team' };
  if (phase === 'countdown') return { text: `You are on the ${TEAM[team]} team` };
  if (phase !== 'playing' && phase !== 'overtime') return null;
  if (carrying) {
    if (own[0] === FLAG.HOME) return { text: 'Bring it home!', mode: 'go' };
    const first = own[0] === FLAG.CARRIED ? 'Get our flag back first' : own[0] === FLAG.DROPPED ? `Our flag has to go home first · ${own[5]}s` : 'Our flag is on its way home';
    return { text: first, mode: 'blocked' };
  }
  if (own[0] === FLAG.CARRIED) return { text: 'Get our flag back!', mode: 'alert' };
  if (own[0] === FLAG.DROPPED) return { text: `Touch our flag · ${own[5]}s`, mode: 'alert' };
  if (enemy[0] === FLAG.CARRIED) return { text: 'Protect our carrier' };
  if (enemy[0] === FLAG.DROPPED) return { text: `Grab their flag · ${enemy[5]}s` };
  return null;
}

// Banner for a flag event as seen by a driver of myTeam, or by a spectator when it is null.
// The name of the sound is included. Returns null when nobody needs a banner.
export function flagBanner(e, { myId, myTeam, nameOf, teamOf }) {
  const mine = e.tm === myTeam;
  const flag = !myTeam ? `${e.tm} flag`.toUpperCase() : mine ? 'OUR FLAG' : 'THEIR FLAG';
  const tone = !myTeam ? 'plain' : mine ? 'bad' : 'good';
  switch (e.a) {
    case 'taken':
      return { text: mine ? 'FLAG STOLEN!' : e.p === myId ? 'YOU HAVE THE FLAG!' : myTeam ? 'WE HAVE THEIR FLAG!' : `${flag} STOLEN!`, tone, sound: mine ? 'alarm' : 'flag' };
    case 'dropped':
      if (e.c) return { sound: 'drop' }; // the elimination banner says it
      return { text: `${flag} DROPPED!`, tone, sound: 'drop' };
    case 'returned':
      return { text: mine ? 'FLAG SAVED!' : `${flag} IS BACK`, tone: !myTeam ? 'plain' : mine ? 'good' : 'bad', sound: 'return' };
    case 'captured': {
      const team = teamOf(e.p);
      return { text: `${team.toUpperCase()} SCORES!`, sub: e.p === myId ? 'You did it!' : nameOf(e.p), tone: team, sound: !myTeam || team === myTeam ? 'capture' : 'concede', rank: RANK.match };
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

// The scoreboard's order: most kills first. Objective play and then fewer deaths settle a tie.
export const byKills = (a, b) => b.k - a.k || b.c - a.c || b.r - a.r || b.as - a.as || a.d - b.d;
