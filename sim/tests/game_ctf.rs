//! Capture the flag, and the life of a match: a port of `tests/ctf.test.js`.
//!
//! Left out:
//! * "a kart that drives into another is held back, and the two give way alike", "both
//!   teams have the same way to go, from the flag, the spawns and the pickups" and
//!   "reckless driving rarely leaves Showdown and never gets a kart stuck in a wall" make no
//!   `Game`. They test `shared/physics.js` and `shared/map.js`, which the golden suites
//!   (`physics.rs`, `drive.rs`, `surfaces.rs`) hold to the JavaScript.
//!
//! Changed: "a flag carrier drives as fast as everyone else" compares, in JavaScript, a
//! fresh kart with the carrier's kart object after copying the fresh one over it, which
//! shows that no leftover field slows a carrier down. A Rust kart has no such fields, so
//! here the carrier is driven through the game and compared with a free kart instead.
//!
//! The JavaScript harness joins drivers without sockets and swaps `broadcastSnapshot` for a
//! function that moves `game.events` into a `log`. Here every driver has a socket, and the
//! log is what the first driver's socket was told, plus what no snapshot has carried yet.

mod support;

use std::ops::{Deref, DerefMut};

use innerkarts_sim::arena::Arena;
use innerkarts_sim::game::lab::Driver;
use innerkarts_sim::game::{Cause, ConnId, Event, GameConfig, Winner};
use innerkarts_sim::kart::Kart;
use innerkarts_sim::net::net;
use innerkarts_sim::physics::{Input, step_kart};
use innerkarts_sim::rules::{FlagState, Phase, Weapon, rules};
use innerkarts_sim::team::{PerTeam, Team};
use serde_json::{Value, json};
use support::table::{Seat, Table, in_each_arena};

/// A point on the ground.
#[derive(Clone, Copy)]
struct Place {
    x: f64,
    z: f64,
}

impl Place {
    fn moved(self, dx: f64, dz: f64) -> Place {
        Place {
            x: self.x + dx,
            z: self.z + dz,
        }
    }
}

/// An empty stretch of ground away from both bases (`FIELD`).
fn field(arena: &Arena) -> Place {
    match arena.name.as_str() {
        "showdown" => Place { x: 95.0, z: 35.0 },
        _ => Place { x: 66.0, z: 0.0 },
    }
}

/// A place with nothing below (`VOID`).
const VOID: Place = Place { x: 0.0, z: 1000.0 };

/// How many steps a kart makes in this many seconds (`stepsIn`).
fn steps_in(seconds: f64) -> u32 {
    (seconds / net().step).round() as u32
}

/// After this many ms a flag on its way back has surely landed (`home`).
fn home() -> f64 {
    rules().ctf.return_ms + 2.0 * net().tick_ms
}

/// A match without bots on a table: `match(t, options)`.
struct Match {
    table: Table,
    /// The socket whose snapshots are the log.
    first: Option<ConnId>,
}

impl Deref for Match {
    type Target = Table;

    fn deref(&self) -> &Table {
        &self.table
    }
}

impl DerefMut for Match {
    fn deref_mut(&mut self) -> &mut Table {
        &mut self.table
    }
}

impl Match {
    fn new(arena: &'static Arena) -> Match {
        Match::with(arena, GameConfig::default())
    }

    /// `match(t, options)`: these options, and no bots.
    fn with(arena: &'static Arena, options: GameConfig) -> Match {
        let config = GameConfig {
            bots: false,
            ..options
        };
        Match {
            table: Table::new(arena, config),
            first: None,
        }
    }

    /// A driver joins under the team's name, without the guard of a fresh spawn.
    fn join(&mut self, team: &str) -> Seat {
        self.join_as(team, team)
    }

    fn join_as(&mut self, team: &str, name: &str) -> Seat {
        let seat = self
            .table
            .join_with(json!({ "t": "join", "name": name, "team": team }));
        self.lab().set_shield_until(seat.id, 0.0);
        self.first.get_or_insert(seat.conn);
        seat
    }

