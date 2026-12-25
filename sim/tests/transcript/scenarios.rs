//! The games that are recorded: who joins when, and what they are out to do. Each is
//! played from a seed, and the same seed plays the same game.
//!
//! The first six were first played on the JavaScript server this one replaced, by the
//! recorders that came with it. The seventh has the Randomizer on.

use innerkarts_sim::arena::Arena;
use innerkarts_sim::bots::Style;
use innerkarts_sim::game::ConnId;
use innerkarts_sim::net::net;
use innerkarts_sim::rules::{Phase, Weapon, rules};
use innerkarts_sim::setup::Level;
use innerkarts_sim::team::Team;

use crate::json::Json;
use crate::obj;
use crate::record::{Pilot, Stage, Who};

/// The password of the super user.
const SUPER: &str = "super user";

/// A recorded game: its name, how it is played, the seed it is played from in each arena
/// (Showdown, Stormspire Isles), and what has to happen in it for the recording to be
/// worth keeping, as keys of [`crate::record::Tally::counts`].
pub struct Scenario {
    pub name: &'static str,
    play: fn(&'static Arena, u32) -> Stage,
    seeds: [u32; 2],
    pub must: &'static [&'static str],
}

/// Every recording that is checked in. The seeds are picked for what happens in the
/// match: `BLESS=1 cargo test -j 3 -p innerkarts-sim --test transcript -- --nocapture`
/// prints the tally of each.
pub const SCENARIOS: [Scenario; 7] = [
    Scenario {
        name: "match",
        play: a_match,
        seeds: [5, 5],
        must: &[
            "start",
            "shoot",
            "hit",
            "kill",
            "box",
            "flag taken",
            "flag captured",
            "end",
        ],
    },
    Scenario {
        name: "arsenal",
        play: arsenal,
        seeds: [1, 5],
        // Every weapon there is, and some of them on target.
        must: &[
            "shoot heavy",
            "shoot rocket",
            "shoot frost",
            "shoot burst",
            "shoot minigun",
            "shoot mine",
            "shoot orbit",
            "shoot sticky",
            "shoot cannon",
            "shoot shield",
            "shoot decoy",
            "shoot sentry",
            "shoot airstrike",
            "shoot molotov",
            "slash",
            "punch",
            "charge",
            "explode",
            "deploy",
            "strike",
            "ignite",
            "hit",
            "kill",
        ],
    },
    Scenario {
        name: "solo",
        play: solo,
        seeds: [1, 1],
        // tests/server-game.test.js asks for the same.
        must: &[
            "join",
            "start",
            "shoot",
            "flag taken",
            "flag captured",
            "end",
        ],
    },
    Scenario {
        name: "lobby",
        play: lobby,
        seeds: [1, 1],
        must: &[
            "join", "leave", "emote", "start", "overtime", "end", "pong", "nofire", "bots",
        ],
    },
    Scenario {
        name: "skirmish",
        play: skirmish,
        seeds: [6, 10],
        must: &[
            "shoot",
            "hit",
            "kill",
            "box",
            "flag taken",
            "flag captured",
            "end",
        ],
    },
    Scenario {
        name: "room",
        play: room,
        seeds: [3, 4],
        must: &[
            "join",
            "leave",
            "shoot",
            "hit",
            "kill",
            "box",
            "flag taken",
            "flag captured",
            "end",
        ],
    },
    Scenario {
        name: "mixed",
        play: mixed,
        seeds: [3, 2],
        must: &[
            "shoot",
            "hit",
            "kill",
            "box",
            "explode",
            "ignite",
            "zone",
            "flag taken",
        ],
    },
];

