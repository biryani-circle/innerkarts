//! A way into a game for tests and offline training scenarios.
//!
//! The JavaScript tests reach straight into `Game`: they park a kart somewhere, hand it a
//! weapon, call `explode` and read `game.projectiles`. A [`Game`] keeps its insides to
//! itself, so its tests ask for a [`Lab`], which can do those few things by name. The
//! server never calls any of this.
#![allow(missing_docs)]

use super::events::{Cause, Event, Winner};
use super::{ConnId, Game, seats::Role};
use crate::arena::Spot;
use crate::kart::Kart;
use crate::rules::{Blast, FlagState, Phase, ProjKind, Weapon, rules};
use crate::team::{PerTeam, Team};
use crate::weapons::Flight;

/// What a test can see of a driver, copied out at one moment.
#[derive(Clone, Debug, PartialEq)]
pub struct Driver {
    pub id: u32,
    pub name: String,
    pub team: Team,
    pub bot: bool,
    pub super_user: bool,
    pub alive: bool,
    pub hp: f64,
    pub weapon: Option<Weapon>,
    pub ammo: u32,
    pub pickup_id: u32,
    pub spawn_seq: u32,
    pub last_seq: f64,
    pub cd_until: f64,
    pub shield_until: f64,
    pub frozen_until: f64,
    pub away_until: f64,
    /// Spikes lose to its blade until then (`p.bladeUntil`).
    pub blade_until: f64,
    /// The key of the mix of its pickup (`p.mix?.key`).
    pub mix: Option<&'static str>,
    /// It is flying from a punch (`!!p.flight`).
    pub flying: bool,
    /// Burns still to come after it left a fire (`p.burn?.left`).
    pub alight: f64,
    /// It is an enemy that this super user put on the track (`p.dummy`).
    pub dummy: Option<u32>,
    pub respawn_at: f64,
    pub kills: u32,
    pub deaths: u32,
    pub caps: u32,
    pub returns: u32,
    pub assists: u32,
    pub carrying: Option<Team>,
    /// A throw is being aimed (`p.charge`).
    pub charging: bool,
    /// The weapon of the sequence that is running (`p.action?.w`).
    pub acting: Option<Weapon>,
    /// Rounds the running sequence has done (`p.action.i`).
    pub rounds_done: u32,
    pub ack: f64,
    pub last_input: f64,
    pub owed: u32,
    /// Drive commands waiting (`p.controls.length`).
    pub queued: usize,
    /// Presses, releases and gives waiting (`p.fires.length`).
    pub waiting: usize,
    pub gives: u32,
    pub killed_by: u32,
    pub lag: f64,
    pub view: f64,
    /// Positions remembered (`p.trail.length`).
    pub trail: usize,
}

/// A flag, copied out.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FlagView {
    pub state: FlagState,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub carrier: u32,
}

/// A projectile, copied out.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ShotView {
    pub id: u32,
    pub kind: ProjKind,
    pub owner: u32,
    pub team: Team,
    pub tag: f64,
    pub flight: Flight,
    pub life: f64,
    pub stuck: bool,
    pub arm: f64,
    pub volley: Option<u32>,
    /// What a mixed shot does where it lands (`pr.fx`).
    pub fx: Option<crate::mixes::Hit>,
    /// When a stuck Lob-Grenuke goes off by itself (`pr.fuseAt`).
    pub fuse_at: f64,
    /// When it goes off because someone came close (`pr.tripAt`).
    pub trip_at: Option<f64>,
    /// Nobody pressed for it (`pr.free`).
    pub free: bool,
    /// A Lob Sentry's ball that has bounced (`pr.bounced`).
    pub bounced: bool,
}

/// Burning ground or a pool of ice, copied out.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FireView {
    pub id: u32,
    pub owner: u32,
    pub team: Team,
    pub at: [f64; 3],
    pub until: f64,
    /// Its size next to a Molotov's own, which is 1.
    pub size: f64,
    pub ice: bool,
}

/// A mine or a Fake Loot Box, copied out.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TrapView {
    pub id: u32,
    pub team: Team,
    pub at: [f64; 3],
    pub arm_at: f64,
    pub decoy: bool,
}

/// A Lob Sentry, copied out.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TurretView {
    pub id: u32,
    pub team: Team,
    pub at: [f64; 3],
}

/// The tables that explode, for [`Lab::explode`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Charge {
    /// `PROJ[kind]`.
    Shot(ProjKind),
    /// `MINE`.
    Mine,
    /// `DECOY`.
    Decoy,
    /// `WRECK`.
    Wreck,
    /// `STRIKE`.
    Strike,
}