    /// Stands a kart on the ground at a place, facing along z.
    fn put(&mut self, p: Seat, at: Place) {
        let y = self.arena.surfaces.ground_at(at.x, at.z, 50.0);
        self.put_at(p, at, y);
    }

    fn put_at(&mut self, p: Seat, at: Place, y: f64) {
        self.lab().put(p.id, Kart::new(at.x, y, at.z, 0.0));
    }

    fn base(&self, team: Team) -> Place {
        let base = self.arena.flag_bases[team];
        Place {
            x: base.x,
            z: base.z,
        }
    }

    /// Puts a driver on the enemy's flag for one tick.
    fn steal(&mut self, p: Seat) {
        let enemy = self.driver(p).team.other();
        let base = self.base(enemy);
        self.put(p, base);
        self.tick(1);
    }

    fn driver(&mut self, p: Seat) -> Driver {
        self.lab().driver(p.id)
    }

    fn kill(&mut self, victim: Seat, attacker: Option<Seat>, how: Cause) {
        let now = self.now;
        self.lab().kill(victim.id, attacker.map(|a| a.id), how, now);
    }

    fn leave(&mut self, p: Seat) {
        let now = self.now;
        self.lab().remove_player(p.id, now);
    }

    fn drop_flag(&mut self, p: Seat) {
        let now = self.now;
        self.lab().drop_flag(p.id, now);
    }

    fn spawn(&mut self, p: Seat) {
        let now = self.now;
        self.lab().spawn(p.id, now);
    }

    /// Hands a driver a weapon and presses the button, as `giveWeapon` and `press` do.
    fn use_weapon(&mut self, p: Seat, weapon: Weapon) {
        let now = self.now;
        self.lab().give_weapon(p.id, weapon, now);
        self.lab().press(p.id, 0.0, now);
    }

    fn flag_state(&mut self, team: Team) -> FlagState {
        self.lab().flag(team).state
    }

    fn phase(&mut self) -> Phase {
        self.lab().phase()
    }

    /// Everything that has happened, oldest first, as the browser is told: `log`.
    fn log(&mut self) -> Vec<Value> {
        let mut log = Vec::new();
        if let Some(first) = self.first {
            for snapshot in self.table.got(first, "s") {
                log.extend(snapshot["e"].as_array().into_iter().flatten().cloned());
            }
        }
        log.extend(self.lab().events().iter().map(told));
        log
    }

    /// How often something of this kind happened (`log.filter((e) => e.k === kind).length`).
    fn count(&mut self, kind: &str) -> usize {
        self.log().iter().filter(|e| e["k"] == kind).count()
    }

    /// What became of the flags, in order (`flagLog`).
    fn flag_log(&mut self) -> Vec<String> {
        let news = |e: &Value| e["a"].as_str().map(str::to_owned);
        let log = self.log();
        log.iter()
            .filter(|e| e["k"] == "flag")
            .filter_map(news)
            .collect()
    }
}

/// An event no snapshot has carried yet, with the fields these tests read.
fn told(event: &Event) -> Value {
    match event {
        Event::Flag { news, .. } => json!({ "k": "flag", "a": news.name() }),
        Event::Kill { flag, .. } => json!({ "k": "kill", "f": flag.map(Team::name) }),
        other => json!({ "k": other.kind() }),
    }
}

const fn score(red: u32, blue: u32) -> PerTeam<u32> {
    PerTeam { red, blue }
}

#[test]
fn flags_only_make_the_transitions_in_the_table() {
    in_each_arena(|arena| {
        let mut m = Match::new(arena);
        let ctf = &rules().ctf;
        for from in &ctf.flag_states {
            for to in &ctf.flag_states {
                m.lab().set_flag_state(Team::Red, *from);
                let allowed = ctf.flag_moves.get(from).is_some_and(|m| m.contains(to));
                assert_eq!(
                    m.lab().move_flag(Team::Red, *to),
                    allowed,
                    "{from:?} to {to:?}"
                );
            }
        }
    });
}

