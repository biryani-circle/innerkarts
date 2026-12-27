//! The seam between the bots and the game: everything a bot reads of a match, and
//! everything it asks the match to do.
//!
//! In `server/bots.js` a brain holds the whole `Game` and its own player and helps itself.
//! Here the game shows the bots a [`World`], which only answers questions, and a bot
//! answers with a [`Thought`]: how to hold the controls, and at most one [`Act`] for the
//! game to carry out.
//!
//! # Why a trait that only reads, and intents that come back
//!
//! * **The game keeps its own shape.** A trait asks nothing about how the game stores its
//!   players or its shots, and copies nothing: each answer is read from the live match at
//!   the moment a bot asks. That matters, because bots think one after another within a
//!   tick and the second has to see the shot the first has just fired.
//! * **Nothing is borrowed twice.** A bot never changes the match while it reads it. Every
//!   path through `BotBrain.update` calls `game.press`, `game.release` or `game.kill` at
//!   most once and returns straight after, without looking at the match again. Handing
//!   the call back as an [`Act`] for the game to make is therefore the same thing, as long
//!   as the game makes it before the next bot thinks.
//! * **A test can stand in for the game.** `tests/bots_brain.rs` implements [`World`] over
//!   a recording of a JavaScript match and holds the bots to what the JavaScript decided.
//!
//! # What is not here
//!
//! What bots know of each other stays inside [`super::Bots`]: a teammate's job, style,
//! hiding place and loot box (`m.brain.spot`, `m.brain.box`, `p.brain.job`), and where the
//! team last saw each enemy (`game.plans[team].sight`). `p.bot` is not asked of the game
//! either: a driver is a bot exactly when [`super::Bots`] has a brain for it. The arena
//! is fixed when the bots are created, and the time and the dice are handed to each call.

use crate::kart::Kart;
use crate::physics::Input;
use crate::rules::{FlagState, Phase, Weapon};
use crate::team::Team;

use super::place::placed;

/// The number of a driver: `p.id`. Never zero, which the JavaScript uses for "nobody".
pub type DriverId = u32;

/// The number of a shot in flight: `projectile.id`.
pub type ShotId = u32;

/// One player of the match, human or bot, as a bot sees it: an entry of `game.players`.
#[derive(Clone, Copy, Debug)]
pub struct Driver<'a> {
    /// `p.id`.
    pub id: DriverId,
    /// `p.team`.
    pub team: Team,
    /// `p.alive`.
    pub alive: bool,
    /// `p.kart`. Bots read `x`, `y`, `z`, `yaw`, `vx` and `vz` of any kart, and `speed`,
    /// `pitch` and `grounded` of their own. The kart of a driver who is not alive is the
    /// one that was wrecked: a bot looks at where it is and makes nothing of it.
    pub kart: &'a Kart,
    /// `p.hp`.
    pub hp: f64,
    /// `p.weapon`: the pickup it holds.
    pub weapon: Option<Weapon>,
    /// `p.action?.w`: the weapon that is running, for one that fires over time.
    pub running: Option<Weapon>,
    /// `!!p.charge`: whether it is holding a throw back.
    pub charging: bool,
    /// `!!p.carrying`: whether it has a flag.
    pub carrying: bool,
    /// `p.cdUntil`: when it may fire again, in milliseconds like `now_ms`.
    pub cooldown_until: f64,
    /// `p.shieldUntil`: when its spawn guard or its Invincibility ends.
    pub shield_until: f64,
    /// `p.frozenUntil`: when it thaws.
    pub frozen_until: f64,
    /// `p.kills` in this match.
    pub kills: u32,
    /// `p.deaths` in this match.
    pub deaths: u32,
    /// `p.caps`: the flags it has captured in this match.
    pub captures: u32,
    /// `p.killedBy`: who wrecked it last, if that was another driver.
    pub killed_by: Option<DriverId>,
    /// `p.lastAttacker`: who hurt it last in this life.
    pub last_attacker: Option<DriverId>,
}

/// A team's flag: `game.flags[team]`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Flag {
    /// `flag.state`.
    pub state: FlagState,
    /// `flag.carrier`: who has it, while it is carried.
    pub carrier: Option<DriverId>,
    /// `flag.x`: where it is right now, also while it is carried or falling.
    pub x: f64,
    /// `flag.y`.
    pub y: f64,
    /// `flag.z`.
    pub z: f64,
}

impl Flag {
    /// Home, or on its way there with nobody able to touch it: `safe`.
    pub fn safe(&self) -> bool {
        !matches!(self.state, FlagState::Carried | FlagState::Dropped)
    }
}

/// A loot box: an entry of `game.boxes`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LootBox {
    /// `box.x`: where it hovers.
    pub x: f64,
    /// `box.y`.
    pub y: f64,
    /// `box.z`.
    pub z: f64,
    /// `box.active`: whether there is something to pick up.
    pub active: bool,
}

