//! The life of one match: waiting -> countdown -> playing -> (overtime) -> ended -> next
//! match. A port of `server/match.js`.

use super::events::{Event, Winner};
use super::{Game, GameConfig};
use crate::ctf::{is_live, is_scoring};
use crate::js;
use crate::rules::{Phase, rules};
use crate::team::Team;

/// How long the results stay up before the next match (`RESULTS_MS`).
const RESULTS_MS: f64 = 12000.0;
/// A dropped connection can come back before the match is called off (`EMPTY_TEAM_MS`).
const EMPTY_TEAM_MS: f64 = 10000.0;

/// Where a match is in its life, and since when.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct MatchClock {
    /// The stage of the match.
    pub phase: Phase,
    /// When this stage began.
    pub since: f64,
    /// When play began, or will be counted from.
    pub start_t: f64,
    /// When both teams last had a driver.
    staffed_at: f64,
    /// Who won, once it has ended.
    pub winner: Option<Winner>,
    /// The length of a match before overtime, in ms. Infinite in a match without a time
    /// limit.
    pub match_ms: f64,
    overtime_ms: f64,
    /// Without a countdown a match starts at once and never waits for players, for tests
    /// and simulations.
    pub countdown_ms: f64,
}

impl MatchClock {
    /// A match that begins now, with nobody there yet.
    pub fn new(config: &GameConfig, now: f64) -> Self {
        let mut clock = MatchClock {
            phase: Phase::Waiting,
            since: now,
            start_t: now,
            staffed_at: now,
            winner: None,
            // `matchSeconds * 1000 || Infinity`
            match_ms: match config.match_seconds * 1000.0 {
                ms if ms == 0.0 || ms.is_nan() => f64::INFINITY,
                ms => ms,
            },
            overtime_ms: config.overtime_seconds * 1000.0,
            countdown_ms: config.countdown_seconds * 1000.0,
        };
        clock.begin(false, now);
        clock
    }

    /// Karts can drive and fight.
    pub fn live(&self) -> bool {
        is_live(self.phase)
    }

    /// Flags can be taken and captured.
    pub fn scoring(&self) -> bool {
        is_scoring(self.phase)
    }

    /// Whether a countdown was asked for. `!countdownMs` also takes what is not a number
    /// for none.
    fn counts_down(&self) -> bool {
        self.countdown_ms != 0.0 && !self.countdown_ms.is_nan()
    }

    /// Starts over: `begin`. `staffed` says whether both teams have a driver.
    pub fn begin(&mut self, staffed: bool, now: f64) {
        self.phase = if !self.counts_down() {
            Phase::Playing
        } else if staffed {
            Phase::Countdown
        } else {
            Phase::Waiting
        };
        self.since = now;
        self.start_t = now;
        self.staffed_at = now;
        self.winner = None;
    }

    /// Moves to another stage if the table of `PHASE_MOVES` allows it: `go`.
    fn go(&mut self, phase: Phase, now: f64) -> bool {
        let moves = rules().ctf.phase_moves.get(&self.phase);
        if !moves.is_some_and(|moves| moves.contains(&phase)) {
            return false;
        }
        self.phase = phase;
        self.since = now;
        true
    }

    /// Whole seconds left of this stage, for the clock on screen: `timeLeft`. Nothing in
    /// a match without a time limit.
    pub fn time_left(&self, now: f64) -> Option<f64> {
        let total = match self.phase {
            Phase::Waiting => 0.0,
            Phase::Countdown => self.countdown_ms,
            Phase::Playing => self.match_ms,
            Phase::Overtime => self.overtime_ms,
            Phase::Ended => RESULTS_MS,
        };
        (total != f64::INFINITY)
            .then(|| js::max(0.0, ((total - (now - self.since)) / 1000.0).ceil()))
    }
}

impl Game {
    /// Whether both teams have a driver: `staffed`.
    ///
    /// A super user who kicked the bots is practising, so the match carries on with an
    /// empty team. An enemy they spawned is no opponent joining: it must not start a new
    /// match.
    pub(super) fn staffed(&self) -> bool {
        if self.bots_kicked != 0 {
            return true;
        }
        let drives = |p: &super::player::Player, team: Team| p.team == team && p.dummy.is_none();
        Team::ALL
            .iter()
            .all(|team| self.players.iter().any(|p| drives(p, *team)))
    }

    /// Moves the match on before the simulation runs: `advance`.
    pub(super) fn advance_phase(&mut self, now: f64) {
        if self.phase.phase == Phase::Ended {
            if now - self.phase.since >= RESULTS_MS {
                self.reset_match(now);
            }
            return;
        }
        if !self.phase.counts_down() {
            return;
        }
        if self.staffed() {
            self.phase.staffed_at = now;
        }
        let staffed_now = self.phase.staffed_at == now;
        let patience = if self.phase.phase == Phase::Countdown {
            0.0
        } else {
            EMPTY_TEAM_MS
        };
        if self.phase.phase == Phase::Waiting {
            if staffed_now {
                self.reset_match(now);
            }
        } else if now - self.phase.staffed_at > patience {
            self.reset_match(now);
        } else if self.phase.phase == Phase::Countdown
            && now - self.phase.since >= self.phase.countdown_ms
            && self.phase.go(Phase::Playing, now)
        {
            self.phase.start_t = now;
            self.events.push(Event::Start);
        }
    }

    /// Decides whether the match is over: `judge`. Called after every flag has been
    /// judged, so a capture on the last tick still counts.
    pub(super) fn judge(&mut self, now: f64) {
        if !self.phase.scoring() {
            return;
        }
        let (red, blue) = (self.score.red, self.score.blue);
        let ahead = match red.cmp(&blue) {
            std::cmp::Ordering::Equal => Winner::Draw,
            std::cmp::Ordering::Greater => Winner::Team(Team::Red),
            std::cmp::Ordering::Less => Winner::Team(Team::Blue),
        };
        let leader_has_enough = match ahead {
            Winner::Team(team) => self.score[team] >= self.config.cap_limit,
            Winner::Draw => false,
        };
        if leader_has_enough {
            self.end_match(ahead, now);
        } else if self.phase.phase == Phase::Overtime {
            if ahead != Winner::Draw || now - self.phase.since >= self.phase.overtime_ms {
                self.end_match(ahead, now);
            }
        } else if now - self.phase.start_t >= self.phase.match_ms {
            if ahead == Winner::Draw && self.phase.overtime_ms > 0.0 {
                if self.phase.go(Phase::Overtime, now) {
                    self.events.push(Event::Overtime);
                }
            } else {
                self.end_match(ahead, now);
            }
        }
    }

    /// The final whistle: `end` and `onMatchEnd`.
    fn end_match(&mut self, winner: Winner, now: f64) {
        if !self.phase.go(Phase::Ended, now) {
            return;
        }
        self.phase.winner = Some(winner);
        for slot in 0..self.players.len() {
            self.cancel_actions(slot);
        }
        // Nothing moves any more, so shots would hang in the air.
        self.clear_field();
        self.events.push(Event::End { winner });
        self.send_roster(now); // final results
    }
}
