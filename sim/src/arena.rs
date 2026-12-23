//! The two arenas, as `shared/map.js` hands them to the rest of the game.
//!
//! `shared/showdown.js` and `shared/stormspire.js` build them and
//! `tools/export-rules.mjs` writes what they built to `data/<arena>.json`. Both files are
//! part of this crate, and the server picks one by name when it starts.
//!
//! Lists keep the order the JavaScript built them in. That order is behaviour: spawns are
//! handed out from the front, and bots know waypoints by their place in the list.

use std::sync::LazyLock;

use serde::Deserialize;

use crate::rules::rules;
use crate::solid::Solid;
use crate::surfaces::Surfaces;
use crate::team::PerTeam;

/// The edges of the arena on the ground.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Bounds {
    /// The smallest x.
    pub x0: f64,
    /// The largest x.
    pub x1: f64,
    /// The smallest z.
    pub z0: f64,
    /// The largest z.
    pub z1: f64,
}

/// A place on the ground: a flag's base or where a loot box hovers.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Spot {
    /// Position on the ground.
    pub x: f64,
    /// See [`Spot::x`].
    pub z: f64,
    /// The height of the ground there.
    pub y: f64,
}

/// Where a kart starts, and which way it faces.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Spawn {
    /// Position on the ground.
    pub x: f64,
    /// See [`Spawn::x`].
    pub z: f64,
    /// The height of the ground there.
    pub y: f64,
    /// The heading in radians.
    pub yaw: f64,
}

/// What a pad does to a kart that drives over it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PadKind {
    /// Speeds it up.
    Boost,
    /// Throws it across the void in the pad's direction.
    Jump,
}

/// A disc on the ground that boosts or launches.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pad {
    /// The middle of the disc.
    pub x: f64,
    /// See [`Pad::x`].
    pub z: f64,
    /// The height of the ground it lies on.
    pub y: f64,
    /// What it does. `type` in the JavaScript.
    #[serde(rename = "type")]
    pub kind: PadKind,
    /// The direction it sends a kart in.
    pub dx: f64,
    /// See [`Pad::dx`].
    pub dz: f64,
    /// Its radius.
    pub r: f64,
}

/// A point bots steer for.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Waypoint {
    /// What the arena calls it, for example "red gate".
    pub name: String,
    /// Position on the ground.
    pub x: f64,
    /// See [`Waypoint::x`].
    pub z: f64,
    /// The height of the ground there.
    pub y: f64,
}

/// How a link between two waypoints may be driven.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Crossing {
    /// Off an edge: from the first waypoint to the second only.
    Drop,
}

/// A link between two waypoints, written `[a, b, lane]` or `[a, b, lane, "drop"]`.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WaypointEdge {
    /// The place of one end in [`Arena::waypoints`].
    pub a: usize,
    /// The place of the other end.
    pub b: usize,
    /// The route it belongs to, so each bot can prefer one and a team spreads out.
    /// Empty for a link that every route shares.
    pub lane: String,
    /// Set when it cannot be driven both ways.
    #[serde(default)]
    pub crossing: Option<Crossing>,
}

/// The rules of `shared/ctf.js` that depend on the arena.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "SCREAMING_SNAKE_CASE")]
pub struct FlagReach {
    /// How close to its base a flag can be taken.
    pub take_radius: f64,
    /// How close to the home base a carried flag scores.
    pub capture_radius: f64,
}

/// One arena: its pieces and every marked place on it.
#[derive(Clone, Debug)]
pub struct Arena {
    /// `ARENA` of `shared/map.js`: "showdown" or "stormspire".
    pub name: String,
    /// The edges on the ground.
    pub bounds: Bounds,
    /// How close a kart has to come to a flag.
    pub ctf: FlagReach,
    /// The platforms and walls, and the queries on them.
    pub surfaces: Surfaces,
    /// Boost and jump pads.
    pub pads: Vec<Pad>,
    /// Where each team's flag stands.
    pub flag_bases: PerTeam<Spot>,
    /// Where each team's karts start. The first is the middle of the back row.
    pub spawns: PerTeam<Vec<Spawn>>,
    /// Where loot boxes hover.
    pub box_spots: Vec<Spot>,
    /// The points of the bots' map.
    pub waypoints: Vec<Waypoint>,
    /// The links of the bots' map.
    pub waypoint_edges: Vec<WaypointEdge>,
}

/// An arena as its file writes it, under the names of `shared/map.js`.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ArenaFile {
    #[serde(rename = "ARENA")]
    name: String,
    #[serde(rename = "BOUNDS")]
    bounds: Bounds,
    ctf: FlagReach,
    platforms: Vec<Solid>,
    walls: Vec<Solid>,
    pads: Vec<Pad>,
    #[serde(rename = "flagBases")]
    flag_bases: PerTeam<Spot>,
    spawns: PerTeam<Vec<Spawn>>,
    #[serde(rename = "boxSpots")]
    box_spots: Vec<Spot>,
    waypoints: Vec<Waypoint>,
    #[serde(rename = "wpEdges")]
    waypoint_edges: Vec<WaypointEdge>,
}