#[test]
fn a_full_steal_and_capture_scores_once_sends_the_flag_home_and_credits_the_driver() {
    in_each_arena(|arena| {
        let mut m = Match::new(arena);
        let (red, blue) = (m.join("red"), m.join("blue"));
        m.put(blue, field(arena));
        m.steal(red);
        assert_eq!(m.flag_state(Team::Blue), FlagState::Carried);
        let base = m.base(Team::Red);
        m.put(red, base);
        m.wait(670.0);
        assert_eq!(m.lab().score(), score(1, 0));
        assert_eq!(m.driver(red).caps, 1);
        assert_eq!(m.flag_state(Team::Blue), FlagState::Resetting);
        m.wait(home());
        assert_eq!(m.flag_state(Team::Blue), FlagState::Home);
        assert_eq!(m.flag_log(), ["taken", "captured"]);
    });
}

#[test]
fn of_two_drivers_in_reach_on_the_same_tick_only_the_closest_gets_the_flag() {
    in_each_arena(|arena| {
        let mut m = Match::new(arena);
        let far = m.join_as("red", "first");
        let blue = m.join("blue");
        let near = m.join_as("red", "second");
        let base = m.base(Team::Blue);
        m.put(blue, field(arena));
        m.put(
            far,
            Place {
                x: base.x + 3.0,
                z: 0.0,
            },
        );
        m.put(near, Place { x: base.x, z: 1.0 });
        m.tick(1);
        assert_eq!(m.lab().flag(Team::Blue).carrier, near.id);
        assert_eq!(m.driver(far).carrying, None);
        m.wait(330.0);
        assert_eq!(
            m.flag_log(),
            ["taken"],
            "a carried flag cannot be taken again"
        );
    });
}

#[test]
fn no_capture_while_the_own_flag_is_stolen_and_the_driver_is_told_why_without_spam() {
    in_each_arena(|arena| {
        let mut m = Match::new(arena);
        let (red, blue) = (m.join("red"), m.join("blue"));
        m.steal(blue);
        m.steal(red);
        assert_eq!(m.flag_state(Team::Red), FlagState::Carried);
        assert_eq!(
            m.flag_state(Team::Blue),
            FlagState::Carried,
            "both flags can be away"
        );
        let (red_base, blue_base) = (m.base(Team::Red), m.base(Team::Blue));
        m.put(red, red_base);
        m.put(blue, blue_base);
        m.wait(2000.0);
        assert_eq!(m.lab().score(), score(0, 0), "neither side can score");
        let reminders = m.flag_log().iter().filter(|a| *a == "blocked").count();
        assert_eq!(reminders, 2, "one reminder each");
        m.put(blue, field(arena));
        m.tick(1);
        m.kill(blue, Some(red), Cause::Rocket);
        m.tick(1);
        assert_eq!(m.flag_state(Team::Red), FlagState::Dropped);
        assert_eq!(m.lab().score().red, 0, "a dropped flag is not home either");
        let mate = m.join_as("red", "mate");
        m.put(mate, field(arena));
        m.tick(1);
        assert_eq!(m.flag_state(Team::Red), FlagState::Returning);
        assert_eq!(m.driver(mate).returns, 1);
        assert_eq!(m.lab().score().red, 0);
        m.wait(home());
        assert_eq!(m.lab().score().red, 1, "counts the moment the flag is home");
    });
}

