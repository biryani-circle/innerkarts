//! The server's own bots in a real game: the tests of `tests/bots.test.js`,
//! `tests/netcode.test.js` and `tests/rooms.test.js` that need a `Game` with bots in it.
//!
//! The rest of `tests/bots.test.js` makes no game and is in `bots.rs`. That a match with
//! bots is the match the JavaScript server played, frame for frame, is `transcript.rs`.

mod support;

use std::collections::BTreeMap;
use std::f64::consts::PI;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::bots::{Job, Style};
use innerkarts_sim::game::{Cause, GameConfig};
use innerkarts_sim::js;
use innerkarts_sim::net::net;
use innerkarts_sim::setup::Level;
use innerkarts_sim::team::Team;
use serde_json::json;
use support::table::{Table, in_each_arena};

/// `match(t, options)`: a match that runs with nobody watching and that nobody wins.
fn endless(arena: &'static Arena, level: Level, seed: u32) -> Table {
    let config = GameConfig {
        always_run: true,
        cap_limit: 99,
        match_seconds: 9999.0,
        ..GameConfig::default()
    }
    .with_bot_level(level);
    Table::seeded(arena, config, seed)
}

/// How many drivers of a team are bots, or are not.
fn count(table: &mut Table, team: Team, bot: bool) -> usize {
    let lab = table.lab();
    let drivers = lab.drivers().into_iter().map(|id| lab.driver(id));
    drivers.filter(|p| p.team == team && p.bot == bot).count()
}

#[test]
fn bots_do_not_drive_in_circles() {
    /// Where a kart was, and how far it had turned in all by then.
    struct Noted {
        x: f64,
        z: f64,
        yaw: f64,
        turned: f64,
    }
    in_each_arena(|arena| {
        let mut table = endless(arena, Level::Hard, 7);
        let mut past: BTreeMap<u32, Vec<Noted>> = BTreeMap::new();
        let (mut laps, mut total) = (0u32, 0u32);
        // Three minutes. Where each kart was is noted about 30 times a second and kept
        // for four seconds.
        let note = net().ticks_in(1000.0 / 30.0);
        let noted = |ms: f64| js::round(ms / (f64::from(note) * net().tick_ms)) as usize;
        for i in 0..net().ticks_in(180_000.0) {
            table.tick(1);
            if i % note != 0 {
                continue;
            }
            let lab = table.lab();
            for id in lab.drivers() {
                if !lab.driver(id).alive {
                    past.remove(&id);
                    continue;
                }
                let k = lab.kart(id);
                let history = past.entry(id).or_default();
                let turned = history.last().map_or(0.0, |last| {
                    let turn = k.yaw - last.yaw;
                    last.turned + turn.sin().atan2(turn.cos())
                });
                history.push(Noted {
                    x: k.x,
                    z: k.z,
                    yaw: k.yaw,
                    turned,
                });
                if history.len() > noted(4000.0) {
                    history.remove(0);
                }
                total += 1;
                let first = &history[0];
                let full_turn = (turned - first.turned).abs() > 2.0 * PI;
                let on_the_spot = js::hypot(k.x - first.x, k.z - first.z) < 14.0;
                if history.len() > noted(3000.0) && full_turn && on_the_spot {
                    laps += 1;
                }
            }
        }
        assert!(total > 30_000, "the karts were on the track: {total} notes");
        let share = f64::from(laps) / f64::from(total);
        assert!(share < 0.04, "{:.1}% of the time", 100.0 * share);
    });
}

#[test]
fn a_hunter_goes_after_whoever_killed_it() {
    in_each_arena(|arena| {
        let mut table = endless(arena, Level::Normal, 7);
        let lab = table.lab();
        let all = lab.drivers();
        let is_hunter = |id: &u32| lab.brain(*id).is_some_and(|b| b.style() == Style::Hunter);
        let hunter = all.iter().copied().find(is_hunter).expect("a hunter");
        let team = lab.driver(hunter).team;
        let foes: Vec<u32> = (all.iter().copied())
            .filter(|id| lab.driver(*id).team != team)
            .collect();
        // It settles on someone as soon as its team has planned and it has thought.
        table.tick(net().bot_think_every * 2);
        let brain = |table: &mut Table| table.lab().brain(hunter).cloned().expect("a brain");
        assert_eq!(brain(&mut table).job(), Job::Kill);
        let first = brain(&mut table).mark().expect("a hunter has a mark");
        assert!(foes.contains(&first));

        // Somebody else wrecks it. With its next life it is after that one.
        let foe = if first == foes[2] { foes[1] } else { foes[2] };
        let now = table.now;
        table.lab().kill(hunter, Some(foe), Cause::Rocket, now);
        table.lab().spawn(hunter, now);
        table.tick(net().bot_think_every);
        assert_eq!(brain(&mut table).mark(), Some(foe));
    });
}