impl Charge {
    fn blast(self) -> &'static Blast {
        let weapons = &rules().weapons;
        match self {
            Charge::Shot(kind) => &weapons.projectile(kind).blast,
            Charge::Mine => &weapons.mine.blast,
            Charge::Decoy => &weapons.decoy,
            Charge::Wreck => &weapons.wreck,
            Charge::Strike => &weapons.strike.blast,
        }
    }
}

/// A game opened up for a test. See the [module](self).
pub struct Lab<'a> {
    game: &'a mut Game,
}

impl Game {
    /// Opens the game up for a test.
    #[doc(hidden)]
    pub fn lab(&mut self) -> Lab<'_> {
        Lab { game: self }
    }
}

impl Lab<'_> {
    fn slot(&self, id: u32) -> usize {
        self.game
            .slot_of(id)
            .unwrap_or_else(|| panic!("no driver {id} in this game"))
    }

    // ---------- who is here ----------

    /// The ids of all drivers, in the order they joined.
    pub fn drivers(&self) -> Vec<u32> {
        self.game.players.iter().map(|p| p.id).collect()
    }

    /// The id of the driver behind a socket.
    pub fn driver_of(&self, conn: ConnId) -> Option<u32> {
        match self.game.seats.get(&conn)?.role {
            Role::Driver(id) => Some(id),
            _ => None,
        }
    }

    /// How many sockets watch.
    pub fn watchers(&self) -> usize {
        self.game.watchers.len()
    }

    /// A driver as they are now.
    pub fn driver(&self, id: u32) -> Driver {
        let p = &self.game.players[self.slot(id)];
        Driver {
            id: p.id,
            name: p.name.clone(),
            team: p.team,
            bot: p.is_bot(),
            super_user: p.super_user,
            alive: p.alive,
            hp: p.hp,
            weapon: p.weapon,
            ammo: p.ammo,
            pickup_id: p.pickup_id,
            spawn_seq: p.spawn_seq,
            last_seq: p.last_seq,
            cd_until: p.cd_until,
            shield_until: p.shield_until,
            frozen_until: p.frozen_until,
            away_until: p.away_until,
            blade_until: p.blade_until,
            mix: p.mix.map(|mix| mix.key.as_str()),
            flying: p.flight.is_some(),
            alight: p.burn.map_or(0.0, |burn| burn.left),
            dummy: p.dummy.map(|dummy| dummy.owner),
            respawn_at: p.respawn_at,
            kills: p.kills,
            deaths: p.deaths,
            caps: p.caps,
            returns: p.returns,
            assists: p.assists,
            carrying: p.carrying,
            charging: p.charge.is_some(),
            acting: p.acting(),
            rounds_done: p.action.map_or(0, |action| action.done),
            ack: p.ack,
            last_input: p.last_input,
            owed: p.owed,
            queued: p.controls.len(),
            waiting: p.fires.len(),
            gives: p.gives,
            killed_by: p.killed_by,
            lag: p.lag,
            view: p.view,
            trail: p.trail.len(),
        }
    }

    /// A driver's kart.
    pub fn kart(&self, id: u32) -> &Kart {
        &self.game.players[self.slot(id)].kart
    }

    /// A driver's kart, to move or change.
    pub fn kart_mut(&mut self, id: u32) -> &mut Kart {
        let slot = self.slot(id);
        &mut self.game.players[slot].kart
    }

    /// Replaces a driver's kart (`p.kart = newKart(...)`).
    pub fn put(&mut self, id: u32, kart: Kart) {
        *self.kart_mut(id) = kart;
    }

    // ---------- a driver's state, set directly ----------

    pub fn set_shield_until(&mut self, id: u32, t: f64) {
        let slot = self.slot(id);
        self.game.players[slot].shield_until = t;
    }

    pub fn set_hp(&mut self, id: u32, hp: f64) {
        let slot = self.slot(id);
        self.game.players[slot].hp = hp;
    }

    pub fn set_super_user(&mut self, id: u32, yes: bool) {
        let slot = self.slot(id);
        self.game.players[slot].super_user = yes;
    }

    pub fn set_respawn_at(&mut self, id: u32, t: f64) {
        let slot = self.slot(id);
        self.game.players[slot].respawn_at = t;
    }

    pub fn set_lag(&mut self, id: u32, ms: f64) {
        let slot = self.slot(id);
        self.game.players[slot].lag = ms;
    }

    /// Forgets where a kart has been (`p.trail = []`).
    pub fn clear_trail(&mut self, id: u32) {
        let slot = self.slot(id);
        self.game.players[slot].trail.clear();
    }

    // ---------- what the game does, called directly ----------

    pub fn spawn(&mut self, id: u32, now: f64) {
        let slot = self.slot(id);
        self.game.spawn(slot, now);
    }

    pub fn remove_player(&mut self, id: u32, now: f64) {
        self.game.remove_player(id, false, now);
    }

    pub fn kill(&mut self, id: u32, attacker: Option<u32>, how: Cause, now: f64) {
        let slot = self.slot(id);
        let attacker = attacker.map(|id| self.slot(id));
        self.game.kill(slot, attacker, how, now);
    }

    pub fn damage(&mut self, id: u32, amount: f64, attacker: u32, how: Cause, now: f64) {
        let slot = self.slot(id);
        self.game.damage(slot, amount, attacker, how, now);
    }

    pub fn freeze(&mut self, id: u32, ms: f64, now: f64) {
        let slot = self.slot(id);
        self.game.freeze(slot, ms, now);
    }

    /// `giveWeapon(p, w, now, null)`: the weapon as it is, whatever the Randomizer says.
    pub fn give_weapon(&mut self, id: u32, weapon: Weapon, now: f64) {
        let slot = self.slot(id);
        self.game.give_weapon(slot, weapon, None, now);
    }

    /// `giveWeapon(p, w, now, mixOf(w, key))`.
    pub fn give_mixed(&mut self, id: u32, weapon: Weapon, key: &str, now: f64) {
        let slot = self.slot(id);
        let mix = crate::mixes::mix_of(weapon, key);
        self.game.give_weapon(slot, weapon, mix, now);
    }

    /// `giveWeapon(p, w, now)`: as a loot box hands it out.
    pub fn give_loot(&mut self, id: u32, weapon: Weapon, now: f64) {
        let slot = self.slot(id);
        self.game.give_loot(slot, weapon, now);
    }

    /// Ask to trade the current pickup using the same request as a live player.
    pub fn trade(&mut self, id: u32, now: f64) {
        let slot = self.slot(id);
        let pickup = self.game.players[slot].pickup_id;
        self.game
            .on_message(slot, super::messages::Inbound::Trade(pickup), now);
    }

    /// `press(p, seq)`. The JavaScript's own callers leave the number out: 0.
    pub fn press(&mut self, id: u32, seq: f64, now: f64) {
        let slot = self.slot(id);
        self.game.press(slot, seq, now);
    }

    /// `release(p, cancel)`.
    pub fn release(&mut self, id: u32, cancel: bool, now: f64) {
        let slot = self.slot(id);
        self.game.release(slot, cancel, None, now);
    }

    /// `release(p, false, held)`: with the driver's own word on how long they held.
    pub fn release_held(&mut self, id: u32, held: f64, now: f64) {
        let slot = self.slot(id);
        self.game.release(slot, false, Some(held), now);
    }

    pub fn throw_lob(&mut self, id: u32, held_s: f64, now: f64) {
        let slot = self.slot(id);
        self.game.throw_lob(slot, held_s, now);
    }

    pub fn spend(&mut self, id: u32) {
        let slot = self.slot(id);
        self.game.spend(slot);
    }

    pub fn cancel_actions(&mut self, id: u32) {
        let slot = self.slot(id);
        self.game.cancel_actions(slot);
    }

    pub fn drop_flag(&mut self, id: u32, now: f64) {
        let slot = self.slot(id);
        self.game.drop_flag(slot, false, now);
    }

    /// `explode(x, y, z, ownerId, team, spec, how, target)`.
    #[allow(clippy::too_many_arguments)]
    pub fn explode(
        &mut self,
        at: [f64; 3],
        owner: u32,
        team: Team,
        charge: Charge,
        how: Cause,
        target: Option<u32>,
        now: f64,
    ) {
        let target: Vec<usize> = target.map(|id| self.slot(id)).into_iter().collect();
        self.game
            .explode(at, owner, team, charge.blast(), how, &target, None, now);
    }

    /// `spawnProj(p, kind, x, y, z, vx, vy, vz, null, arm, life)`.
    pub fn spawn_shot(
        &mut self,
        id: u32,
        kind: ProjKind,
        flight: Flight,
        arm: f64,
        life: Option<f64>,
        now: f64,
    ) {
        let slot = self.slot(id);
        self.game
            .spawn_shot(slot, kind, flight, None, arm, life, now);
    }

    /// `spawnShots(p, kind)`.
    pub fn spawn_shots(&mut self, id: u32, kind: ProjKind, now: f64) {
        let slot = self.slot(id);
        self.game.spawn_shots(slot, kind, false, now);
    }

    /// `updateProjectiles(dt, now)`: shots, then mines.
    pub fn update_projectiles(&mut self, dt: f64, now: f64) {
        self.game.update_shots(dt, now);
        self.game.update_traps(now);
    }

    pub fn update_actions(&mut self, now: f64) {
        self.game.update_actions(now);
    }

    pub fn update_flags(&mut self, now: f64, dt: f64) {
        self.game.update_flags(now, dt);
    }

    pub fn update_boxes(&mut self, now: f64) {
        self.game.update_boxes(now);
    }

    pub fn clear_field(&mut self) {
        self.game.clear_field();
    }

    pub fn send_roster(&mut self, now: f64) {
        self.game.send_roster(now);
    }

    // ---------- the match ----------

    pub fn phase(&self) -> Phase {
        self.game.phase.phase
    }

    pub fn winner(&self) -> Option<Winner> {
        self.game.phase.winner
    }

    /// `match.timeLeft(now)`: nothing in a match without a time limit.
    pub fn time_left(&self, now: f64) -> Option<f64> {
        self.game.phase.time_left(now)
    }

    pub fn start_t(&self) -> f64 {
        self.game.phase.start_t
    }

    pub fn score(&self) -> PerTeam<u32> {
        self.game.score
    }

    pub fn set_score(&mut self, score: PerTeam<u32>) {
        self.game.score = score;
    }

    /// Whether the Randomizer is on (`game.random`).
    pub fn random(&self) -> bool {
        self.game.config.random
    }

    pub fn ticks(&self) -> u64 {
        self.game.ticks
    }

    /// The even clock, the `st` of a snapshot before rounding.
    pub fn clock(&self) -> f64 {
        self.game.clock
    }

    pub fn item_pool(&self) -> &[Weapon] {
        &self.game.item_pool
    }

    // ---------- flags ----------

    pub fn flag(&self, team: Team) -> FlagView {
        let f = &self.game.flags.of[team];
        FlagView {
            state: f.state,
            x: f.x,
            y: f.y,
            z: f.z,
            carrier: f.carrier,
        }
    }

    /// Sets a flag's state without asking the table (`flags.red.state = ...`).
    pub fn set_flag_state(&mut self, team: Team, state: FlagState) {
        self.game.flags.of[team].state = state;
    }

    /// `flags.move(team, state)`: whether the table allowed it.
    pub fn move_flag(&mut self, team: Team, state: FlagState) -> bool {
        self.game.flags.go(team, state)
    }

    pub fn returns_in(&self, team: Team, now: f64) -> f64 {
        self.game.flags.returns_in(team, now)
    }

    // ---------- what is on the field ----------

    /// Each loot box: where it is and whether it is there to collect.
    pub fn boxes(&self) -> Vec<(Spot, bool)> {
        self.game.boxes.iter().map(|b| (b.at, b.active)).collect()
    }

    /// Takes every loot box out of the arena (`game.boxes = []`).
    pub fn clear_boxes(&mut self) {
        self.game.boxes.clear();
    }

    pub fn shots(&self) -> Vec<ShotView> {
        let view = |s: &super::shots::Shot| ShotView {
            id: s.id,
            kind: s.kind,
            owner: s.owner,
            team: s.team,
            tag: s.tag,
            flight: s.flight,
            life: s.life,
            stuck: s.stuck,
            arm: s.arm,
            volley: s.volley,
            fx: s.fx,
            fuse_at: s.fuse_at,
            trip_at: s.trip_at,
            free: s.free,
            bounced: s.bounced,
        };
        self.game.shots.iter().map(view).collect()
    }

    pub fn traps(&self) -> Vec<TrapView> {
        let view = |t: &super::traps::Trap| TrapView {
            id: t.id,
            team: t.team,
            at: t.at,
            arm_at: t.arm_at,
            decoy: t.decoy,
        };
        self.game.traps.iter().map(view).collect()
    }

    pub fn turrets(&self) -> Vec<TurretView> {
        let view = |t: &super::traps::Turret| TurretView {
            id: t.id,
            team: t.team,
            at: t.at,
        };
        self.game.turrets.iter().map(view).collect()
    }

    /// `game.fires`.
    pub fn fires(&self) -> Vec<FireView> {
        let view = |f: &super::fires::Blaze| FireView {
            id: f.id,
            owner: f.owner,
            team: f.team,
            at: f.at,
            until: f.until,
            size: f.size.unwrap_or(1.0),
            ice: f.ice,
        };
        self.game.fires.iter().map(view).collect()
    }

    /// `ignite({ x, y, z, owner, team }, now)`: this driver's Molotov broke at `at`.
    pub fn ignite(&mut self, owner: u32, at: [f64; 3], now: f64) {
        let team = self.game.players[self.slot(owner)].team;
        let by = super::player::By { owner, team };
        self.game.ignite(at, by, None, None, false, now);
    }

    /// `game.fires = []`.
    pub fn clear_fires(&mut self) {
        self.game.fires.clear();
    }

    /// `p.burn = null`: the kart has never been near a fire.
    pub fn forget_burn(&mut self, id: u32) {
        let slot = self.slot(id);
        self.game.players[slot].burn = None;
    }

    /// `punch(p, now)`: a Power Punch from this kart, whatever it holds.
    pub fn punch(&mut self, id: u32, now: f64) {
        let slot = self.slot(id);
        self.game.punch(slot, now);
    }

    /// Puts a driver to rest between two trials: no flight, no glove, no slash under way
    /// and nothing remembered of where the kart was
    /// (`Object.assign(p, { flight: null, glove: null, awayUntil: 0, bladeUntil: 0, action: null, trail: [] })`).
    pub fn rest(&mut self, id: u32) {
        let slot = self.slot(id);
        let p = &mut self.game.players[slot];
        (p.flight, p.glove, p.action, p.marked) = (None, None, None, None);
        p.spread = None;
        (p.away_until, p.blade_until) = (0.0, 0.0);
        p.trail.clear();
    }

    /// `updateFires(dt, now)`.
    pub fn update_fires(&mut self, dt: f64, now: f64) {
        self.game.update_fires(dt, now);
    }

    /// `updateFlights(now)`.
    pub fn update_flights(&mut self, now: f64) {
        self.game.update_flights(now);
    }

    /// `updateSentries(dt, now)`.
    pub fn update_turrets(&mut self, dt: f64, now: f64) {
        self.game.update_turrets(dt, now);
    }

    /// `updateStrikes(now)`.
    pub fn update_barrages(&mut self, now: f64) {
        self.game.update_barrages(now);
    }

    /// `unleash(fx, x, y, z, { owner, team })`: what a mixed weapon of this driver does
    /// at `at`.
    pub fn unleash(&mut self, owner: u32, fx: crate::mixes::Hit, at: [f64; 3], now: f64) {
        let team = self.game.players[self.slot(owner)].team;
        let by = super::player::By { owner, team };
        self.game.unleash(fx, at, by, Default::default(), now);
    }

    /// `spawnDummy(p, now, kind)`, with the kind by its name in `DUMMIES`.
    pub fn spawn_dummy(&mut self, owner: u32, kind: &str, now: f64) {
        use super::player::DummyKind;
        let slot = self.slot(owner);
        let kind = match kind {
            "still" => Some(DummyKind::Still),
            "drive" => Some(DummyKind::Drive),
            "chase" => Some(DummyKind::Chase),
            _ => None,
        };
        self.game.spawn_dummy(slot, kind, now);
    }

    /// `kickBots(p)`.
    pub fn kick_bots(&mut self, id: u32, now: f64) {
        self.game.kick_bots(id, now);
    }

    /// Airstrikes whose rockets are still falling (`game.strikes.length`).
    pub fn barrages(&self) -> usize {
        self.game.barrages.len()
    }

    // ---------- events ----------

    /// What has happened since the last snapshot (`game.events`).
    pub fn events(&self) -> &[Event] {
        &self.game.events
    }

    /// Takes what has happened since the last snapshot, as a test's stand-in for
    /// `broadcastSnapshot` does.
    pub fn take_events(&mut self) -> Vec<Event> {
        std::mem::take(&mut self.game.events)
    }

    pub fn push_event(&mut self, event: Event) {
        self.game.events.push(event);
    }
}

