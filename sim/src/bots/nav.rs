//! The bots' road map of an arena: its waypoints, the links between them and the ways
//! along them. `ROUTE`, `closest`, `travel`, `nearestWp` and `findPath` of
//! `server/bots.js`.
//!
//! The JavaScript works its tables out once, when the module is loaded, for the one arena
//! a process plays. Here a [`Nav`] is made once for each arena, the first time a game on
//! it asks, and every game on that arena shares it.

use std::cmp::Ordering;
use std::collections::{HashSet, VecDeque};
use std::sync::LazyLock;

use crate::arena::{Arena, Crossing};
use crate::js;
use crate::team::{PerTeam, Team};

use super::hideouts::{self, Hideout};
use super::place::{Point, gap};
use super::sight::line_clear;

/// A lane, by its place among the arena's lanes. Each bot prefers one, so a team spreads
/// out over the roads.
pub type Lane = usize;

/// A road a kart can take from one waypoint.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Link {
    /// The waypoint it leads to.
    to: usize,
    /// How long it is.
    length: f64,
    /// The lane it belongs to. None for a link every lane shares.
    lane: Option<Lane>,
}

/// A road of another lane counts as this much longer than it is.
const OFF_LANE: f64 = 1.9;
/// The closest waypoints a kart tries to reach in a straight line: `nearestWp`.
const NEAREST_TRIED: usize = 5;

/// An arena as the bots know it.
#[derive(Debug)]
pub struct Nav {
    arena: &'static Arena,
    /// The waypoints, in the arena's order.
    points: Vec<Point>,
    /// The roads from each waypoint.
    links: Vec<Vec<Link>>,
    /// The links that go off an edge, as `(from, to)`.
    drops: HashSet<(usize, usize)>,
    /// The names of the lanes, in the order the arena's links first mention them.
    lanes: Vec<String>,
    /// The shortest way from each waypoint to each other, `f64::INFINITY` for none.
    routes: Vec<Vec<f64>>,
    /// Where each team lies in wait.
    hideouts: PerTeam<Vec<Hideout>>,
}

static SHOWDOWN: LazyLock<Nav> = LazyLock::new(|| Nav::survey(Arena::showdown()));
static STORMSPIRE: LazyLock<Nav> = LazyLock::new(|| Nav::survey(Arena::stormspire()));

