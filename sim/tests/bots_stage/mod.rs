//! A match set up by hand for the bots to look at: a [`World`] made of the rows that
//! `tools/export/retired/stage.mjs` writes. `tests/bots.rs` stages still situations with it
//! and `tests/bots_brain.rs` a whole recorded match, row by row.

// Each test file uses its own part of this.
#![allow(dead_code)]

use innerkarts_sim::arena::Arena;
use innerkarts_sim::bots::{Driver, DriverId, Flag, Hazard, LootBox, Shot, World, Zone};
use innerkarts_sim::kart::Kart;
use innerkarts_sim::rules::{FlagState, Phase, Weapon};
use innerkarts_sim::team::{PerTeam, Team};
use serde::Deserialize;

/// A team as the rows number it.
fn team(index: u8) -> Team {
    Team::ALL[usize::from(index)]
}

/// Nobody is written as 0.
fn somebody(id: DriverId) -> Option<DriverId> {
    (id != 0).then_some(id)
}

/// `[id, team, alive, hp, weapon, running, charging, carrying, cdUntil, shieldUntil,
/// frozenUntil, kills, deaths, caps, killedBy, lastAttacker, bot]`
#[derive(Clone, Debug, Deserialize)]
pub struct DriverRow(
    DriverId,
    u8,
    u8,
    f64,
    Option<Weapon>,
    Option<Weapon>,
    u8,
    u8,
    f64,
    f64,
    f64,
    u32,
    u32,
    u32,
    DriverId,
    DriverId,
    u8,
);

/// `[state, carrier, x, y, z]`
type FlagRow = (FlagState, DriverId, f64, f64, f64);
/// `[id, team, stuck, x, z, vx, vz]`
type ShotRow = (u32, u8, u8, f64, f64, f64, f64);
/// `[team, x, z]`
type HazardRow = (u8, f64, f64);
/// `[team, x, z, radius]`
type ZoneRow = (u8, f64, f64, f64);
/// `[id, x, y, z, yaw, vx, vz]`, and for a bot's own kart `speed, pitch, grounded` after.
pub type KartRow = Vec<f64>;

/// What changed in the match, section by section. A section that is missing did not change.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Changes {
    /// The drivers that are new or changed.
    d: Option<Vec<DriverRow>>,
    /// Karts, in a situation that is staged all at once.
    k: Option<Vec<KartRow>>,
    /// Both flags.
    f: Option<[FlagRow; 2]>,
    /// The score.
    s: Option<[u32; 2]>,
    /// The phase, the length of a match and when it started.
    m: Option<(Phase, f64, f64)>,
    /// The loot boxes, a 1 for each that is active.
    b: Option<String>,
    /// The shots in flight.
    x: Option<Vec<ShotRow>>,
    /// The mines.
    n: Option<Vec<HazardRow>>,
    /// The sentry guns.
    g: Option<Vec<HazardRow>>,
    /// The airstrikes, each with its reach.
    a: Option<Vec<ZoneRow>>,
    /// Burning ground and pools of ice, each with its reach.
    h: Option<Vec<ZoneRow>>,
    /// The times at which a staged situation is planned.
    pub at: Option<Vec<f64>>,
}

/// One driver on the stage.
#[derive(Clone, Debug)]
struct Staged {
    row: DriverRow,
    kart: Kart,
}

/// A kart nobody has looked at. Whatever is worked out from it is not a number, so a bot
/// that looks at a kart the JavaScript did not look at gives itself away.
fn unseen() -> Kart {
    Kart {
        vx: f64::NAN,
        vz: f64::NAN,
        speed: f64::NAN,
        pitch: f64::NAN,
        ..Kart::new(f64::NAN, f64::NAN, f64::NAN, f64::NAN)
    }
}

/// The match as the rows so far describe it.
#[derive(Clone, Debug)]
pub struct Stage {
    drivers: Vec<Staged>,
    flags: PerTeam<Flag>,
    score: PerTeam<u32>,
    phase: Phase,
    match_ms: f64,
    started_at: f64,
    boxes: Vec<LootBox>,
    shots: Vec<Shot>,
    mines: Vec<Hazard>,
    sentries: Vec<Hazard>,
    strikes: Vec<Zone>,
    fires: Vec<Zone>,
}

impl Stage {
    /// An arena before anyone has joined: both flags at home and every box full.
    pub fn new(arena: &Arena) -> Stage {
        let home = |team: Team| {
            let base = arena.flag_bases[team];
            Flag {
                state: FlagState::Home,
                carrier: None,
                x: base.x,
                y: base.y,
                z: base.z,
            }
        };
        let full = |spot: &innerkarts_sim::arena::Spot| LootBox {
            x: spot.x,
            y: spot.y,
            z: spot.z,
            active: true,
        };
        Stage {
            drivers: Vec::new(),
            flags: PerTeam {
                red: home(Team::Red),
                blue: home(Team::Blue),
            },
            score: PerTeam { red: 0, blue: 0 },
            phase: Phase::Playing,
            match_ms: 0.0,
            started_at: 0.0,
            boxes: arena.box_spots.iter().map(full).collect(),
            shots: Vec::new(),
            mines: Vec::new(),
            sentries: Vec::new(),
            strikes: Vec::new(),
            fires: Vec::new(),
        }
    }