#[test]
fn an_eliminated_carrier_drops_the_flag_where_it_was_wrecked() {
    in_each_arena(|arena| {
        let mut m = Match::new(arena);
        let (red, blue) = (m.join("red"), m.join("blue"));
        m.steal(red);
        let at = field(arena);
        let y = arena.surfaces.ground_at(at.x, at.z, 50.0);
        m.put_at(red, at, y + 5.0);
        m.lab().kart_mut(red.id).grounded = false;
        m.kill(red, Some(blue), Cause::Rocket);
        let f = m.lab().flag(Team::Blue);
        assert_eq!(
            (f.state, f.x, f.z, f.y),
            (FlagState::Dropped, at.x, at.z, y + 5.0)
        );
        let mut top = f.y;
        for _ in 0..net().ticks_in(1500.0) {
            m.tick(1);
            let f = m.lab().flag(Team::Blue);
            top = top.max(f.y);
            assert!(f.y >= y);
        }
        assert!(top > y + 5.0, "pops up first");
        assert_eq!(m.lab().flag(Team::Blue).y, y, "then rests on the ground");
        let log = m.log();
        let kill = log.iter().find(|e| e["k"] == "kill").expect("a kill");
        assert_eq!(kill["f"], "blue");
    });
}

#[test]
fn a_carrier_wrecked_inside_the_capture_zone_does_not_score() {
    in_each_arena(|arena| {
        let mut m = Match::new(arena);
        let (red, blue) = (m.join("red"), m.join("blue"));
        m.put(blue, field(arena));
        m.steal(red);
        let base = m.base(Team::Red);
        m.put(red, base);
        m.kill(red, Some(blue), Cause::Rocket);
        m.wait(170.0);
        assert_eq!(m.lab().score().red, 0);
        assert_eq!(m.flag_state(Team::Blue), FlagState::Dropped);
    });
}

#[test]
fn either_team_can_reach_a_dropped_flag_and_left_alone_it_goes_home_on_a_timer() {
    in_each_arena(|arena| {
        let options = GameConfig {
            flag_return_seconds: 5.0,
            ..GameConfig::default()
        };
        let mut m = Match::with(arena, options);
        let (red, blue) = (m.join("red"), m.join("blue"));
        let mate = m.join_as("red", "mate");
        let at = field(arena);
        m.put(blue, at.moved(0.0, 15.0));
        m.steal(red);
        m.put(red, at);
        m.tick(1);
        m.drop_flag(red);
        m.wait(330.0);
        assert_eq!(
            m.flag_state(Team::Blue),
            FlagState::Dropped,
            "the driver who let go has to wait"
        );
        m.put(red, at.moved(0.0, -15.0));
        m.put(mate, at);
        m.tick(1);
        assert_eq!(m.lab().flag(Team::Blue).carrier, mate.id);
        m.drop_flag(mate);
        m.put(mate, at.moved(0.0, -15.0));
        let now = m.now;
        assert_eq!(m.lab().returns_in(Team::Blue, now), 5.0);
        m.wait(5000.0 - 70.0);
        assert_eq!(m.flag_state(Team::Blue), FlagState::Dropped);
        m.wait(130.0);
        assert_eq!(m.flag_state(Team::Blue), FlagState::Resetting);
        let base = m.base(Team::Blue);
        m.put(mate, base);
        m.tick(1);
        assert_eq!(
            m.driver(mate).carrying,
            None,
            "cannot be grabbed on its way home"
        );
        m.put(mate, at);
        m.wait(home());
        assert_eq!(m.flag_state(Team::Blue), FlagState::Home);
    });
}

#[test]
fn a_flag_lost_off_the_map_by_reset_fall_or_disconnect_is_never_lost() {
    in_each_arena(|arena| {
        let mut m = Match::new(arena);
        let (red, blue) = (m.join("red"), m.join("blue"));
        let at = field(arena);
        m.put(blue, at);
        m.steal(red);
        m.put_at(red, VOID, 0.0);
        m.kill(red, None, Cause::Fell);
        assert_eq!(m.flag_state(Team::Blue), FlagState::Resetting);
        m.wait(home());
        assert_eq!(m.flag_state(Team::Blue), FlagState::Home);
        let other = m.join_as("red", "other");
        m.steal(other);
        m.put(other, at);
        m.put(blue, at.moved(0.0, 15.0));
        m.tick(1);
        m.leave(other);
        m.tick(1);
        assert_eq!(m.flag_state(Team::Blue), FlagState::Dropped);
        assert_eq!(m.lab().flag(Team::Blue).carrier, 0);
    });
}

