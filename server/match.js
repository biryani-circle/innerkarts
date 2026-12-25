// The life of one match: waiting -> countdown -> playing -> (overtime) -> ended -> next match.
import { TEAMS } from '../shared/map.js';
import { PHASE_MOVES, isLive, isScoring } from '../shared/ctf.js';

const RESULTS_MS = 12000;
const EMPTY_TEAM_MS = 10000; // a dropped connection can come back before the match is called off

export class Match {
  // Without a countdown a match starts at once and never waits for players, for tests and simulations.
  constructor(game, { matchMs, overtimeMs, countdownMs }) {
    Object.assign(this, { game, matchMs, overtimeMs, countdownMs });
    this.phase = 'waiting';
    this.begin(Date.now());
  }

  get live() { return isLive(this.phase); }
  get scoring() { return isScoring(this.phase); }

  begin(now) {
    this.phase = !this.countdownMs ? 'playing' : this.staffed() ? 'countdown' : 'waiting';
    this.since = this.startT = this.staffedAt = now;
    this.winner = null;
  }

  go(phase, now) {
    if (!PHASE_MOVES[this.phase].includes(phase)) return false;
    this.phase = phase;
    this.since = now;
    return true;
  }

  // A super user who kicked the bots is practising, so the match carries on with an empty team.
  // An enemy they spawned is no opponent joining: it must not start a new match.
  staffed() {
    if (this.game.botsKicked) return true;
    return TEAMS.every((t) => [...this.game.players.values()].some((p) => p.team === t && !p.dummy));
  }

  // Before the simulation runs
  advance(now) {
    const { game } = this;
    if (this.phase === 'ended') { if (now - this.since >= RESULTS_MS) game.resetMatch(); return; }
    if (!this.countdownMs) return;
    if (this.staffed()) this.staffedAt = now;
    if (this.phase === 'waiting') { if (this.staffedAt === now) game.resetMatch(); }
    else if (now - this.staffedAt > (this.phase === 'countdown' ? 0 : EMPTY_TEAM_MS)) game.resetMatch();
    else if (this.phase === 'countdown' && now - this.since >= this.countdownMs && this.go('playing', now)) {
      this.startT = now;
      game.events.push({ k: 'start' });
    }
  }

  // After every flag has been judged, so a capture on the last tick still counts
  judge(now) {
    if (!this.scoring) return;
    const { score, capLimit } = this.game;
    const ahead = score.red === score.blue ? 'draw' : score.red > score.blue ? 'red' : 'blue';
    if (ahead !== 'draw' && score[ahead] >= capLimit) this.end(ahead, now);
    else if (this.phase === 'overtime') {
      if (ahead !== 'draw' || now - this.since >= this.overtimeMs) this.end(ahead, now);
    } else if (now - this.startT >= this.matchMs) {
      if (ahead === 'draw' && this.overtimeMs > 0) {
        if (this.go('overtime', now)) this.game.events.push({ k: 'overtime' });
      } else this.end(ahead, now);
    }
  }

  end(winner, now) {
    if (!this.go('ended', now)) return;
    this.winner = winner;
    this.game.onMatchEnd(winner);
  }

  // null in a match without a time limit
  timeLeft(now) {
    const total = { waiting: 0, countdown: this.countdownMs, playing: this.matchMs, overtime: this.overtimeMs, ended: RESULTS_MS }[this.phase];
    return total === Infinity ? null : Math.max(0, Math.ceil((total - (now - this.since)) / 1000));
  }
}
