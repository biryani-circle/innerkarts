//! The game's side of the bots: how many there should be, and the one place per tick where
//! a bot's hands are put on the wheel.
//!
//! **The brains are not ported yet.** [`Brain`] and [`Plan`] stand where `BotBrain` and
//! `TeamPlan` of `server/bots.js` will plug in, and until they do [`BRAINS_PORTED`] keeps
//! [`Game::balance_bots`] from hiring anyone: a game configured with bots has none.
//! Everything around them is already the JavaScript's: how many bots each side is owed,
//! which leave first when a human arrives, how a team is chosen with bots in mind, the
//! `bot` flag of the scoreboard, and the rhythm in which bots think.
//!
//! To plug the brains in: give [`Brain`] and [`Plan`] their real insides (or replace them
//! with the types of `crate::bots`), make [`Brain::think`] and [`Plan::update`] take the
//! view of the game they need, and set [`BRAINS_PORTED`]. A brain is taken out of its
//! player while it thinks (see [`Game::bot_input`]), so it can be handed the whole game.

use super::Game;
use super::player::Player;
use crate::garage::preset_look;
use crate::js;
use crate::net::net;
use crate::physics::Input;
use crate::rng::Rng;
use crate::rules::{FlagState, rules};
use crate::setup::Level;
use crate::team::{PerTeam, Team};

/// Whether [`Brain`] can drive. While it cannot, no bot is created.
pub(super) const BRAINS_PORTED: bool = false;

/// The names bots take, first come first served (`BOT_NAMES`).
const BOT_NAMES: [&str; 16] = [
    "Nimbus", "Zephyr", "Cirrus", "Gusty", "Squall", "Mistral", "Comet", "Bolt", "Sirocco",
    "Tempest", "Drizzle", "Haze", "Stratus", "Vortex", "Breeze", "Thunder",
];

/// Stands in for `BotBrain` of `server/bots.js`: what decides where a bot steers and when
/// it fires.
#[derive(Debug)]
pub(super) struct Brain {
    /// How well it drives.
    level: Level,
}

impl Brain {
    /// `new BotBrain(game, player, level, pickStyle(styles of its teammates))`.
    ///
    /// The real one rolls dice here, and before the game picks the bot's kart: first
    /// `pickStyle`, then the brain's own nerve and lane.
    fn new(level: Level, _styles_on_the_team: &[&'static str]) -> Self {
        Brain { level }
    }

    /// `brain.update(BOT_STEP, now)`: what the bot does with the wheel until it thinks
    /// again. The real one also presses and releases the use button on the way.
    fn think(&mut self, _dt: f64, _now: f64) -> Input {
        let _ = self.level;
        Input::STILL
    }

    /// `brain.reset()`: the kart was put back on the track.
    pub fn reset(&mut self) {}

    /// `brain.style.name`, which `pickStyle` reads to give a team different characters.
    fn style_name(&self) -> &'static str {
        "allround"
    }

    /// `brain.style.label`: the `st` of the scoreboard.
    pub fn style_label(&self) -> &'static str {
        "All-round"
    }
}

/// A bot: its brain, and where it left the wheel.
#[derive(Debug)]
pub(super) struct Bot {
    /// Decides. Taken out while it thinks, so it can look at the whole game.
    pub brain: Option<Brain>,
    /// The controls it chose last. Bots decide on every few ticks and hold in between.
    pub held: Option<Input>,
}

/// What a plan was last made for: the state and the carrier of both flags, and how many of
/// the team are on the track. `TeamPlan.key`.
type Situation = (FlagState, FlagState, u32, u32, usize);

/// Stands in for `TeamPlan` of `server/bots.js`: who of a team's bots attacks and who
/// defends.
///
/// One part of it is real already, because it shows even with no bot in the match: a plan
/// is revised on a rhythm of its own, sooner when the flags change hands, and every
/// revision rolls one die for the lanes it hands out. A match is only the same match as
/// the JavaScript's if those dice are rolled here at the same moments.
#[derive(Debug)]
pub(super) struct Plan {
    /// How well this team's bots drive (`levels[team]`).
    pub level: Level,
    /// When the plan is next revised (`plan.next`).
    next: f64,
    /// What the plan was last made for.
    key: Option<Situation>,
}

impl Plan {
    /// `new TeamPlan(game, team, level)`.
    pub fn new(level: Level) -> Self {
        Plan {
            level,
            next: 0.0,
            key: None,
        }
    }

    /// A new match: plan afresh at the first chance (`plan.next = 0`).
    pub fn restart(&mut self) {
        self.next = 0.0;
    }

    /// Milliseconds before news of a flag registers, and between two revisions when there
    /// is none: `react` and `plan` of `BOT_LEVELS`.
    fn pace(&self) -> (f64, f64) {
        match self.level {
            Level::Easy => (750.0, 4000.0),
            Level::Normal => (380.0, 1200.0),
            Level::Hard => (170.0, 500.0),
        }
    }