#[test]
fn spawn_protection_ends_on_stealing_or_shooting_and_by_itself() {
    in_each_arena(|arena| {
        let mut m = Match::new(arena);
        let (red, blue) = (m.join("red"), m.join("blue"));
        m.spawn(red);
        assert!(m.driver(red).shield_until > m.now);
        m.steal(red);
        assert_eq!(m.driver(red).shield_until, 0.0);
        m.spawn(blue);
        m.put(blue, field(arena));
        m.use_weapon(blue, Weapon::Rocket);
        assert_eq!(m.driver(blue).shield_until, 0.0);
        m.spawn(blue);
        m.use_weapon(blue, Weapon::Shield);
        assert!(
            m.driver(blue).shield_until > m.now + 4000.0,
            "Invincibility itself still protects"
        );
        m.spawn(blue);
        m.wait(2670.0);
        assert!(m.driver(blue).shield_until <= m.now);
    });
}

#[test]
fn a_match_waits_for_both_teams_counts_down_plays_and_restarts_clean() {
    in_each_arena(|arena| {
        let options = GameConfig {
            countdown_seconds: 3.0,
            cap_limit: 1,
            ..GameConfig::default()
        };
        let mut m = Match::with(arena, options);
        let red = m.join("red");
        m.wait(170.0);
        assert_eq!(m.phase(), Phase::Waiting);
        m.steal(red);
        assert_eq!(
            m.driver(red).carrying,
            None,
            "flags are locked before the start"
        );
        let blue = m.join("blue");
        m.tick(1);
        assert_eq!(m.phase(), Phase::Countdown);
        let now = m.now;
        assert_eq!(m.lab().time_left(now), Some(3.0));
        let at = m.lab().kart(red.id).clone();
        let life = m.driver(red).spawn_seq;
        m.send(
            red.conn,
            json!({ "t": "input", "q": life, "s": 1, "throttle": 1, "steer": 0 }),
        );
        m.tick(1);
        assert_eq!(m.lab().kart(red.id).speed, 0.0, "nobody gets a head start");
        assert_eq!(m.lab().kart(red.id).x, at.x);
        assert_eq!(m.driver(red).ack, 1.0);
        m.wait(3000.0);
        assert_eq!(m.phase(), Phase::Playing);
        assert_eq!(m.count("start"), 1);
        m.put(blue, field(arena));
        m.steal(red);
        let base = m.base(Team::Red);
        m.put(red, base);
        m.tick(1);
        assert_eq!(m.phase(), Phase::Ended);
        assert_eq!(m.lab().winner(), Some(Winner::Team(Team::Red)));
        m.wait(1000.0);
        assert_eq!(m.lab().score().red, 1);
        m.wait(12000.0);
        assert_eq!(m.phase(), Phase::Countdown);
        assert_eq!(m.lab().score(), score(0, 0));
        let driver = m.driver(red);
        assert_eq!(
            (driver.caps, driver.carrying, driver.alive, driver.team),
            (0, None, true, Team::Red)
        );
        assert_eq!(m.flag_state(Team::Blue), FlagState::Home);
        m.leave(blue);
        m.wait(70.0);
        assert_eq!(m.phase(), Phase::Waiting);
    });
}

#[test]
fn a_short_disconnect_does_not_end_the_match_an_empty_team_does() {
    in_each_arena(|arena| {
        let options = GameConfig {
            countdown_seconds: 1.0,
            ..GameConfig::default()
        };
        let mut m = Match::with(arena, options);
        m.join("red");
        let blue = m.join("blue");
        m.wait(1330.0);
        m.lab().set_score(score(1, 0));
        m.leave(blue);
        m.wait(5000.0);
        let blue = m.join("blue");
        m.wait(10000.0);
        assert_eq!((m.phase(), m.lab().score().red), (Phase::Playing, 1));
        m.leave(blue);
        m.wait(10330.0);
        assert_eq!(m.phase(), Phase::Waiting);
    });
}

