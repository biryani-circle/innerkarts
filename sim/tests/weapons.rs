//! `innerkarts_sim::weapons` against `shared/weapons.js`, in both arenas.
//!
//! Charging, range, flight under gravity, a bouncing ball, a burning kart and blast damage
//! are sums, products and comparisons, and are held to the JavaScript exactly. Whatever
//! starts from a kart's heading goes through its sine and cosine, which agree only to
//! within the last bit (see `innerkarts_sim::js`): launches, flights from a launch, slash
//! paths, a sentry's spot and the balls of a Spiky-Go-Round are compared within 1e-9.
//! `hitsTerrain`, `inFire`, `slashHits` and `punchHits` answer yes or no and are compared
//! exactly, as `blocked` is in `tests/surfaces.rs`.

mod support;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::js::Num;
use innerkarts_sim::kart::Kart;
use innerkarts_sim::net::net;
use innerkarts_sim::rules::{Blast, ProjKind, Weapon, rules};
use innerkarts_sim::surfaces::Pose;
use innerkarts_sim::weapons::{
    FirePool, Flight, Lob, NOSE, Vec3, advance_projectile, ball_launch, blast_damage, burn_rate,
    charge_fraction, charge_full, charge_power, fire_radius, fly_shot, glove_at, glove_far,
    hits_terrain, in_fire, kart_frame, lob_gravity, lob_launch, lob_range, lob_time, orbit_ball,
    punch_hits, sentry_spot, settle, shot_launch, slash_hits, slash_kart, slash_path, strike_spot,
    volley_power,
};
use support::in_each_arena;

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

/// A throw as the recordings list it: its flight, then `arm` and `time`.
fn thrown(lob: &Lob) -> [Num; 8] {
    let [x, y, z, vx, vy, vz] = numbers(&lob.flight);
    [x, y, z, vx, vy, vz, Num(lob.arm), Num(lob.time)]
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
        "MIX_NUKE" => &rules().mixes.mix_nuke.blast,
        "NUKE_CORE" => &rules().mixes.nuke_core.blast,
        kind => {
            let kind: ProjKind = serde_json::from_value(kind.into()).expect("a kind of PROJ");
            &weapons.projectile(kind).blast
        }
    }
}

