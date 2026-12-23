//! A way into a game for tests, and for nothing else.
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

    pub fn give_weapon(&mut self, id: u32, weapon: Weapon, now: f64) {
        let slot = self.slot(id);
        self.game.give_weapon(slot, weapon, now);
    }

    /// `press(p, seq, timed)`. The JavaScript's own callers leave both out: 0 and false.
    pub fn press(&mut self, id: u32, seq: f64, timed: bool, now: f64) {
        let slot = self.slot(id);
        self.game.press(slot, seq, timed, now);
    }

    pub fn release(&mut self, id: u32, cancel: bool, now: f64) {
        let slot = self.slot(id);
        self.game.release(slot, cancel, now);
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
        let target = target.map(|id| self.slot(id));
        self.game
            .explode(at, owner, team, charge.blast(), how, target, None, now);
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
        self.game.spawn_shots(slot, kind, now);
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

    pub fn time_left(&self, now: f64) -> f64 {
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

// ---------- added while porting tests/ctf, weapons, netcode, garage, firing, smooth ----------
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

// ---------- added while porting tests/multiplayer ----------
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

    /// `p.bot = yes`: the driver counts as a bot, one without a brain. Enough for what
    /// asks whether a kart is a bot's, not for a tick.
    pub fn set_bot(&mut self, id: u32, yes: bool) {
        let slot = self.slot(id);
        self.game.players[slot].bot = yes.then_some(super::bots::Bot {
            brain: None,
            held: None,
        });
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
        // The dice are `seed = seed * A + C`, shown as `seed / 2^32`. Run one step back
        // from the seed that shows `v`: A is odd, so it can be divided by.
        const A: u32 = 1_664_525;
        const C: u32 = 1_013_904_223;
        let wanted = (v * 4_294_967_296.0) as u32;
        let mut a_inverse = A;
        for _ in 0..5 {
            a_inverse = a_inverse.wrapping_mul(2u32.wrapping_sub(A.wrapping_mul(a_inverse)));
        }
        let seed = wanted.wrapping_sub(C).wrapping_mul(a_inverse);
        self.game.rng = crate::rng::Rng::from_seed(seed);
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
    /// Airstrike has landed at `at`. The flare is a real one, so it costs the game an id.
    pub fn call_strike(&mut self, owner: u32, at: [f64; 3], now: f64) {
        let slot = self.slot(owner);
        let [x, y, z] = at;
        let flight = Flight {
            x,
            y,
            z,
            vx: 0.0,
            vy: 0.0,
            vz: 0.0,
        };
        // Without lag, so the flare is not flown on the way to being made.
        let lag = std::mem::take(&mut self.game.players[slot].lag);
        self.game
            .spawn_shot(slot, ProjKind::Airstrike, flight, None, 0.0, None, now);
        self.game.players[slot].lag = lag;
        let mut flare = self.game.shots.pop().expect("the flare just made");
        flare.flight = flight; // a wall between the kart and the spot does not move it
        self.game.call_strike(&flare, now);
    }

    /// `game.mines.push({ owner, team, x, y, z, armAt: 0, ... })`: a mine of this driver
    /// lies at `at`, live at once, for 40 seconds.
    pub fn plant_mine(&mut self, owner: u32, at: [f64; 3], now: f64) {
        let slot = self.slot(owner);
        // A mine has no way in but being dropped. A Fake Loot Box let go in the air
        // stays wherever it is, with or without ground below, so drop one of those, and
        // make it a mine where it is wanted.
        let grounded = std::mem::replace(&mut self.game.players[slot].kart.grounded, false);
        self.game.drop_trap(slot, now, true);
        self.game.players[slot].kart.grounded = grounded;
        self.game.events.pop(); // nobody heard it drop
        let mine = self.game.traps.last_mut().expect("the trap just dropped");
        mine.at = at;
        mine.arm_at = 0.0;
        mine.decoy = false;
    }

    /// `explode(x, y, z, ownerId, team, spec, how, target)` with a spec that is in no
    /// table: `{ ...PROJ.heavy, blast: 14 }`. The spec is never freed.
    #[allow(clippy::too_many_arguments)]
    pub fn explode_with(
        &mut self,
        at: [f64; 3],
        owner: u32,
        team: Team,
        spec: Blast,
        how: Cause,
        target: Option<u32>,
        now: f64,
    ) {
        let target = target.map(|id| self.slot(id));
        let spec: &'static Blast = Box::leak(Box::new(spec));
        self.game
            .explode(at, owner, team, spec, how, target, None, now);
    }
}