impl Scenario {
    pub fn named(name: &str) -> &'static Scenario {
        let found = SCENARIOS.iter().find(|scenario| scenario.name == name);
        found.unwrap_or_else(|| panic!("no scenario {name:?}"))
    }

    /// Plays it in an arena, from that arena's seed.
    pub fn play(&self, arena: &'static Arena) -> Stage {
        let index = Arena::NAMES.iter().position(|name| *name == arena.name);
        self.play_from(arena, self.seeds[index.expect("a listed arena")])
    }

    /// Plays it from a seed of your own.
    pub fn play_from(&self, arena: &'static Arena, seed: u32) -> Stage {
        (self.play)(arena, seed)
    }
}

/// `new Game(options)`: the settings every scenario starts from, with some of them changed
/// or added.
fn options(changes: &[(&str, Json)]) -> Json {
    let mut all = vec![
        ("teamSize".to_owned(), Json::from(4u32)),
        ("capLimit".to_owned(), Json::from(3u32)),
        ("matchSeconds".to_owned(), Json::from(480u32)),
        ("countdownSeconds".to_owned(), Json::from(0u32)),
        ("overtimeSeconds".to_owned(), Json::from(120u32)),
        ("flagReturnSeconds".to_owned(), Json::from(20u32)),
        ("alwaysRun".to_owned(), Json::from(false)),
        ("items".to_owned(), Json::Null),
    ];
    for (key, value) in changes {
        match all.iter_mut().find(|(k, _)| k == key) {
            Some(entry) => entry.1 = value.clone(),
            None => all.push(((*key).to_owned(), value.clone())),
        }
    }
    Json::Obj(all)
}

fn n(v: u32) -> Json {
    Json::from(v)
}

fn seconds(s: u32) -> u64 {
    u64::from(s * net().tick_hz)
}

/// Ticks until `limit`, or until `after` seconds past the final whistle, with `each`
/// before every one.
fn until_over(stage: &mut Stage, limit: u32, after: u32, mut each: impl FnMut(&mut Stage, u64)) {
    let mut ended = None;
    for i in 0..seconds(limit) {
        if ended.is_some_and(|ended| i >= ended + seconds(after)) {
            break;
        }
        each(stage, i);
        stage.tick();
        if ended.is_none() && stage.phase() == Phase::Ended {
            ended = Some(i);
        }
    }
}

fn watch(stage: &mut Stage, c: u64) {
    stage.connect(c);
    stage.send(c, &obj! { "t" => "spectate" });
}

/// A whole match, two against two: boxes, fights, the flag, the final whistle, the results
/// and the start of the next one.
fn a_match(arena: &'static Arena, seed: u32) -> Stage {
    let rules = options(&[
        ("capLimit", n(1)),
        ("matchSeconds", n(75)),
        ("overtimeSeconds", n(20)),
        ("flagReturnSeconds", n(6)),
    ]);
    let mut stage = Stage::new(arena, rules, seed);
    let (red, blue) = (Some(Team::Red), Some(Team::Blue));
    let people = [
        Who {
            lag: 60.0,
            view: Some(48.0),
            ..Who::named("Ada", red)
        },
        Who {
            lag: 140.0,
            look: Some(obj! { "hat" => "Crown", "mode" => "wrap" }),
            ..Who::named("Bo", blue)
        },
        Who {
            style: Style::Hunter,
            ..Who::named("Cy", red)
        },
        Who {
            level: Level::Normal,
            style: Style::Guard,
            ..Who::named("Di", blue)
        },
    ];
    let mut pilots: Vec<Pilot> = (people.into_iter().zip(1..))
        .map(|(who, c)| Pilot::join(&mut stage, c, who))
        .collect();
    watch(&mut stage, 9);
    until_over(&mut stage, 130, 15, |stage, _| {
        for pilot in &mut pilots {
            pilot.act(stage);
        }
    });
    stage
}

