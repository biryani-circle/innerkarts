//! One kart and everything the match keeps about whoever drives it.

use std::collections::VecDeque;

use super::ConnId;
use super::bots::Bot;
use super::events::Cause;
use super::messages::Fire;
use crate::garage::Look;
use crate::kart::Kart;
use crate::rules::{Weapon, rules};
use crate::team::Team;

/// One drive command waiting its turn: the controls for one step.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Command {
    /// Its number, counted by the driver's browser from 1 for each life.
    pub seq: f64,
    /// When it arrived.
    pub time: f64,
    /// From -1 to 1.
    pub throttle: f64,
    /// From -1 to 1.
    pub steer: f64,
}

/// A press, a release or a debugging `give`, waiting for the drive commands that were
/// sent before it, so that it acts from the pose its driver saw.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Queued {
    /// It waits no longer than this.
    pub until: f64,
    /// The last drive command sent before it, if the browser said.
    pub after: Option<f64>,
    /// What to do when its turn comes.
    pub what: Trigger,
}

/// What a [`Queued`] entry does.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Trigger {
    /// The use button.
    Fire(Fire),
    /// The super user takes a weapon. A name that is no weapon still counts as asked.
    Give(Option<Weapon>),
}

/// A throw being aimed: the button is down.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Charge {
    /// When the driver pressed, on the server's clock.
    pub t0: f64,
    /// The browser releases at full charge by itself, so the server gives it time to.
    pub timed: bool,
}

/// A weapon that takes time: a burst leaving the kart, a gun spinning, a star shining.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Action {
    /// The weapon in use.
    pub weapon: Weapon,
    /// When it started.
    pub t0: f64,
    /// When the next round is due.
    pub next: f64,
    /// Rounds done so far.
    pub done: u32,
    /// The charge a cannon volley was thrown with.
    pub power: f64,
    /// The volley its cannonballs belong to, so their splash does not add up.
    pub volley: Option<u32>,
    /// The part of a health point a Machine Gun still owes its target.
    pub rest: f64,
    /// The damage a Spiky-Go-Round has blocked so far, in tenths of what came in.
    pub spared: f64,
}

impl Action {
    /// A sequence that starts now.
    pub fn new(weapon: Weapon, t0: f64, now: f64) -> Self {
        Action {
            weapon,
            t0,
            next: now,
            done: 0,
            power: 0.0,
            volley: None,
            rest: 0.0,
            spared: 0.0,
        }
    }
}

/// The last moment a kart could have run someone over, and with what.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Ram {
    /// A star or spikes.
    pub how: Cause,
    /// When it was last active.
    pub at: f64,
}

/// Where a kart was at one tick. Kept for a while to judge shots by what their shooter saw.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Footprint {
    /// The even clock's time of that tick.
    pub t: f64,
    /// Position.
    pub x: f64,
    /// See [`Footprint::x`].
    pub y: f64,
    /// See [`Footprint::x`].
    pub z: f64,
    /// Heading.
    pub yaw: f64,
}

/// A driver, human or bot. The fields are those of `makePlayer` and `spawn` in
/// `server/game.js`.
#[derive(Debug)]
pub(super) struct Player {
    /// Its number in every message. Never reused within a game.
    pub id: u32,
    /// The name others see.
    pub name: String,
    /// Its side.
    pub team: Team,
    /// The socket of a human driver.
    pub conn: Option<ConnId>,
    /// What drives the kart if no human does.
    pub bot: Option<Bot>,
    /// May take any weapon, for debugging.
    pub super_user: bool,
    /// What the kart wears.
    pub look: Look,

    /// The kart itself.
    pub kart: Kart,
    /// Health, from `MAX_HP` down.
    pub hp: f64,
    /// On the track. A wrecked kart waits for [`Player::respawn_at`].
    pub alive: bool,
    /// When a wrecked kart comes back.
    pub respawn_at: f64,
    /// Lives so far. Drive commands name the life they are for.
    pub spawn_seq: u32,

    /// The pickup held.
    pub weapon: Option<Weapon>,
    /// What the HUD counts down: rounds, mines, seconds.
    pub ammo: u32,
    /// Counts pickups and whatever else ends one, so a late press cannot use the next.
    pub pickup_id: u32,
    /// The highest fire sequence number seen.
    pub last_seq: f64,
    /// The weapon cannot be used before this.
    pub cd_until: f64,
    /// A throw being aimed.
    pub charge: Option<Charge>,
    /// A weapon running its course.
    pub action: Option<Action>,
    /// Nothing hurts the kart before this: a star, or the guard after a spawn.
    pub shield_until: f64,
    /// The shield is the guard after a spawn, which attacking gives up.
    pub guarded: bool,
    /// Frozen until then.
    pub frozen_until: f64,
    /// In the middle of a Sonic Slash until then, where nothing touches it.
    pub away_until: f64,

