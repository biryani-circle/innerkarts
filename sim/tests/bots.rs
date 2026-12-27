//! `innerkarts_sim::bots` against the bots of the Node server (`server/bots.js`), in both
//! arenas: everything that needs no match. Its tables, its straight lines, its road map,
//! its hideouts, and how a team shares out the work. `tests/bots_brain.rs` follows whole
//! matches.
//!
//! The Node server is no longer in this tree. `tools/export/retired/record.mjs` takes its
//! last version out of git, asks it these questions on the `shared/` of this tree and
//! writes `tests/golden/bots-<arena>.json` (`npm run reference`, and
//! `tools/export/retired/README.md` for when that stops being possible). The one question
//! that `shared/` and the Node tests can still answer by themselves, whether a line can be
//! driven, is also recorded by `npm run golden` (`lines-<arena>.json`).
//!
//! Lines and roads are sums, products and comparisons, and are held to the JavaScript
//! exactly. A hideout is placed with a sine and a cosine and compared within 1e-9.

mod bots_stage;
mod support;

use bots_stage::{Changes, Stage};
use innerkarts_sim::arena::Arena;
use innerkarts_sim::bots::{
    Bots, Job, Nav, Point, Skill, Style, clear_shot, line_clear, lob_hold, pick_style,
};
use innerkarts_sim::js::Num;
use innerkarts_sim::rng::Rng;
use innerkarts_sim::rules::Weapon;
use innerkarts_sim::setup::Level;
use innerkarts_sim::team::{PerTeam, Team};
use serde_json::json;
use support::Golden;

/// Runs a test once in each arena, with that arena's recording.
fn in_each_arena(test: impl Fn(&Arena, &Golden)) {
    support::in_each_arena("bots", test);
}

fn style(name: &str) -> Style {
    let found = Style::ALL.into_iter().find(|style| style.name() == name);
    found.unwrap_or_else(|| panic!("no style {name:?}"))
}

fn point(x: f64, y: f64, z: f64) -> Point {
    Point { x, y, z }
}

/// The cost of arriving at each waypoint that `tools/export/retired/bots.mjs` makes up.
fn danger(nav: &Nav, salt: f64) -> Vec<f64> {
    let cost = |i: usize| ((i as f64 * 7.0 + salt) % 13.0) * 3.0;
    (0..nav.points().len()).map(cost).collect()
}

#[test]
fn the_levels_are_those_of_bots_js() {
    in_each_arena(|_, golden| {
        golden.replay("BOT_LEVELS", |(level,): (Level,)| {
            let s = Skill::of(level);
            let tactics = f64::from(u8::from(s.tactics));
            [
                s.think,
                s.react,
                s.aim,
                s.pace,
                s.slew,
                s.lead,
                s.dodge,
                s.box_detour,
                s.sight,
                s.plan,
                tactics,
            ]
            .map(Num)
            .to_vec()
        });
    });
}

#[test]
fn the_styles_are_those_of_bots_js() {
    in_each_arena(|_, golden| {
        golden.replay("BOT_STYLES", |(name,): (String,)| {
            let s = style(&name);
            let mut numbers: Vec<f64> = Job::ALL.map(|job| s.cost(job)).to_vec();
            let reckless = f64::from(u8::from(s.reckless()));
            numbers.extend([s.reach(), s.box_detour(), s.fear(), reckless]);
            (
                vec![s.label().to_owned(), s.free().name().to_owned()],
                numbers.into_iter().map(Num).collect::<Vec<_>>(),
            )
        });
    });
}

#[test]
fn styles_are_picked_alike() {
    in_each_arena(|_, golden| {
        golden.replay("pickStyle", |(seed, used): (u32, Vec<String>)| {
            let used: Vec<Style> = used.iter().map(|name| style(name)).collect();
            pick_style(&used, &mut Rng::from_seed(seed))
                .name()
                .to_owned()
        });
    });
}