impl From<ArenaFile> for Arena {
    fn from(file: ArenaFile) -> Self {
        Arena {
            name: file.name,
            bounds: file.bounds,
            ctf: file.ctf,
            surfaces: Surfaces::new(file.platforms, file.walls),
            pads: file.pads,
            flag_bases: file.flag_bases,
            spawns: file.spawns,
            box_spots: file.box_spots,
            waypoints: file.waypoints,
            waypoint_edges: file.waypoint_edges,
        }
    }
}

/// Reads an arena's export. A file that does not fit is a stale export, part of the build
/// and covered by the tests, so it stops the program with the way to repair it.
fn load(name: &str, json: &str) -> Arena {
    match serde_json::from_str::<ArenaFile>(json) {
        Ok(file) => file.into(),
        Err(error) => panic!(
            "sim/data/{name}.json does not match arena.rs ({error}): run `node tools/export-rules.mjs`, then update the types"
        ),
    }
}

static SHOWDOWN: LazyLock<Arena> =
    LazyLock::new(|| load("showdown", include_str!("../data/showdown.json")));
static STORMSPIRE: LazyLock<Arena> =
    LazyLock::new(|| load("stormspire", include_str!("../data/stormspire.json")));

impl Arena {
    /// The names [`Arena::named`] knows.
    pub const NAMES: [&'static str; 2] = ["showdown", "stormspire"];

    /// Showdown, the default.
    pub fn showdown() -> &'static Arena {
        &SHOWDOWN
    }

    /// Stormspire Isles.
    pub fn stormspire() -> &'static Arena {
        &STORMSPIRE
    }

    /// The arena with this name, built on first use.
    pub fn named(name: &str) -> Option<&'static Arena> {
        match name {
            "showdown" => Some(Self::showdown()),
            "stormspire" => Some(Self::stormspire()),
            _ => None,
        }
    }

    /// The arena an `ARENA` setting selects. As in `shared/map.js`, anything but
    /// "stormspire" is Showdown, also no setting at all.
    pub fn selected(setting: Option<&str>) -> &'static Arena {
        setting.and_then(Self::named).unwrap_or_else(Self::showdown)
    }

    /// The pad a kart at this point and height is on: `padAt`.
    pub fn pad_at(&self, x: f64, z: f64, y: f64) -> Option<&Pad> {
        self.pads.iter().find(|p| {
            let (dx, dz) = (x - p.x, z - p.z);
            dx * dx + dz * dz < p.r * p.r && (y - p.y).abs() < 0.6
        })
    }
}

/// Below this height a kart has fallen off the arena: `KILL_Y`.
pub fn kill_y() -> f64 {
    rules().map.kill_y
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::team::Team;

    #[test]
    fn both_arenas_load_under_their_names() {
        for name in Arena::NAMES {
            let arena = Arena::named(name).unwrap();
            assert_eq!(arena.name, name);
            assert!(!arena.surfaces.platforms().is_empty() && !arena.surfaces.walls().is_empty());
            assert!(!arena.box_spots.is_empty() && !arena.waypoints.is_empty());
        }
        assert!(Arena::named("moon").is_none());
    }

    #[test]
    fn anything_else_selects_showdown() {
        assert_eq!(Arena::selected(None).name, "showdown");
        assert_eq!(Arena::selected(Some("Stormspire")).name, "showdown");
        assert_eq!(Arena::selected(Some("stormspire")).name, "stormspire");
    }

    #[test]
    fn marked_places_stand_on_the_ground() {
        for name in Arena::NAMES {
            let arena = Arena::named(name).unwrap();
            for team in Team::ALL {
                let base = arena.flag_bases[team];
                assert_eq!(arena.surfaces.ground_at(base.x, base.z, base.y), base.y);
                for spawn in &arena.spawns[team] {
                    assert_eq!(arena.surfaces.ground_at(spawn.x, spawn.z, spawn.y), spawn.y);
                    assert!(
                        !arena
                            .surfaces
                            .blocked(spawn.x, spawn.z, spawn.y, Some(spawn.yaw))
                    );
                }
            }
            for pad in &arena.pads {
                assert_eq!(arena.pad_at(pad.x, pad.z, pad.y), Some(pad));
            }
        }
    }

    #[test]
    fn waypoint_links_stay_inside_the_list() {
        for name in Arena::NAMES {
            let arena = Arena::named(name).unwrap();
            for edge in &arena.waypoint_edges {
                assert!(edge.a < arena.waypoints.len() && edge.b < arena.waypoints.len());
            }
        }
        let drops = Arena::showdown()
            .waypoint_edges
            .iter()
            .filter(|e| e.crossing == Some(Crossing::Drop));
        assert!(drops.count() > 0);
    }
}
