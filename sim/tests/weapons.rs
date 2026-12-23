//! `innerkarts_sim::weapons` against `shared/weapons.js`, in both arenas.
//!
//! Charging, range, flight under gravity and blast damage are sums, products and
//! comparisons, and are held to the JavaScript exactly. Whatever starts from a kart's
//! heading goes through its sine and cosine, which agree only to within the last bit (see
//! `innerkarts_sim::js`): launches, flights from a launch, slash paths and the balls of a
//! Spiky-Go-Round are compared within 1e-9. `hitsTerrain` and `slashHits` answer yes or no
//! and are compared exactly, as `blocked` is in `tests/surfaces.rs`.

mod support;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::js::Num;
use innerkarts_sim::kart::Kart;
use innerkarts_sim::net::net;
use innerkarts_sim::rules::{Blast, ProjKind, Weapon, rules};
use innerkarts_sim::surfaces::Pose;
use innerkarts_sim::weapons::{
    Flight, Vec3, advance_projectile, blast_damage, charge_fraction, charge_power, charge_time,
    fly_shot, hits_terrain, kart_frame, lob_launch, lob_range, lob_time, orbit_ball, shot_launch,
    slash_hits, slash_kart, slash_path, volley_power,
};
use support::in_each_arena;
use support::karts::Row;

/// What a weapon reads from the kart that fires it, as the recordings list it:
/// `[x, y, z, yaw, pitch, roll, dip, vx, vz]`.
fn shooter([x, y, z, yaw, pitch, roll, dip, vx, vz]: [f64; 9]) -> Kart {
    Kart {
        pitch,
        roll,
        dip,
        vx,
        vz,
        ..Kart::new(x, y, z, yaw)
    }
}

fn flight([x, y, z, vx, vy, vz]: [f64; 6]) -> Flight {
    Flight {
        x,
        y,
        z,
        vx,
        vy,
        vz,
    }
}

fn numbers(s: &Flight) -> [Num; 6] {
    [s.x, s.y, s.z, s.vx, s.vy, s.vz].map(Num)
}

fn point(v: Vec3) -> [Num; 3] {
    [v.x, v.y, v.z].map(Num)
}

/// A shot is followed in steps this long, as in `tools/export/golden/weapons.mjs`.
fn fly_step() -> f64 {
    net().step / 4.0
}

/// A table that explodes, by the name it has in `shared/weapons.js`.
fn blast_named(name: &str) -> &'static Blast {
    let weapons = &rules().weapons;
    match name {
        "MINE" => &weapons.mine.blast,
        "DECOY" => &weapons.decoy,
        "WRECK" => &weapons.wreck,
        "STRIKE" => &weapons.strike.blast,
        kind => {
            let kind: ProjKind = serde_json::from_value(kind.into()).expect("a kind of PROJ");
            &weapons.projectile(kind).blast
        }
    }
}

#[test]
fn charging_reaches_the_same_range() {
    in_each_arena("weapons", |_, golden| {
        golden.replay("chargeTime", |(weapon,): (Weapon,)| {
            Num(charge_time(weapon))
        });
        golden.replay("chargeFraction", |(held, weapon): (f64, Weapon)| {
            Num(charge_fraction(held, weapon))
        });
        golden.replay("chargePower", |(held, weapon): (f64, Weapon)| {
            Num(charge_power(held, weapon))
        });
        golden.replay("lobRange", |(power,): (f64,)| Num(lob_range(power)));
        golden.replay("lobTime", |(power,): (f64,)| Num(lob_time(power)));
        golden.replay("volleyPower", |(power, ball): (f64, f64)| {
            Num(volley_power(power, ball))
        });
    });
}

#[test]
fn shots_leave_the_kart_alike() {
    in_each_arena("weapons", |_, golden| {
        golden.replay("kartFrame", |(yaw, pitch, roll): (f64, f64, f64)| {
            let frame = kart_frame(&shooter([0.0, 0.0, 0.0, yaw, pitch, roll, 0.0, 0.0, 0.0]));
            [frame.f, frame.s, frame.u].map(point)
        });
        golden.replay("lobLaunch", |(from, power): ([f64; 9], f64)| {
            let lob = lob_launch(&shooter(from), power);
            let [x, y, z, vx, vy, vz] = numbers(&lob.flight);
            [x, y, z, vx, vy, vz, Num(lob.arm), Num(lob.time)]
        });
        golden.replay("shotLaunch", |(from, kind): ([f64; 9], ProjKind)| {
            let shots = shot_launch(&shooter(from), kind);
            shots.iter().map(numbers).collect::<Vec<_>>()
        });
    });
}

