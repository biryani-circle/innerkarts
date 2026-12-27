//! The game's side of the bots: how many there should be, what they are shown of the
//! match, and the one place per tick where a bot's hands are put on the wheel.
//!
//! The brains themselves are [`crate::bots`]. A game owns one [`Bots`] and makes the calls
//! `server/game.js` makes, where it makes them: every roll of the dice is the game's own
//! [`Rng`], so the order of these calls decides whether a match played from a seed is the
//! match the JavaScript plays from it (`tests/transcript.rs` holds it to that).
//!
//! # How a bot looks at the game
//!
//! The bots read the match through [`crate::bots::World`], which [`Field`] implements: a
//! view of everything in a [`Game`] but its bots and its dice, borrowed field by field by
//! [`Game::bots_and_field`]. So a brain can be handed the live match to look at, the dice
//! to roll and itself to change, all at once and with nothing taken out of the game or
//! copied. What a bot then asks for (a press, a release, giving up) comes back as an
//! [`Act`], which the game carries out once the view is gone and before the next bot
//! thinks.

use super::boxes::LootBox;
use super::fires::Blaze;
use super::flags::Flags;
use super::phase::MatchClock;
use super::player::{DummyKind, Player};
use super::shots::Shot;
use super::traps::{Barrage, Trap, Turret};
use super::{Game, slot_of};
use crate::bots::{self, Act, Bots, Driver, DriverId, Hazard, Style, World, Zone};
use crate::garage::preset_look;
use crate::js;
use crate::net::net;
use crate::physics::Input;
use crate::rng::Rng;
use crate::rules::{Phase, Weapon, rules};
use crate::setup::BotKind;
use crate::team::{PerTeam, Team};

/// The names bots take, first come first served (`BOT_NAMES`).
const BOT_NAMES: [&str; 36] = [
    "Nimbus", "Zephyr", "Cirrus", "Gusty", "Squall", "Mistral", "Comet", "Bolt", "Sirocco",
    "Tempest", "Drizzle", "Haze", "Stratus", "Vortex", "Breeze", "Thunder", "Cumulus", "Typhoon",
    "Monsoon", "Flurry", "Blizzard", "Cyclone", "Aurora", "Ember", "Frosty", "Rumble", "Dusty",
    "Hailey", "Misty", "Sunny", "Twister", "Chinook", "Solstice", "Rainy", "Eclipse", "Glacier",
];

/// How hard a `Drive` dummy steers back to the heading it was put down with, for each
/// radian it is off.
const DUMMY_STEER: f64 = 3.0;

/// The style of bot that a game's settings call by this name.
const fn style_of(kind: BotKind) -> Style {
    match kind {
        BotKind::Runner => Style::Runner,
        BotKind::Guard => Style::Guard,
        BotKind::Hunter => Style::Hunter,
        BotKind::Camper => Style::Camper,
        BotKind::Allround => Style::Allround,
    }
}

/// What marks a driver as a bot, and where it left the wheel. Its brain is with the
/// game's [`Bots`].
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct Bot {
    /// The controls it chose last. Bots decide on every few ticks and hold in between.
    pub held: Option<Input>,
}

/// The match as bots see it: everything in a [`Game`] that [`World`] is asked about.
pub(super) struct Field<'a> {
    /// Whether any of them may be a super user's dummy. Nearly always none is, and then
    /// nobody has to be looked up.
    dummies: bool,
    players: &'a [Player],
    flags: &'a Flags,
    score: PerTeam<u32>,
    clock: &'a MatchClock,
    boxes: &'a [LootBox],
    trade_pool: &'a [Weapon],
    shots: &'a [Shot],
    traps: &'a [Trap],
    turrets: &'a [Turret],
    barrages: &'a [Barrage],
    fires: &'a [Blaze],
}

/// A driver's number, or nobody where the game writes 0.
fn somebody(id: u32) -> Option<DriverId> {
    (id != 0).then_some(id)
}

/// What the bots may know of a player.
fn as_driver(p: &Player) -> Driver<'_> {
    Driver {
        id: p.id,
        team: p.team,
        alive: p.alive,
        kart: &p.kart,
        hp: p.hp,
        weapon: p.weapon,
        running: p.acting(),
        charging: p.charge.is_some(),
        carrying: p.carrying.is_some(),
        cooldown_until: p.cd_until,
        shield_until: p.shield_until,
        frozen_until: p.frozen_until,
        kills: p.kills,
        deaths: p.deaths,
        captures: p.caps,
        killed_by: somebody(p.killed_by),
        last_attacker: somebody(p.last_attacker),
    }
}

