//! Matched, short-horizon reinforcement trials for each pickup. Repeat an
//! encounter with each available action, then fit relative returns by SGD.
use innerkarts_sim::{
    arena::Arena,
    bots::{
        Point, gap,
        policy::Policy,
        tactics::{MOVES, Model, Move, Observation},
    },
    game::{Cause, Game, GameConfig},
    kart::Kart,
    net::net,
    rng::Rng,
    rules::{Weapon, rules},
    setup::Level,
    team::Team,
};
use std::{env, f64::consts::PI, fs, thread};

const START: f64 = 1e9;

fn encounter(i: usize, action: Move) -> Option<(Observation, f32)> {
    let mut rng = Rng::from_entropy(9_000_000 + i as u64);
    let slot = i % 18;
    let weapon = rules().weapons.weapon_list.get(slot).copied();
    let drill = i / 18 % 12;
    let arena = if drill < 4 || (8..10).contains(&drill) {
        Arena::showdown()
    } else {
        Arena::stormspire()
    };
    let config = GameConfig {
        team_size: 2,
        always_run: true,
        ..GameConfig::default()
    }
    .with_bot_level(Level::Hard);
    let mut game = Game::new(config, arena, Rng::from_seed(rng.seed()), START);
    let mut lab = game.lab();
    let flag = arena.flag_bases.blue;
    let place = |x, y, z, yaw| Kart::new(x, y, z, yaw);
    let take = |lab: &mut innerkarts_sim::game::lab::Lab, id, team| {
        let at = arena.flag_bases[team];
        lab.put(id, place(at.x, at.y, at.z, 0.0));
        lab.update_flags(START, net().step);
    };
    if slot == 16 {
        take(&mut lab, 1, Team::Blue);
    } else if rng.random() < 0.25 {
        take(&mut lab, 2, Team::Blue);
    }
    if rng.random() < 0.38 {
        take(&mut lab, 3, Team::Red);
    }
    if rng.random() < 0.4 {
        lab.kill(2, Some(3), Cause::Rocket, START);
    }
    let spread = 2.0 * rng.random() - 1.0;
    // Positions are initial conditions only. The policy never sees the drill
    // number, world coordinates, or a label for what it ought to do here.
    let (mut a, mut b) = match drill {
        0 => (
            place(88.0 + 18.0 * rng.random(), 0.0, -20.0, 0.0),
            place(flag.x, flag.y, spread * 4.0, -PI / 2.0),
        ),
        1 => (
            place(0.0, 0.0, -8.0, 0.0),
            place(spread * 3.0, 0.0, -24.0, 0.0),
        ),
        2 => (
            place(-22.0, 8.16, 0.0, 0.0),
            place(12.0, 8.16, spread * 8.0, 0.0),
        ),
        3 => (
            place(0.0, 0.0, 17.0, 0.0),
            place(spread * 4.0, 0.0, -15.0, 0.0),
        ),
        4 => (
            place(-35.0 - rng.random() * 15.0, 0.0, 0.0, 0.0),
            place(0.0, 3.0, spread * 4.0, 0.0),
        ),
        5 => (
            place(65.0, 0.0, spread * 6.0, 0.0),
            place(92.0, 0.0, 0.0, 0.0),
        ),
        6 => (
            place(35.0, 0.0, 0.0, 0.0),
            place(44.0 + rng.random() * 11.0, 0.0, spread * 3.0, 0.0),
        ),
        8..=11 => {
            let y = arena.surfaces.ground_at(0., 0., f64::INFINITY);
            let dir = if drill % 2 == 0 { 1. } else { -1. };
            (
                place(0., y, 0., 0.),
                place(dir * (10. + rng.random() * 17.), y, spread * 3., 0.),
            )
        }
        _ => (place(70.0, 0.0, -15.0, 0.0), place(70.0, 0.0, -34.0, 0.0)),
    };
    let heading = (b.x - a.x).atan2(b.z - a.z);
    a.yaw = if matches!(drill, 1 | 7 | 9 | 11) {
        heading + PI
    } else {
        heading + spread * 0.35
    };
    b.yaw = heading + PI + (rng.random() - 0.5) * 2.5;
    for (id, mut k) in [(1, a), (3, b)] {
        k.speed = if id == 3 && drill >= 8 {
            12. + rng.random() * 12.
        } else {
            rng.random() * 18.0
        };
        k.vx = k.yaw.sin() * k.speed;
        k.vz = k.yaw.cos() * k.speed;
        lab.put(id, k);
        lab.set_shield_until(id, 0.0);
    }
    lab.set_hp(3, 20. + 80. * rng.random());
    lab.set_hp(1, 25.0 + 75.0 * rng.random());
    if lab.driver(3).carrying.is_none() {
        lab.give_weapon(
            3,
            [Weapon::Frost, Weapon::Heavy, Weapon::Mine, Weapon::Slash][rng.below(4)],
            START,
        );
    }
    if rng.random() < 0.25 {
        lab.set_shield_until(3, START + 950.0);
    }
    lab.clear_boxes();
    let mut now = START;
    // Allow time to see a driver before the comparison starts.
    for _ in 0..net().tick_hz / 3 {
        now += net().tick_ms;
        game.tick(now);
    }
    let mut lab = game.lab();
    if !lab.driver(1).alive || lab.driver(1).carrying.is_some() != (slot == 16) {
        return None;
    }
    if let Some(w) = weapon {
        lab.give_weapon(1, w, now);
    }
    // The contents are drawn on contact, after the choice. Both arms of
    // every comparison start with exactly the same nearby opportunity.
    if drill >= 8 || rng.random() < 0.4 {
        let k = lab.kart(1);
        let d = 4.0 + 16.0 * rng.random();
        let angle = k.yaw + spread * 0.75;
        let x = k.x + angle.sin() * d;
        let z = k.z + angle.cos() * d;
        if innerkarts_sim::bots::line_clear(arena, k.x, k.y, k.z, x, z) {
            let y = arena.surfaces.ground_at(x, z, k.y);
            lab.set_boxes(&[innerkarts_sim::arena::Spot { x, y, z }]);
        }
    }
    lab.set_bot_policy(Team::Red, Policy::default());
    lab.trial(1, action);
    lab.trial(2, Move::Drive);
    let mut observation = None;
    let mut frozen = 0;
    for tick in 0..net().tick_hz * 4 {
        now += net().tick_ms;
        game.tick(now);
        if tick < net().bot_think_every {
            observation = game.lab().brain(1)?.trial_observation().or(observation);
        }
        if tick % 16 == 0 && game.lab().driver(3).frozen_until > now {
            frozen += 1;
        }
    }
    let obs = observation?;
    if obs.slot != slot {
        return None;
    }
    let lab = game.lab();
    let p = lab.driver(1);
    let e = lab.driver(3);
    // Count the remaining return leg before a pickup, too. Otherwise taking
    // the flag adds an entire map of distance cost at the instant of a steal.
    let home = Point::from(&arena.flag_bases.red);
    let away = Point::from(&flag);
    let distance = if p.carrying.is_some() {
        gap(lab.kart(1), &home)
    } else {
        gap(lab.kart(1), &away) + gap(&home, &away)
    };
    let separation = if p.carrying.is_some() && e.alive {
        gap(lab.kart(1), lab.kart(3)).min(35.0)
    } else {
        0.0
    };
    let score = lab.score();
    let reward = 12.0 * (score.red as f64 - score.blue as f64)
        + 4.0
            * (f64::from(u8::from(p.carrying.is_some()))
                - f64::from(u8::from(e.carrying.is_some())))
        + 3.0 * f64::from(p.kills)
        - 4.0 * f64::from(p.deaths)
        + 0.018 * (p.hp - e.hp)
        + 0.09 * f64::from(frozen)
        + 0.03 * separation
        - 0.018 * distance;
    Some((obs, reward as f32))
}