    /// The scoreboard.
    pub kills: u32,
    /// See [`Player::kills`].
    pub deaths: u32,
    /// See [`Player::kills`].
    pub caps: u32,
    /// See [`Player::kills`].
    pub returns: u32,
    /// See [`Player::kills`].
    pub assists: u32,
    /// The flag on the kart.
    pub carrying: Option<Team>,
    /// Who hurt it last, or 0, and when.
    pub last_attacker: u32,
    /// See [`Player::last_attacker`].
    pub last_attack_t: f64,
    /// Everyone who hurt it in this life, and when they last did.
    pub hurt_by: Vec<(u32, f64)>,
    /// Who wrecked it last, or 0. Hunters want revenge.
    pub killed_by: u32,

    /// Where the kart was at each of the last ticks, oldest first.
    pub trail: VecDeque<Footprint>,
    /// Drive commands waiting to be run, oldest first.
    pub controls: VecDeque<Command>,
    /// Presses, releases and gives waiting for the commands sent before them.
    pub fires: VecDeque<Queued>,
    /// Steps made up by repeating the last command, which late commands will not get.
    pub owed: u32,
    /// How far behind the server the driver's screen was at their last press, in ms.
    pub lag: f64,
    /// The command last run, repeated while the next are late.
    pub held: Option<Command>,
    /// The number of the last command run.
    pub ack: f64,
    /// The number of the last command received.
    pub last_input: f64,
    /// Debugging gives handled, so the browser knows which of its own are done.
    pub gives: u32,
    /// How far behind the driver draws the other karts, in ms.
    pub view: f64,
    /// The fire sequence number of the last press, once there was one.
    pub shot_seq: Option<f64>,
    /// Projectiles spawned by the last press.
    pub shot_n: f64,
    /// When the kart could last run someone over.
    pub ram: Option<Ram>,
    /// No sign before this.
    pub next_emote: f64,
    /// No reminder that a capture is blocked before this.
    pub blocked_until: f64,
}

impl Player {
    /// A driver who has not been placed on the track yet: `makePlayer`.
    pub fn new(id: u32, name: String, team: Team, look: Look) -> Self {
        Player {
            id,
            name,
            team,
            conn: None,
            bot: None,
            super_user: false,
            look,
            kart: Kart::new(0.0, 50.0, 0.0, 0.0),
            hp: rules().weapons.max_hp,
            alive: false,
            respawn_at: 0.0,
            spawn_seq: 0,
            weapon: None,
            ammo: 0,
            pickup_id: 0,
            last_seq: -1.0,
            cd_until: 0.0,
            charge: None,
            action: None,
            shield_until: 0.0,
            guarded: false,
            frozen_until: 0.0,
            away_until: 0.0,
            kills: 0,
            deaths: 0,
            caps: 0,
            returns: 0,
            assists: 0,
            carrying: None,
            last_attacker: 0,
            last_attack_t: 0.0,
            hurt_by: Vec::new(),
            killed_by: 0,
            trail: VecDeque::new(),
            controls: VecDeque::new(),
            fires: VecDeque::new(),
            owed: 0,
            lag: 0.0,
            held: None,
            ack: 0.0,
            last_input: 0.0,
            gives: 0,
            view: rules().weapons.view_delay_ms,
            shot_seq: None,
            shot_n: 0.0,
            ram: None,
            next_emote: 0.0,
            blocked_until: 0.0,
        }
    }

    /// Whether a bot drives this kart.
    pub fn is_bot(&self) -> bool {
        self.bot.is_some()
    }

    /// The weapon of the sequence that is running, if one is.
    pub fn acting(&self) -> Option<Weapon> {
        self.action.map(|action| action.weapon)
    }

    /// Whether the weapon of a running sequence is this one: `p.action?.w === weapon`.
    pub fn acts(&self, weapon: Weapon) -> bool {
        self.acting() == Some(weapon)
    }

    /// Notes who hurt the kart and when: `hurtBy.set`.
    pub fn hurt_by(&mut self, attacker: u32, now: f64) {
        match self.hurt_by.iter_mut().find(|(id, _)| *id == attacker) {
            Some(entry) => entry.1 = now,
            None => self.hurt_by.push((attacker, now)),
        }
    }
}
