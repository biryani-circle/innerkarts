//! The rule tables of `shared/*.js`, typed.
//!
//! `tools/export-rules.mjs` writes them to `data/rules.json` and this module reads that file
//! once. Every struct refuses fields it does not know, so a rule added in JavaScript cannot
//! be exported and then quietly ignored here: the tests fail until it has a place.
//!
//! Field names follow the JavaScript, in Rust's spelling: `MAX_HP` is `max_hp` and
//! `fromBody` is `from_body`. The comments in `shared/` say what each value means and why it
//! has the size it has. They are not repeated here.
#![allow(missing_docs)]

use std::sync::LazyLock;

use serde::Deserialize;

use crate::net::Net;
use crate::table::Table;
use crate::team::Team;

/// Everything exported from `shared/` that is the same in every arena, one field per file.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rules {
    pub net: Net,
    pub physics: Physics,
    pub surfaces: KartSize,
    pub map: MapRules,
    pub weapons: Weapons,
    pub ctf: Ctf,
    pub garage: Garage,
    pub setup: Setup,
}

/// The rules this build was exported with.
///
/// # Panics
/// If `data/rules.json` does not fit these types. The file is part of the build and the
/// tests read it, so that is a stale export and never something a player can cause.
pub fn rules() -> &'static Rules {
    static RULES: LazyLock<Rules> = LazyLock::new(|| {
        serde_json::from_str(include_str!("../data/rules.json"))
            .expect("sim/data/rules.json does not match rules.rs: run `node tools/export-rules.mjs`, then update the types")
    });
    &RULES
}

/// The exported constants of `shared/physics.js`. Those it keeps to itself are ported by
/// hand along with the functions that use them.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "SCREAMING_SNAKE_CASE")]
pub struct Physics {
    pub max_speed: f64,
    pub acceleration: f64,
    pub boost_speed: f64,
    pub reverse_speed: f64,
    pub spiky_multiplier: f64,
    pub star_multiplier: f64,
    pub gravity: f64,
    pub jump_vy: f64,
    pub jump_speed: f64,
    pub balance: f64,
}

/// The exported constants of `shared/surfaces.js`. [`crate::surfaces`] has them as
/// constants of its own and a test keeps the two equal.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "SCREAMING_SNAKE_CASE")]
pub struct KartSize {
    pub kart_radius: f64,
    pub kart_reach: f64,
    pub kart_height: f64,
    pub step: f64,
}

/// What `shared/map.js` exports that is not the arena itself.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "SCREAMING_SNAKE_CASE")]
pub struct MapRules {
    pub kill_y: f64,
    pub teams: [Team; 2],
}

// ---------- weapons ----------

/// A pickup. The order is that of `WEAPON_LIST`, so `weapon as usize` is its number in a
/// snapshot. A test fails if the JavaScript reorders them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Weapon {
    Heavy,
    Rocket,
    Frost,
    Burst,
    Minigun,
    Mine,
    Orbit,
    Sticky,
    Cannon,
    Shield,
    Decoy,
    Sentry,
    Airstrike,
    Slash,
}

/// Something in flight. The order is that of `PROJ_KINDS`, its number in a snapshot.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProjKind {
    Bullet,
    Rocket,
    Heavy,
    Frost,
    Shell,
    Sticky,
    Sentry,
    Airstrike,
}

/// How a weapon is fired: at once, as a sequence over time, or thrown after holding.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Family {
    Shot,
    Seq,
    Lob,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct WeaponSpec {
    pub family: Family,
    pub count: u32,
    pub label: String,
    pub unit: String,
    #[serde(default)]
    pub secret: bool,
    pub auto_at: Option<f64>,
    pub weight: f64,
    pub tier: usize,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Tier {
    pub name: String,
    pub weight: f64,
    pub items: Vec<Weapon>,
}

/// A `[distance, damage]` point of a blast's falloff.
pub type DamageAt = [f64; 2];

/// What an explosion does around itself: the part of a table entry that `blastDamage` and
/// the server's `explode` read. Projectiles, mines, wrecks and airstrikes all carry one.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Blast {
    pub dmg: f64,
    pub blast: f64,
    pub splash: Option<DamageAt>,
    pub rings: Option<Vec<DamageAt>>,
    pub falloff: Option<Vec<DamageAt>>,
    #[serde(default)]
    pub from_body: bool,
    #[serde(default)]
    pub wreck: bool,
    pub tall: Option<f64>,
    pub kick: Option<f64>,
    #[serde(default)]
    pub silent: bool,
}