fn compare(i: usize) -> Option<(Observation, [f32; MOVES.len()])> {
    let (obs, base) = encounter(i, Move::Drive)?;
    let mut values = [base; MOVES.len()];
    for action in MOVES.into_iter().skip(1) {
        if !obs.available(action) {
            continue;
        }
        let (before, after) = encounter(i, action)?;
        assert_eq!(obs, before);
        values[action as usize] = after;
    }
    let mean = values.iter().sum::<f32>() / MOVES.len() as f32;
    Some((obs, values.map(|r| r - mean)))
}

fn train(n: usize) -> Model {
    let mut model = Model::default();
    let mut visits = [0; 18];
    let mut data = Vec::new();
    for start in (0..n).step_by(256) {
        let threads: Vec<_> = (0..4)
            .map(|i| {
                thread::spawn(move || {
                    (start + i..n.min(start + 256))
                        .step_by(4)
                        .filter_map(compare)
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        for handle in threads {
            data.extend(handle.join().expect("rollouts"));
        }
    }
    for _ in 0..5 {
        for &(obs, values) in &data {
            visits[obs.slot] += 1;
            let rate = 0.03 / (1.0 + visits[obs.slot] as f32 / 250.0);
            for a in MOVES {
                let err = values[a as usize] - obs.score(&model, a);
                for (weight, x) in model[obs.slot][a as usize].iter_mut().zip(obs.x) {
                    *weight += rate * (err * x - 0.01 * *weight);
                }
            }
        }
    }
    let mut choices = [0; MOVES.len()];
    for (obs, _) in data {
        choices[obs.choose(&model, true) as usize] += 1;
    }
    eprintln!(
        "Comparisons by loadout {:?}, preferred actions {choices:?}",
        visits.map(|n| n / 5)
    );
    model
}

/// Held-out openings use the same physics and rewards, with fresh speeds,
/// headings, shields, health and team states. Compare with continuing to drive.
fn evaluate(n: usize, model: Model) {
    let mut deltas = [0.0_f64; 18];
    let mut counts = [0; 18];
    let mut choices = [0; MOVES.len()];
    for i in 1_440_000..1_440_000 + n {
        if let Some((obs, values)) = compare(i) {
            let action = obs.choose(&model, true) as usize;
            deltas[obs.slot] += f64::from(values[action] - values[0]);
            counts[obs.slot] += 1;
            choices[action] += 1;
        }
    }
    for (i, reward) in deltas.iter().enumerate() {
        let label = rules()
            .weapons
            .weapon_list
            .get(i)
            .map_or(if i == 16 { "carrier" } else { "empty" }, |w| w.name());
        println!(
            "{label}: {} trials, mean return difference {:+.3}",
            counts[i],
            reward / f64::from(counts[i].max(1))
        );
    }
    println!("Action counts {choices:?}");
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = env::args().skip(1).collect();
    if args.len() != 2 && !(args.len() == 3 && args[1] == "--eval") {
        return Err("ctf_tactics COMPARISONS OUTPUT.json | --eval [MODEL.json]".into());
    }
    let n = args[0].parse::<usize>()?;
    if !(144..=1_000_000).contains(&n) {
        return Err("expected 144 to 1000000 trials".into());
    }
    if args[1] == "--eval" {
        let model = match args.get(2) {
            Some(file) => serde_json::from_slice(&fs::read(file)?)?,
            None => serde_json::from_str(include_str!("../src/bots/tactics.json"))?,
        };
        evaluate(n, model);
        return Ok(());
    }
    let model = train(n);
    let rows = model.map(|moves| serde_json::to_string(&moves).expect("finite model"));
    fs::write(&args[1], format!("[\n  {}\n]\n", rows.join(",\n  ")))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn embedded_model_uses_different_actions_with_the_same_pickup() {
        let model: Model = serde_json::from_str(include_str!("../src/bots/tactics.json")).unwrap();
        let mut chosen = [[false; MOVES.len()]; 16];
        for i in 1_440_000..1_440_432 {
            if let Some((obs, _)) = encounter(i, Move::Drive) {
                if obs.slot < 16 {
                    chosen[obs.slot][obs.choose(&model, true) as usize] = true;
                }
            }
        }
        for action in [Move::Trade, Move::Dodge, Move::Engage] {
            assert!(chosen.iter().any(|row| row[action as usize]), "{action:?}");
        }
        let varied = |row: &[bool; MOVES.len()]| row.iter().filter(|&&used| used).count() > 1;
        assert!(
            chosen
                .iter()
                .any(|row| varied(row) && row[Move::Wait as usize])
        );
        assert!(
            chosen
                .iter()
                .any(|row| varied(row) && row[Move::Sight as usize])
        );
    }

    #[test]
    fn paired_actions_start_from_the_same_observation_and_center_their_rewards() {
        let mut samples = 0;
        for slot in 0..18 {
            if let Some((obs, values)) = compare(slot + 18) {
                assert_eq!(obs.slot, slot);
                assert!(values.iter().sum::<f32>().abs() < 0.0001);
                samples += 1;
            }
        }
        assert!(samples > 12);
    }
}
