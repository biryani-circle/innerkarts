//! `innerkarts_sim::physics` against `shared/physics.js`, one call at a time, in both
//! arenas. Whole drives are in `tests/drive.rs`.
//!
//! `freezeKart`, `knockKart` and `ramming` only multiply, assign and compare, and are held
//! to the JavaScript exactly. Everything else goes through a heading's sine and cosine, an
//! arc tangent or an exponential, which agree with JavaScript only to within the last bit
//! (see `innerkarts_sim::js`), and is compared within 1e-9.

mod support;

use innerkarts_sim::js::Num;
use innerkarts_sim::kart::Kart;
use innerkarts_sim::physics::{
    Input, KartEvent, Stood, collide_all, collide_karts, freeze_kart, ground_tilt, knock_kart,
    ramming, step_kart, support_at, tilt_kart,
};
use serde::Deserialize;
use support::karts::{FIELDS, Row};
use support::{Agree, Compare, in_each_arena};

impl Agree for KartEvent {
    fn agrees(&self, want: &Self, _: Compare) -> bool {
        self == want
    }
}

/// What a kart shows of a bump: where it is, how it moves and when it last touched anyone.
fn bumped(k: &Kart) -> [Num; 6] {
    [k.x, k.z, k.vx, k.vz, k.speed, k.clear_t].map(Num)
}

/// The server's rule as the recordings apply it: karts take turns being red and blue,
/// teammates bump, and so do enemies unless one is ramming.
fn bumps(karts: &[Kart]) -> impl Fn(usize, usize) -> bool + use<> {
    let ramming: Vec<bool> = karts.iter().map(ramming).collect();
    move |a, b| a % 2 == b % 2 || !(ramming[a] || ramming[b])
}

#[test]
fn a_new_kart_has_the_fields_of_newkart() {
    /// The one answer that names a kart's fields.
    #[derive(Deserialize)]
    struct Named {
        fields: Vec<String>,
        kart: Kart,
    }
    in_each_arena("physics", |_, golden| {
        for ((x, y, z, yaw), want) in golden.rows::<(f64, f64, f64, f64), Named>("newKart") {
            assert_eq!(want.fields, FIELDS, "the order of a kart's row");
            assert_eq!(want.kart, Kart::new(x, y, z, yaw));
        }
    });
}

#[test]
fn karts_freeze_and_are_knocked_alike() {
    in_each_arena("physics", |_, golden| {
        golden.replay("freezeKart", |(Row(mut k), seconds): (Row, f64)| {
            freeze_kart(&mut k, seconds);
            Row(k)
        });
        golden.replay(
            "knockKart",
            |(Row(mut k), vx, vy, vz): (Row, f64, f64, f64)| {
                knock_kart(&mut k, vx, vy, vz);
                Row(k)
            },
        );
        golden.replay("ramming", |(orbit_t, star_t): (f64, f64)| {
            ramming(&Kart {
                orbit_t,
                star_t,
                ..Kart::new(0.0, 0.0, 0.0, 0.0)
            })
        });
    });
}

#[test]
fn the_same_ground_carries_a_kart() {
    in_each_arena("physics", |arena, golden| {
        golden.replay("supportAt", |(x, y, z): (f64, f64, f64)| {
            Num(support_at(arena, x, y, z))
        });
    });
}

#[test]
fn karts_lie_on_the_ground_alike() {
    in_each_arena("physics", |arena, golden| {
        golden.replay("groundTilt", |(x, y, z, yaw): (f64, f64, f64, f64)| {
            let tilt = ground_tilt(arena, x, y, z, yaw);
            [tilt.pitch, tilt.roll, tilt.dip].map(Num)
        });
        golden.replay("tiltKart", |(Row(mut k), dt): (Row, f64)| {
            tilt_kart(arena, &mut k, dt);
            [k.pitch, k.roll, k.pitch_v, k.roll_v, k.dip].map(Num)
        });
    });
}

#[test]
fn one_step_moves_a_kart_alike() {
    in_each_arena("physics", |arena, golden| {
        for case in ["stepKart", "stepKart backing up"] {
            golden.replay(
                case,
                |(Row(mut k), throttle, steer, dt): (Row, f64, f64, f64)| {
                    let event = step_kart(arena, &mut k, Input { throttle, steer }, dt);
                    (Row(k), event)
                },
            );
        }
    });
}

#[test]
fn karts_are_pushed_out_of_each_other_alike() {
    in_each_arena("physics", |arena, golden| {
        golden.replay(
            "collideKarts",
            |(Row(mut k), others, dt): (Row, Vec<[f64; 3]>, f64)| {
                let others = others.into_iter().map(|[x, y, z]| Stood { x, y, z });
                collide_karts(arena, &mut k, others, dt);
                bumped(&k)
            },
        );
        golden.replay("collideAll", |(rows, dt): (Vec<Row>, f64)| {
            let mut karts: Vec<Kart> = rows.into_iter().map(|Row(k)| k).collect();
            let bumps = bumps(&karts);
            collide_all(arena, &mut karts.iter_mut().collect::<Vec<_>>(), bumps, dt);
            karts.iter().map(bumped).collect::<Vec<_>>()
        });
    });
}

#[test]
fn every_recorded_case_is_replayed() {
    let replayed = [
        "collideAll",
        "collideKarts",
        "freezeKart",
        "groundTilt",
        "knockKart",
        "newKart",
        "ramming",
        "stepKart",
        "stepKart backing up",
        "supportAt",
        "tiltKart",
    ];
    in_each_arena("physics", |_, golden| assert_eq!(golden.cases(), replayed));
}
