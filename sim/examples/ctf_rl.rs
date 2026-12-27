//! Offline, deterministic team Q-learning on the production Game. No sockets,
//! training dependencies or background workers in the game server.
use innerkarts_sim::{
    arena::Arena,
    bots::{
        Point, World, gap,
        policy::{PLAYS, Policy, STEP_SECONDS, state_at},
    },
    game::{Cause, Game, GameConfig, lab::Lab},
    kart::Kart,
    net::net,
    rng::Rng,
    rules::{FlagState, Weapon},
    setup::Level,
    team::Team,
};
use std::{env, fs, thread, time::Instant};

const START: f64 = 1e9;
const DISCOUNT: f64 = 0.93;
const BATCH: usize = 4;
const TRAIN_STEPS: usize = 20;
const TEST_STEPS: usize = 40;
type Weights = [Policy; 2];

#[derive(Clone, Copy, Debug)]
enum Drill {
    Opening,
    Escort,
    Standoff,
    Recovery,
    Artillery,
    Breakaway,
    LastBack,
    Isolated,
}

impl Drill {
    fn setup(self, lab: &mut Lab, arena: &Arena, side: Team) {
        let ids = lab.drivers();
        let runner = |team| {
            ids.iter()
                .copied()
                .find(|&id| lab.driver(id).team == team)
                .expect("team")
        };
        let (ours, theirs) = (runner(side), runner(side.other()));
        let place = |lab: &mut Lab, id, team: Team, fraction: f64| {
            let a = arena.flag_bases[team.other()];
            let b = arena.flag_bases[team];
            let x = a.x + (b.x - a.x) * fraction;
            // Use the upper deck at midfield on both maps.
            let y = arena.surfaces.ground_at(x, a.z, f64::INFINITY);
            let mut k = Kart::new(x, y, a.z, (b.x - a.x).atan2(0.0));
            k.speed = 12.0;
            k.vx = 12.0 * (b.x - a.x).signum();
            lab.put(id, k);
            lab.set_shield_until(id, 0.0);
        };
        match self {
            Self::Opening => return,
            Self::Artillery => {
                for (i, id) in ids.into_iter().enumerate() {
                    lab.give_weapon(
                        id,
                        [Weapon::Cannon, Weapon::Sticky, Weapon::Molotov][i % 3],
                        START,
                    );
                }
                return;
            }
            Self::Recovery => place(lab, theirs, side.other(), 0.0),
            Self::Standoff | Self::LastBack => {
                place(lab, theirs, side.other(), 0.0);
                place(lab, ours, side, 0.0);
            }
            Self::Escort | Self::Breakaway | Self::Isolated => place(lab, ours, side, 0.0),
        }
        lab.update_flags(START, net().step);
        match self {
            Self::Recovery => {
                place(lab, theirs, side.other(), 0.5);
                lab.drop_flag(theirs, START);
            }
            Self::LastBack | Self::Isolated => {
                for id in [ours + 1, ours + 2] {
                    lab.kill(id, Some(theirs), Cause::Rocket, START);
                }
                lab.set_hp(ours, 40.0);
                lab.give_weapon(theirs + 1, Weapon::Frost, START);
            }
            Self::Breakaway => {
                place(lab, ours, side, 0.5);
                lab.update_flags(START, net().step);
                lab.set_hp(ours, 30.0);
                lab.give_weapon(theirs, Weapon::Rocket, START);
            }
            _ => {}
        }
    }
}

struct Env {
    game: Game,
    arena: &'static Arena,
    now: f64,
}

impl Env {
    fn reset(map: usize, seed: u32, drill: Drill, side: Team) -> Self {
        let arena = Arena::named(Arena::NAMES[map]).expect("arena");
        let config = GameConfig {
            always_run: true,
            cap_limit: 99,
            items: if matches!(drill, Drill::Artillery) {
                vec![Weapon::Cannon, Weapon::Sticky, Weapon::Molotov]
            } else {
                vec![]
            },
            ..GameConfig::default()
        }
        .with_bot_level(Level::Hard);
        let mut game = Game::new(config, arena, Rng::from_seed(seed), START);
        drill.setup(&mut game.lab(), arena, side);
        Self {
            game,
            arena,
            now: START,
        }
    }

    fn step(&mut self) {
        for _ in 0..STEP_SECONDS * net().tick_hz {
            self.now += net().tick_ms;
            self.game.tick(self.now);
        }
    }

