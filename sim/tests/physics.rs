//! `innerkarts_sim::physics` against `shared/physics.js`, one call at a time, in both
//! arenas. Whole drives are in `tests/drive.rs`.
//!
//! `freezeKart`, `knockKart` and `ramming` only multiply, assign and compare, and are held
//! to the JavaScript exactly. Everything else goes through a heading's sine and cosine, an
//! arc tangent, an exponential or a power, which agree with JavaScript only to within the
//! last bit (see `innerkarts_sim::js`), and is compared within 1e-9.

mod support;

use innerkarts_sim::js::Num;
use innerkarts_sim::kart::Kart;
use innerkarts_sim::physics::{
    Input, KartEvent, Stood, collide_all, collide_karts, crash_damage, freeze_kart, ground_tilt,
    knock_kart, on_ramp, pass_punch, punch_kart, punch_spin, ramming, seen_hit, step_kart,
    support_at, tilt_kart,
};
use innerkarts_sim::surfaces::Pose;
use serde::Deserialize;
use support::karts::{FIELDS, Row};
use support::{Agree, Compare, in_each_arena};

impl Agree for KartEvent {
    fn agrees(&self, want: &Self, _: Compare) -> bool {
        self == want
    }
}

/// What a kart shows of a bump: where it is and how it moves.
fn bumped(k: &Kart) -> [Num; 5] {
    [k.x, k.z, k.vx, k.vz, k.speed].map(Num)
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
fn hits_jolt_a_kart_alike() {
    in_each_arena("physics", |_, golden| {
        type Call = (f64, f64, f64, f64, f64, f64, bool);
        golden.replay("seenHit", |(yaw, pitch_v, roll_v, x, z, v, up): Call| {
            let mut k = Kart {
                pitch_v,
                roll_v,
                ..Kart::new(0.0, 0.0, 0.0, yaw)
            };
            seen_hit(&mut k, x, z, v, up);
            [k.pitch_v, k.roll_v].map(Num)
        });
    });
}

#[test]
fn punches_send_karts_flying_alike() {
    in_each_arena("physics", |arena, golden| {
        golden.replay(
            "punchSpin",
            |(x, z, yaw, dx, dz): (f64, f64, f64, f64, f64)| {
                // The recorder shortens where the punched kart stands to three decimals.
                let short = |v: f64| innerkarts_sim::js::round(v * 1000.0) / 1000.0;
                Num(punch_spin(Pose { x, z, yaw }, short(x + dx), short(z + dz)))
            },
        );
        golden.replay("onRamp", |(x, y, z, yaw): (f64, f64, f64, Option<f64>)| {
            Num(on_ramp(arena, &Kart::new(x, y, z, 0.0), yaw))
        });
        golden.replay(
            "punchKart",
            |(Row(mut k), yaw, spin, power, ramp): (Row, f64, f64, f64, f64)| {
                punch_kart(&mut k, yaw, spin, power, ramp);
                Row(k)
            },
        );
        golden.replay("crashDamage", |(into, way): (f64, f64)| {
            Num(crash_damage(into, way))
        });
        golden.replay(
            "passPunch",
            |(Row(mut s), [x, y, z, vx, vz]): (Row, [f64; 5])| {
                pass_punch(&mut s, Stood { x, y, z, vx, vz })
                    .map(|pass| [pass.yaw, pass.spin, pass.power, pass.into, s.vx, s.vz].map(Num))
            },
        );
    });
}

#[test]
fn one_step_moves_a_kart_alike() {
    in_each_arena("physics", |arena, golden| {
        for case in [
            "stepKart",
            "stepKart backing up",
            "stepKart into a wall",
            "stepKart down a wall",
            "stepKart punched",
            "stepKart on a slope",
        ] {
            golden.replay(
                case,
                |(Row(mut k), throttle, steer, dt): (Row, f64, f64, f64)| {
                    // How hard a punched kart hit a wall in this step, which it does at
                    // most once.
                    let mut crash = None;
                    let mut crashed = |into: f64| {
                        assert!(crash.is_none(), "{case}: two crashes in one step");
                        crash = Some(Num(into));
                    };
                    let input = Input { throttle, steer };
                    let event = step_kart(arena, &mut k, input, dt, Some(&mut crashed));
                    ((Row(k), event), crash)
                },
            );
        }
    });
}

#[test]
fn a_step_is_the_same_with_nobody_to_tell_of_a_crash() {
    in_each_arena("physics", |arena, golden| {
        type Call = (Row, f64, f64, f64);
        type Answer = ((Row, Option<KartEvent>), Option<Num>);
        for ((Row(k), throttle, steer, dt), _) in golden.rows::<Call, Answer>("stepKart punched") {
            let (mut told, mut untold) = (k.clone(), k);
            let input = Input { throttle, steer };
            let with = step_kart(arena, &mut told, input, dt, Some(&mut |_| {}));
            let without = step_kart(arena, &mut untold, input, dt, None);
            assert_eq!((told, with), (untold, without));
        }
    });
}

#[test]
fn karts_are_pushed_out_of_each_other_alike() {
    in_each_arena("physics", |arena, golden| {
        golden.replay(
            "collideKarts",
            |(Row(mut k), others): (Row, Vec<[f64; 5]>)| {
                let others = others
                    .into_iter()
                    .map(|[x, y, z, vx, vz]| Stood { x, y, z, vx, vz });
                collide_karts(arena, &mut k, others);
                bumped(&k)
            },
        );
        golden.replay("collideAll", |(rows,): (Vec<Row>,)| {
            let mut karts: Vec<Kart> = rows.into_iter().map(|Row(k)| k).collect();
            let bumps = bumps(&karts);
            collide_all(arena, &mut karts.iter_mut().collect::<Vec<_>>(), bumps);
            karts.iter().map(bumped).collect::<Vec<_>>()
        });
    });
}

#[test]
fn every_recorded_case_is_replayed() {
    let replayed = [
        "collideAll",
        "collideKarts",
        "crashDamage",
        "freezeKart",
        "groundTilt",
        "knockKart",
        "newKart",
        "onRamp",
        "passPunch",
        "punchKart",
        "punchSpin",
        "ramming",
        "seenHit",
        "stepKart",
        "stepKart backing up",
        "stepKart down a wall",
        "stepKart into a wall",
        "stepKart on a slope",
        "stepKart punched",
        "supportAt",
        "tiltKart",
    ];
    in_each_arena("physics", |_, golden| assert_eq!(golden.cases(), replayed));
}
