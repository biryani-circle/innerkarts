//! A full game under load: eight people driving and shooting for half a minute.
//!
//! Two things come out of it. Nothing in the game panics or sends what is not JSON however
//! the karts happen to meet, and the time one tick costs is printed
//! (`cargo test -j 3 --test game_load -- --nocapture`). The server runs every game on one
//! thread at 60 ticks a second, so all its games together have 16.7 ms per tick.
//! No time is asserted: the machine running the tests may be busy with something else.

mod support;

use std::time::{Duration, Instant};

use innerkarts_sim::game::GameConfig;
use innerkarts_sim::kart::Kart;
use innerkarts_sim::net::net;
use innerkarts_sim::rng::Rng;
use innerkarts_sim::rules::rules;
use serde_json::json;
use support::table::{Table, in_each_arena};

const SECONDS: u32 = 30;

#[test]
fn eight_drivers_fight_for_half_a_minute() {
    in_each_arena(|arena| {
        let config = GameConfig {
            bots: false,
            cap_limit: 99,
            ..GameConfig::default()
        };
        let mut table = Table::new(arena, config);
        let login = json!({ "name": "superuser", "password": GameConfig::DEFAULT_SUPER_PASSWORD });
        let seats: Vec<_> = (0..8)
            .map(|i| {
                let team = if i % 2 == 0 { "red" } else { "blue" };
                table.join_with(
                    json!({ "t": "join", "name": format!("D{i}"), "team": team, "login": login }),
                )
            })
            .collect();
        table.watch();
        // Everyone starts in a huddle around a loot box, so the fight begins at once.
        let middle = arena.box_spots[0];
        for (i, seat) in seats.iter().enumerate() {
            let (x, z) = (
                middle.x + (i as f64 - 3.5) * 3.0,
                middle.z + (i % 2) as f64 * 4.0,
            );
            let y = arena.surfaces.ground_at(x, z, middle.y + 2.0);
            if y > f64::NEG_INFINITY {
                table.lab().put(seat.id, Kart::new(x, y, z, i as f64));
            }
        }
        // The drivers' own dice: where they steer and what they pick.
        let mut dice = Rng::from_seed(7);
        let weapons = &rules().weapons.weapon_list;
        let mut steer = [0.0_f64; 8];
        let mut fire_seq = [0_u32; 8];
        let (mut spent, mut worst, mut bytes, mut frames) = (Duration::ZERO, Duration::ZERO, 0, 0);
        let ticks = SECONDS * net().tick_hz;

        for tick in 0..ticks {
            for (i, seat) in seats.iter().enumerate() {
                let me = table.lab().driver(seat.id);
                if !me.alive {
                    let press = json!({ "t": "respawn" }).to_string();
                    table.game.receive(seat.conn, &press, table.now);
                    continue;
                }
                steer[i] = (steer[i] + (dice.random() - 0.5) * 0.2).clamp(-1.0, 1.0);
                let command = json!({ "t": "input", "q": me.spawn_seq, "s": me.last_input + 1.0, "throttle": 1, "steer": steer[i] });
                table
                    .game
                    .receive(seat.conn, &command.to_string(), table.now);
                // Every second and a half: take a weapon, press, and let go a little later.
                let beat = (tick + i as u32 * 23) % 192;
                let mut fire = |down: u8, pickup: u32| {
                    fire_seq[i] += 1;
                    json!({ "t": "fire", "d": down, "s": fire_seq[i], "w": pickup, "v": table.now - 60.0 }).to_string()
                };
                let text = match beat {
                    0 => json!({ "t": "give", "w": serde_json::to_value(events_name(weapons[dice.below(weapons.len())])).unwrap() }).to_string(),
                    20 => fire(1, me.pickup_id),
                    60 => fire(0, me.pickup_id),
                    _ => continue,
                };
                table.game.receive(seat.conn, &text, table.now);
            }
            table.now += net().tick_ms;
            let began = Instant::now();
            table.game.tick(table.now);
            let took = began.elapsed();
            spent += took;
            worst = worst.max(took);
            for (_, frame) in table.game.drain_outbox() {
                bytes += frame.len();
                frames += 1;
                if tick % 97 == 0 {
                    serde_json::from_str::<serde_json::Value>(&frame).expect("the game sends JSON");
                }
            }
        }

        let mean_ms = spent.as_secs_f64() * 1000.0 / f64::from(ticks);
        let budget_ms = net().tick_ms;
        println!(
            "{}: 8 drivers and a spectator, {SECONDS} s: {mean_ms:.4} ms a tick on average, {:.3} ms at worst, \
             {frames} frames, {:.0} kB/s out. {:.0} such games fit into the {budget_ms} ms of one tick.",
            arena.name,
            worst.as_secs_f64() * 1000.0,
            bytes as f64 / 1000.0 / f64::from(SECONDS),
            budget_ms / mean_ms,
        );
        let wrecks: u32 = seats
            .iter()
            .map(|seat| table.lab().driver(seat.id).deaths)
            .sum();
        assert!(wrecks > 0, "eight armed karts and nobody was wrecked");
        assert!(
            frames > 9 * SECONDS as usize * 60,
            "everyone got their snapshots"
        );
    });
}

/// The name a weapon has in a message.
fn events_name(weapon: innerkarts_sim::rules::Weapon) -> String {
    format!("{weapon:?}").to_lowercase()
}
