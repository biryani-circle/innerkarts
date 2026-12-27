//! Checks at the boundary between team policy and live game.
use innerkarts_sim::{
    arena::Arena,
    bots::{
        Job, Mood,
        policy::{Play, Policy},
    },
    game::{Cause, ConnId, Game, GameConfig},
    net::net,
    rng::Rng,
    rules::Weapon,
    setup::Level,
    team::Team,
};
use serde_json::Value;

const NOW: f64 = 1e9;

fn game(level: Level, random: bool, enabled: bool) -> Game {
    let config = GameConfig {
        always_run: true,
        trained_bots: enabled,
        random,
        ..GameConfig::default()
    }
    .with_bot_level(level);
    Game::new(config, Arena::stormspire(), Rng::from_seed(19), NOW)
}

fn advance(game: &mut Game, ticks: u32) {
    for _ in 0..ticks {
        let now = NOW + (game.lab().ticks() + 1) as f64 * net().tick_ms;
        game.tick(now);
    }
}

#[test]
fn only_enabled_hard_teams_use_the_policy_in_the_randomizer_too() {
    for (level, random, enabled, active) in [
        (Level::Normal, false, true, false),
        (Level::Easy, false, true, false),
        (Level::Hard, true, true, true),
        (Level::Hard, true, false, false),
        (Level::Hard, false, false, false),
        (Level::Hard, false, true, true),
    ] {
        let mut g = game(level, random, enabled);
        advance(&mut g, 1);
        let lab = g.lab();
        for id in lab.drivers() {
            assert_eq!(lab.brain(id).expect("bot").play().is_some(), active);
        }
    }
}

#[test]
fn a_shared_flank_play_protects_the_carrier_with_two_escorts() {
    let mut g = game(Level::Hard, false, false);
    let mut lab = g.lab();
    let base = Arena::stormspire().flag_bases.blue;
    lab.put(
        1,
        innerkarts_sim::kart::Kart::new(base.x, base.y, base.z, 0.0),
    );
    lab.update_flags(NOW, net().step);
    assert_eq!(lab.flag(Team::Blue).carrier, 1);
    lab.set_bot_policy(Team::Red, Policy([[0.0, 1.0, 0.0]; 10]));
    advance(&mut g, 1);
    let lab = g.lab();
    let bots: Vec<_> = (1..=4).map(|id| lab.brain(id).expect("red bot")).collect();
    assert!(bots.iter().all(|b| b.play() == Some(Play::Flank)));
    assert_eq!(
        bots[1..].iter().filter(|b| b.job() == Job::Escort).count(),
        2
    );
    assert_eq!(lab.brain(5).expect("blue bot").play(), None);
}

#[test]
fn moods_react_to_hits_and_respawns_and_clear_at_match_reset() {
    let mut g = game(Level::Hard, false, true);
    advance(&mut g, net().bot_think_every);
    g.lab().set_hp(1, 65.0);
    advance(&mut g, net().tick_hz / 2);
    assert_eq!(g.lab().brain(1).expect("bot").mood(), Mood::Stressed);
    g.lab().set_hp(1, 10.0);
    advance(&mut g, net().tick_hz / 2);
    assert_eq!(g.lab().brain(1).expect("bot").mood(), Mood::Scared);
    let now = NOW + g.lab().ticks() as f64 * net().tick_ms;
    g.lab().kill(1, Some(5), Cause::Rocket, now);
    g.lab().spawn(1, now);
    advance(&mut g, net().tick_hz / 2);
    assert_eq!(g.lab().brain(1).expect("bot").mood(), Mood::Angry);
    g.reset_match(NOW + 2000.0);
    assert_eq!(g.lab().brain(1).expect("bot").mood(), Mood::Focused);
}

