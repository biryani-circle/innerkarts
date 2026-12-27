//! Headless bot-vs-bot sanity check: runs a match faster than real time and reports what
//! happened in it. `server/simtest.js`, with the same arguments and the same report.
//!
//! ```text
//! cargo run -p innerkarts-server --bin simtest -- [seconds]
//! ```
//!
//! `RED` and `BLUE` set each team's bot level, `ARENA` the arena, and `SEED` the dice and
//! the clock: the same seed plays the same match every time. `RANDOMIZER=1` turns the
//! Randomizer on, so every pickup is a mix, and `ITEMS` names the weapons the loot boxes
//! hold, between commas. `BOTS` is how many bots there are in all, eight if left out. How long a tick took to work out goes to standard error, so the
//! report itself stays comparable.

use std::env;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use innerkarts_sim::arena::Arena;
use innerkarts_sim::game::{ConnId, Game, GameConfig};
use innerkarts_sim::net::net;
use innerkarts_sim::rng::Rng;
use innerkarts_sim::rules::{Weapon, rules};
use innerkarts_sim::setup::Level;
use innerkarts_sim::team::PerTeam;
use serde_json::Value;

/// The spectator through whose socket the match is observed.
const WATCHER: ConnId = ConnId(1);

/// How often each thing happened, by name, in the order the names first came up: the
/// counting objects of the JavaScript.
#[derive(Default)]
struct Tally(Vec<(String, u64)>);

impl Tally {
    fn count(&mut self, name: &str) {
        match self.0.iter_mut().find(|(known, _)| known == name) {
            Some((_, n)) => *n += 1,
            None => self.0.push((name.to_owned(), 1)),
        }
    }
}

/// As `console.log` writes a flat object: on one line while it fits, else a line each.
fn object<'a>(entries: impl IntoIterator<Item = (&'a str, u64)>) -> String {
    let entries: Vec<String> = entries
        .into_iter()
        .map(|(key, n)| format!("{key}: {n}"))
        .collect();
    if entries.is_empty() {
        return "{}".to_owned();
    }
    // Node's rule: the entries, their count again, a brace and ten to spare, within 80.
    let length: usize = entries.iter().map(String::len).sum();
    if length + 2 * entries.len() + 11 <= 80 {
        format!("{{ {} }}", entries.join(", "))
    } else {
        format!("{{\n  {}\n}}", entries.join(",\n  "))
    }
}

impl std::fmt::Display for Tally {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&object(self.0.iter().map(|(key, n)| (key.as_str(), *n))))
    }
}

/// The level named in a variable, or Hard, as in the game.
fn level(variable: &str) -> Level {
    let name = env::var(variable).unwrap_or_default();
    Level::ALL
        .into_iter()
        .find(|level| level.name() == name)
        .unwrap_or_default()
}

/// `ITEMS`: the weapons the loot boxes hold, by name. Names nobody knows are left out,
/// and none at all means every weapon.
fn items(list: &str) -> Vec<Weapon> {
    let known = &rules().weapons.weapon_list;
    list.split(',')
        .filter_map(|name| known.iter().find(|weapon| weapon.name() == name.trim()))
        .copied()
        .collect()
}