    // Use symmetric progress differences so camping with a stolen flag
    // cannot pay repeatedly. A capture outweighs all the shaping terms.
    fn observe(&mut self, team: Team) -> (usize, f64) {
        let lab = self.game.lab();
        let world = lab.world();
        let value = |t: Team| {
            let home = Point::from(&self.arena.flag_bases[t]);
            let away = Point::from(&self.arena.flag_bases[t.other()]);
            let length = gap(&home, &away);
            let flag = world.flag(t.other());
            let mut nearest = length;
            let mut deaths = 0;
            for p in world.drivers().filter(|p| p.team == t) {
                deaths += p.deaths;
                if p.alive {
                    nearest = nearest.min(gap(p.kart, &flag));
                }
            }
            let progress = match flag.state {
                FlagState::Carried => {
                    3.0 + 4.0 * (1.0 - gap(&home, &flag) / length).clamp(0.0, 1.0)
                }
                FlagState::Dropped => 2.0,
                _ => 1.5 * (1.0 - nearest / length),
            };
            15.0 * f64::from(world.score(t)) + progress - 0.25 * f64::from(deaths)
        };
        (
            state_at(&world, team, self.now),
            value(team) - value(team.other()),
        )
    }
}

struct Transition {
    row: usize,
    action: usize,
    reward: f64,
    next: Option<usize>,
}

fn rollout(index: usize, weights: Weights, epsilon: f64) -> Vec<Transition> {
    let map = index % 2;
    let side = Team::ALL[(index / 2) % 2];
    let drill = [
        Drill::Opening,
        Drill::Escort,
        Drill::Standoff,
        Drill::Recovery,
        Drill::Artillery,
        Drill::Breakaway,
        Drill::Isolated,
        Drill::LastBack,
    ][index / BATCH % 8];
    let mut rng = Rng::from_entropy(3_000_000 + index as u64);
    let mut env = Env::reset(
        map,
        Rng::from_entropy(1729 + index as u64).seed(),
        drill,
        side,
    );
    let policy = weights[map];
    // Alternate the original Hard opponent with a frozen copy of our latest policy.
    if index / (8 * BATCH) % 2 == 1 {
        env.game.lab().set_bot_policy(side.other(), policy);
    }
    let mut history = Vec::new();
    let (mut row, mut value) = env.observe(side);
    for step in 0..TRAIN_STEPS {
        let action = if rng.random() < epsilon {
            rng.below(PLAYS.len())
        } else {
            policy.best(row)
        };
        // Keep the sampled action for exactly one training transition.
        let mut chosen = Policy::default();
        for values in &mut chosen.0 {
            values[action] = 1.0;
        }
        env.game.lab().set_bot_policy(side, chosen);
        env.step();
        let (next, after) = env.observe(side);
        history.push(Transition {
            row,
            action,
            reward: after - value,
            next: (step + 1 < TRAIN_STEPS).then_some(next),
        });
        (row, value) = (next, after);
    }
    history
}

fn learn(policy: &mut Policy, visits: &mut [[usize; 3]; 10], t: Transition) {
    let future = t.next.map_or(0.0, |s| policy.0[s][policy.best(s)]);
    let n = &mut visits[t.row][t.action];
    *n += 1;
    let alpha = 0.5 / (1.0 + *n as f64 * 0.04);
    let q = &mut policy.0[t.row][t.action];
    *q += alpha * (t.reward + DISCOUNT * future - *q);
}

fn train(count: usize) -> Weights {
    let mut weights = Weights::default();
    let mut candidates = Vec::new();
    let mut visits = [[[0; 3]; 10]; 2];
    for start in (0..count).step_by(BATCH) {
        let epsilon = 0.8 - 0.65 * start as f64 / count as f64;
        let games: Vec<_> = (start..(start + BATCH).min(count))
            .map(|i| thread::spawn(move || rollout(i, weights, epsilon)))
            .collect();
        // Apply updates in seed order, independent of worker scheduling.
        for (i, game) in games.into_iter().enumerate() {
            let map = (start + i) % 2;
            for t in game.join().expect("training match") {
                learn(&mut weights[map], &mut visits[map], t);
            }
        }
        // Keep up to eight snapshots. The final Q update can flip a
        // close decision, so compare checkpoints over longer matches.
        if start + BATCH >= count
            || (start + BATCH) / BATCH % (count.div_ceil(8 * BATCH).max(150)) == 0
        {
            candidates.push(weights);
        }
        if (start + BATCH) % 240 == 0 {
            eprintln!("{} episodes", start + BATCH);
        }
    }
    eprintln!("Visits by map, state and play: {visits:?}");
    if candidates.len() > 1 {
        for (map, best) in weights.iter_mut().enumerate() {
            let mut top = None;
            for (i, candidate) in candidates.iter().enumerate() {
                let policy = candidate[map];
                let results = matches(32, map, policy, 5_000_000);
                let rank = (
                    results.wins - results.losses,
                    results.scored - results.allowed,
                );
                eprintln!("{} snapshot {}: {results:?}", Arena::NAMES[map], i + 1);
                if top.is_none_or(|previous| rank >= previous) {
                    *best = policy;
                    top = Some(rank);
                }
            }
        }
    }
    weights
}