impl Nav {
    /// The map of an arena, drawn the first time it is asked for. The crate has two
    /// arenas, and anything that is not Stormspire Isles is Showdown, as in
    /// [`Arena::selected`].
    pub fn of(arena: &Arena) -> &'static Nav {
        if arena.name == Arena::stormspire().name {
            &STORMSPIRE
        } else {
            &SHOWDOWN
        }
    }

    fn survey(arena: &'static Arena) -> Nav {
        let points: Vec<Point> = arena.waypoints.iter().map(Point::from).collect();
        let mut lanes: Vec<String> = Vec::new();
        let mut links = vec![Vec::new(); points.len()];
        let mut drops = HashSet::new();
        for edge in &arena.waypoint_edges {
            let lane = (!edge.lane.is_empty()).then(|| {
                let known = lanes.iter().position(|name| *name == edge.lane);
                known.unwrap_or_else(|| {
                    lanes.push(edge.lane.clone());
                    lanes.len() - 1
                })
            });
            let length = gap(&points[edge.a], &points[edge.b]);
            let link = |to| Link { to, length, lane };
            links[edge.a].push(link(edge.b));
            if edge.crossing == Some(Crossing::Drop) {
                drops.insert((edge.a, edge.b));
            } else {
                links[edge.b].push(link(edge.a));
            }
        }
        let routes = (0..points.len())
            .map(|from| shortest_ways(&links, from))
            .collect();
        let mut nav = Nav {
            arena,
            points,
            links,
            drops,
            lanes,
            routes,
            hideouts: PerTeam {
                red: Vec::new(),
                blue: Vec::new(),
            },
        };
        nav.hideouts = PerTeam {
            red: hideouts::scout(&nav, Team::Red),
            blue: hideouts::scout(&nav, Team::Blue),
        };
        nav
    }

    /// The arena this is a map of.
    pub fn arena(&self) -> &'static Arena {
        self.arena
    }

    /// The waypoints: `waypoints`.
    pub fn points(&self) -> &[Point] {
        &self.points
    }

    /// The names of the lanes: `LANES`.
    pub fn lanes(&self) -> &[String] {
        &self.lanes
    }

    /// `LANES[index % LANES.length]`: the lane a number stands for. Nothing in an arena
    /// without lanes.
    pub fn lane(&self, index: usize) -> Option<Lane> {
        (!self.lanes.is_empty()).then(|| index % self.lanes.len())
    }

    /// Where a team lies in wait: `hideouts(team)`.
    pub fn hideouts(&self, team: Team) -> &[Hideout] {
        &self.hideouts[team]
    }

    /// Whether the link between two waypoints goes off an edge and cannot be driven back.
    pub fn is_drop(&self, from: usize, to: usize) -> bool {
        self.drops.contains(&(from, to))
    }

    /// The shortest driving distance between two waypoints: `ROUTE[from][to]`.
    /// A one-way drop keeps its direction.
    pub fn route(&self, from: usize, to: usize) -> f64 {
        self.routes[from][to]
    }

    /// How far a waypoint is from a point, with height counted four times over so that a
    /// waypoint on another floor is far away.
    fn remoteness(w: &Point, p: Point) -> f64 {
        let (dx, dz, dy) = (w.x - p.x, w.z - p.z, (w.y - p.y) * 4.0);
        dx * dx + dz * dz + dy * dy
    }

    /// The waypoint nearest to a point: `closest`. Of two equally near, the first.
    pub fn closest(&self, p: Point) -> usize {
        let (mut best, mut nearest) = (0, f64::INFINITY);
        for (i, w) in self.points.iter().enumerate() {
            let d = Self::remoteness(w, p);
            if d < nearest {
                (best, nearest) = (i, d);
            }
        }
        best
    }

    /// Roughly how far it is to drive from one point to another: `travel`. Good enough to
    /// compare options.
    pub fn travel(&self, a: Point, b: Point) -> f64 {
        let (i, j, straight) = (self.closest(a), self.closest(b), gap(&a, &b));
        if i == j {
            return straight;
        }
        let onto_the_road = (gap(&a, &self.points[i]) + gap(&b, &self.points[j])) * 0.5;
        js::max(straight, self.route(i, j) + onto_the_road)
    }

    /// The waypoint to start a route at: `nearestWp`. With `need_clear`, the nearest of
    /// the closest few that the kart can drive straight to, if there is one.
    pub fn nearest_waypoint(&self, p: Point, need_clear: bool) -> usize {
        let mut order: Vec<(usize, f64)> = (self.points.iter())
            .map(|w| Self::remoteness(w, p))
            .enumerate()
            .collect();
        // Stable, and what cannot be compared counts as equal, as JavaScript's sort does
        // with `a.d - b.d`.
        order.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(Ordering::Equal));
        let reachable = |&&(i, _): &&(usize, f64)| {
            let w = self.points[i];
            line_clear(self.arena, p.x, p.y, p.z, w.x, w.z)
        };
        let clear = need_clear
            .then(|| order.iter().take(NEAREST_TRIED).find(reachable))
            .flatten();
        clear.or(order.first()).map_or(0, |&(i, _)| i)
    }

    /// The waypoints to drive through from one to another: `findPath`.
    ///
    /// A bot with a `lane` finds the roads of other lanes longer than they are. `danger`
    /// is an extra cost for arriving at each waypoint. Where there is no way, the path is
    /// the destination alone.
    pub fn find_path(
        &self,
        from: usize,
        to: usize,
        lane: Option<Lane>,
        danger: Option<&[f64]>,
    ) -> Vec<usize> {
        let n = self.points.len();
        let mut dist = vec![f64::INFINITY; n];
        let mut prev: Vec<Option<usize>> = vec![None; n];
        let mut done = vec![false; n];
        dist[from] = 0.0;
        loop {
            // The nearest waypoint not yet settled, and of equals the first.
            let next = (0..n)
                .filter(|&i| !done[i])
                .reduce(|u, i| if dist[i] < dist[u] { i } else { u });
            let Some(u) = next.filter(|&u| dist[u] != f64::INFINITY && u != to) else {
                break;
            };
            done[u] = true;
            for link in &self.links[u] {
                let off_lane = matches!((link.lane, lane), (Some(l), Some(mine)) if l != mine);
                let cost = link.length * if off_lane { OFF_LANE } else { 1.0 }
                    + danger.map_or(0.0, |danger| danger[link.to]);
                if dist[u] + cost < dist[link.to] {
                    dist[link.to] = dist[u] + cost;
                    prev[link.to] = Some(u);
                }
            }
        }
        let mut path = vec![to];
        let mut u = to;
        while u != from {
            let Some(before) = prev[u] else {
                return vec![to];
            };
            path.push(before);
            u = before;
        }
        path.reverse();
        path
    }
}