#[test]
fn a_tie_goes_to_overtime_the_next_capture_wins_and_overtime_cannot_run_forever() {
    in_each_arena(|arena| {
        let options = GameConfig {
            match_seconds: 10.0,
            overtime_seconds: 5.0,
            ..GameConfig::default()
        };
        let mut m = Match::with(arena, options);
        let (red, blue) = (m.join("red"), m.join("blue"));
        m.put(blue, field(arena));
        m.wait(10030.0);
        assert_eq!(m.phase(), Phase::Overtime);
        assert_eq!(m.count("overtime"), 1);
        m.steal(red);
        let base = m.base(Team::Red);
        m.put(red, base);
        m.tick(1);
        assert_eq!(
            (m.phase(), m.lab().winner()),
            (Phase::Ended, Some(Winner::Team(Team::Red)))
        );
        let now = m.now;
        m.game.reset_match(now);
        m.wait(10030.0 + 5030.0);
        assert_eq!(
            (m.phase(), m.lab().winner()),
            (Phase::Ended, Some(Winner::Draw))
        );
    });
}

#[test]
fn a_capture_on_the_last_tick_of_the_match_counts() {
    in_each_arena(|arena| {
        let options = GameConfig {
            match_seconds: 10.0,
            ..GameConfig::default()
        };
        let mut m = Match::with(arena, options);
        let (red, blue) = (m.join("red"), m.join("blue"));
        m.put(blue, field(arena));
        m.steal(red);
        m.put(red, field(arena));
        while m.now - m.lab().start_t() < 10000.0 - 1.1 * net().tick_ms {
            m.tick(1);
        }
        let base = m.base(Team::Red);
        m.put(red, base);
        m.wait(70.0);
        assert_eq!(
            (m.phase(), m.lab().winner(), m.lab().score().red),
            (Phase::Ended, Some(Winner::Team(Team::Red)), 1)
        );
    });
}

#[test]
fn an_idle_server_starts_a_fresh_clock_for_its_first_visitor() {
    in_each_arena(|arena| {
        let options = GameConfig {
            match_seconds: 60.0,
            ..GameConfig::default()
        };
        let mut table = Table::new(arena, options);
        table.now += 10.0 * 60000.0; // the invite link was opened much later
        table.join_with(json!({ "t": "join", "name": "A", "team": "red" }));
        let now = table.now;
        assert_eq!(table.lab().time_left(now), Some(60.0));
    });
}

#[test]
fn without_bots_nobody_can_stack_a_team_and_full_teams_stay_full() {
    in_each_arena(|arena| {
        let mut m = Match::new(arena);
        for i in 0..6 {
            m.join_as("red", &format!("p{i}"));
        }
        let drivers = m.lab().drivers();
        let size = |m: &mut Match, team| {
            let on_team = |id: &&u32| m.lab().driver(**id).team == team;
            drivers.iter().filter(on_team).count()
        };
        assert_eq!((size(&mut m, Team::Red), size(&mut m, Team::Blue)), (3, 3));

        let mut mixed = mixed_match(arena);
        for i in 0..4 {
            let friend = join_red(&mut mixed, &format!("p{i}"));
            assert_eq!(
                mixed.lab().driver(friend.id).team,
                Team::Red,
                "bots oppose friends"
            );
        }
        let fifth = join_red(&mut mixed, "fifth");
        assert_eq!(mixed.lab().driver(fifth.id).team, Team::Blue);
    });
}

/// The last line of the JavaScript test above: with five people in, bots fill both teams
/// of four.
#[test]
fn full_teams_stay_full() {
    in_each_arena(|arena| {
        let mut mixed = mixed_match(arena);
        for i in 0..5 {
            join_red(&mut mixed, &format!("p{i}"));
        }
        assert_eq!(mixed.lab().drivers().len(), 8);
    });
}