    /// Takes over what changed. Drivers keep the order in which they first appeared, as
    /// `game.players` does.
    pub fn apply(&mut self, changes: &Changes) {
        for row in changes.d.iter().flatten() {
            match self.drivers.iter_mut().find(|d| d.row.0 == row.0) {
                Some(driver) => driver.row = row.clone(),
                None => self.drivers.push(Staged {
                    row: row.clone(),
                    kart: unseen(),
                }),
            }
        }
        for row in changes.k.iter().flatten() {
            self.place(row);
        }
        if let Some(flags) = &changes.f {
            let flag = |&(state, carrier, x, y, z): &FlagRow| Flag {
                state,
                carrier: somebody(carrier),
                x,
                y,
                z,
            };
            self.flags = PerTeam {
                red: flag(&flags[0]),
                blue: flag(&flags[1]),
            };
        }
        if let Some([red, blue]) = changes.s {
            self.score = PerTeam { red, blue };
        }
        if let Some((phase, match_ms, started_at)) = changes.m {
            (self.phase, self.match_ms, self.started_at) = (phase, match_ms, started_at);
        }
        if let Some(active) = &changes.b {
            assert_eq!(active.len(), self.boxes.len(), "a box for every box spot");
            for (found, state) in self.boxes.iter_mut().zip(active.chars()) {
                found.active = state == '1';
            }
        }
        if let Some(shots) = &changes.x {
            let shot = |&(id, side, stuck, x, z, vx, vz): &ShotRow| Shot {
                id,
                team: team(side),
                stuck: stuck != 0,
                x,
                z,
                vx,
                vz,
            };
            self.shots = shots.iter().map(shot).collect();
        }
        let hazards = |rows: &Vec<HazardRow>| {
            let hazard = |&(side, x, z): &HazardRow| Hazard {
                team: team(side),
                x,
                z,
            };
            rows.iter().map(hazard).collect()
        };
        if let Some(rows) = &changes.n {
            self.mines = hazards(rows);
        }
        if let Some(rows) = &changes.g {
            self.sentries = hazards(rows);
        }
        let zones = |rows: &Vec<ZoneRow>| {
            let zone = |&(side, x, z, radius): &ZoneRow| Zone {
                team: team(side),
                x,
                z,
                radius,
            };
            rows.iter().map(zone).collect()
        };
        if let Some(rows) = &changes.a {
            self.strikes = zones(rows);
        }
        if let Some(rows) = &changes.h {
            self.fires = zones(rows);
        }
    }

    /// Puts one kart where its row says.
    fn place(&mut self, row: &KartRow) {
        let id = row[0] as DriverId;
        let driver = self.drivers.iter_mut().find(|d| d.row.0 == id);
        let driver = driver.unwrap_or_else(|| panic!("a kart for driver {id}, who is not here"));
        let own = |i: usize| row.get(i).copied().unwrap_or(f64::NAN);
        driver.kart = Kart {
            vx: row[5],
            vz: row[6],
            speed: own(7),
            pitch: own(8),
            grounded: own(9) == 1.0,
            ..Kart::new(row[1], row[2], row[3], row[4])
        };
    }

    /// Shows exactly the karts a call looked at in JavaScript. All others are [`unseen`].
    pub fn show(&mut self, karts: &[KartRow]) {
        for driver in &mut self.drivers {
            driver.kart = unseen();
        }
        for row in karts {
            self.place(row);
        }
    }

    /// The side a driver is on.
    pub fn team_of(&self, id: DriverId) -> Team {
        self.driver(id)
            .unwrap_or_else(|| panic!("driver {id} is not here"))
            .team
    }

    /// The drivers the rows mark as bots, in order.
    pub fn bots(&self) -> Vec<(DriverId, Team)> {
        let bots = self.drivers.iter().filter(|d| d.row.16 != 0);
        bots.map(|d| (d.row.0, team(d.row.1))).collect()
    }
}

impl World for Stage {
    fn drivers(&self) -> impl Iterator<Item = Driver<'_>> {
        self.drivers.iter().map(|Staged { row, kart }| Driver {
            id: row.0,
            team: team(row.1),
            alive: row.2 != 0,
            kart,
            hp: row.3,
            weapon: row.4,
            running: row.5,
            charging: row.6 != 0,
            carrying: row.7 != 0,
            cooldown_until: row.8,
            shield_until: row.9,
            frozen_until: row.10,
            kills: row.11,
            deaths: row.12,
            captures: row.13,
            killed_by: somebody(row.14),
            last_attacker: somebody(row.15),
        })
    }

    fn flag(&self, team: Team) -> Flag {
        self.flags[team]
    }

    fn score(&self, team: Team) -> u32 {
        self.score[team]
    }

    fn phase(&self) -> Phase {
        self.phase
    }

    fn match_ms(&self) -> f64 {
        self.match_ms
    }

    fn started_at(&self) -> f64 {
        self.started_at
    }

    fn boxes(&self) -> impl Iterator<Item = LootBox> {
        self.boxes.iter().copied()
    }

    fn shots(&self) -> impl Iterator<Item = Shot> {
        self.shots.iter().copied()
    }

    fn mines(&self) -> impl Iterator<Item = Hazard> {
        self.mines.iter().copied()
    }

    fn sentries(&self) -> impl Iterator<Item = Hazard> {
        self.sentries.iter().copied()
    }

    fn strikes(&self) -> impl Iterator<Item = Hazard> {
        self.strikes.iter().map(|strike| Hazard {
            team: strike.team,
            x: strike.x,
            z: strike.z,
        })
    }

    fn strike_zones(&self) -> impl Iterator<Item = Zone> {
        self.strikes.iter().copied()
    }

    fn fires(&self) -> impl Iterator<Item = Zone> {
        self.fires.iter().copied()
    }
}
