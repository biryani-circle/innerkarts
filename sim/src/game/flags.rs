//! Both flags: who may touch them, how they fall and get home, and what counts as a
//! capture. A port of `server/flags.js`.

use super::Game;
use super::events::{Event, FlagNews};
use crate::arena::{Arena, Spot};
use crate::js;
use crate::physics::GRAVITY;
use crate::rules::{FlagState, rules};
use crate::team::{PerTeam, Team};

/// Before the driver who let go can pick it up again (`DROP_LOCK_MS`).
const DROP_LOCK_MS: f64 = 1000.0;
/// Upward speed of a dropped flag (`DROP_POP`).
const DROP_POP: f64 = 6.0;
/// Between reminders that a capture is not possible yet (`BLOCKED_MS`).
const BLOCKED_MS: f64 = 4000.0;

/// One flag.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Flag {
    /// Where it is in its life.
    pub state: FlagState,
    /// Position.
    pub x: f64,
    /// See [`Flag::x`].
    pub y: f64,
    /// See [`Flag::x`].
    pub z: f64,
    /// The driver carrying it, or 0.
    pub carrier: u32,
    /// The driver who let go of it, or 0, and when.
    dropped_by: u32,
    /// See [`Flag::dropped_by`].
    drop_t: f64,
    /// How fast a dropped flag is falling.
    vy: f64,
    /// When a flag on its way home lands, or 0.
    home_at: f64,
    /// The ground under a dropped flag.
    floor: f64,
}

impl Flag {
    fn at(base: Spot) -> Self {
        Flag {
            state: FlagState::Home,
            x: base.x,
            y: base.y,
            z: base.z,
            carrier: 0,
            dropped_by: 0,
            drop_t: 0.0,
            vy: 0.0,
            home_at: 0.0,
            floor: 0.0,
        }
    }

    /// Changes state if `FLAG_MOVES` allows it, and forgets what belonged to the old one:
    /// `move`. Anything not in the table is refused, so a late or repeated event cannot
    /// corrupt a flag.
    fn go(&mut self, state: FlagState) -> bool {
        let moves = rules().ctf.flag_moves.get(&self.state);
        if !moves.is_some_and(|moves| moves.contains(&state)) {
            return false;
        }
        self.state = state;
        self.carrier = 0;
        self.dropped_by = 0;
        self.drop_t = 0.0;
        self.vy = 0.0;
        self.home_at = 0.0;
        true
    }
}

/// Both flags and how long a dropped one lies.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Flags {
    /// One for each side.
    pub of: PerTeam<Flag>,
    /// A dropped flag goes home after this long.
    return_ms: f64,
    bases: PerTeam<Spot>,
}

impl Flags {
    /// Both flags at home.
    pub fn new(arena: &Arena, return_ms: f64) -> Self {
        let bases = arena.flag_bases;
        Flags {
            of: PerTeam {
                red: Flag::at(bases.red),
                blue: Flag::at(bases.blue),
            },
            return_ms,
            bases,
        }
    }

    /// Whole seconds until a dropped flag goes home by itself: `returnsIn`.
    pub fn returns_in(&self, team: Team, now: f64) -> f64 {
        let f = &self.of[team];
        if f.state == FlagState::Dropped {
            js::max(0.0, ((f.drop_t + self.return_ms - now) / 1000.0).ceil())
        } else {
            0.0
        }
    }

    /// `move`, for tests of the table.
    pub fn go(&mut self, team: Team, state: FlagState) -> bool {
        self.of[team].go(state)
    }
}

/// Squared distance on the ground.
fn dist2(ax: f64, az: f64, bx: f64, bz: f64) -> f64 {
    (ax - bx) * (ax - bx) + (az - bz) * (az - bz)
}

impl Game {
    /// A fresh match: no transition to check, both flags simply stand at home: `reset`.
    pub(super) fn reset_flags(&mut self) {
        for p in &mut self.players {
            p.carrying = None;
        }
        self.flags = Flags::new(self.arena, self.flags.return_ms);
    }