impl World for Field<'_> {
    fn can_trade(&self, held: Weapon) -> bool {
        self.trade_pool.iter().any(|&w| w != held)
    }

    fn drivers(&self) -> impl Iterator<Item = Driver<'_>> {
        self.players.iter().map(as_driver)
    }

    fn driver(&self, id: DriverId) -> Option<Driver<'_>> {
        slot_of(self.players, id).map(|slot| as_driver(&self.players[slot]))
    }

    fn flag(&self, team: Team) -> bots::Flag {
        let flag = &self.flags.of[team];
        bots::Flag {
            state: flag.state,
            carrier: somebody(flag.carrier),
            x: flag.x,
            y: flag.y,
            z: flag.z,
        }
    }

    fn score(&self, team: Team) -> u32 {
        self.score[team]
    }

    fn phase(&self) -> Phase {
        self.clock.phase
    }

    fn match_ms(&self) -> f64 {
        self.clock.match_ms
    }

    fn started_at(&self) -> f64 {
        self.clock.start_t
    }

    fn boxes(&self) -> impl Iterator<Item = bots::LootBox> {
        self.boxes.iter().map(|b| bots::LootBox {
            x: b.at.x,
            y: b.at.y,
            z: b.at.z,
            active: b.active,
        })
    }

    fn shots(&self) -> impl Iterator<Item = bots::Shot> {
        self.shots.iter().map(|shot| bots::Shot {
            id: shot.id,
            team: shot.team,
            stuck: shot.stuck,
            x: shot.flight.x,
            z: shot.flight.z,
            vx: shot.flight.vx,
            vz: shot.flight.vz,
        })
    }

    fn mines(&self) -> impl Iterator<Item = Hazard> {
        let hazard = |trap: &Trap| Hazard {
            team: trap.team,
            x: trap.at[0],
            z: trap.at[2],
        };
        self.traps.iter().map(hazard)
    }

    fn sentries(&self) -> impl Iterator<Item = Hazard> {
        let hazard = |turret: &Turret| Hazard {
            team: turret.team,
            x: turret.at[0],
            z: turret.at[2],
        };
        self.turrets.iter().map(hazard)
    }

    fn strikes(&self) -> impl Iterator<Item = Hazard> {
        self.barrages.iter().map(Barrage::hazard)
    }

    fn strike_zones(&self) -> impl Iterator<Item = Zone> {
        self.barrages.iter().map(Barrage::zone)
    }

    fn fires(&self) -> impl Iterator<Item = Zone> {
        self.fires.iter().map(Blaze::zone)
    }

    fn is_dummy(&self, id: DriverId) -> bool {
        self.dummies
            && slot_of(self.players, id).is_some_and(|slot| self.players[slot].dummy.is_some())
    }
}

impl Game {
    /// How many bots each side should have: `botsWanted`.
    pub(super) fn bots_wanted(&self) -> PerTeam<u32> {
        let humans = self.humans();
        let mut want = PerTeam { red: 0, blue: 0 };
        if !self.config.bots || self.bots_kicked != 0 {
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
                .filter(|p| p.team == team && p.is_bot() && p.dummy.is_none())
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
            while bots.len() < want {
                bots.push(self.add_bot(team, now));
            }
        }
    }

    /// Puts one more bot on a team and returns its id: the body of the loop in
    /// `balanceBots`. The dice are rolled in the JavaScript's order: the brain's (its
    /// style, its nerve, its lane), the kart's look, then the spawn's.
    fn add_bot(&mut self, team: Team, now: f64) -> u32 {
        let id = self.take_id();
        // The kinds of bots that may join, or all of them for none named.
        let styles: Vec<Style> = (self.config.bot_styles.iter())
            .map(|kind| style_of(*kind))
            .collect();
        let allowed = (!styles.is_empty()).then_some(styles.as_slice());
        let style = self.bots.enlist_of(id, team, allowed, &mut self.rng);
        let callsigns = match style {
            Style::Runner => [
                "Slipstream",
                "Kite",
                "Rush Hour",
                "Zipline",
                "Piston",
                "Dash",
            ],
            Style::Guard => [
                "Lockjaw",
                "Anchor",
                "Gatekeeper",
                "Bulwark",
                "Bouncer",
                "Rook",
            ],
            Style::Hunter => [
                "Vendetta",
                "Redline",
                "Jinx",
                "Crosshair",
                "Wasp",
                "Knuckles",
            ],
            Style::Camper => [
                "Deadeye",
                "Tripwire",
                "Periscope",
                "Trapdoor",
                "Lurker",
                "Sly",
            ],
            Style::Allround => [
                "Wildcard",
                "Switch",
                "Lucky Seven",
                "Dynamo",
                "Gambit",
                "Ace",
            ],
        };
        let trained =
            self.config.trained_bots && self.config.bot_level[team] == crate::setup::Level::Hard;
        let name = callsigns
            .iter()
            .filter(|_| trained)
            .chain(BOT_NAMES.iter())
            .find(|&&name| !self.players.iter().any(|p| p.name == name))
            .map_or_else(|| format!("Bot{id}"), |name| (*name).to_owned());
        let karts = &rules().garage.presets;
        let look = karts
            .keys()
            .nth(self.rng.below(karts.len()))
            .map_or_else(Default::default, |kart| preset_look(kart));
        let mut bot = Player::new(id, name, team, look);
        bot.bot = Some(Bot::default());
        self.players.push(bot);
        self.send_looks(None, Some(id));
        self.spawn(self.players.len() - 1, now);
        id
    }