fn main() {
    let seconds = env::args()
        .nth(1)
        .and_then(|text| text.parse::<f64>().ok())
        .filter(|seconds| *seconds > 0.0)
        .unwrap_or(240.0);
    // "stormspire", or anything else for Showdown, as the server reads it.
    let arena = Arena::selected(env::var("ARENA").ok().as_deref());
    let real_now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |since| since.as_secs_f64() * 1000.0);
    // `Number(SEED) >>> 0`: whatever is not a number is 0, and the rest wraps into 32 bits.
    let seed = env::var("SEED").ok().map(|text| {
        let number = text.trim().parse::<f64>().unwrap_or(0.0);
        number.rem_euclid(4_294_967_296.0) as u32
    });
    let (rng, mut now) = match seed {
        Some(seed) => {
            println!("Seed {seed}");
            (Rng::from_seed(seed), 1e9)
        }
        None => (Rng::from_entropy(real_now.to_bits()), real_now),
    };

    let config = GameConfig {
        team_size: 4,
        cap_limit: 99,
        match_seconds: 99999.0,
        always_run: true,
        trained_bots: env::var("BOT_RL").as_deref() != Ok("0"),
        random: env::var("RANDOMIZER").is_ok_and(|value| value == "1"),
        bot_count: env::var("BOTS").ok().and_then(|n| n.parse().ok()),
        items: items(&env::var("ITEMS").unwrap_or_default()),
        bot_level: PerTeam {
            red: level("RED"),
            blue: level("BLUE"),
        },
        ..GameConfig::default()
    };
    let mut game = Game::new(config, arena, rng, now);
    game.connect(WATCHER);
    game.receive(WATCHER, r#"{"t":"spectate"}"#, now);

    let [mut pickups, mut kills, mut flags, mut shots, mut effects] =
        [(); 5].map(|()| Tally::default());
    let ticks = (seconds * f64::from(net().tick_hz)) as u64;
    let (mut spent, mut worst) = (0.0_f64, 0.0_f64);
    let mut sent = 0;
    let began = Instant::now();
    for _ in 0..ticks {
        now += net().tick_ms;
        let tick = Instant::now();
        game.tick(now);
        let took = tick.elapsed().as_secs_f64() * 1000.0;
        spent += took;
        worst = worst.max(took);
        for (_, frame) in game.drain_outbox() {
            sent += frame.len();
            let Ok(frame) = serde_json::from_str::<Value>(&frame) else {
                continue;
            };
            for e in frame["e"].as_array().into_iter().flatten() {
                let name = |key: &str| e[key].as_str().unwrap_or_default();
                match name("k") {
                    "box" => pickups.count(name("w")),
                    "kill" => kills.count(name("how")),
                    "flag" => flags.count(name("a")),
                    "shoot" => shots.count(name("w")),
                    effect @ ("freeze" | "shatter" | "stick" | "ignite" | "slam" | "cold"
                    | "trip" | "strike" | "deploy" | "punch" | "slash") => effects.count(effect),
                    _ => {}
                }
            }
        }
    }
    let wall = began.elapsed().as_secs_f64();

    let lab = game.lab();
    let score = lab.score();
    let mixed = if lab.random() { ", Randomizer on" } else { "" };
    let crew = lab.drivers().len();
    println!(
        "Simulated {seconds}s of {}v{} bots on {}{mixed}",
        crew.div_ceil(2),
        crew / 2,
        arena.name
    );
    println!(
        "Score {}",
        object([
            ("red", u64::from(score.red)),
            ("blue", u64::from(score.blue))
        ])
    );
    println!("Deaths by cause {kills}");
    println!("Flag events {flags}");
    println!("Pickups {pickups}");
    println!("Firing events (includes individual burst volleys) {shots}");
    println!("Item effects {effects}");
    for id in lab.drivers() {
        let p = lab.driver(id);
        let (style, job) = lab.brain(id).map_or(("", ""), |brain| {
            (brain.style().label(), brain.job().name())
        });
        println!(
            "  {:<4} {:<9} {style:<11} {job:<8} K{} D{} C{}",
            p.team.name(),
            p.name,
            p.kills,
            p.deaths,
            p.caps
        );
    }
    eprintln!(
        "{ticks} ticks in {wall:.2} s, {:.0} times real time. A tick took {:.1} µs on average and {:.0} µs at worst, of the {:.0} µs there are.",
        seconds / wall,
        1000.0 * spent / ticks.max(1) as f64,
        1000.0 * worst,
        1000.0 * net().tick_ms,
    );
    eprintln!(
        "One spectator was sent {:.0} KB a second.",
        sent as f64 / seconds / 1000.0
    );
}