// ---------- a driver's queues ----------
impl Lab<'_> {
    /// When the throw being aimed was started, on the server's clock (`p.charge.t0`).
    pub fn charge_since(&self, id: u32) -> Option<f64> {
        self.game.players[self.slot(id)].charge.map(|c| c.t0)
    }

    /// The drive commands waiting, oldest first: each one's number and its controls
    /// (`p.controls.map((c) => [c.s, c])`).
    pub fn queued_commands(&self, id: u32) -> Vec<(f64, crate::physics::Input)> {
        let command = |c: &super::player::Command| {
            let controls = crate::physics::Input {
                throttle: c.throttle,
                steer: c.steer,
            };
            (c.seq, controls)
        };
        let p = &self.game.players[self.slot(id)];
        p.controls.iter().map(command).collect()
    }
}

// ---------- more of a driver, the field and the dice ----------
impl Lab<'_> {
    // A driver's state, set directly.

    /// `p.alive = alive`, without a spawn or a wreck.
    pub fn set_alive(&mut self, id: u32, alive: bool) {
        let slot = self.slot(id);
        self.game.players[slot].alive = alive;
    }

    pub fn set_frozen_until(&mut self, id: u32, t: f64) {
        let slot = self.slot(id);
        self.game.players[slot].frozen_until = t;
    }

    /// Moves a driver to the other side without asking anyone (`p.team = team`).
    pub fn set_team(&mut self, id: u32, team: Team) {
        let slot = self.slot(id);
        self.game.players[slot].team = team;
    }

    /// How far behind the driver draws the other karts, in ms (`p.view = ms`).
    pub fn set_view(&mut self, id: u32, ms: f64) {
        let slot = self.slot(id);
        self.game.players[slot].view = ms;
    }

    /// `p.bot = yes`: the driver counts as a bot, one without a brain, which holds still.
    pub fn set_bot(&mut self, id: u32, yes: bool) {
        let slot = self.slot(id);
        self.game.players[slot].bot = yes.then(super::bots::Bot::default);
    }

    /// `p.trail.push({ t, x, y, z, yaw })`: the kart was there then.
    pub fn push_trail(&mut self, id: u32, t: f64, [x, y, z]: [f64; 3], yaw: f64) {
        let slot = self.slot(id);
        let footprint = super::player::Footprint { t, x, y, z, yaw };
        self.game.players[slot].trail.push_back(footprint);
    }

    // The field and the dice, set directly.

    /// `game.boxes = spots`, each of them there to collect.
    pub fn set_boxes(&mut self, spots: &[Spot]) {
        self.game.boxes = spots.iter().map(super::boxes::LootBox::at).collect();
    }

    /// `game.itemPool = pool`.
    pub fn set_item_pool(&mut self, pool: Vec<Weapon>) {
        self.game.item_pool = pool;
    }

    /// `Math.random = () => v`, for the game's next roll: it comes out as `v`, to within
    /// the 2^-32 between two numbers the dice can show. The rolls after it follow from it.
    pub fn roll_next(&mut self, v: f64) {
        self.game.rng = crate::rng::Rng::next_is(v);
    }

    /// `game.projectiles = []`.
    pub fn clear_shots(&mut self) {
        self.game.shots.clear();
    }

    /// `game.mines = []`.
    pub fn clear_traps(&mut self) {
        self.game.traps.clear();
    }

    /// `game.projectiles[index].y = y`.
    pub fn set_shot_height(&mut self, index: usize, y: f64) {
        self.game.shots[index].flight.y = y;
    }

    // What the game does, called directly.

    /// `game.stepShot(game.projectiles[index], dt, now, now)`: whether the shot is gone.
    /// As in the JavaScript, a shot that is gone stays in the list.
    pub fn step_shot(&mut self, index: usize, dt: f64, now: f64) -> bool {
        let mut shot = self.game.shots[index].clone();
        let gone = self.game.step_shot(&mut shot, dt, now, now);
        self.game.shots[index] = shot;
        gone
    }

    /// `game.callStrike({ x, y, z, owner, team }, now)`: the flare of this driver's
    /// Airstrike has landed at `at`.
    pub fn call_strike(&mut self, owner: u32, at: [f64; 3], now: f64) {
        let team = self.game.players[self.slot(owner)].team;
        let call = super::traps::StrikeCall {
            at,
            vx: 0.0,
            vz: 1.0,
            owner,
            team,
            fx: None,
        };
        self.game.call_strike(call, Default::default(), now);
    }

    /// `game.mines.push({ owner, team, x, y, z, armAt: 0, ... })`: a mine of this driver
    /// lies at `at`, live at once, for 40 seconds.
    pub fn plant_mine(&mut self, owner: u32, at: [f64; 3], now: f64) {
        let team = self.game.players[self.slot(owner)].team;
        let id = self.game.take_id();
        self.game.traps.push(super::traps::Trap {
            id,
            owner,
            team,
            at,
            arm_at: 0.0,
            expire: now + super::traps::TRAP_LIFE_MS,
            decoy: false,
            open: None,
        });
    }

    /// `explode(x, y, z, ownerId, team, spec, how, target)` with a spec that is in no
    /// table: `{ ...PROJ.heavy, blast: 14 }`.
    #[allow(clippy::too_many_arguments)]
    pub fn explode_with(
        &mut self,
        at: [f64; 3],
        owner: u32,
        team: Team,
        spec: &Blast,
        how: Cause,
        target: Option<u32>,
        now: f64,
    ) {
        let target: Vec<usize> = target.map(|id| self.slot(id)).into_iter().collect();
        self.game
            .explode(at, owner, team, spec, how, &target, None, now);
    }
}

