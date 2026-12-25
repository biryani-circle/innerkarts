//! Lines of sight through the arena: what a gun can see and where a blast can reach.

use crate::arena::Arena;
use crate::js;

/// A blast gets from one level to another only if they are at least this far apart in
/// height (`STOREY`), over a rail this high (`RAIL`) that may hang this far out over the
/// wall (`OVERHANG`).
pub(super) const STOREY: f64 = 3.0;
const RAIL: f64 = 4.0;
const OVERHANG: f64 = 2.0;

/// Clear line between two points, ignoring the last unit so karts touching cover still
/// count: `los`.
pub(super) fn los(arena: &Arena, [ax, ay, az]: [f64; 3], [bx, by, bz]: [f64; 3]) -> bool {
    let d = js::hypot3(bx - ax, by - ay, bz - az);
    let n = d.ceil();
    // Counted in doubles as the JavaScript counts: a distance that is not a number has no
    // steps, and so nothing in the way.
    let mut i = 1.0;
    while i < n {
        let t = i / n;
        if arena
            .surfaces
            .solid_at(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t)
        {
            return false;
        }
        i += 1.0;
    }
    true
}

/// Can a blast get from one level to another around the edge between them? A rail along
/// the edge does not stop it, even one that hangs out over the wall. A floor or roof does:
/// `aroundEdge`. `least` is how far apart in height the two have to be, [`STOREY`] for a
/// blast.
pub(super) fn around_edge(arena: &Arena, from: [f64; 3], to: [f64; 3], least: f64) -> bool {
    // The same way back: always worked out from the lower point up.
    let ([x, y, z], [tx, ty, tz]) = if from[1] > to[1] {
        (to, from)
    } else {
        (from, to)
    };
    if ty - y < least {
        return false;
    }
    let d = match js::hypot(tx - x, tz - z) {
        d if d == 0.0 || d.is_nan() => 1.0,
        d => d,
    };
    let (ox, oz) = ((x - tx) / d * OVERHANG, (z - tz) / d * OVERHANG);
    for (bx, bz) in [(x, z), (x + ox, z + oz)] {
        for top in [ty, ty + RAIL] {
            if los(arena, [x, y, z], [bx, y, bz])
                && los(arena, [bx, y, bz], [bx, top, bz])
                && los(arena, [bx, top, bz], [tx, top, tz])
                && los(arena, [tx, top, tz], [tx, ty, tz])
            {
                return true;
            }
        }
    }
    false
}

/// Does a Lob-Grenuke reach a kart from where it stuck? Past a bump in the ground and
/// around the edge of a platform it does, through a wall, a floor or a roof it does not:
/// `stuckSees`. `k` is where the wheels of the kart are.
pub(super) fn stuck_sees(arena: &Arena, [x, y, z]: [f64; 3], k: [f64; 3]) -> bool {
    los(arena, [x, y, z], [k[0], k[1] + 0.6, k[2]])
        || los(arena, [x, y + 0.5, z], [k[0], k[1] + 0.8, k[2]])
        || around_edge(arena, [x, y, z], [k[0], k[1] + 0.6, k[2]], 0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_point_sees_itself_and_its_neighbour() {
        let arena = Arena::showdown();
        let spawn = arena.spawns.red[0];
        let here = [spawn.x, spawn.y + 0.8, spawn.z];
        assert!(los(arena, here, here));
        assert!(los(arena, here, [spawn.x + 0.5, spawn.y + 0.8, spawn.z]));
        assert!(los(arena, here, [f64::NAN, 0.0, 0.0]));
        assert!(!around_edge(
            arena,
            here,
            [spawn.x, spawn.y + 2.0, spawn.z],
            STOREY
        ));
        assert!(stuck_sees(
            arena,
            [spawn.x, spawn.y + 0.3, spawn.z],
            [spawn.x + 3.0, spawn.y, spawn.z]
        ));
    }
}
