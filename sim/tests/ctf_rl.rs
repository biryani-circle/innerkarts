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
fn only_enabled_hard_teams_use_the_policy_and_randomizer_is_unchanged() {
    for (level, random, enabled, active) in [
        (Level::Normal, false, true, false),
        (Level::Easy, false, true, false),
        (Level::Hard, true, true, false),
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
