//! The classic bots from `server/bots.js` and the optional trained Hard team.
//! The latter uses [policy] for play selection. The recordings below cover classic play.
//!
//! A team's plan hands out jobs (attack, defend, escort, return, hunt, kill, camp) from
//! the state of the match and each driver's personality. A brain drives: it finds its way
//! over the arena's waypoints, sees only what a driver could, fights, dodges and uses its
//! pickups.
//!
//! # How a game uses this
//!
//! A game owns one [`Bots`] and shows it the match through [`World`], which only reads
//! (see [`world`] for why). The calls mirror what `server/game.js` does with its brains:
//!
//! | `server/game.js`                              | here                |
//! |-----------------------------------------------|---------------------|
//! | `new TeamPlan(...)` for both teams            | [`Bots::new`]       |
//! | `new BotBrain(..., pickStyle(...))`           | [`Bots::enlist`]    |
//! | removing a player, bot or not                 | [`Bots::dismiss`]   |
//! | `p.brain.reset()` in `spawn`                  | [`Bots::respawn`]   |
//! | `plans[t].next = 0` in `resetMatch`           | [`Bots::restart`]   |
//! | `plans[t].update(now)` each live tick         | [`Bots::plan`]      |
//! | `p.brain.update(BOT_STEP, now)` every 2nd tick| [`Bots::think`]     |
//!
//! Every roll of the dice is a draw from the [`Rng`] the caller passes in, one for each
//! `Math.random()` of the JavaScript and in the same order, and the time is the caller's
//! `now_ms`. So a game that makes these calls where the JavaScript makes them, with the
//! same generator, plays the same match: `tests/bots_brain.rs` holds every think of a
//! recorded JavaScript match to that.

mod brain;
mod combat;
mod drive;
mod goal;
mod hideouts;
mod levels;
mod mood;
mod nav;
mod place;
mod plan;
pub mod policy;
mod sight;
mod style;
pub mod tactics;
pub mod world;

use std::collections::HashMap;

use crate::arena::Arena;
use crate::physics::Input;
use crate::rng::Rng;
use crate::setup::Level;
use crate::team::{PerTeam, Team};

pub use brain::Brain;
pub use combat::lob_hold;
pub use goal::Purpose;
pub use hideouts::Hideout;
pub use levels::Skill;
pub use mood::Mood;
pub use nav::{Lane, Nav};
pub use place::{Placed, Point, gap};
pub use sight::{clear_shot, line_clear};
pub use style::{Job, Style, pick_style, pick_style_of};
pub use world::{Act, Driver, DriverId, Flag, Hazard, LootBox, Shot, ShotId, Thought, World, Zone};

use brain::Scene;
use plan::TeamPlan;

/// How long a wedged bot drives off in one direction, in seconds.
const ESCAPE_FOR: f64 = 1.2;

/// Every bot of one game, and the plans of its two teams.
#[derive(Clone, Debug)]
pub struct Bots {
    nav: &'static Nav,
    skill: PerTeam<Skill>,
    plans: PerTeam<TeamPlan>,
    /// A brain for each bot. A driver without one is human.
    brains: HashMap<DriverId, Brain>,
}

impl Bots {
    /// The bots of a game on this arena, none yet, with each team's level.
    ///
    /// The arena's road map and hideouts are worked out the first time any game asks for
    /// them, which takes a moment, and are shared from then on.
    pub fn new(arena: &Arena, levels: PerTeam<Level>) -> Bots {
        let skill = PerTeam {
            red: Skill::of(levels.red),
            blue: Skill::of(levels.blue),
        };
        Bots {
            nav: Nav::of(arena),
            skill,
            plans: PerTeam {
                red: TeamPlan::new(Team::Red, skill.red),
                blue: TeamPlan::new(Team::Blue, skill.blue),
            },
            brains: HashMap::new(),
        }
    }

