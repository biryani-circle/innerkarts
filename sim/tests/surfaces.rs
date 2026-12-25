//! `innerkarts_sim::surfaces` against `shared/surfaces.js`, in both arenas.
//!
//! Queries that only add, subtract, multiply, divide and compare are held to the JavaScript
//! exactly: those operations give the same double in any language. That is `topAt`,
//! `groundAt`, `solidAt`, `wayOut`, `padAt` and `blocked` without a heading.
//!
//! Where a heading comes in, its sine and cosine do too, and those agree with JavaScript
//! only to within the last bit (see `innerkarts_sim::js`). So the positions that `slideOff`
//! and `separateKart` leave a kart at, the place `touchPoint` finds on its body, and the
//! distance of `bodyDist2`, are compared within 1e-9. `blocked` with a heading, `reverseLedge` and `bodiesTouch` answer yes, no or a fixed
//! height, which cannot be "close": they are compared exactly, and a sample would have to
//! sit within that last bit of a wall for the two to disagree.

mod support;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::js::Num;
use innerkarts_sim::kart::Kart;
use innerkarts_sim::surfaces::{Pose, bodies_touch, body_dist2};
use support::Golden;

/// Runs a test once in each arena, with that arena's recording.
fn in_each_arena(test: impl Fn(&Arena, &Golden)) {
    support::in_each_arena("surfaces", test);
}

#[test]
fn tops_are_as_high() {
    in_each_arena(|arena, golden| {
        golden.replay("topAt", |(solid, x, z): (usize, f64, f64)| {
            Num(arena.surfaces.solids()[solid].top_at(x, z))
        });
    });
}

#[test]
fn the_ground_is_where_javascript_finds_it() {
    in_each_arena(|arena, golden| {
        golden.replay("groundAt", |(x, z, y): (f64, f64, f64)| {
            Num(arena.surfaces.ground_at(x, z, y))
        });
    });
}

#[test]
fn the_same_points_are_solid() {
    in_each_arena(|arena, golden| {
        golden.replay("solidAt", |(x, y, z): (f64, f64, f64)| {
            arena.surfaces.solid_at(x, y, z)
        });
    });
}

#[test]
fn the_same_places_are_blocked() {
    in_each_arena(|arena, golden| {
        type Call = (f64, f64, f64, Option<f64>);
        golden.replay("blocked", |(x, z, y, yaw): Call| {
            arena.surfaces.blocked(x, z, y, yaw)
        });
        golden.replay("blocked facing", |(x, z, y, yaw): Call| {
            arena.surfaces.blocked(x, z, y, yaw)
        });
    });
}

#[test]
fn pads_are_found_alike() {
    in_each_arena(|arena, golden| {
        golden.replay("padAt", |(x, z, y): (f64, f64, f64)| {
            arena
                .pad_at(x, z, y)
                .and_then(|found| arena.pads.iter().position(|pad| pad == found))
        });
    });
}

#[test]
fn the_same_ledges_can_be_backed_onto() {
    in_each_arena(|arena, golden| {
        golden.replay(
            "reverseLedge",
            |(kx, ky, kz, yaw, x, z): (f64, Num, f64, f64, f64, f64)| {
                arena
                    .surfaces
                    .reverse_ledge(&Kart::new(kx, ky.0, kz, yaw), x, z)
                    .map(Num)
            },
        );
    });
}

#[test]
fn karts_slide_off_edges_alike() {
    in_each_arena(|arena, golden| {
        golden.replay(
            "slideOff",
            |(x, y, z, yaw, distance): (f64, f64, f64, f64, f64)| {
                let mut k = Kart::new(x, y, z, yaw);
                arena.surfaces.slide_off(&mut k, distance);
                (k.x != x || k.z != z).then_some([Num(k.x), Num(k.z)])
            },
        );
    });
}

#[test]
fn karts_are_pushed_out_of_walls_alike() {
    in_each_arena(|arena, golden| {
        type Call = (f64, f64, f64, f64, f64, f64, f64, bool, Num, f64);
        golden.replay(
            "separateKart",
            |(x, y, z, yaw, vx, vz, speed, slide, limit, pushed): Call| {
                let mut k = Kart {
                    vx,
                    vz,
                    speed,
                    ..Kart::new(x, y, z, yaw)
                };
                arena.surfaces.separate_kart(&mut k, slide, limit.0, pushed);
                (k.x != x || k.z != z).then_some([k.x, k.z, k.vx, k.vz, k.speed].map(Num))
            },
        );
    });
}

#[test]
fn karts_touch_walls_at_the_same_place() {
    in_each_arena(|arena, golden| {
        golden.replay("touchPoint", |(x, y, z, yaw): (f64, f64, f64, f64)| {
            arena
                .surfaces
                .touch_point(&Kart::new(x, y, z, yaw))
                .map(Num)
        });
    });
}

#[test]
fn the_way_out_of_a_solid_is_the_same() {
    in_each_arena(|arena, golden| {
        golden.replay("wayOut", |(x, y, z): (f64, f64, f64)| {
            arena
                .surfaces
                .way_out(x, y, z)
                .map(|way| [way.x, way.y, way.z].map(Num))
        });
    });
}

#[test]
fn bodies_are_measured_alike() {
    in_each_arena(|_, golden| {
        golden.replay(
            "bodyDist2",
            |(x, z, yaw, dx, dz): (f64, f64, f64, f64, f64)| {
                Num(body_dist2(Pose { x, z, yaw }, x + dx, z + dz))
            },
        );
        golden.replay(
            "bodiesTouch",
            |(ax, az, ayaw, bx, bz, byaw, pad): (f64, f64, f64, f64, f64, f64, f64)| {
                bodies_touch(
                    Pose {
                        x: ax,
                        z: az,
                        yaw: ayaw,
                    },
                    Pose {
                        x: bx,
                        z: bz,
                        yaw: byaw,
                    },
                    pad,
                )
            },
        );
    });
}

#[test]
fn every_recorded_case_is_replayed() {
    let replayed = [
        "blocked",
        "blocked facing",
        "bodiesTouch",
        "bodyDist2",
        "groundAt",
        "padAt",
        "reverseLedge",
        "separateKart",
        "slideOff",
        "solidAt",
        "topAt",
        "touchPoint",
        "wayOut",
    ];
    in_each_arena(|_, golden| assert_eq!(golden.cases(), replayed));
}