#[test]
fn the_same_lines_can_be_driven() {
    type Line = (f64, f64, f64, f64, f64);
    in_each_arena(|arena, golden| {
        golden.replay("lineClear", |(x0, y0, z0, x1, z1): Line| {
            line_clear(arena, x0, y0, z0, x1, z1)
        });
    });
    // And as `tests/support/line-clear.js` answers, which the Node tests check the map with.
    support::in_each_arena("lines", |arena, golden| {
        assert_eq!(golden.cases(), ["lineClear"]);
        golden.replay("lineClear", |(x0, y0, z0, x1, z1): Line| {
            line_clear(arena, x0, y0, z0, x1, z1)
        });
    });
}

#[test]
fn the_same_shots_are_clear() {
    in_each_arena(|arena, golden| {
        type Call = (f64, f64, f64, f64, f64, f64);
        golden.replay("clearShot", |(ax, ay, az, bx, by, bz): Call| {
            clear_shot(arena, point(ax, ay, az), point(bx, by, bz))
        });
    });
}

#[test]
fn the_road_map_is_the_same() {
    in_each_arena(|arena, golden| {
        let nav = Nav::of(arena);
        golden.replay("LANES", |_: [u8; 0]| nav.lanes().to_vec());
        golden.replay("ROUTE", |(from, to): (usize, usize)| {
            Num(nav.route(from, to))
        });
        golden.replay("closest", |(x, y, z): (f64, f64, f64)| {
            nav.closest(point(x, y, z))
        });
        type Trip = (f64, f64, f64, f64, f64, f64);
        golden.replay("travel", |(ax, ay, az, bx, by, bz): Trip| {
            Num(nav.travel(point(ax, ay, az), point(bx, by, bz)))
        });
        golden.replay("nearestWp", |(x, y, z, clear): (f64, f64, f64, bool)| {
            nav.nearest_waypoint(point(x, y, z), clear)
        });
    });
}

#[test]
fn the_same_ways_are_found() {
    in_each_arena(|arena, golden| {
        let nav = Nav::of(arena);
        type Call = (usize, usize, Option<String>, Option<f64>);
        golden.replay("findPath", |(from, to, lane, salt): Call| {
            let lane = lane.map(|name| {
                let found = nav.lanes().iter().position(|lane| *lane == name);
                found.unwrap_or_else(|| panic!("no lane {name:?}"))
            });
            let danger = salt.map(|salt| danger(nav, salt));
            nav.find_path(from, to, lane, danger.as_deref())
        });
    });
}

#[test]
fn each_team_hides_in_the_same_places() {
    in_each_arena(|arena, golden| {
        for team in Team::ALL {
            let spots = Nav::of(arena).hideouts(team);
            let case = format!("hideouts {}", team.name());
            assert_eq!(golden.rows::<(usize,), Vec<Num>>(&case).len(), spots.len());
            golden.replay(&case, |(i,): (usize,)| {
                let s = spots[i];
                [s.x, s.y, s.z, s.face, s.score, f64::from(u8::from(s.home))]
                    .map(Num)
                    .to_vec()
            });
        }
    });
}

#[test]
fn throws_are_held_as_long() {
    in_each_arena(|_, golden| {
        golden.replay("lobHold", |(d, speed, weapon): (f64, f64, Weapon)| {
            Num(lob_hold(d, speed, weapon))
        });
    });
}

/// The jobs and lanes of one team's bots after a plan: `[bot, job, lane]` each.
type Jobs = Vec<(u32, String, Option<String>)>;