    fn announce(&mut self, news: FlagNews, team: Team, player: u32, killed: bool) {
        self.events.push(Event::Flag {
            news,
            team,
            player,
            killed,
        });
    }

    /// The driver in `slot` picks up `team`'s flag: `take`.
    fn take_flag(&mut self, slot: usize, team: Team) -> bool {
        let p = &self.players[slot];
        if !p.alive || p.carrying.is_some() || p.team == team {
            return false;
        }
        let (id, x, y, z) = (p.id, p.kart.x, p.kart.y, p.kart.z);
        let f = &mut self.flags.of[team];
        if !f.go(FlagState::Carried) {
            return false;
        }
        (f.x, f.y, f.z, f.carrier) = (x, y, z, id);
        self.players[slot].carrying = Some(team);
        self.on_flag_taken(slot);
        self.announce(FlagNews::Taken, team, id, false);
        true
    }

    /// The driver in `slot` lets go of the flag it carries, if it carries one: `drop`.
    /// `killed`: the carrier was eliminated rather than letting go.
    pub(super) fn drop_flag(&mut self, slot: usize, killed: bool, now: f64) {
        let p = &mut self.players[slot];
        let Some(team) = p.carrying.take() else {
            return;
        };
        p.pickup_id += 1; // a stale press cannot use the next item
        let (id, x, y, z) = (p.id, p.kart.x, p.kart.y, p.kart.z);
        if self.flags.of[team].carrier != id {
            return;
        }
        let floor = self.arena.surfaces.ground_at(x, z, y + 0.5);
        if floor == f64::NEG_INFINITY {
            // Over the clouds.
            self.send_flag_home(team, FlagState::Resetting, None, false, now);
            return;
        }
        let f = &mut self.flags.of[team];
        if f.go(FlagState::Dropped) {
            (f.x, f.y, f.z) = (x, js::max(y, floor), z);
            (f.floor, f.vy, f.drop_t, f.dropped_by) = (floor, DROP_POP, now, id);
            self.announce(FlagNews::Dropped, team, id, killed);
        }
    }

    /// Starts a flag on its way home: `sendHome`. It counts as away until it has landed
    /// at its base. `by` is the slot of the teammate who touched it.
    fn send_flag_home(
        &mut self,
        team: Team,
        state: FlagState,
        by: Option<usize>,
        silent: bool,
        now: f64,
    ) -> bool {
        let base = self.flags.bases[team];
        let f = &mut self.flags.of[team];
        if !f.go(state) {
            return false;
        }
        (f.x, f.y, f.z) = (base.x, base.y, base.z);
        f.home_at = now + rules().ctf.return_ms;
        if let Some(by) = by {
            self.players[by].returns += 1;
        }
        if !silent {
            let id = by.map_or(0, |by| self.players[by].id);
            self.announce(FlagNews::Returned, team, id, false);
        }
        true
    }

    /// One tick for both flags: `update`.
    pub(super) fn update_flags(&mut self, now: f64, dt: f64) {
        for team in Team::ALL {
            self.advance_flag(team, now, dt);
        }
        for team in Team::ALL {
            self.touch_flag(team, now);
        }
        for slot in 0..self.players.len() {
            if self.capture(slot, now) {
                break;
            }
        }
    }

    /// After the final whistle nobody can touch a flag, but one on its way home still
    /// lands: `settle`.
    pub(super) fn settle_flags(&mut self, now: f64) {
        for team in Team::ALL {
            let f = &mut self.flags.of[team];
            if f.home_at != 0.0 && now >= f.home_at {
                f.go(FlagState::Home);
            }
        }
    }