#[derive(Debug, Default)]
struct Results {
    wins: i32,
    draws: i32,
    losses: i32,
    scored: i32,
    allowed: i32,
}

// Selection and final evaluation use disjoint seeds. Swap sides with
// identical starting randomness to reduce the effect of map asymmetry.
fn matches(n: usize, map: usize, policy: Policy, seed_base: u64) -> Results {
    let mut results = Results::default();
    for start in (0..2 * n).step_by(BATCH) {
        let games: Vec<_> = (start..(start + BATCH).min(2 * n))
            .map(|i| {
                thread::spawn(move || {
                    let team = Team::ALL[i % 2];
                    let seed = Rng::from_entropy(seed_base + (i / 2) as u64).seed();
                    let mut env = Env::reset(map, seed, Drill::Opening, team);
                    env.game.lab().set_bot_policy(team, policy);
                    for _ in 0..TEST_STEPS {
                        env.step();
                    }
                    let score = env.game.lab().score();
                    (score[team], score[team.other()])
                })
            })
            .collect();
        for game in games {
            let (a, b) = game.join().expect("evaluation match");
            results.scored += a as i32;
            results.allowed += b as i32;
            match a.cmp(&b) {
                std::cmp::Ordering::Greater => results.wins += 1,
                std::cmp::Ordering::Equal => results.draws += 1,
                std::cmp::Ordering::Less => results.losses += 1,
            }
        }
    }
    results
}

// The two standoff rows interact as drivers wreck and respawn. Measure
// every pair of plays from matched starts, holding the rest of the policy
// fixed. Each row records returns conditional on the other row's best play.
fn refine(n: usize, mut weights: Weights) -> Weights {
    for (map, policy) in weights.iter_mut().enumerate() {
        let initial = *policy;
        let mut returns = [[0.0; 3]; 3];
        for start in (0..n * 4).step_by(BATCH) {
            let games = std::array::from_fn::<_, BATCH, _>(|i| {
                thread::spawn(move || {
                    let index = start + i;
                    let team = Team::ALL[index % 2];
                    let drill = [Drill::Standoff, Drill::LastBack][index / 2 % 2];
                    let seed = Rng::from_entropy(6_000_000 + (index / 4) as u64).seed();
                    let mut trial = [[0.0; 3]; 3];
                    for (a, row) in trial.iter_mut().enumerate() {
                        for (b, value) in row.iter_mut().enumerate() {
                            let mut candidate = initial;
                            for (state, choice) in [(3, a), (8, b)] {
                                candidate.0[state] = [0.0; 3];
                                candidate.0[state][choice] = 1.0;
                            }
                            let mut env = Env::reset(map, seed, drill, team);
                            env.game.lab().set_bot_policy(team, candidate);
                            let before = env.observe(team).1;
                            for _ in 0..15 {
                                env.step();
                            }
                            *value = env.observe(team).1 - before;
                        }
                    }
                    trial
                })
            });
            for game in games {
                for (row, sample) in returns.iter_mut().zip(game.join().expect("standoff")) {
                    for (total, value) in row.iter_mut().zip(sample) {
                        *total += value / (n * 4) as f64;
                    }
                }
            }
        }
        let (mut a, mut b) = (0, 0);
        for i in 0..3 {
            for j in 0..3 {
                if returns[i][j] > returns[a][b] {
                    (a, b) = (i, j);
                }
            }
        }
        policy.0[3] = returns.map(|row| row[b]);
        policy.0[8] = returns[a];
        eprintln!("{} standoff returns {returns:?}", Arena::NAMES[map]);
    }
    weights
}

fn evaluate(n: usize, weights: Weights, seed_base: u64) {
    for (map, policy) in weights.into_iter().enumerate() {
        let Results {
            wins,
            draws,
            losses,
            scored,
            allowed,
        } = matches(n, map, policy, seed_base);
        println!(
            "{} vs original Hard: {wins}W {draws}D {losses}L, captures {scored}-{allowed}",
            Arena::NAMES[map]
        );
    }
}