    /// `plan.update(now)`: hand out the jobs again, once it is time. The jobs themselves
    /// wait for the brains.
    fn update(&mut self, situation: Situation, now: f64, rng: &mut Rng) {
        let (react, plan) = self.pace();
        // Flag news is announced to everyone, so a plan can follow it after a short delay.
        if self.key != Some(situation) {
            self.key = Some(situation);
            self.next = js::min(self.next, now + react);
        }
        if now < self.next {
            return;
        }
        self.next = now + plan;
        // `first`, the lane the team's free bots are spread out from.
        rng.random();
    }
}

impl Game {
    /// How many bots each side should have: `botsWanted`.
    pub(super) fn bots_wanted(&self) -> PerTeam<u32> {
        let humans = self.humans();
        let mut want = PerTeam { red: 0, blue: 0 };
        if !self.config.bots {
            return want;
        }
        match self.config.bot_count {
            None => {
                for team in Team::ALL {
                    want[team] = self.config.team_size.saturating_sub(humans[team]);
                }
            }
            // One at a time to whichever side is smaller, red first.
            Some(count) => {
                for _ in 0..count {
                    let red_is_smaller = humans.red + want.red <= humans.blue + want.blue;
                    want[if red_is_smaller {
                        Team::Red
                    } else {
                        Team::Blue
                    }] += 1;
                }
            }
        }
        want
    }

    /// Human drivers on each side.
    pub(super) fn humans(&self) -> PerTeam<u32> {
        let mut humans = PerTeam { red: 0, blue: 0 };
        for p in self.players.iter().filter(|p| !p.is_bot()) {
            humans[p.team] += 1;
        }
        humans
    }

    /// Hires and dismisses bots until each side has as many as it should: `balanceBots`.
    pub(super) fn balance_bots(&mut self, now: f64) {
        let wanted = self.bots_wanted();
        for team in Team::ALL {
            let want = wanted[team] as usize;
            let mut bots: Vec<u32> = self
                .players
                .iter()
                .filter(|p| p.team == team && p.is_bot())
                .map(|p| p.id)
                .collect();
            // Dismissed from the end, so a bot holding the flag goes last. The sort keeps
            // the others in the order they joined, as JavaScript's does.
            bots.sort_by_key(|id| !self.player(*id).is_some_and(|p| p.carrying.is_some()));
            while bots.len() > want {
                if let Some(id) = bots.pop() {
                    self.remove_player(id, true, now);
                }
            }
            while bots.len() < want && BRAINS_PORTED {
                bots.push(self.add_bot(team, &bots, now));
            }
        }
    }

    /// Puts one more bot on a team and returns its id: the body of the loop in
    /// `balanceBots`. The dice are rolled in the JavaScript's order: the brain's, the
    /// kart's look, then the spawn's.
    fn add_bot(&mut self, team: Team, teammates: &[u32], now: f64) -> u32 {
        let taken = |name: &str| self.players.iter().any(|p| p.name == name);
        let name = BOT_NAMES
            .iter()
            .find(|name| !taken(name))
            .map_or_else(|| format!("Bot{}", self.next_id), |name| (*name).to_owned());
        let id = self.take_id();
        // `pickStyle` is told the styles already on the team.
        let styles: Vec<_> = teammates
            .iter()
            .filter_map(|id| self.player(*id)?.bot.as_ref()?.brain.as_ref())
            .map(Brain::style_name)
            .collect();
        let brain = Brain::new(self.plans[team].level, &styles);
        let karts = &rules().garage.presets;
        let look = karts
            .keys()
            .nth(self.rng.below(karts.len()))
            .map_or_else(Default::default, |kart| preset_look(kart));
        let mut bot = Player::new(id, name, team, look);
        bot.bot = Some(Bot {
            brain: Some(brain),
            held: None,
        });
        self.players.push(bot);
        self.send_looks(None, Some(id));
        self.spawn(self.players.len() - 1, now);
        id
    }

    /// The jobs of each team's bots, revised before the karts move.
    pub(super) fn plan_teams(&mut self, now: f64) {
        for team in Team::ALL {
            let (own, enemy) = (&self.flags.of[team], &self.flags.of[team.other()]);
            let on_track = self.players.iter().filter(|p| p.alive && p.team == team);
            let situation = (
                own.state,
                enemy.state,
                own.carrier,
                enemy.carrier,
                on_track.count(),
            );
            self.plans[team].update(situation, now, &mut self.rng);
        }
    }

    /// What a bot does with the wheel in this tick: `botInput`.
    ///
    /// A bot decides on every few ticks and holds the wheel where it left it in between.
    /// Their turns are spread out by their ids, so they do not all think in the same tick.
    pub(super) fn bot_input(&mut self, slot: usize, now: f64, driving: bool) -> Option<Input> {
        let turn = self.ticks + u64::from(self.players[slot].id);
        let thinks = turn % u64::from(net().bot_think_every) == 0;
        let bot = self.players[slot].bot.as_mut()?;
        if !driving {
            bot.held = None;
        } else if thinks {
            // Out of the player while it thinks: this is where the real brain is handed
            // the game to look at and to act on.
            let mut brain = bot.brain.take();
            let held = brain.as_mut().map(|brain| brain.think(net().bot_step, now));
            let bot = self.players[slot].bot.as_mut()?;
            bot.brain = brain;
            bot.held = held;
        }
        self.players[slot].bot.as_ref()?.held
    }
}