// ---------- bots ----------
impl Lab<'_> {
    /// Install the trainer’s weights before the next team decision.
    pub fn set_bot_policy(&mut self, team: Team, policy: crate::bots::policy::Policy) {
        assert!(!self.game.config.random);
        self.game.bots.set_policy(team, policy);
    }

    /// Compare one maneuver with alternatives in matched offline simulations.
    pub fn trial(&mut self, id: u32, action: crate::bots::tactics::Move) {
        self.game.bots.trial(id, action);
    }

    /// The brain of a bot (`p.brain`). A human has none.
    pub fn brain(&self, id: u32) -> Option<&crate::bots::Brain> {
        self.game.bots.brain(id)
    }

    /// Where a bot holds the wheel between two thoughts (`p.held`).
    pub fn held(&self, id: u32) -> Option<crate::physics::Input> {
        self.game.players[self.slot(id)].bot?.held
    }

    /// The match as the game shows it to its own bots. `tests/transcript.rs` plays the
    /// people of its recordings with brains that look at this and answer over a socket.
    pub fn world(&self) -> impl crate::bots::World + '_ {
        self.game.field()
    }
}

/// The shots of a game as they were at one moment, to put back later
/// (`const bomb = { ...game.projectiles[0] }`). See [`Lab::copy_shots`].
#[derive(Clone, Debug)]
pub struct ShotsCopy(Vec<super::shots::Shot>);

