//! Straight lines through the arena: can a kart drive along one, can a shot fly along
//! one. `lineClear` and `clearShot` of `server/bots.js`.
//!
//! Both walk the line a unit at a time and ask the arena at each sample. Nothing but
//! sums, products and comparisons is involved, so they answer exactly as the JavaScript
//! does: `tests/bots.rs` replays thousands of recorded lines.

use crate::arena::Arena;
use crate::js;

use super::place::Point;

/// The deepest step down a bot drives over without calling it a fall. The lip between a
/// home deck and its flag is 1.22.
const DROP: f64 = 1.35;
/// Half the width of the lane a kart needs, a little inside its wheels.
const SIDE: f64 = 1.1;

/// Can a kart drive straight from `(x0, y0, z0)` to `(x1, z1)` without falling or hitting
/// a wall? `lineClear`.
pub fn line_clear(arena: &Arena, x0: f64, y0: f64, z0: f64, x1: f64, z1: f64) -> bool {
    let surfaces = &arena.surfaces;
    let (dx, dz) = (x1 - x0, z1 - z0);
    let d = js::hypot(dx, dz);
    if d < 0.01 {
        return true;
    }
    let (px, pz) = (-dz / d, dx / d);
    let n = d.ceil();
    let falls = |ground: f64, y: f64| ground == f64::NEG_INFINITY || ground < y - DROP;
    // `since` counts the samples since rolling off a lip, which the tail is still clearing.
    let (mut y, mut lip, mut since) = (y0, y0, 2);
    let mut i = 1.0;
    while i <= n {
        let t = i / n;
        let (x, z) = (x0 + dx * t, z0 + dz * t);
        let g = surfaces.ground_at(x, z, y);
        if falls(g, y) {
            return false;
        }
        for o in [-SIDE, SIDE] {
            if falls(surfaces.ground_at(x + px * o, z + pz * o, y), y) {
                return false;
            }
        }
        if g < y - 0.7 {
            lip = y;
            since = 0;
        }
        let level = if since < 2 { lip } else { g };
        since += 1;
        if surfaces.blocked(x, z, level, None) {
            return false;
        }
        y = g;
        i += 1.0;
    }
    true
}

/// Is there nothing solid between two points, a unit above the ground at the first?
/// `clearShot`: what a driver can see, and what a shot can reach.
pub fn clear_shot(arena: &Arena, a: Point, b: Point) -> bool {
    let n = js::hypot3(b.x - a.x, b.y - a.y, b.z - a.z).ceil();
    let mut i = 1.0;
    while i < n {
        let t = i / n;
        if arena.surfaces.solid_at(
            a.x + (b.x - a.x) * t,
            a.y + 1.0 + (b.y - a.y) * t,
            a.z + (b.z - a.z) * t,
        ) {
            return false;
        }
        i += 1.0;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::team::Team;

    /// `tests/bots.test.js`: the way from a spawn to its own flag is open to bots.
    #[test]
    fn the_way_from_a_spawn_to_its_own_flag_is_open() {
        let arena = Arena::selected(None);
        for team in Team::ALL {
            let spawns = &arena.spawns[team];
            let s = spawns
                .iter()
                .fold(&spawns[0], |a, b| if b.z.abs() < a.z.abs() { b } else { a });
            let f = arena.flag_bases[team];
            let from = f.x + (s.x - f.x) * 0.9;
            assert!(
                line_clear(arena, from, s.y, 0.0, f.x + js::sign(s.x) * 4.0, 0.0),
                "{team:?}"
            );
        }
    }

    #[test]
    fn a_line_into_the_void_is_not_clear() {
        let arena = Arena::showdown();
        let base = arena.flag_bases.red;
        assert!(!line_clear(arena, base.x, base.y, base.z, base.x, 4000.0));
        assert!(line_clear(arena, base.x, base.y, base.z, base.x, base.z));
    }
}