#[test]
fn a_team_shares_out_the_work_alike() {
    in_each_arena(|arena, golden| {
        let nav = Nav::of(arena);
        let situations = golden.rows::<(u32, Level, Changes), Vec<Jobs>>("TeamPlan");
        for (row, ((seed, level, scene), want)) in situations.into_iter().enumerate() {
            let mut rng = Rng::from_seed(seed);
            let mut stage = Stage::new(arena);
            stage.apply(&scene);
            let mut bots = Bots::new(
                arena,
                PerTeam {
                    red: level,
                    blue: level,
                },
            );
            for (id, team) in stage.bots() {
                bots.enlist(id, team, &mut rng);
            }
            let jobs = |bots: &Bots, team: Team| -> Jobs {
                let of_team = stage.bots().into_iter().filter(|(_, t)| *t == team);
                of_team
                    .map(|(id, _)| {
                        let brain = bots.brain(id).expect("an enlisted bot");
                        let lane = brain.lane().map(|lane| nav.lanes()[lane].clone());
                        (id, brain.job().name().to_owned(), lane)
                    })
                    .collect()
            };
            let mut got = Vec::new();
            for now in scene.at.iter().flatten() {
                for team in Team::ALL {
                    bots.plan(&stage, team, *now, &mut rng);
                    got.push(jobs(&bots, team));
                }
            }
            assert_eq!(got, want, "{}: situation {row}", arena.name);
        }
    });
}

/// `tests/bots.test.js`: a hunter goes after whoever killed it.
#[test]
fn a_hunter_goes_after_whoever_killed_it() {
    let arena = Arena::showdown();
    let now = 1_000_000.0;
    // Three bots a side on their spawns, the reds numbered 1 to 3. Every team's third is
    // its hunter.
    let driver = |id: u32, deaths: u32, killed_by: u32| {
        let team = u32::from(id > 3);
        json!([
            id, team, 1, 100, null, null, 0, 0, 0, 0, 0, 0, deaths, 0, killed_by, 0, 1
        ])
    };
    let kart = |id: u32| {
        let team = if id > 3 { Team::Blue } else { Team::Red };
        // The hunter starts furthest from the flag, so guarding suits another better.
        let spawn = arena.spawns[team][[6, 7, 1][(id as usize - 1) % 3]];
        json!([id, spawn.x, spawn.y, spawn.z, spawn.yaw, 0, 0, 0, 0, 1])
    };
    let scene = |hunter_deaths: u32, killed_by: u32| -> Changes {
        let drivers: Vec<_> = (1..=6)
            .map(|id| {
                if id == 3 {
                    driver(id, hunter_deaths, killed_by)
                } else {
                    driver(id, 0, 0)
                }
            })
            .collect();
        let karts: Vec<_> = (1..=6).map(kart).collect();
        serde_json::from_value(json!({ "d": drivers, "k": karts })).unwrap()
    };
    let mut stage = Stage::new(arena);
    stage.apply(&scene(0, 0));
    let mut rng = Rng::from_seed(7);
    let levels = PerTeam {
        red: Level::Normal,
        blue: Level::Normal,
    };
    let mut bots = Bots::new(arena, levels);
    for (id, team) in stage.bots() {
        bots.enlist(id, team, &mut rng);
    }
    let hunter = 3;
    assert_eq!(bots.brain(hunter).unwrap().style(), Style::Hunter);
    bots.plan(&stage, Team::Red, now, &mut rng);
    assert_eq!(bots.brain(hunter).unwrap().job(), Job::Kill);

    let step = innerkarts_sim::net::net().bot_step;
    bots.think(&stage, hunter, step, now, &mut rng);
    let first = bots
        .brain(hunter)
        .unwrap()
        .mark()
        .expect("a hunter has a mark");
    assert!(first > 3, "the mark is an enemy");

    // Somebody else wrecks it. With its next life it is after that one.
    let killer = if first == 6 { 5 } else { 6 };
    stage.apply(&scene(1, killer));
    bots.respawn(hunter, &mut rng);
    bots.think(&stage, hunter, step, now + 3000.0, &mut rng);
    assert_eq!(bots.brain(hunter).unwrap().mark(), Some(killer));
}

#[test]
fn every_recorded_case_is_replayed() {
    let replayed = [
        "BOT_LEVELS",
        "BOT_STYLES",
        "LANES",
        "ROUTE",
        "TeamPlan",
        "clearShot",
        "closest",
        "findPath",
        "hideouts blue",
        "hideouts red",
        "lineClear",
        "lobHold",
        "nearestWp",
        "pickStyle",
        "travel",
    ];
    in_each_arena(|_, golden| assert_eq!(golden.cases(), replayed));
}