// ---------- Lob-Grenukes that lie waiting, and the end of a match ----------
impl Lab<'_> {
    /// `Object.assign(game.projectiles[index], { stuck: true, fuseAt: Infinity, vx: 0,
    /// vy: 0, vz: 0 })`: the shot lies where it is and never goes off by itself.
    pub fn lay_shot(&mut self, index: usize) {
        let shot = &mut self.game.shots[index];
        shot.stuck = true;
        shot.fuse_at = f64::INFINITY;
        (shot.flight.vx, shot.flight.vy, shot.flight.vz) = (0.0, 0.0, 0.0);
    }

    /// `game.projectiles[index].tripAt = undefined`: nobody has come close to it yet.
    pub fn untrip_shot(&mut self, index: usize) {
        self.game.shots[index].trip_at = None;
    }

    /// `game.projectiles.map((s) => ({ ...s }))`: every shot as it is now.
    pub fn copy_shots(&self) -> ShotsCopy {
        ShotsCopy(self.game.shots.clone())
    }

    /// `game.projectiles = copy.map((s) => ({ ...s }))`.
    pub fn paste_shots(&mut self, copy: &ShotsCopy) {
        self.game.shots.clone_from(&copy.0);
    }

    /// `game.seenKart(target, viewer, now)`: where the viewer saw the target's kart at
    /// `now`, as `[x, y, z]`. Where the kart is, if the viewer sees nothing late.
    pub fn seen_kart(&self, target: u32, viewer: u32, now: f64) -> [f64; 3] {
        let e = &self.game.players[self.slot(target)];
        let viewer = &self.game.players[self.slot(viewer)];
        match super::lagcomp::seen_kart(e, Some(viewer), now) {
            Some(seen) => [seen.x, seen.y, seen.z],
            None => [e.kart.x, e.kart.y, e.kart.z],
        }
    }

    /// `game.match.judge(now)`: decides whether the match is over.
    pub fn judge(&mut self, now: f64) {
        self.game.judge(now);
    }
}