    fn advance_flag(&mut self, team: Team, now: f64, dt: f64) {
        let f = self.flags.of[team];
        match f.state {
            FlagState::Carried => {
                let carrier = self
                    .player(f.carrier)
                    .filter(|c| c.alive && c.carrying == Some(team))
                    .map(|c| (c.kart.x, c.kart.y, c.kart.z));
                match carrier {
                    Some((x, y, z)) => {
                        let f = &mut self.flags.of[team];
                        (f.x, f.y, f.z) = (x, y, z);
                    }
                    None => {
                        self.send_flag_home(team, FlagState::Resetting, None, false, now);
                    }
                }
            }
            FlagState::Dropped => {
                let f = &mut self.flags.of[team];
                if f.y > f.floor || f.vy > 0.0 {
                    f.vy -= GRAVITY * dt;
                    f.y = js::max(f.floor, f.y + f.vy * dt);
                    if f.y == f.floor {
                        f.vy = 0.0;
                    }
                }
                if now - f.drop_t >= self.flags.return_ms {
                    self.send_flag_home(team, FlagState::Resetting, None, false, now);
                }
            }
            _ => {
                if f.home_at != 0.0 && now >= f.home_at {
                    self.flags.of[team].go(FlagState::Home);
                }
            }
        }
    }

    /// The closest driver allowed to touch the flag gets it. Join order must not decide a
    /// tie: `touch`.
    fn touch_flag(&mut self, team: Team, now: f64) {
        let f = self.flags.of[team];
        let radius = match f.state {
            FlagState::Home => self.arena.ctf.take_radius,
            FlagState::Dropped => rules().ctf.touch_radius,
            _ => return,
        };
        let mut best = None;
        let mut near = radius * radius;
        for (slot, p) in self.players.iter().enumerate() {
            let own = p.team == team;
            let barred = if own {
                f.state == FlagState::Home
            } else {
                p.carrying.is_some()
            };
            // A super user's dummy touches no flag.
            if !p.alive || p.dummy.is_some() || barred {
                continue;
            }
            if f.dropped_by == p.id && now - f.drop_t < DROP_LOCK_MS {
                continue;
            }
            if (p.kart.y - f.y).abs() > rules().ctf.touch_height {
                continue;
            }
            let d = dist2(p.kart.x, p.kart.z, f.x, f.z);
            if d < near || (d == near && (best.is_none() || own)) {
                near = d;
                best = Some(slot);
            }
        }
        let Some(best) = best else {
            return;
        };
        if self.players[best].team == team {
            self.send_flag_home(team, FlagState::Returning, Some(best), false, now);
        } else {
            self.take_flag(best, team);
        }
    }

    /// Whether the driver in `slot` scores now and that decided the match: `capture`.
    fn capture(&mut self, slot: usize, now: f64) -> bool {
        let p = &self.players[slot];
        let Some(enemy) = p.carrying else {
            return false;
        };
        let (id, own) = (p.id, p.team);
        if !p.alive || enemy == own || self.flags.of[enemy].carrier != id {
            return false;
        }
        let base = self.flags.bases[own];
        let reach = self.arena.ctf.capture_radius;
        if dist2(p.kart.x, p.kart.z, base.x, base.z) > reach * reach
            || (p.kart.y - base.y).abs() > rules().ctf.touch_height
        {
            return false;
        }
        if self.flags.of[own].state != FlagState::Home {
            if now >= p.blocked_until {
                self.players[slot].blocked_until = now + BLOCKED_MS;
                self.announce(FlagNews::Blocked, own, id, false);
            }
            return false;
        }
        if !self.send_flag_home(enemy, FlagState::Resetting, None, true, now) {
            return false;
        }
        let p = &mut self.players[slot];
        p.carrying = None;
        p.pickup_id += 1;
        self.announce(FlagNews::Captured, enemy, id, false);
        self.on_capture(slot, now)
    }

    /// The flag owns the use button. Sequences already running finish: `onFlagTaken`.
    fn on_flag_taken(&mut self, slot: usize) {
        if self.players[slot].action.is_none() {
            self.spend(slot);
        }
        self.players[slot].pickup_id += 1;
        self.drop_guard(slot);
    }

    /// Returns true once the match is decided, so nothing else can score: `onCapture`.
    fn on_capture(&mut self, slot: usize, now: f64) -> bool {
        let p = &mut self.players[slot];
        p.caps += 1;
        let team = p.team;
        self.score[team] += 1;
        self.send_roster(now);
        self.judge(now);
        !self.phase.scoring()
    }
}