/// A shot in flight: an entry of `game.projectiles`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Shot {
    /// `projectile.id`.
    pub id: ShotId,
    /// `projectile.team`: the side that fired it.
    pub team: Team,
    /// `projectile.stuck`: a Lob-Grenuke that has landed and waits.
    pub stuck: bool,
    /// `projectile.x`.
    pub x: f64,
    /// `projectile.z`.
    pub z: f64,
    /// `projectile.vx`.
    pub vx: f64,
    /// `projectile.vz`.
    pub vz: f64,
}

/// Something dangerous that stays where it is: an entry of `game.mines` (a decoy too),
/// of `game.sentries` or of `game.strikes`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hazard {
    /// `.team`: the side that placed it.
    pub team: Team,
    /// `.x`.
    pub x: f64,
    /// `.z`.
    pub z: f64,
}

/// Ground to keep off: the circle an Airstrike falls in (an entry of `game.strikes`), or
/// burning ground and a pool of ice (an entry of `game.fires`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Zone {
    /// `.team`: the side that made it.
    pub team: Team,
    /// `.x`.
    pub x: f64,
    /// `.z`.
    pub z: f64,
    /// How far it reaches from its middle: `strike.radius`, or `fireRadius(fire)`.
    pub radius: f64,
}

placed!(Flag => Point, LootBox => Point, Shot, Hazard, Zone);

/// The match, as far as bots look at it. The game implements this and hands it to
/// [`super::Bots`].
///
/// Every list is in the order the JavaScript walks it. That order is behaviour: of two
/// equally good choices a bot takes the first.
pub trait World {
    /// Whether the room permits a different item to be drawn.
    fn can_trade(&self, _held: Weapon) -> bool {
        true
    }

    /// `game.players.values()`: every player, human or bot, alive or not, in the order
    /// they joined.
    fn drivers(&self) -> impl Iterator<Item = Driver<'_>>;

    /// `game.players.get(id)`.
    fn driver(&self, id: DriverId) -> Option<Driver<'_>> {
        self.drivers().find(|driver| driver.id == id)
    }

    /// `game.flags[team]`.
    fn flag(&self, team: Team) -> Flag;

    /// `game.score[team]`.
    fn score(&self, team: Team) -> u32;

    /// `game.phase`.
    fn phase(&self) -> Phase;

    /// `game.matchMs`: how long a match lasts before overtime.
    fn match_ms(&self) -> f64;

    /// `game.startT`: when this match started, in milliseconds like `now_ms`.
    fn started_at(&self) -> f64;

    /// `game.boxes`, in the order of the arena's box spots. A bot remembers a box by its
    /// place in this list.
    fn boxes(&self) -> impl Iterator<Item = LootBox>;

    /// `game.projectiles`.
    fn shots(&self) -> impl Iterator<Item = Shot>;

    /// `game.mines`, decoys included.
    fn mines(&self) -> impl Iterator<Item = Hazard>;

    /// `game.sentries`.
    fn sentries(&self) -> impl Iterator<Item = Hazard>;

    /// `game.strikes`: the Airstrikes that are marked or falling.
    fn strikes(&self) -> impl Iterator<Item = Hazard>;

    /// `game.strikes` again, each with its own reach. The Randomizer calls small ones.
    /// A world that does not say has them all at full size.
    fn strike_zones(&self) -> impl Iterator<Item = Zone> {
        let radius = crate::rules::rules().weapons.strike.radius;
        self.strikes().map(move |strike| Zone {
            team: strike.team,
            x: strike.x,
            z: strike.z,
            radius,
        })
    }

    /// `game.fires`: burning ground and pools of ice. None in a world that has no word
    /// for them.
    fn fires(&self) -> impl Iterator<Item = Zone> {
        std::iter::empty()
    }

    /// `p.dummy`: whether a driver is an enemy that a super user put on the track to try
    /// things on. It takes no part in a team's plans. Nobody is, in a world that does not
    /// say.
    fn is_dummy(&self, id: DriverId) -> bool {
        let _ = id;
        false
    }
}

/// What a bot asks the game to do. The game does it at once, before the next bot thinks.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Act {
    /// `game.press(p)`: pull the trigger, as a driver's key press does, with no shot
    /// number and no timed release. The game may still refuse, as it may refuse a human.
    Press,
    /// `game.release(p)`: let go of a throw that is charging.
    Release,
    /// The kart has not got anywhere for a long time. The Node server put it back at a
    /// spawn. Here the game answers with [`super::Bots::work_free`] and it drives on.
    GiveUp,
}

/// What came of one think: `BotBrain.update`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Thought {
    /// How the bot holds the controls until it thinks again: what `update` returns.
    pub input: Input,
    /// What it asks of the game, if anything.
    pub act: Option<Act>,
}

impl Thought {
    /// Only driving.
    pub(crate) const fn drive(throttle: f64, steer: f64) -> Self {
        Thought {
            input: Input { throttle, steer },
            act: None,
        }
    }
}