/// The shortest way from one waypoint to every other: a row of `ROUTE`.
///
/// The waypoints still to look at wait in a queue, and one whose distance improves joins
/// the end if it is not waiting already. That is the order in which the JavaScript walks
/// its `Set`.
fn shortest_ways(links: &[Vec<Link>], from: usize) -> Vec<f64> {
    let mut row = vec![f64::INFINITY; links.len()];
    let mut waiting = vec![false; links.len()];
    let mut open = VecDeque::from([from]);
    row[from] = 0.0;
    waiting[from] = true;
    while let Some(u) = open.pop_front() {
        waiting[u] = false;
        for link in &links[u] {
            if row[u] + link.length < row[link.to] {
                row[link.to] = row[u] + link.length;
                if !waiting[link.to] {
                    waiting[link.to] = true;
                    open.push_back(link.to);
                }
            }
        }
    }
    row
}

#[cfg(test)]
mod tests {
    use super::*;
    use Team;

    #[test]
    fn each_arena_has_its_own_map() {
        for name in Arena::NAMES {
            let arena = Arena::named(name).unwrap();
            let nav = Nav::of(arena);
            assert_eq!(nav.arena().name, name);
            assert_eq!(nav.points().len(), arena.waypoints.len());
            assert!(!nav.lanes().is_empty());
        }
    }

    #[test]
    fn every_waypoint_can_be_reached_from_a_flag() {
        for name in Arena::NAMES {
            let arena = Arena::named(name).unwrap();
            let nav = Nav::of(arena);
            let home = nav.closest(Point::from(&arena.flag_bases[Team::Red]));
            for to in 0..nav.points().len() {
                assert!(nav.route(home, to).is_finite(), "{name}: waypoint {to}");
                let path = nav.find_path(home, to, None, None);
                assert_eq!((path[0], path[path.len() - 1]), (home, to));
            }
        }
    }

    #[test]
    fn a_drop_is_driven_one_way_only() {
        let nav = Nav::of(Arena::showdown());
        let (from, to) = *nav.drops.iter().next().unwrap();
        assert!(nav.is_drop(from, to) && !nav.is_drop(to, from));
        assert!(nav.route(from, to) < nav.route(to, from));
    }

    #[test]
    fn a_bot_keeps_to_its_lane() {
        let arena = Arena::showdown();
        let nav = Nav::of(arena);
        let ends = Team::ALL.map(|team| nav.closest(Point::from(&arena.flag_bases[team])));
        let ways: HashSet<Vec<usize>> = (0..nav.lanes().len())
            .map(|lane| nav.find_path(ends[0], ends[1], Some(lane), None))
            .collect();
        assert!(ways.len() > 1);
    }
}