/// `new Game({ teamSize: 4 })`: a match whose teams bots fill up.
fn mixed_match(arena: &'static Arena) -> Table {
    let options = GameConfig {
        team_size: 4,
        ..GameConfig::default()
    };
    Table::new(arena, options)
}

fn join_red(table: &mut Table, name: &str) -> Seat {
    table.join_with(json!({ "t": "join", "name": name, "team": "red" }))
}

#[test]
fn whoever_helped_wreck_a_kart_gets_an_assist() {
    in_each_arena(|arena| {
        let mut m = Match::new(arena);
        let (red, blue) = (m.join("red"), m.join("blue"));
        let mate = m.join_as("red", "mate");
        let now = m.now;
        m.lab().damage(blue.id, 40.0, red.id, Cause::Rocket, now);
        m.lab().damage(blue.id, 60.0, mate.id, Cause::Rocket, now);
        let (red, mate) = (m.driver(red), m.driver(mate));
        assert_eq!(
            (red.kills, red.assists, mate.kills, mate.assists),
            (0, 1, 1, 0)
        );
    });
}

#[test]
fn a_flag_carrier_drives_as_fast_as_everyone_else() {
    in_each_arena(|arena| {
        let mut m = Match::new(arena);
        let red = m.join("red");
        let blue = m.join("blue");
        m.put(blue, field(arena));
        m.steal(red);
        assert_eq!(m.driver(red).carrying, Some(Team::Blue));
        let mut free = m.lab().kart(red.id).clone();
        let life = m.driver(red).spawn_seq;
        for i in 0..steps_in(1.0) {
            let steer = if i > steps_in(0.5) { 1.0 } else { 0.0 };
            m.send(
                red.conn,
                json!({ "t": "input", "q": life, "s": i + 1, "throttle": 1, "steer": steer }),
            );
            m.tick(1);
            let input = Input {
                throttle: 1.0,
                steer,
            };
            step_kart(arena, &mut free, input, net().step, None);
        }
        assert_eq!(m.driver(red).carrying, Some(Team::Blue));
        let loaded = m.lab().kart(red.id).clone();
        assert!(loaded.speed > 10.0, "and it drove");
        assert_eq!(
            (loaded.speed, loaded.yaw, loaded.x),
            (free.speed, free.yaw, free.x)
        );
    });
}

#[test]
fn the_flag_of_the_winning_capture_still_lands_at_home_behind_the_results() {
    in_each_arena(|arena| {
        let options = GameConfig {
            cap_limit: 1,
            ..GameConfig::default()
        };
        let mut m = Match::with(arena, options);
        let red = m.join("red");
        let blue = m.join("blue");
        m.put(blue, field(arena));
        m.steal(red);
        let base = m.base(Team::Red);
        m.put(red, base);
        m.tick(1);
        assert_eq!(m.phase(), Phase::Ended);
        assert_eq!(m.flag_state(Team::Blue), FlagState::Resetting);
        m.wait(home());
        assert_eq!(m.phase(), Phase::Ended);
        assert_eq!(m.flag_state(Team::Blue), FlagState::Home);
        assert_eq!(m.lab().score(), score(1, 0));
    });
}

#[test]
fn without_a_time_limit_a_match_runs_until_one_team_has_ten_captures() {
    in_each_arena(|arena| {
        let mut m = Match::new(arena);
        assert_eq!(m.game.cap_limit(), 10);
        let start = m.now;
        assert_eq!(m.lab().time_left(start), None);
        let later = start + 5.0 * 3600.0 * 1000.0;
        m.lab().set_score(score(9, 9));
        m.lab().judge(later);
        assert_eq!(m.phase(), Phase::Playing);
        m.lab().set_score(score(10, 9));
        m.lab().judge(later);
        assert_eq!(m.phase(), Phase::Ended);
        assert_eq!(m.lab().winner(), Some(Winner::Team(Team::Red)));
    });
}