#[test]
fn bots_think_32_times_a_second_not_all_at_once_and_hold_the_wheel_in_between() {
    in_each_arena(|arena| {
        let mut table = endless(arena, Level::Normal, 11);
        let bots = table.lab().drivers();
        assert_eq!(bots.len(), 8);
        let thoughts = |table: &mut Table, id: u32| {
            let lab = table.lab();
            lab.brain(id).expect("a bot has a brain").thoughts()
        };
        let every = u64::from(net().bot_think_every);
        let mut thought_at: BTreeMap<u32, Vec<u64>> = BTreeMap::new();
        let (mut held, mut driven, mut busiest) = (0u32, 0u32, 0usize);
        for _ in 0..net().tick_hz as u32 {
            let before: Vec<_> = (bots.iter())
                .map(|&id| (thoughts(&mut table, id), table.lab().held(id)))
                .collect();
            table.tick(1);
            let (ticks, now) = (table.lab().ticks(), table.now);
            let mut thinking = 0;
            for (&id, (thoughts_before, held_before)) in bots.iter().zip(before) {
                let thought = thoughts(&mut table, id) - thoughts_before;
                assert!(thought <= 1, "one thought a tick at most");
                if thought == 1 {
                    thinking += 1;
                    thought_at.entry(id).or_default().push(ticks);
                }
                let p = table.lab().driver(id);
                if !p.alive || p.frozen_until > now {
                    continue;
                }
                driven += 1;
                if thought == 0 {
                    held += 1;
                    assert_eq!(table.lab().held(id), held_before);
                }
            }
            busiest = busiest.max(thinking);
        }
        for id in &bots {
            let ticks = &thought_at[id];
            assert_eq!(ticks.len() as f64, net().bot_think_hz, "bot {id}");
            assert!(ticks.windows(2).all(|pair| pair[1] - pair[0] == every));
        }
        let at_once = bots.len().div_ceil(every as usize);
        assert!(busiest <= at_once, "{busiest} bots think in one tick");
        assert_eq!(u64::from(held), u64::from(driven) * (every - 1) / every);
        let lab = table.lab();
        let fast = |id: &u32| js::hypot(lab.kart(*id).vx, lab.kart(*id).vz) > 10.0;
        assert!(bots.iter().any(fast), "and they drive");
    });
}

#[test]
fn a_custom_game_keeps_the_chosen_number_of_bots_and_evens_out_the_teams() {
    in_each_arena(|arena| {
        let config = GameConfig {
            bot_count: Some(5),
            ..GameConfig::default()
        };
        let mut table = Table::new(arena, config);
        let join = |table: &mut Table, name: &str| {
            table.join_with(json!({ "t": "join", "name": name, "team": "red" }))
        };
        join(&mut table, "A");
        let bots = |table: &mut Table| [Team::Red, Team::Blue].map(|team| count(table, team, true));
        assert_eq!(bots(&mut table), [2, 3]);
        // Friends can share a side and let the bots oppose them.
        join(&mut table, "B");
        let c = join(&mut table, "C");
        assert_eq!(count(&mut table, Team::Red, false), 3);
        assert_eq!(bots(&mut table), [1, 4]);
        table.close(c.conn);
        assert_eq!(bots(&mut table).iter().sum::<usize>(), 5);
    });
}

#[test]
fn a_bot_that_leaves_takes_its_brain_along_and_the_scoreboard_names_each_style() {
    in_each_arena(|arena| {
        let mut table = Table::new(arena, GameConfig::default());
        let watcher = table.watch();
        let roster = table.got(watcher, "roster").last().copied().cloned();
        let list = roster.expect("a scoreboard")["list"].clone();
        let styles: Vec<&str> = (list.as_array().expect("drivers").iter())
            .map(|p| p["st"].as_str().expect("a bot's style"))
            .collect();
        assert_eq!(styles.len(), 8);
        for team in styles.chunks(4) {
            assert_eq!(team[..3], ["Runner", "Guard", "Hunter"]);
        }
        // A human takes the place of a red bot: the last one hired goes, brain and all.
        let before = table.lab().drivers();
        let human = table.join("red");
        let after = table.lab().drivers();
        let gone: Vec<u32> = (before.iter().copied())
            .filter(|id| !after.contains(id))
            .collect();
        assert_eq!(gone, [before[3]]);
        assert!(table.lab().brain(gone[0]).is_none());
        assert!(table.lab().brain(human.id).is_none());
        assert_eq!(after.len(), 8);
        table.update(8);
    });
}