/// Two super users who take every weapon in turn and use it on each other, and a third
/// who has the password wrong and gets none.
fn arsenal(arena: &'static Arena, seed: u32) -> Stage {
    let rules = options(&[("capLimit", n(9)), ("flagReturnSeconds", n(4))]);
    let mut stage = Stage::new(arena, rules, seed);
    let all = rules_weapons();
    let turned: Vec<Weapon> = all[7..].iter().chain(&all[..7]).copied().collect();
    let people = [
        Who {
            login: Some(SUPER),
            style: Style::Hunter,
            arsenal: all.clone(),
            lag: 90.0,
            ..Who::named("Ada", Some(Team::Red))
        },
        Who {
            login: Some(SUPER),
            style: Style::Hunter,
            arsenal: turned,
            ..Who::named("Bo", Some(Team::Blue))
        },
        Who {
            login: Some("guess"),
            arsenal: all,
            ..Who::named("Cy", Some(Team::Blue))
        },
    ];
    let mut pilots: Vec<Pilot> = (people.into_iter().zip(1..))
        .map(|(who, c)| Pilot::join(&mut stage, c, who))
        .collect();
    stage.seconds(55.0, |stage, _| {
        for pilot in &mut pilots {
            pilot.act(stage);
        }
    });
    stage
}

fn rules_weapons() -> Vec<Weapon> {
    rules().weapons.weapon_list.clone()
}

/// One driver alone on one socket: out to the other flag and home with it, shooting on the
/// way. Short, and with nobody else to send anything it can be played to a real server
/// over a single WebSocket, where the order of messages is certain
/// (`tests/server-game.test.js`).
fn solo(arena: &'static Arena, seed: u32) -> Stage {
    let rules = options(&[("capLimit", n(1)), ("matchSeconds", n(120))]);
    let mut stage = Stage::new(arena, rules, seed);
    let who = Who {
        login: Some(SUPER),
        arsenal: vec![
            Weapon::Rocket,
            Weapon::Burst,
            Weapon::Sticky,
            Weapon::Mine,
            Weapon::Shield,
            Weapon::Molotov,
            Weapon::Powerpunch,
        ],
        ..Who::named("Solo", Some(Team::Red))
    };
    let mut pilot = Pilot::join(&mut stage, 1, who);
    until_over(&mut stage, 100, 1, |stage, _| pilot.act(stage));
    stage
}

/// The number a browser would need to know to be listened to: the life of its kart, and
/// the pickup it holds.
fn life_of(stage: &mut Stage, c: u64) -> (u32, u32) {
    let lab = stage.game.lab();
    let id = lab.driver_of(ConnId(c)).expect("a driver on this socket");
    let driver = lab.driver(id);
    (driver.spawn_seq, driver.pickup_id)
}