/// An entry of `PROJ`. Only straight shots have a `speed`: a throw gets its from the charge.
#[derive(Clone, Debug, Deserialize)]
#[serde(from = "ProjectileEntry")]
pub struct Projectile {
    pub speed: Option<f64>,
    pub grav: f64,
    pub life: f64,
    pub r: f64,
    pub freeze: Option<f64>,
    pub stick: bool,
    pub through: bool,
    pub blast: Blast,
}

/// `MINE`: a blast, and how close a kart has to come.
#[derive(Clone, Debug, Deserialize)]
#[serde(from = "MineEntry")]
pub struct Mine {
    pub r: f64,
    pub blast: Blast,
}

/// `STRIKE`: where and when an Airstrike's rockets fall, and the blast of each.
#[derive(Clone, Debug, Deserialize)]
#[serde(from = "StrikeEntry")]
pub struct Strike {
    pub radius: f64,
    pub delay_ms: f64,
    pub ms: f64,
    pub rockets: u32,
    pub fall_ms: f64,
    pub blast: Blast,
}

// The JavaScript keeps a blast's fields next to the others in one object. These read an
// entry as it is written, still refusing fields nobody knows, and the `From` below each
// sorts the blast's fields into a `Blast`.

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ProjectileEntry {
    speed: Option<f64>,
    grav: f64,
    life: f64,
    r: f64,
    freeze: Option<f64>,
    #[serde(default)]
    stick: bool,
    #[serde(default)]
    through: bool,
    dmg: f64,
    blast: f64,
    splash: Option<DamageAt>,
    rings: Option<Vec<DamageAt>>,
    falloff: Option<Vec<DamageAt>>,
    #[serde(default)]
    from_body: bool,
    #[serde(default)]
    wreck: bool,
    tall: Option<f64>,
}