// ---------- fire, punches and mixes, for `game_newweapons` and `game_randomizer` ----------
impl Lab<'_> {
    /// `game.fires.push({ owner, team, x, y, z, until, size })`: a fire that is there
    /// without having been lit, on whatever side the test says. `size` is left out for a
    /// Molotov's own.
    pub fn light_fire(
        &mut self,
        owner: u32,
        team: Team,
        at: [f64; 3],
        until: f64,
        size: Option<f64>,
    ) {
        let id = self.game.take_id();
        self.game.fires.push(super::fires::Blaze {
            id,
            owner,
            team,
            at,
            until,
            caught: None,
            size,
            ice: false,
        });
    }

    /// `[...game.fires[index].caught]`: the ids of the drivers the fire landed on who
    /// have not been out of it since. Nothing before the fire's first tick.
    pub fn fire_caught(&self, index: usize) -> Option<Vec<u32>> {
        self.game.fires[index].caught.clone()
    }

    /// `updateGlove(p, now)`.
    pub fn update_glove(&mut self, id: u32, now: f64) {
        let slot = self.slot(id);
        self.game.update_glove(slot, now);
    }

    /// Whether a driver's glove is out (`!!p.glove`).
    pub fn gloving(&self, id: u32) -> bool {
        self.game.players[self.slot(id)].glove.is_some()
    }

    /// `sendFlying(p, { yaw, spin, power }, { by, team, hit: new Set() }, now, 0)`: the
    /// kart is thrown by a new punch of the driver `by`.
    pub fn send_flying(&mut self, id: u32, yaw: f64, spin: f64, power: f64, by: u32, now: f64) {
        let slot = self.slot(id);
        let team = self.game.players[self.slot(by)].team;
        let flight = self
            .game
            .new_flight(super::player::By { owner: by, team }, None);
        self.game
            .send_flying(slot, yaw, spin, power, flight, now, 0.0);
    }

    /// Who hurt a driver last, or 0 (`p.lastAttacker`).
    pub fn last_attacker(&self, id: u32) -> u32 {
        self.game.players[self.slot(id)].last_attacker
    }

    /// `p.lastAttacker = attacker`.
    pub fn set_last_attacker(&mut self, id: u32, attacker: u32) {
        let slot = self.slot(id);
        self.game.players[slot].last_attacker = attacker;
    }

    /// `fireAt({ id: 1, owner, team, x, y, z }, tally, rounds, how)`: a gun of this
    /// driver's at `at` fires `rounds`. `rest` is the tally its earlier rounds left, and
    /// what comes back is the tally now.
    pub fn fire_at(
        &mut self,
        owner: u32,
        at: [f64; 3],
        rest: f64,
        rounds: f64,
        how: Cause,
        now: f64,
    ) -> f64 {
        let team = self.game.players[self.slot(owner)].team;
        let gun = super::combat::Muzzle {
            id: 1,
            owner,
            team,
            at,
        };
        self.game.fire_at(gun, rest, rounds, how, None, now)
    }

    /// `deploySentry({ x, y, z, owner, team, mix: mixOf('sentry', key) }, now)`: a Lob
    /// Sentry of this driver's with a mix, where its ball came to rest at `at`.
    pub fn deploy_mixed_sentry(&mut self, owner: u32, at: [f64; 3], key: &str, now: f64) {
        let team = self.game.players[self.slot(owner)].team;
        let ball = crate::weapons::Vec3 {
            x: at[0],
            y: at[1],
            z: at[2],
        };
        let mix = crate::mixes::mix_of(Weapon::Sentry, key);
        let life = rules().weapons.sentry.life_ms;
        let by = super::player::By { owner, team };
        self.game.deploy_turret(ball, by, mix, life, now);
    }

    /// When each Lob Sentry folds up (`game.sentries.map((s) => s.expire)`).
    pub fn turret_expiries(&self) -> Vec<f64> {
        self.game.turrets.iter().map(|t| t.expire).collect()
    }

    /// Whose each mine and Fake Loot Box is (`game.mines.map((m) => m.owner)`).
    pub fn trap_owners(&self) -> Vec<u32> {
        self.game.traps.iter().map(|t| t.owner).collect()
    }

    /// The middle of each Airstrike under way, as `[x, z]`
    /// (`game.strikes.map((s) => [s.x, s.z])`).
    pub fn barrage_spots(&self) -> Vec<[f64; 2]> {
        let spot = |b: &super::traps::Barrage| [b.hazard().x, b.hazard().z];
        self.game.barrages.iter().map(spot).collect()
    }

    /// `p.action.used = bits`: these balls of a mixed Spiky have gone off.
    pub fn set_balls_used(&mut self, id: u32, bits: u32) {
        let slot = self.slot(id);
        if let Some(action) = &mut self.game.players[slot].action {
            action.used = bits;
        }
    }

    /// `p.lastInput = seq`: drive commands up to this number are on their way.
    pub fn set_last_input(&mut self, id: u32, seq: f64) {
        let slot = self.slot(id);
        self.game.players[slot].last_input = seq;
    }

    /// `game.random = yes`: turns the Randomizer on or off in the middle of a game.
    pub fn set_random(&mut self, yes: bool) {
        self.game.config.random = yes;
    }

    /// `balanceBots()`.
    pub fn balance_bots(&mut self, now: f64) {
        self.game.balance_bots(now);
    }
}

impl Lab<'_> {
    /// Hand a bot to the offline controller without adding a network connection.
    pub fn take_wheel(&mut self, id: u32) {
        self.set_bot(id, false);
        self.game.bots.dismiss(id);
    }

    /// Queue one physics tick through the normal driver input path.
    pub fn drive_tick(&mut self, id: u32, throttle: f64, steer: f64, now: f64) {
        let slot = self.slot(id);
        let p = &mut self.game.players[slot];
        if p.alive {
            p.last_input += 1.0;
            p.controls.push_back(super::player::Command {
                seq: p.last_input,
                time: now,
                throttle: throttle.clamp(-1.0, 1.0),
                steer: steer.clamp(-1.0, 1.0),
            });
        }
    }
}