#[test]
fn invincibility_sends_one_confident_emote_through_a_real_snapshot() {
    let mut g = game(Level::Hard, false, true);
    g.connect(ConnId(42));
    g.receive(ConnId(42), r#"{"t":"spectate"}"#, NOW);
    g.lab().give_weapon(1, Weapon::Shield, NOW);
    g.lab().press(1, 0.0, NOW);
    advance(&mut g, net().tick_hz);
    assert_eq!(g.lab().brain(1).expect("bot").mood(), Mood::Confident);
    let mut signs = 0;
    for (_, frame) in g.drain_outbox() {
        let v: Value = serde_json::from_str(&frame).expect("snapshot");
        for e in v["e"].as_array().into_iter().flatten() {
            if e["k"] == "emote" && e["p"] == 1 {
                assert_eq!(e["index"], 8);
                signs += 1;
            }
        }
    }
    assert_eq!(signs, 1);
}

#[test]
fn training_steps_and_live_play_use_the_same_decision_clock() {
    let mut g = game(Level::Hard, false, false);
    // Keep the whole squad alive across each transition. Dead drivers
    // receive their next job when they respawn.
    g.lab().clear_boxes();
    let ticks = net().tick_hz * innerkarts_sim::bots::policy::STEP_SECONDS;
    for action in [Play::Rush, Play::Cover, Play::Flank] {
        let mut policy = Policy::default();
        for row in &mut policy.0 {
            row[action as usize] = 1.0;
        }
        g.lab().set_bot_policy(Team::Red, policy);
        advance(&mut g, 1);
        assert_eq!(g.lab().brain(1).expect("bot").play(), Some(action));
        advance(&mut g, ticks - 1);
        let lab = g.lab();
        for id in 1..=4 {
            assert_eq!(lab.brain(id).expect("bot").play(), Some(action));
        }
    }
}

fn showdown_duel(
    shooter: innerkarts_sim::kart::Kart,
    target: innerkarts_sim::kart::Kart,
    w: Weapon,
    seed: u32,
) -> Game {
    let cfg = GameConfig {
        always_run: true,
        trained_bots: true,
        team_size: 1,
        ..GameConfig::default()
    }
    .with_bot_level(Level::Hard);
    let mut game = Game::new(cfg, Arena::showdown(), Rng::from_seed(seed), NOW);
    let mut lab = game.lab();
    lab.clear_boxes();
    lab.put(1, shooter);
    lab.put(2, target);
    lab.set_shield_until(1, 0.0);
    lab.set_shield_until(2, 0.0);
    lab.set_bot(2, false);
    lab.give_weapon(1, w, NOW);
    game
}

#[test]
fn a_bot_can_plant_a_mine_in_the_lower_passage() {
    use innerkarts_sim::kart::Kart;
    let mut g = showdown_duel(
        Kart::new(0.0, 0.0, -8.0, 0.0),
        Kart::new(0.0, 0.0, -24.0, 0.0),
        Weapon::Mine,
        17,
    );
    for _ in 0..2 * net().tick_hz {
        advance(&mut g, 1);
        for mine in g.lab().traps() {
            let [x, y, z] = mine.at;
            if y.abs() < 0.1 && Arena::showdown().surfaces.ground_at(x, z, f64::INFINITY) > y + 3.0
            {
                return;
            }
        }
    }
    panic!("no trap under the deck");
}

#[test]
fn a_bot_can_wreck_a_driver_on_the_flag_platform_from_the_lower_court() {
    use innerkarts_sim::kart::Kart;
    let arena = Arena::showdown();
    let b = arena.flag_bases.blue;
    let (x, z) = (81.0, -22.0);
    assert!(!arena.surfaces.blocked(x, z, 0.0, None));
    let k = Kart::new(x, 0.0, z, (b.x - x).atan2(b.z - z));
    let t = Kart::new(b.x, b.y, b.z, 0.0);
    let mut g = showdown_duel(k, t, Weapon::Cannon, 31);
    let mut launched = false;
    for _ in 0..3 * net().tick_hz {
        advance(&mut g, 1);
        let lab = g.lab();
        launched |= lab.shots().iter().any(|s| s.owner == 1 && s.flight.y < b.y);
        if lab.driver(2).killed_by == 1 {
            assert!(launched);
            assert_eq!(lab.driver(1).kills, 1);
            return;
        }
    }
    panic!("no successful throw onto the podium");
}

#[test]
fn trained_callsigns_follow_personality_and_stay_unique() {
    use innerkarts_sim::setup::BotKind;
    let cfg = GameConfig {
        trained_bots: true,
        bot_styles: vec![BotKind::Hunter],
        ..GameConfig::default()
    }
    .with_bot_level(Level::Hard);
    let mut g = Game::new(cfg, Arena::showdown(), Rng::from_seed(11), NOW);
    let lab = g.lab();
    let names: std::collections::HashSet<_> = lab
        .drivers()
        .iter()
        .map(|&id| lab.driver(id).name)
        .collect();
    assert!(names.contains("Vendetta"));
    assert_eq!(names.len(), 8);
}

#[test]
fn losing_a_teammate_changes_the_observation_in_a_standoff() {
    use innerkarts_sim::{bots::policy::state, kart::Kart};
    let mut g = game(Level::Hard, false, false);
    let mut lab = g.lab();
    for (id, team) in [(1, Team::Blue), (5, Team::Red)] {
        let b = Arena::stormspire().flag_bases[team];
        lab.put(id, Kart::new(b.x, b.y, b.z, 0.0));
    }
    lab.update_flags(NOW, net().step);
    assert_eq!(state(&lab.world(), Team::Red), 3);
    lab.kill(2, Some(6), Cause::Rocket, NOW);
    assert_eq!(state(&lab.world(), Team::Red), 8);
    assert_eq!(state(&lab.world(), Team::Blue), 3);
    let mut policy = Policy::default();
    policy.0[8][2] = 1.0;
    lab.set_bot_policy(Team::Red, policy);
    lab.set_bot_policy(Team::Blue, policy);
    advance(&mut g, 1);
    let lab = g.lab();
    assert_eq!(lab.brain(1).unwrap().play(), Some(Play::Cover));
    assert_eq!(lab.brain(5).unwrap().play(), Some(Play::Rush));
}

#[test]
fn waiting_delays_a_clear_shot_then_releases_it() {
    use innerkarts_sim::{bots::tactics::Move, kart::Kart};
    let launch_tick = |action| {
        let mut g = showdown_duel(
            Kart::new(-12.0, 8.16, 0.0, std::f64::consts::FRAC_PI_2),
            Kart::new(12.0, 8.16, 0.0, 0.0),
            Weapon::Rocket,
            43,
        );
        g.lab().trial(1, action);
        for tick in 1..=net().tick_hz {
            advance(&mut g, 1);
            if g.lab().shots().iter().any(|s| s.owner == 1) {
                return tick;
            }
        }
        panic!("no launch for {action:?}");
    };
    let early = launch_tick(Move::Sight);
    let late = launch_tick(Move::Wait);
    assert!(late >= net().tick_hz * 3 / 5 && early < late);
}

#[test]
fn simultaneous_pickups_can_go_to_either_driver_or_both() {
    use innerkarts_sim::{arena::Spot, kart::Kart};
    for random in [false, true] {
        let mut g = game(Level::Hard, random, false);
        let mut lab = g.lab();
        for id in [1, 5] {
            lab.put(id, Kart::new(0., 3., 0., 0.));
        }
        lab.put(2, Kart::new(0., 9., 0., 0.));
        lab.spend(2);
        let mut outcomes = [0; 3];
        for n in 0..100 {
            lab.set_boxes(&[Spot {
                x: 0.,
                y: 3.,
                z: 0.,
            }]);
            lab.spend(1);
            lab.spend(5);
            lab.roll_next((n as f64 + 0.5) / 100.);
            lab.update_boxes(NOW);
            assert!(!lab.boxes()[0].1);
            assert!(lab.driver(2).weapon.is_none());
            match (lab.driver(1).weapon, lab.driver(5).weapon) {
                (Some(_), None) => outcomes[0] += 1,
                (None, Some(_)) => outcomes[1] += 1,
                (Some(_), Some(_)) => outcomes[2] += 1,
                _ => panic!("no winner"),
            }
        }
        if random {
            assert_eq!(outcomes, [100, 0, 0]);
        } else {
            assert!(outcomes.iter().all(|&n| n > 0), "{outcomes:?}");
        }
    }
}

#[test]
fn trade_requires_a_current_request_and_a_different_legal_item() {
    use innerkarts_sim::{arena::Spot, kart::Kart};
    for (random, alternative) in [(false, true), (true, true), (false, false)] {
        let config = GameConfig {
            always_run: true,
            bots: false,
            random,
            items: if alternative {
                vec![Weapon::Mine, Weapon::Rocket]
            } else {
                vec![Weapon::Mine]
            },
            ..GameConfig::default()
        };
        let mut g = Game::new(config, Arena::stormspire(), Rng::from_seed(42), NOW);
        let conn = ConnId(50);
        g.connect(conn);
        g.receive(conn, r#"{"t":"join","name":"test","team":"red"}"#, NOW);
        let id = g.lab().driver_of(conn).unwrap();
        g.lab().give_weapon(id, Weapon::Mine, NOW);
        let pid = g.lab().driver(id).pickup_id;
        let trade = |pid| serde_json::json!({"t":"trade","pid":pid}).to_string();
        g.lab().put(id, Kart::new(0., 3., 0., 0.));
        g.lab().set_boxes(&[Spot {
            x: 0.,
            y: 3.,
            z: 0.,
        }]);
        g.receive(conn, &trade(pid + 1), NOW);
        g.lab().update_boxes(NOW);
        assert!(g.lab().boxes()[0].1);
        g.receive(conn, &trade(pid), NOW);
        g.lab().update_boxes(NOW + 1501.);
        assert!(g.lab().boxes()[0].1);
        g.receive(conn, &trade(pid), NOW + 1600.);
        g.lab().update_boxes(NOW + 1620.);
        let swapped = !random && alternative;
        assert_eq!(g.lab().boxes()[0].1, !swapped);
        assert_eq!(
            g.lab().driver(id).weapon,
            Some(if swapped {
                Weapon::Rocket
            } else {
                Weapon::Mine
            })
        );
        g.lab().set_boxes(&[Spot {
            x: 0.,
            y: 3.,
            z: 0.,
        }]);
        g.lab().update_boxes(NOW + 1650.);
        assert!(g.lab().boxes()[0].1);
    }
}

#[test]
fn a_frozen_hunter_is_replaced_before_the_next_three_second_decision() {
    let mut g = game(Level::Hard, false, false);
    let base = Arena::stormspire().flag_bases.red;
    g.lab().put(
        5,
        innerkarts_sim::kart::Kart::new(base.x, base.y, base.z, 0.),
    );
    g.lab().update_flags(NOW, net().step);
    let mut policy = Policy::default();
    policy.0[6] = [0., 0., 1.];
    g.lab().set_bot_policy(Team::Red, policy);
    advance(&mut g, 1);
    let hunter = (1..=4)
        .find(|&id| g.lab().brain(id).unwrap().job() == Job::Hunt)
        .unwrap();
    assert_eq!(g.lab().brain(hunter).unwrap().play(), Some(Play::Rush));
    g.lab().set_frozen_until(hunter, NOW + 2000.);
    advance(&mut g, net().tick_hz / 2);
    let lab = g.lab();
    for id in (1..=4).filter(|&id| id != hunter) {
        let bot = lab.brain(id).unwrap();
        assert_eq!(bot.play(), Some(Play::Cover));
        assert_eq!(bot.job(), Job::Hunt);
    }
}

#[test]
fn a_bot_taking_the_trade_action_exchanges_its_pickup_on_contact() {
    use innerkarts_sim::{arena::Spot, bots::tactics::Move, kart::Kart};
    let mut g = showdown_duel(
        Kart::new(-12.0, 8.16, 0.0, std::f64::consts::FRAC_PI_2),
        Kart::new(12.0, 8.16, 0.0, 0.0),
        Weapon::Rocket,
        43,
    );
    g.lab().set_boxes(&[Spot {
        x: -6.,
        y: 8.16,
        z: 0.,
    }]);
    let before = g.lab().driver(1).pickup_id;
    g.lab().trial(1, Move::Trade);
    for _ in 0..net().tick_hz {
        advance(&mut g, 1);
        let driver = g.lab().driver(1);
        if driver.pickup_id != before {
            assert_ne!(driver.weapon, Some(Weapon::Rocket));
            assert!(driver.weapon.is_some());
            assert!(!g.lab().boxes()[0].1);
            return;
        }
    }
    panic!("driver missed the box");
}

#[test]
fn a_team_of_specialists_still_rotates_through_defense_and_attack() {
    use innerkarts_sim::{kart::Kart, setup::BotKind};
    let arena = Arena::stormspire();
    for style in BotKind::ALL {
        let cfg = GameConfig {
            always_run: true,
            bot_styles: vec![style],
            ..GameConfig::default()
        }
        .with_bot_level(Level::Hard);
        let mut g = Game::new(cfg, arena, Rng::from_seed(21), NOW);
        let mut lab = g.lab();
        lab.clear_boxes();
        lab.set_bot_policy(Team::Red, Policy([[0., 0., 1.]; 10]));
        // Move the two closest helpers out of play, leaving the same two
        // teammates to cover both objectives.
        for id in 1..=4 {
            let at = if id <= 2 {
                arena.flag_bases.red
            } else {
                arena.flag_bases.blue
            };
            lab.put(
                id,
                Kart::new(at.x + (id % 2) as f64 * 6., at.y, at.z + 9., 0.),
            );
        }
        advance(&mut g, 1);
        for id in 1..=4 {
            assert_eq!(
                g.lab().brain(id).unwrap().job(),
                if id <= 2 { Job::Defend } else { Job::Attack }
            );
        }
        for id in 1..=2 {
            g.lab().set_frozen_until(id, NOW + 1800.);
        }
        advance(&mut g, net().tick_hz / 2);
        let jobs = [3, 4].map(|id| g.lab().brain(id).unwrap().job());
        assert!(
            jobs.contains(&Job::Attack) && jobs.contains(&Job::Defend),
            "{style:?} {jobs:?}"
        );
    }
}