impl From<ProjectileEntry> for Projectile {
    fn from(e: ProjectileEntry) -> Self {
        Projectile {
            speed: e.speed,
            grav: e.grav,
            life: e.life,
            r: e.r,
            freeze: e.freeze,
            stick: e.stick,
            through: e.through,
            blast: Blast {
                dmg: e.dmg,
                blast: e.blast,
                splash: e.splash,
                rings: e.rings,
                falloff: e.falloff,
                from_body: e.from_body,
                wreck: e.wreck,
                tall: e.tall,
                ..Blast::default()
            },
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MineEntry {
    dmg: f64,
    splash: DamageAt,
    blast: f64,
    r: f64,
}

impl From<MineEntry> for Mine {
    fn from(e: MineEntry) -> Self {
        let blast = Blast {
            dmg: e.dmg,
            blast: e.blast,
            splash: Some(e.splash),
            ..Blast::default()
        };
        Mine { r: e.r, blast }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct StrikeEntry {
    radius: f64,
    delay_ms: f64,
    ms: f64,
    rockets: u32,
    fall_ms: f64,
    dmg: f64,
    blast: f64,
    rings: Vec<DamageAt>,
    from_body: bool,
    kick: f64,
    silent: bool,
}

impl From<StrikeEntry> for Strike {
    fn from(e: StrikeEntry) -> Self {
        Strike {
            radius: e.radius,
            delay_ms: e.delay_ms,
            ms: e.ms,
            rockets: e.rockets,
            fall_ms: e.fall_ms,
            blast: Blast {
                dmg: e.dmg,
                blast: e.blast,
                rings: Some(e.rings),
                from_body: e.from_body,
                kick: Some(e.kick),
                silent: e.silent,
                ..Blast::default()
            },
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Gun {
    pub rate: f64,
    pub range: f64,
    pub power: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Sentry {
    pub life_ms: f64,
    pub start_ms: f64,
    pub height: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Seq {
    pub burst_gap: f64,
    pub minigun_startup: f64,
    pub mine_gap: f64,
    pub orbit_ms: f64,
    pub orbit_balls: u32,
    pub orbit_radius: f64,
    pub orbit_spin: f64,
    pub cannon_balls: u32,
    pub cannon_gap: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Slash {
    pub range: f64,
    pub away_ms: f64,
    pub steps: u32,
    pub half: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Sticky {
    pub quiet_ms: f64,
    pub fuse_ms: f64,
    pub arm_ms: f64,
    pub near: f64,
    pub reach: f64,
}

/// The data of `shared/weapons.js`.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "SCREAMING_SNAKE_CASE")]
pub struct Weapons {
    pub weapons: Table<Weapon, WeaponSpec>,
    pub weapon_list: Vec<Weapon>,
    pub tiers: Vec<Tier>,
    pub proj: Table<ProjKind, Projectile>,
    pub proj_kinds: Vec<ProjKind>,
    pub max_hp: f64,
    pub lob_gravity: f64,
    pub kart_length: f64,
    pub charge_full: f64,
    pub view_delay_ms: f64,
    pub max_view_delay_ms: f64,
    pub max_catch_up_ms: f64,
    pub trap_arm_ms: f64,
    pub mine: Mine,
    pub decoy: Blast,
    pub wreck: Blast,
    pub sticky: Sticky,
    pub gun: Gun,
    pub sentry: Sentry,
    pub strike: Strike,
    pub slash: Slash,
    pub seq: Seq,
}

impl Weapons {
    /// `WEAPONS[weapon]`.
    ///
    /// # Panics
    /// If the export has no entry for a weapon, which the tests rule out.
    pub fn spec(&self, weapon: Weapon) -> &WeaponSpec {
        self.weapons
            .get(&weapon)
            .expect("every weapon has an entry in WEAPONS")
    }

    /// `PROJ[kind]`.
    ///
    /// # Panics
    /// If the export has no entry for a kind, which the tests rule out.
    pub fn projectile(&self, kind: ProjKind) -> &Projectile {
        self.proj
            .get(&kind)
            .expect("every kind has an entry in PROJ")
    }
}

// ---------- capture the flag ----------

/// Where a flag is. Its place in `FLAG_STATES` is its number in a snapshot.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FlagState {
    Home,
    Carried,
    Dropped,
    Returning,
    Resetting,
}

/// The stage of a match. Its place in `PHASES` is its number in a snapshot.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Waiting,
    Countdown,
    Playing,
    Overtime,
    Ended,
}

/// The data of `shared/ctf.js`. The two radii that depend on the arena are in
/// [`crate::arena::Arena::ctf`].
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "SCREAMING_SNAKE_CASE")]
pub struct Ctf {
    pub flag_states: Vec<FlagState>,
    /// `HOME: 0` and so on: the numbers of [`Ctf::flag_states`] by name.
    pub flag: Table<String, usize>,
    pub flag_moves: Table<FlagState, Vec<FlagState>>,
    pub phases: Vec<Phase>,
    pub phase_moves: Table<Phase, Vec<Phase>>,
    pub touch_radius: f64,
    pub touch_height: f64,
    pub return_ms: f64,
}

// ---------- garage and game setup ----------

/// A kart's parts by slot, as far as a preset names them. The rest are the default.
pub type Look = Table<String, String>;

/// The data of `shared/garage.js`.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "SCREAMING_SNAKE_CASE")]
pub struct Garage {
    /// The choices for each slot. The first of each list is the default.
    pub parts: Table<String, Vec<String>>,
    pub presets: Table<String, Look>,
    pub preset_groups: Table<String, Table<String, Look>>,
    /// A sign and what it says.
    pub emotes: Vec<(String, String)>,
    pub emote_keys: Vec<String>,
    pub emote_ms: f64,
    pub decal_size: u32,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Limit {
    pub min: f64,
    pub max: f64,
    pub start: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Limits {
    pub bots: Limit,
    pub captures: Limit,
    pub minutes: Limit,
}

/// The data of `shared/setup.js`.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "SCREAMING_SNAKE_CASE")]
pub struct Setup {
    pub levels: Vec<String>,
    pub limits: Limits,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weapons_are_numbered_as_in_javascript() {
        let weapons = &rules().weapons;
        assert_eq!(
            weapons.weapons.keys().copied().collect::<Vec<_>>(),
            weapons.weapon_list
        );
        for (index, weapon) in weapons.weapon_list.iter().enumerate() {
            assert_eq!(*weapon as usize, index, "{weapon:?} moved in WEAPON_LIST");
            assert!(weapons.spec(*weapon).count > 0);
        }
        assert_eq!(weapons.weapon_list.len(), Weapon::Slash as usize + 1);
    }

    #[test]
    fn projectiles_are_numbered_as_in_javascript() {
        let weapons = &rules().weapons;
        assert_eq!(
            weapons.proj.keys().copied().collect::<Vec<_>>(),
            weapons.proj_kinds
        );
        for (index, kind) in weapons.proj_kinds.iter().enumerate() {
            assert_eq!(*kind as usize, index, "{kind:?} moved in PROJ_KINDS");
            assert!(weapons.projectile(*kind).life > 0.0);
        }
        assert_eq!(weapons.proj_kinds.len(), ProjKind::Airstrike as usize + 1);
    }

    #[test]
    fn every_weapon_is_in_the_tier_it_names() {
        let weapons = &rules().weapons;
        for (weapon, spec) in weapons.weapons.iter() {
            let tier = &weapons.tiers[spec.tier];
            assert!(tier.items.contains(weapon));
            assert_eq!(tier.weight, spec.weight);
        }
    }

    #[test]
    fn a_blast_keeps_the_fields_of_its_entry() {
        let weapons = &rules().weapons;
        let nuke = weapons.projectile(ProjKind::Heavy);
        assert!(nuke.blast.wreck && nuke.blast.from_body && nuke.blast.falloff.is_some());
        assert_eq!(nuke.blast.blast, 13.02);
        assert!(weapons.projectile(ProjKind::Shell).speed.is_none());
        assert_eq!(weapons.strike.blast.kick, Some(4.0));
        assert_eq!(weapons.mine.blast.splash, Some([40.0, 20.0]));
    }

    #[test]
    fn flags_and_phases_are_numbered_as_in_javascript() {
        let ctf = &rules().ctf;
        for (index, state) in ctf.flag_states.iter().enumerate() {
            assert_eq!(*state as usize, index);
        }
        for (index, phase) in ctf.phases.iter().enumerate() {
            assert_eq!(*phase as usize, index);
        }
        assert_eq!(
            ctf.flag.get(&"RESETTING".to_string()),
            Some(&(FlagState::Resetting as usize))
        );
        assert_eq!(ctf.flag_moves.len(), ctf.flag_states.len());
        assert_eq!(ctf.phase_moves.len(), ctf.phases.len());
    }

    #[test]
    fn the_garage_keeps_its_order() {
        let garage = &rules().garage;
        assert_eq!(
            garage.presets.keys().next().map(String::as_str),
            Some("Classic")
        );
        assert_eq!(garage.parts.keys().next().map(String::as_str), Some("hat"));
        assert_eq!(garage.emotes.len(), garage.emote_keys.len());
        let grouped: usize = garage.preset_groups.values().map(Table::len).sum();
        assert_eq!(grouped, garage.presets.len());
    }

    #[test]
    fn teams_are_listed_red_first() {
        assert_eq!(rules().map.teams, Team::ALL);
    }
}