#[test]
fn charging_reaches_the_same_range() {
    in_each_arena("weapons", |_, golden| {
        golden.replay("chargeFull", |(weapon,): (Weapon,)| {
            Num(charge_full(weapon))
        });
        golden.replay("chargeFraction", |(held, weapon): (f64, Weapon)| {
            Num(charge_fraction(held, weapon))
        });
        golden.replay("chargePower", |(held, weapon): (f64, Weapon)| {
            Num(charge_power(held, weapon))
        });
        golden.replay("lobRange", |(power,): (f64,)| Num(lob_range(power)));
        golden.replay("lobTime", |(power, weapon): (f64, Weapon)| {
            Num(lob_time(power, weapon))
        });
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
        type Throw = ([f64; 9], f64, Weapon);
        golden.replay("lobLaunch", |(from, power, weapon): Throw| {
            thrown(&lob_launch(&shooter(from), power, weapon))
        });
        type Ball = ([f64; 9], f64, u32, Weapon);
        golden.replay("ballLaunch", |(from, power, ball, weapon): Ball| {
            thrown(&ball_launch(&shooter(from), power, ball, weapon))
        });
        golden.replay("strikeSpot", |(from, power): ([f64; 9], f64)| {
            strike_spot(&shooter(from), power).map(Num)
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
    let mut s = lob_launch(k, charge_power(held, weapon), weapon).flight;
    let (mut steps, mut life) = (0.0, weapons.projectile(ProjKind::Shell).life);
    while life > 0.0 {
        let before = s.y;
        advance_projectile(&mut s, lob_gravity(weapon), fly_step());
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
fn a_sentry_finds_the_same_ground() {
    in_each_arena("weapons", |arena, golden| {
        type Entered = (f64, f64, f64, f64, f64, f64, f64, f64, f64);
        golden.replay("settle", |(x, y, z, vx, vy, vz, fx, fy, fz): Entered| {
            let mut s = flight([x, y, z, vx, vy, vz]);
            let from = Vec3 {
                x: fx,
                y: fy,
                z: fz,
            };
            let settled = settle(arena, &mut s, from);
            (settled, numbers(&s))
        });
        golden.replay("sentrySpot", |(x, y, z): (f64, f64, f64)| {
            sentry_spot(arena, Vec3 { x, y, z }).map(|at| [at.x, at.y, at.z, at.g].map(Num))
        });
    });
}

#[test]
fn a_fire_burns_the_same_karts() {
    in_each_arena("weapons", |arena, golden| {
        let fire = |x: f64, y: f64, z: f64, size: f64| FirePool { x, y, z, size };
        golden.replay("fireRadius", |(size,): (f64,)| {
            Num(fire_radius(&fire(0.0, 0.0, 0.0, size)))
        });
        type Near = (f64, f64, f64, f64, f64, f64, f64);
        golden.replay("inFire", |(fx, fy, fz, size, x, y, z): Near| {
            in_fire(arena, &fire(fx, fy, fz, size), Vec3 { x, y, z })
        });
        type Burning = (f64, f64, f64, f64, bool);
        golden.replay("burnRate", |(x, z, vx, vz, caught): Burning| {
            let k = Kart {
                vx,
                vz,
                ..Kart::new(x, 0.0, z, 0.0)
            };
            Num(burn_rate(&fire(0.0, 0.0, 0.0, 0.0), &k, caught))
        });
    });
}

#[test]
fn a_punch_reaches_the_same_karts() {
    in_each_arena("weapons", |arena, golden| {
        golden.replay("gloveAt", |(ms,): (f64,)| glove_at(ms).map(Num));
        type Punch = ([f64; 5], [f64; 4], Option<f64>, Option<f64>);
        golden.replay(
            "punchHits",
            |([x, y, z, yaw, pitch], [ox, oy, oz, oyaw], from, to): Punch| {
                let k = Kart {
                    pitch,
                    ..Kart::new(x, y, z, yaw)
                };
                let other = Pose {
                    x: ox,
                    z: oz,
                    yaw: oyaw,
                };
                let (from, to) = (from.unwrap_or(NOSE), to.unwrap_or_else(glove_far));
                punch_hits(arena, &k, other, oy, from, to)
            },
        );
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
        type Slashing = (f64, f64, f64, f64, bool, f64, f64, f64, f64, f64, u32);
        golden.replay(
            "slashKart",
            |(x, y, z, yaw, grounded, pitch, roll, dip, pitch_v, roll_v, hops): Slashing| {
                let mut k = Kart {
                    grounded,
                    pitch,
                    roll,
                    dip,
                    pitch_v,
                    roll_v,
                    hops,
                    // On a wall and in a hop, both of which a slash ends.
                    climb: 1.0,
                    hop: 1.0,
                    ..Kart::new(x, y, z, yaw)
                };
                let path = slash_kart(arena, &mut k);
                let after = [
                    k.x,
                    k.y,
                    k.z,
                    k.pitch,
                    k.roll,
                    k.dip,
                    k.pitch_v,
                    k.roll_v,
                    f64::from(k.hops),
                    k.climb,
                    k.hop,
                ];
                (after.map(Num), path.points.len())
            },
        );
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
        "ballLaunch",
        "blastDamage",
        "burnRate",
        "chargeFraction",
        "chargeFull",
        "chargePower",
        "fireRadius",
        "flyShot",
        "gloveAt",
        "hitsTerrain",
        "inFire",
        "kartFrame",
        "lob flight",
        "lobLaunch",
        "lobRange",
        "lobTime",
        "orbitBall",
        "punchHits",
        "sentrySpot",
        "settle",
        "shot flight",
        "shotLaunch",
        "slashHits",
        "slashKart",
        "slashPath",
        "strikeSpot",
        "volleyPower",
    ];
    in_each_arena("weapons", |_, golden| assert_eq!(golden.cases(), replayed));
}