// A capture and a carrier surviving a crisis are distinct outcomes. Compare
// the same starting disadvantage with classic teammates and trained ones.
fn crises(n: usize, weights: Weights) {
    for drill in [Drill::Standoff, Drill::Isolated, Drill::LastBack] {
        for trained in [false, true] {
            let mut saved = 0;
            let mut scored = 0;
            let mut conceded = 0;
            for i in 0..n {
                let seed = Rng::from_entropy(15_000_000 + i as u64).seed();
                for (map, policy) in weights.iter().enumerate() {
                    for team in Team::ALL {
                        let mut env = Env::reset(map, seed, drill, team);
                        let runner = env.game.lab().flag(team.other()).carrier;
                        if trained {
                            env.game.lab().set_bot_policy(team, *policy);
                        }
                        for step in 1..=10 {
                            env.step();
                            // Check the initial carrier after nine seconds,
                            // before counting the score at thirty seconds.
                            if step == 3 {
                                let p = env.game.lab().driver(runner);
                                if p.caps > 0 || (p.deaths == 0 && p.carrying.is_some()) {
                                    saved += 1;
                                }
                            }
                        }
                        let score = env.game.lab().score();
                        scored += score[team];
                        conceded += score[team.other()];
                    }
                }
            }
            let side = if trained { "trained" } else { "classic" };
            println!(
                "{drill:?} {side}: carrier kept or scored {saved}/{}, captures {scored}-{conceded}",
                4 * n
            );
        }
    }
}

fn save(file: &str, weights: Weights) -> std::io::Result<()> {
    let maps = weights.map(|w| {
        w.0.map(|row| serde_json::to_string(&row).expect("row"))
            .join(",\n    ")
    });
    fs::write(
        file,
        format!(
            "[\n  [\n    {}\n  ],\n  [\n    {}\n  ]\n]\n",
            maps[0], maps[1]
        ),
    )
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = env::args().skip(1).collect();
    let usage = "ctf_rl train EPISODES OUTPUT.json | refine SEEDS INPUT.json OUTPUT.json | eval|holdout|crises SEEDS_PER_MAP [POLICY.json]";
    let count = args.get(1).ok_or(usage)?.parse::<usize>()?;
    if count == 0 || count > 1_000_000 {
        return Err(usage.into());
    }
    let clock = Instant::now();
    let mode = args[0].as_str();
    match (mode, &args[2..]) {
        ("train", [out]) => save(out, train(count))?,
        ("refine", [input, out]) => {
            let weights = serde_json::from_slice(&fs::read(input)?)?;
            save(out, refine(count, weights))?;
        }
        ("eval" | "holdout" | "crises", files) if files.len() <= 1 => {
            let weights = match files.first() {
                Some(file) => serde_json::from_slice(&fs::read(file)?)?,
                None => [
                    Policy::trained(Arena::showdown()),
                    Policy::trained(Arena::stormspire()),
                ],
            };
            if mode == "crises" {
                crises(count, weights);
            } else {
                // Reserve a separate seed range for checking the selected build.
                let base = if mode == "holdout" {
                    24_000_000
                } else {
                    18_000_000
                };
                evaluate(count, weights, base);
            }
        }
        _ => return Err(usage.into()),
    }
    eprintln!("Elapsed {:.2}s", clock.elapsed().as_secs_f64());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scenarios_start_on_driveable_ground_with_the_expected_flags() {
        for map in 0..2 {
            for team in Team::ALL {
                for (drill, row) in [
                    (Drill::Opening, 0),
                    (Drill::Standoff, 3),
                    (Drill::Recovery, 4),
                    (Drill::Breakaway, 2),
                    (Drill::Escort, 2),
                    (Drill::Artillery, 0),
                    (Drill::Isolated, 7),
                    (Drill::LastBack, 8),
                ] {
                    let mut env = Env::reset(map, 17, drill, team);
                    assert_eq!(env.observe(team).0, row, "{drill:?}");
                    let lab = env.game.lab();
                    for p in lab.world().drivers() {
                        let k = p.kart;
                        assert!(
                            k.y.is_finite() && !env.arena.surfaces.blocked(k.x, k.z, k.y, None),
                            "{drill:?} {map}: {k:?}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn q_updates_bootstrap_only_nonterminal_transitions() {
        let mut policy = Policy::default();
        let mut visits = [[0; 3]; 10];
        policy.0[2][0] = 10.0;
        for (action, next) in [(0, None), (1, Some(2))] {
            learn(
                &mut policy,
                &mut visits,
                Transition {
                    row: 1,
                    action,
                    reward: -1.0,
                    next,
                },
            );
        }
        assert!(policy.0[1][0] < 0.0);
        assert!(policy.0[1][1] > 0.0);
        assert_eq!(policy.best(1), 1);
    }

    #[test]
    fn replaying_a_seed_repeats_rewards_and_decisions() {
        let run = || {
            rollout(0, Weights::default(), 0.8)
                .into_iter()
                .map(|t| (t.row, t.action, t.reward, t.next))
                .collect::<Vec<_>>()
        };
        assert_eq!(run(), run());
    }
}