/// People coming and going, and everything a socket can say that is not driving well.
fn lobby(arena: &'static Arena, seed: u32) -> Stage {
    let rules = options(&[
        ("countdownSeconds", n(2)),
        ("matchSeconds", n(5)),
        ("overtimeSeconds", n(3)),
    ]);
    let mut whole = Stage::new(arena, rules, seed);
    let stage = &mut whole;
    let say = |stage: &mut Stage, c: u64, m: Json| stage.send(c, &m);
    let emote = |index: f64| obj! { "t" => "emote", "index" => index };
    stage.connect(1);
    for text in [
        "",
        "{",
        "null",
        "[1]",
        "7",
        r#"{"t":7}"#,
        r#"{"t":"ping","c":1}"#,
        r#"{"t":"input","q":1,"s":1,"throttle":1,"steer":0}"#,
    ] {
        stage.say(1, text);
    }
    say(stage, 1, obj! { "t" => "spectate" });
    say(stage, 1, obj! { "t" => "spectate" });
    say(stage, 1, obj! { "t" => "ping", "c" => 5u32 });
    say(stage, 1, obj! { "t" => "ping", "c" => 6u32 });
    stage.wait(0.5);
    say(stage, 1, obj! { "t" => "ping", "c" => 7.25 });
    say(stage, 1, obj! { "t" => "ping", "c" => "x" });
    // The lone spectator takes the wheel: the match starts over for them, and waits for a
    // rival.
    let look = obj! { "hat" => "Crown", "face" => "Crown", "trim" => 7u32, "mode" => "wrap", "image" => "x" };
    say(
        stage,
        1,
        obj! { "t" => "join", "name" => " <b>Ada & \"Bo\"</b>  ", "team" => "blue", "look" => look },
    );
    say(stage, 1, obj! { "t" => "join", "name" => "again" });
    stage.wait(0.6);
    stage.connect(2);
    let login = obj! { "name" => "SuperUser", "password" => "wrong" };
    say(
        stage,
        2,
        obj! { "t" => "join", "name" => "superuser", "team" => "blue", "login" => login },
    );
    stage.wait(0.5);
    stage.connect(3);
    stage.say(
        3,
        r#"{"t":"join","name":12345678901234567000,"team":"purple","look":"hat"}"#,
    );
    stage.connect(4);
    let login = obj! { "name" => "superuser", "password" => SUPER };
    say(
        stage,
        4,
        obj! { "t" => "join", "team" => "red", "name" => "a name that is far too long", "login" => login },
    );
    stage.connect(5);
    say(stage, 5, obj! { "t" => "spectate" });
    // The countdown: nobody drives yet, emotes and resets wait for the match.
    let drive = |stage: &mut Stage, c: u64, s: f64, extra: &[(&str, Json)]| {
        let (life, _) = life_of(stage, c);
        let mut m = vec![
            ("t".to_owned(), Json::str("input")),
            ("q".to_owned(), Json::from(life)),
            ("s".to_owned(), Json::Num(s)),
            ("throttle".to_owned(), Json::Num(1.0)),
            ("steer".to_owned(), Json::Num(0.3)),
        ];
        for (key, value) in extra {
            match m.iter_mut().find(|(k, _)| k == key) {
                Some(entry) => entry.1 = value.clone(),
                None => m.push(((*key).to_owned(), value.clone())),
            }
        }
        stage.send(c, &Json::Obj(m));
    };
    let mut s = 0.0;
    stage.seconds(1.0, |stage, _| {
        s += 1.0;
        drive(stage, 1, s, &[]);
        say(stage, 1, emote(1.0));
    });
    say(stage, 1, obj! { "t" => "reset" });
    stage.seconds(1.2, |stage, _| {
        s += 1.0;
        drive(stage, 1, s, &[]);
    });
    // Playing. Commands in batches, late, stale, twice, out of range and for another life.
    for i in 0..60 {
        if i % 4 == 0 {
            s += 4.0;
            drive(stage, 1, s, &[("n", n(4))]);
        }
        match i {
            10 => {
                drive(stage, 3, 3.0, &[("n", n(99))]);
                drive(stage, 3, 3.0, &[("n", n(2))]);
                drive(stage, 3, 2.0, &[]);
                drive(stage, 3, 9.5, &[]);
                drive(
                    stage,
                    3,
                    10.0,
                    &[("throttle", n(7)), ("steer", Json::Num(-7.0))],
                );
                drive(stage, 3, 11.0, &[("throttle", Json::str("full"))]);
            }
            12 => say(
                stage,
                3,
                obj! { "t" => "input", "q" => 99u32, "s" => 50u32, "throttle" => 1u32, "steer" => 0u32 },
            ),
            20 => {
                say(stage, 1, emote(2.0));
                say(stage, 1, emote(1.0));
                say(stage, 3, emote(99.0));
                say(stage, 3, emote(0.5));
                say(stage, 4, emote(0.0));
            }
            30 => {
                say(stage, 2, obj! { "t" => "give", "w" => "heavy" });
                say(stage, 4, obj! { "t" => "give", "w" => "nonsense" });
                say(
                    stage,
                    4,
                    obj! { "t" => "give", "w" => "molotov", "x" => "nonsense", "i" => 0u32 },
                );
                say(
                    stage,
                    4,
                    obj! { "t" => "give", "w" => "rocket", "i" => 0u32 },
                );
            }
            34 => {
                let (_, pickup) = life_of(stage, 4);
                let seen = stage.now - 120.0;
                say(
                    stage,
                    4,
                    obj! { "t" => "fire", "d" => 1u32, "s" => 1u32, "w" => 0u32 },
                );
                say(
                    stage,
                    4,
                    obj! { "t" => "fire", "d" => 1u32, "s" => 1.5, "w" => 1u32 },
                );
                say(
                    stage,
                    4,
                    obj! { "t" => "fire", "d" => 1u32, "s" => 2u32, "w" => pickup, "v" => seen, "b" => 500u32 },
                );
                let (_, pickup) = life_of(stage, 4);
                say(
                    stage,
                    4,
                    obj! { "t" => "fire", "d" => 0u32, "s" => 3u32, "w" => pickup, "h" => 0.4 },
                );
                say(
                    stage,
                    4,
                    obj! { "t" => "fire", "d" => 0u32, "s" => 2u32, "w" => 1u32, "c" => 1u32 },
                );
            }
            // What only the super user may ask: an enemy to try things on, of a kind there
            // is and of one there is not, and the bots sent away and let back in.
            36 => {
                say(stage, 2, obj! { "t" => "dummy" });
                say(
                    stage,
                    4,
                    obj! { "t" => "dummy", "k" => "nonsense", "i" => 0u32 },
                );
                say(
                    stage,
                    4,
                    obj! { "t" => "dummy", "k" => "drive", "i" => 0u32 },
                );
                say(stage, 4, obj! { "t" => "bots" });
                say(stage, 4, obj! { "t" => "bots" });
            }
            40 => {
                say(stage, 3, obj! { "t" => "ram", "v" => 1u32 });
                say(stage, 3, obj! { "t" => "ram", "v" => "x" });
                say(stage, 3, obj! { "t" => "ram" });
                say(stage, 3, obj! { "t" => "reset" });
                say(stage, 3, obj! { "t" => "reset" });
                say(stage, 5, obj! { "t" => "reset" });
                say(stage, 2, obj! { "t" => "nothing" });
            }
            // A spectator and a driver fall behind: they are sent no positions for a
            // while, and then everything that happened meanwhile at once.
            44 => {
                stage.congest(5, true);
                stage.congest(4, true);
            }
            46 => say(stage, 2, emote(3.0)),
            50 => say(stage, 1, obj! { "t" => "reset" }),
            56 => {
                stage.congest(5, false);
                stage.congest(4, false);
            }
            _ => {}
        }
        stage.tick();
    }
    say(stage, 2, obj! { "t" => "spectate" });
    stage.wait(0.3);
    say(
        stage,
        2,
        obj! { "t" => "join", "name" => "Back", "team" => "red" },
    );
    stage.close(5);
    stage.wait(1.0);
    // One side leaves: the other waits, and the match is called off after ten seconds.
    stage.close(4);
    stage.wait(0.4);
    say(stage, 2, obj! { "t" => "spectate" });
    stage.wait(3.5);
    // The time runs out level: overtime, a draw, the results, and the next match's
    // countdown.
    stage.connect(6);
    say(
        stage,
        6,
        obj! { "t" => "join", "name" => "Late", "team" => "red" },
    );
    stage.wait(24.0);
    for c in [1, 3, 6, 2] {
        stage.close(c);
    }
    // Nobody is left: the room starts over, and the next visitor finds a fresh match.
    stage.wait(0.2);
    stage.reset();
    stage.connect(7);
    say(stage, 7, obj! { "t" => "join", "name" => "Next" });
    stage.wait(0.3);
    whole
}