    /// The game split three ways for a call into its bots: the bots, the match they look
    /// at and the dice they roll.
    fn bots_and_field(&mut self) -> (&mut Bots, Field<'_>, &mut Rng) {
        let field = Field {
            players: &self.players,
            dummies: self.dummies,
            flags: &self.flags,
            score: self.score,
            clock: &self.phase,
            boxes: &self.boxes,
            trade_pool: if self.config.random {
                &[]
            } else {
                &self.item_pool
            },
            shots: &self.shots,
            traps: &self.traps,
            turrets: &self.turrets,
            barrages: &self.barrages,
            fires: &self.fires,
        };
        (&mut self.bots, field, &mut self.rng)
    }

    /// The match as the game's bots are shown it, for somebody else's brain to look at:
    /// [`super::lab::Lab::world`].
    pub(super) fn field(&self) -> Field<'_> {
        Field {
            players: &self.players,
            dummies: self.dummies,
            flags: &self.flags,
            score: self.score,
            clock: &self.phase,
            boxes: &self.boxes,
            trade_pool: if self.config.random {
                &[]
            } else {
                &self.item_pool
            },
            shots: &self.shots,
            traps: &self.traps,
            turrets: &self.turrets,
            barrages: &self.barrages,
            fires: &self.fires,
        }
    }

    /// The jobs of each team's bots, revised before the karts move: `plans[t].update`.
    pub(super) fn plan_teams(&mut self, now: f64) {
        for team in Team::ALL {
            let (bots, field, rng) = self.bots_and_field();
            bots.plan(&field, team, now, rng);
        }
    }

    /// What a bot does with the wheel in this tick: `botInput`.
    ///
    /// A bot decides on every few ticks and holds the wheel where it left it in between.
    /// Their turns are spread out by their ids, so they do not all think in the same tick.
    /// Whatever a bot asks for while it thinks is done here and now, so the next bot to
    /// think in this tick already sees the shot or the wreck.
    pub(super) fn bot_input(&mut self, slot: usize, now: f64, driving: bool) -> Option<Input> {
        let id = self.players[slot].id;
        let turn = self.ticks + u64::from(id);
        if !driving {
            self.players[slot].bot.as_mut()?.held = None;
        } else if turn % u64::from(net().bot_think_every) == 0 {
            // A super user's dummy has a brain of its own kind (`DUMMIES`). Only the
            // Chaser's is a bot's.
            let p = &self.players[slot];
            let simple = match p.dummy.map(|dummy| (dummy.kind, dummy.yaw)) {
                Some((DummyKind::Still, _)) => Some(Input::STILL),
                // Full speed ahead, back on its line after every knock.
                Some((DummyKind::Drive, yaw)) => {
                    let off = yaw - p.kart.yaw;
                    let wrapped = js::atan2(js::sin(off), js::cos(off));
                    Some(Input {
                        throttle: 1.0,
                        steer: js::clamp(-wrapped * DUMMY_STEER, -1.0, 1.0),
                    })
                }
                Some((DummyKind::Chase, _)) | None => None,
            };
            if let Some(input) = simple {
                self.players[slot].bot.as_mut()?.held = Some(input);
                return self.players[slot].bot?.held;
            }
            let (bots, field, rng) = self.bots_and_field();
            let thought = bots.think(&field, id, net().bot_step, now, rng);
            if let Some(index) = bots.take_sign(id) {
                self.on_message(
                    slot,
                    super::messages::Inbound::Emote { index: Some(index) },
                    now,
                );
            }
            match thought.act {
                Some(Act::Press) => self.press(slot, 0.0, now),
                Some(Act::Release) => self.release(slot, false, None, now),
                // Unlike a human with R, a bot has to drive itself free.
                Some(Act::GiveUp) => self.bots.work_free(id, &mut self.rng),
                None => {}
            }
            self.players[slot].bot.as_mut()?.held = Some(thought.input);
        }
        self.players[slot].bot?.held
    }
}
