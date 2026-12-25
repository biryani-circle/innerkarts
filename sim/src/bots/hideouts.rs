//! Places to lie in wait: `hideouts` of `server/bots.js`.
//!
//! A hideout is tucked beside cover and has a clear shot at a road the enemy uses to
//! reach the base. They are worked out from the map itself, once for each team of each
//! arena, when the arena's [`Nav`] is drawn.

use std::cmp::Ordering;

use crate::js;
use crate::team::Team;

use super::nav::Nav;
use super::place::{Point, gap, placed, steps};
use super::sight::{clear_shot, line_clear};

/// The headings tried around a waypoint and around a spot stop short of this: twelve of
/// them, [`TURN_STEP`] apart. The JavaScript's 6.28, which is not quite a full turn.
#[allow(clippy::approx_constant)]
const TURN: f64 = 6.28;
/// See [`TURN`].
const TURN_STEP: f64 = 0.524;
/// How far from a waypoint a spot may lie.
const OFFSETS: [f64; 2] = [6.0, 11.0];
/// A team keeps this many spots near its base and as many further out.
const KEPT: usize = 8;
/// Spots are at least this far from each other.
const APART: f64 = 12.0;
/// A spot this close to the home flag guards it.
const HOME_RANGE: f64 = 45.0;

/// Somewhere to park and watch a road.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hideout {
    /// Where to park.
    pub x: f64,
    /// See [`Hideout::x`].
    pub y: f64,
    /// See [`Hideout::x`].
    pub z: f64,
    /// The heading to park at: toward the busiest road in view.
    pub face: f64,
    /// How good it is: the traffic it sees, less how exposed it stands.
    pub score: f64,
    /// Whether it is close enough to the home flag to guard it.
    pub home: bool,
}

placed!(Hideout => Point);

/// A waypoint on the enemy's way in, and how many of the lanes come through it.
struct Road {
    at: Point,
    traffic: f64,
}

/// The waypoints the enemy passes on its way to this team's flag, in the order its routes
/// first reach them, lane by lane.
fn roads(nav: &Nav, team: Team) -> Vec<Road> {
    let flags = &nav.arena().flag_bases;
    let from = nav.closest(Point::from(&flags[team.other()]));
    let to = nav.closest(Point::from(&flags[team]));
    let mut traffic: Vec<(usize, f64)> = Vec::new();
    for lane in 0..nav.lanes().len() {
        for i in nav.find_path(from, to, Some(lane), None) {
            match traffic.iter_mut().find(|(seen, _)| *seen == i) {
                Some((_, count)) => *count += 1.0,
                None => traffic.push((i, 1.0)),
            }
        }
    }
    let road = |(i, traffic)| Road {
        at: nav.points()[i],
        traffic,
    };
    traffic.into_iter().map(road).collect()
}

/// A point this far from another, in a direction.
fn offset(from: Point, angle: f64, distance: f64) -> Point {
    Point {
        x: from.x + js::sin(angle) * distance,
        y: from.y,
        z: from.z + js::cos(angle) * distance,
    }
}

/// How many of the directions around a spot are open to a shot, or nothing if the spot
/// has no room to turn a kart around.
fn exposure(nav: &Nav, s: Point) -> Option<f64> {
    let surfaces = &nav.arena().surfaces;
    let (mut open, mut room) = (0.0, true);
    for b in steps(TURN, TURN_STEP) {
        let near = offset(s, b, 3.0);
        if (surfaces.ground_at(near.x, near.z, s.y) - s.y).abs() > 1.0 {
            room = false;
        }
        if clear_shot(nav.arena(), s, offset(s, b, 14.0)) {
            open += 1.0;
        }
    }
    room.then_some(open)
}

/// What a spot is worth as a hideout, if it sees a road at all.
fn rate(nav: &Nav, base: Point, roads: &[Road], s: Point) -> Option<Hideout> {
    let open = exposure(nav, s)?;
    let (mut view, mut face, mut top) = (0.0, None, 0.0);
    for road in roads {
        let d = gap(&s, &road.at);
        #[allow(clippy::manual_range_contains)]
        if d < 12.0
            || d > 45.0
            || (road.at.y - s.y).abs() > 2.5
            || !clear_shot(nav.arena(), s, road.at)
        {
            continue;
        }
        view += road.traffic;
        if road.traffic / d > top {
            top = road.traffic / d;
            face = Some(js::atan2(road.at.x - s.x, road.at.z - s.z));
        }
    }
    Some(Hideout {
        x: s.x,
        y: s.y,
        z: s.z,
        face: face?,
        score: js::min(view, 6.0) - open * 0.7,
        home: gap(&s, &base) < HOME_RANGE,
    })
}

/// Every spot beside a waypoint on this team's side that would do, in the order found.
fn candidates(nav: &Nav, team: Team) -> Vec<Hideout> {
    let arena = nav.arena();
    let base = Point::from(&arena.flag_bases[team]);
    let roads = roads(nav, team);
    let mut found = Vec::new();
    for w in nav.points() {
        // Stay out of the enemy half.
        if w.x * base.x < 0.0 && w.x.abs() > 30.0 {
            continue;
        }
        for a in steps(TURN, TURN_STEP) {
            for r in OFFSETS {
                let mut s = offset(*w, a, r);
                s.y = arena.surfaces.ground_at(s.x, s.z, w.y);
                if (s.y - w.y).abs() > 0.5
                    || arena.surfaces.blocked(s.x, s.z, s.y, None)
                    || !line_clear(arena, w.x, w.y, w.z, s.x, s.z)
                {
                    continue;
                }
                found.extend(rate(nav, base, &roads, s));
            }
        }
    }
    found
}

/// The hideouts of a team: the best few near its flag, then the best few further out,
/// none close to another.
pub(super) fn scout(nav: &Nav, team: Team) -> Vec<Hideout> {
    let found = candidates(nav, team);
    let mut out: Vec<Hideout> = Vec::new();
    for home in [true, false] {
        let mut ranked: Vec<&Hideout> = found.iter().filter(|f| f.home == home).collect();
        // Best first. The sort is stable, so equals stay in the order found.
        ranked.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(Ordering::Equal));
        for s in ranked {
            if out.iter().filter(|o| o.home == home).count() >= KEPT {
                break;
            }
            if out.iter().all(|o| gap(o, s) > APART) {
                out.push(*s);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::arena::Arena;

    /// `tests/bots.test.js`: hiding places are safe to park on and some cover the home flag.
    #[test]
    fn hiding_places_are_safe_to_park_on_and_some_cover_the_home_flag() {
        for name in Arena::NAMES {
            let arena = Arena::named(name).unwrap();
            for team in Team::ALL {
                let spots = Nav::of(arena).hideouts(team);
                assert!(
                    spots.iter().any(|s| s.home) && spots.len() >= 4,
                    "{name} {team:?}"
                );
                for s in spots {
                    let ground = arena.surfaces.ground_at(s.x, s.z, s.y);
                    assert!((ground - s.y).abs() < 0.1);
                    assert!(!arena.surfaces.blocked(s.x, s.z, s.y, None));
                    assert!(s.face.is_finite());
                }
            }
        }
    }
}