    /// The arena's road map.
    pub fn nav(&self) -> &'static Nav {
        self.nav
    }

    /// Gives a new bot its brain and returns the style picked for it:
    /// `new BotBrain(game, p, level, pickStyle(styles of the team's bots))`.
    ///
    /// Draws three times: for the style, for the nerve and for the lane. The game calls
    /// this before it draws the bot's look and its spawn.
    pub fn enlist(&mut self, id: DriverId, team: Team, rng: &mut Rng) -> Style {
        self.enlist_of(id, team, None, rng)
    }

    /// [`Bots::enlist`] with a style among the kinds of bots that may join
    /// (`game.botStyles`), or among all of them for nothing.
    pub fn enlist_of(
        &mut self,
        id: DriverId,
        team: Team,
        allowed: Option<&[Style]>,
        rng: &mut Rng,
    ) -> Style {
        // A super user's Chaser is no member of the team.
        let used: Vec<Style> = (self.brains.values())
            .filter(|brain| brain.team == team && brain.chaser.is_none())
            .map(|brain| brain.style)
            .collect();
        let style = pick_style_of(&used, allowed, rng);
        let brain = Brain::new(team, self.skill[team], style, self.nav, rng);
        self.brains.insert(id, brain);
        style
    }

    /// Gives a super user's Chaser its brain: `new Chaser(game, p, owner)` of `DUMMIES`.
    /// It drives as well as the best bots, straight after `owner` and nothing else: it
    /// sees nobody, dodges nothing and never fires.
    ///
    /// Draws twice: for the nerve and for the lane, as any new brain does.
    pub fn enlist_chaser(&mut self, id: DriverId, team: Team, owner: DriverId, rng: &mut Rng) {
        let skill = Skill::of(Level::Hard);
        let mut brain = Brain::new(team, skill, Style::Allround, self.nav, rng);
        brain.chaser = Some(owner);
        self.brains.insert(id, brain);
    }

    /// Forgets a driver who has left the game: its brain if it was a bot, where either
    /// team last saw it, and every bot's note of having noticed it. The game calls this
    /// for everyone who leaves, human or bot, so that a server that runs for weeks keeps
    /// nothing of the thousands who passed through.
    pub fn dismiss(&mut self, id: DriverId) {
        self.brains.remove(&id);
        self.plans.red.trails.remove(&id);
        self.plans.blue.trails.remove(&id);
        for brain in self.brains.values_mut() {
            brain.forget(id);
        }
    }

    /// A bot starts a new life: `p.brain.reset()`. Draws once, for its lane.
    pub fn respawn(&mut self, id: DriverId, rng: &mut Rng) {
        if let Some(brain) = self.brains.get_mut(&id) {
            brain.reset(self.nav, rng);
        }
    }

    /// The answer to [`Act::GiveUp`]: the bot forgets where it was going and drives off hard
    /// in some direction for a moment, then decides afresh. It never starts over.
    pub fn work_free(&mut self, id: DriverId, rng: &mut Rng) {
        if let Some(brain) = self.brains.get_mut(&id) {
            brain.reset(self.nav, rng);
            brain.escape_for = ESCAPE_FOR;
            brain.escape = Input {
                throttle: if rng.random() < 0.6 { -0.8 } else { 1.0 },
                steer: if rng.random() < 0.5 { -1.0 } else { 1.0 },
            };
        }
    }

    pub(crate) fn set_policy(&mut self, team: Team, policy: policy::Policy) {
        self.plans[team].policy = Some(policy);
    }

    pub(crate) fn trial(&mut self, id: DriverId, action: tactics::Move) {
        let brain = self.brains.get_mut(&id).expect("trial bot");
        brain.decision = tactics::Decision {
            trial: Some(action),
            ..Default::default()
        };
        brain.think_in = 0.0;
    }

    pub(crate) fn take_sign(&mut self, id: DriverId) -> Option<usize> {
        self.brains.get_mut(&id)?.temper.sign.take()
    }

    /// A match begins: both teams plan at the next chance (`plans[t].next = 0`).
    pub fn restart(&mut self) {
        for brain in self.brains.values_mut() {
            brain.temper = Default::default();
            brain.play = None;
        }
        self.plans.red.hurry();
        self.plans.blue.hurry();
    }

    /// Lets a team share out its jobs if it is time to: `plans[team].update(now)`.
    ///
    /// The game calls this for red and then for blue on every tick of a live match,
    /// before any kart moves. Draws once whenever the team does plan.
    pub fn plan(&mut self, world: &impl World, team: Team, now_ms: f64, rng: &mut Rng) {
        self.plans[team].update(world, self.nav, &mut self.brains, now_ms, rng);
    }

    /// One think of one bot: `p.brain.update(dt, now)`.
    ///
    /// The game calls this for a bot that is alive and not frozen, on every
    /// `BOT_THINK_EVERY`th tick counted from the bot's own number, with `BOT_STEP` as
    /// `dt`, in the order of its players. It holds the returned input until the bot's
    /// next think and carries out the returned act at once, before the next bot thinks.
    ///
    /// A driver that is no bot, or that the world does not know, holds still.
    pub fn think(
        &mut self,
        world: &impl World,
        id: DriverId,
        dt: f64,
        now_ms: f64,
        rng: &mut Rng,
    ) -> Thought {
        let Some(me) = world.driver(id) else {
            return Thought::drive(0.0, 0.0);
        };
        // The brain steps out of the crowd while it thinks, so it can look at the others.
        let Some(mut brain) = self.brains.remove(&id) else {
            return Thought::drive(0.0, 0.0);
        };
        let scene = Scene {
            world,
            nav: self.nav,
            me,
            now: now_ms,
            others: &self.brains,
        };
        let thought = brain.think(&scene, &mut self.plans[me.team].trails, dt, rng);
        self.brains.insert(id, brain);
        thought
    }

    /// The brain of a bot, to show its style on the scoreboard or to look into in a test.
    pub fn brain(&self, id: DriverId) -> Option<&Brain> {
        self.brains.get(&id)
    }

    /// Whether a driver is a bot: `p.bot`.
    pub fn is_bot(&self, id: DriverId) -> bool {
        self.brains.contains_key(&id)
    }
}