#[test]
fn shots_fly_alike() {
    in_each_arena("weapons", |arena, golden| {
        type Thrown = (f64, f64, f64, f64, f64, f64, f64, f64);
        golden.replay(
            "advanceProjectile",
            |(x, y, z, vx, vy, vz, gravity, dt): Thrown| {
                let mut s = flight([x, y, z, vx, vy, vz]);
                advance_projectile(&mut s, gravity, dt);
                numbers(&s)
            },
        );
        type Fired = (f64, f64, f64, f64, f64, f64, ProjKind, f64);
        golden.replay("flyShot", |(x, y, z, vx, vy, vz, kind, dt): Fired| {
            let mut s = flight([x, y, z, vx, vy, vz]);
            fly_shot(&mut s, kind, dt);
            numbers(&s)
        });
        golden.replay(
            "hitsTerrain",
            |(x, y, z, previous_y): (f64, f64, f64, f64)| {
                hits_terrain(arena, &flight([x, y, z, 0.0, 0.0, 0.0]), previous_y)
            },
        );
    });
}

/// Throws a lob and lets it fall until it meets the ground or its time is up.
/// The steps it took, then where it ended.
fn lob_flight(arena: &Arena, k: &Kart, weapon: Weapon, held: f64) -> [Num; 4] {
    let weapons = &rules().weapons;
    let mut s = lob_launch(k, charge_power(held, weapon)).flight;
    let (mut steps, mut life) = (0.0, weapons.projectile(ProjKind::Shell).life);
    while life > 0.0 {
        let before = s.y;
        advance_projectile(&mut s, weapons.lob_gravity, fly_step());
        steps += 1.0;
        if hits_terrain(arena, &s, before) {
            break;
        }
        life -= fly_step();
    }
    [steps, s.x, s.y, s.z].map(Num)
}

/// Lets a straight shot fly until it is inside a piece of the arena or its time is up.
fn shot_flight(arena: &Arena, mut s: Flight, kind: ProjKind) -> [Num; 4] {
    let (mut steps, mut life) = (0.0, rules().weapons.projectile(kind).life);
    while life > 0.0 && !arena.surfaces.solid_at(s.x, s.y, s.z) {
        fly_shot(&mut s, kind, fly_step());
        steps += 1.0;
        life -= fly_step();
    }
    [steps, s.x, s.y, s.z].map(Num)
}

#[test]
fn shots_come_down_in_the_same_place() {
    in_each_arena("weapons", |arena, golden| {
        type Throw = (f64, f64, f64, f64, Weapon, f64);
        golden.replay("lob flight", |(x, y, z, yaw, weapon, held): Throw| {
            lob_flight(arena, &Kart::new(x, y, z, yaw), weapon, held)
        });
        type Shot = (f64, f64, f64, f64, ProjKind);
        golden.replay("shot flight", |(x, y, z, yaw, kind): Shot| {
            shot_launch(&Kart::new(x, y, z, yaw), kind)
                .into_iter()
                .map(|s| shot_flight(arena, s, kind))
                .collect::<Vec<_>>()
        });
    });
}

#[test]
fn blasts_hurt_alike() {
    in_each_arena("weapons", |_, golden| {
        golden.replay("blastDamage", |(name, d): (String, f64)| {
            Num(blast_damage(blast_named(&name), d))
        });
    });
}

#[test]
fn a_slash_takes_the_same_way_and_cuts_the_same_karts() {
    in_each_arena("weapons", |arena, golden| {
        type Slasher = (f64, f64, f64, f64, bool);
        golden.replay("slashPath", |(x, y, z, yaw, grounded): Slasher| {
            let k = Kart {
                grounded,
                ..Kart::new(x, y, z, yaw)
            };
            let points = slash_path(arena, &k).points;
            let last = points.len() - 1;
            let along = points.iter().enumerate();
            let sketch = along.filter(|(i, _)| i % 10 == 0 || *i == last);
            (
                points.len(),
                sketch.map(|(_, p)| p.map(Num)).collect::<Vec<_>>(),
            )
        });
        golden.replay("slashKart", |(Row(mut k),): (Row,)| {
            let path = slash_kart(arena, &mut k);
            (Row(k), path.points.len())
        });
        type Cut = (f64, f64, f64, f64, f64, f64, f64, f64);
        golden.replay("slashHits", |(x, y, z, yaw, ox, oy, oz, oyaw): Cut| {
            let path = slash_path(arena, &Kart::new(x, y, z, yaw));
            let other = Pose {
                x: ox,
                z: oz,
                yaw: oyaw,
            };
            slash_hits(arena, &path, other, oy)
        });
    });
}

#[test]
fn the_spiky_go_round_turns_alike() {
    in_each_arena("weapons", |_, golden| {
        golden.replay(
            "orbitBall",
            |(x, y, z, elapsed_ms, ball): (f64, f64, f64, f64, u32)| {
                point(orbit_ball(x, y, z, elapsed_ms, ball))
            },
        );
    });
}

#[test]
fn every_recorded_case_is_replayed() {
    let replayed = [
        "advanceProjectile",
        "blastDamage",
        "chargeFraction",
        "chargePower",
        "chargeTime",
        "flyShot",
        "hitsTerrain",
        "kartFrame",
        "lob flight",
        "lobLaunch",
        "lobRange",
        "lobTime",
        "orbitBall",
        "shot flight",
        "shotLaunch",
        "slashHits",
        "slashKart",
        "slashPath",
        "volleyPower",
    ];
    in_each_arena("weapons", |_, golden| assert_eq!(golden.cases(), replayed));
}