fn levels(red: &str, blue: &str) -> Json {
    obj! { "red" => red, "blue" => blue }
}

/// The quick match as `simtest` plays it: four bots a side and nobody else, seen by one
/// spectator. To the last capture, through the results and into the next match.
fn skirmish(arena: &'static Arena, seed: u32) -> Stage {
    let rules = options(&[
        ("bots", true.into()),
        ("botCount", Json::Null),
        ("botLevel", levels("normal", "normal")),
        ("alwaysRun", true.into()),
        ("capLimit", n(2)),
        ("matchSeconds", n(100)),
        ("overtimeSeconds", n(15)),
        ("flagReturnSeconds", n(8)),
    ]);
    let mut stage = Stage::new(arena, rules, seed);
    stage.wait(0.25); // it runs with nobody there
    watch(&mut stage, 1);
    until_over(&mut stage, 150, 16, |_, _| {});
    stage
}

/// A private room: five bots, easy ones for red and hard ones for blue, and people who
/// come and go. Each arrival and each departure moves bots between the sides or sends one
/// home.
fn room(arena: &'static Arena, seed: u32) -> Stage {
    let rules = options(&[
        ("bots", true.into()),
        ("botCount", n(5)),
        ("botLevel", levels("easy", "hard")),
        ("capLimit", n(2)),
        ("matchSeconds", n(70)),
        ("countdownSeconds", n(2)),
        ("overtimeSeconds", n(10)),
        ("flagReturnSeconds", n(6)),
    ]);
    let mut stage = Stage::new(arena, rules, seed);
    let mut pilots: Vec<Pilot> = Vec::new();
    until_over(&mut stage, 80, 14, |stage, i| {
        let at = |s: u32| i == seconds(s);
        let leave = |stage: &mut Stage, pilots: &mut Vec<Pilot>, c: u64| {
            stage.close(c);
            pilots.retain(|pilot| pilot.c != c);
        };
        if at(0) {
            let who = Who {
                lag: 70.0,
                view: Some(48.0),
                ..Who::named("Ada", Some(Team::Red))
            };
            pilots.push(Pilot::join(stage, 1, who));
        } else if at(6) {
            watch(stage, 9);
        } else if at(9) {
            let who = Who {
                level: Level::Normal,
                style: Style::Guard,
                ..Who::named("Bo", Some(Team::Red))
            };
            pilots.push(Pilot::join(stage, 2, who));
        } else if at(16) {
            let who = Who {
                lag: 120.0,
                style: Style::Hunter,
                login: Some(SUPER),
                arsenal: rules_weapons(),
                ..Who::named("Cy", Some(Team::Blue))
            };
            pilots.push(Pilot::join(stage, 3, who));
        } else if at(27) {
            leave(stage, &mut pilots, 2);
        } else if at(38) {
            pilots.push(Pilot::join(stage, 4, Who::named("Di", None)));
        } else if at(47) {
            leave(stage, &mut pilots, 1);
        } else if at(55) {
            stage.send(3, &obj! { "t" => "spectate" });
        } else if at(62) {
            leave(stage, &mut pilots, 4);
        }
        for pilot in &mut pilots {
            pilot.act(stage);
        }
    });
    stage
}

/// The Randomizer: every pickup comes in one of its mixes. Two bots a side open the loot
/// boxes, and a super user takes every weapon in every mix it has and tries it on them.
fn mixed(arena: &'static Arena, seed: u32) -> Stage {
    let rules = options(&[
        ("bots", true.into()),
        ("botCount", n(4)),
        ("botLevel", levels("normal", "hard")),
        ("random", true.into()),
        ("capLimit", n(2)),
        ("matchSeconds", n(70)),
        ("overtimeSeconds", n(10)),
        ("flagReturnSeconds", n(6)),
    ]);
    let mut stage = Stage::new(arena, rules, seed);
    let who = Who {
        login: Some(SUPER),
        style: Style::Hunter,
        arsenal: rules_weapons(),
        mixes: true,
        lag: 80.0,
        ..Who::named("Ada", Some(Team::Red))
    };
    let mut pilot = Pilot::join(&mut stage, 1, who);
    watch(&mut stage, 9);
    until_over(&mut stage, 90, 6, |stage, _| pilot.act(stage));
    stage
}
