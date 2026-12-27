//! Small, inspectable Python bridge for policy development. No sockets.
//! A single process owns a whole batch. One JSON request advances six ticks.
use innerkarts_sim::{
    arena::Arena,
    bots::{Point, World, clear_shot, gap, line_clear},
    game::{ConnId, Game, GameConfig},
    net::net,
    rng::Rng,
    rules::rules,
    setup::Level,
    team::Team,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};

const DT: usize = 6;
const NOW: f64 = 1e9;
const N: usize = 8;
type Actions = [[usize; 3]; N];

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Request {
    Reset { games: Vec<Start> },
    Step { actions: Vec<Actions> },
}
#[derive(Deserialize)]
struct Start {
    arena: String,
    seed: u32,
    control: String,
    record: bool,
}

struct Match {
    g: Game,
    arena: &'static Arena,
    ids: [u32; N],
    controlled: [bool; N],
    tick: u32,
    record: bool,
    potential: f64,
    score: f64,
}

impl Match {
    fn new(s: Start) -> Self {
        let arena = Arena::named(&s.arena).expect("unknown arena");
        let config = GameConfig {
            always_run: true,
            cap_limit: 99,
            trained_bots: true,
            ..GameConfig::default()
        }
        .with_bot_level(Level::Hard);
        let mut g = Game::new(config, arena, Rng::from_seed(s.seed), NOW);
        if s.record {
            g.connect(ConnId(1));
            g.receive(ConnId(1), r#"{"t":"spectate"}"#, NOW);
        }
        let mut lab = g.lab();
        let mut ids: [u32; N] = lab.drivers().try_into().expect("4v4");
        ids.sort_by_key(|&id| (lab.driver(id).team.index(), id));
        assert!(matches!(
            s.control.as_str(),
            "all" | "red" | "blue" | "none"
        ));
        let controlled = ids.map(|id| {
            let enabled = s.control == "all" || s.control == lab.driver(id).team.name();
            if enabled {
                lab.take_wheel(id);
            }
            enabled
        });
        Self {
            g,
            arena,
            ids,
            controlled,
            tick: 0,
            record: s.record,
            potential: 0.0,
            score: 0.0,
        }
    }

    fn drain(&mut self, frames: &mut Vec<Value>) {
        for (_, frame) in self.g.drain_outbox() {
            if self.record {
                let msg: Value = serde_json::from_str(&frame).expect("spectator message");
                frames.push(json!([self.tick, msg]));
            }
        }
    }

    fn step(&mut self, actions: Option<Actions>) -> Value {
        let mut frames = Vec::new();
        self.drain(&mut frames);
        if let Some(actions) = actions {
            for t in 0..DT {
                self.tick += 1;
                let now = NOW + f64::from(self.tick) * net().tick_ms;
                let mut lab = self.g.lab();
                for (i, [throttle, steer, trigger]) in actions.iter().copied().enumerate() {
                    if !self.controlled[i] {
                        continue;
                    }
                    let id = self.ids[i];
                    assert!(throttle < 3 && steer < 7 && trigger < 4);
                    lab.drive_tick(id, throttle as f64 - 1.0, (steer as f64 - 3.0) / 3.0, now);
                    if t == 0 {
                        match trigger {
                            1 => lab.press(id, f64::from(self.tick), now),
                            2 => lab.release(id, false, now),
                            3 => lab.trade(id, now),
                            _ => {}
                        }
                    }
                }
                self.g.tick(now);
                self.drain(&mut frames);
            }
        }
        let lab = self.g.lab();
        let now = NOW + f64::from(self.tick) * net().tick_ms;
        let world = lab.world();
        let arena = self.arena;
        let advantage = |team: Team| {
            let flag = world.flag(team.other());
            let home = Point::from(&arena.flag_bases[team]);
            let width = gap(&home, &arena.flag_bases[team.other()]).max(1.0);
            let closest = world
                .drivers()
                .filter(|p| p.alive && p.team == team)
                .map(|p| gap(p.kart, &flag))
                .fold(width, f64::min);
            if flag.carrier.is_some() {
                0.12 + 0.15 * (1.0 - gap(&home, &flag) / width).clamp(0.0, 1.0)
            } else {
                0.07 * (1.0 - closest / width)
            }
        };
        let potential = advantage(Team::Red) - advantage(Team::Blue);
        let scores = [world.score(Team::Red), world.score(Team::Blue)];
        let score = f64::from(scores[0]) - f64::from(scores[1]);
        let reward = if self.tick == 0 {
            0.0
        } else {
            score - self.score + 0.997 * potential - self.potential
        };
        self.score = score;
        self.potential = potential;
        let shots = lab.shots();
        let traps = lab.traps();
        let mut observations = Vec::new();
        for id in self.ids {
            let p = world.driver(id).expect("driver");
            let k = p.kart;
            let (sin, cos) = k.yaw.sin_cos();
            let active = p.alive && p.frozen_until <= now;
            let can_press = active
                && p.weapon.is_some()
                && !p.charging
                && !p.carrying
                && p.running.is_none()
                && now >= p.cooldown_until;
            let my_score = if p.team == Team::Red { score } else { -score };
            let mut ego = vec![
                f64::from(u8::from(active)),
                p.hp / 100.,
                k.speed / 30.,
                f64::from(u8::from(p.carrying)),
                (p.shield_until - now).clamp(0., 5000.) / 5000.,
                lab.charge_since(id).map_or(0., |v| (now - v) / 1000.),
                my_score / 5.,
                f64::from(u8::from(p.charging)),
                f64::from(u8::from(can_press)),
                f64::from(u8::from(p.alive)),
            ];
            for w in 0..16 {
                ego.push(if p.weapon.is_some_and(|v| v as usize == w) {
                    1.
                } else {
                    0.
                });
            }
            // Short/long road probes look for missing ground as well as walls.
            for angle in [-1.3, -0.65, 0., 0.65, 1.3] {
                let (dx, dz) = (k.yaw + angle).sin_cos();
                for d in [5., 15.] {
                    ego.push(
                        if line_clear(arena, k.x, k.y, k.z, k.x + dx * d, k.z + dz * d) {
                            1.
                        } else {
                            0.
                        },
                    );
                }
            }
            // Tokens are relative to this kart. Reserve capacity for each kind.
            let local = |kind: f64, at: Point, vx: f64, vz: f64, extra: [f64; 3]| {
                let (x, z) = (at.x - k.x, at.z - k.z);
                [
                    kind,
                    (x * cos - z * sin) / 100.,
                    (x * sin + z * cos) / 100.,
                    (at.y - k.y) / 12.,
                    (vx * cos - vz * sin) / 30.,
                    (vx * sin + vz * cos) / 30.,
                    extra[0],
                    extra[1],
                    extra[2],
                    0.,
                    0.,
                    0.,
                    0.,
                    0.,
                ]
            };
            let visible = |at: Point| gap(k, &at) < 85. && clear_shot(arena, k.into(), at);
            let mut tokens = vec![];
            for team in [p.team, p.team.other()] {
                let f = world.flag(team);
                let side = if team == p.team { 1. } else { -1. };
                tokens.push(local(
                    1.,
                    (&f).into(),
                    0.,
                    0.,
                    [side, f.state as u8 as f64 / 4., 0.],
                ));
                tokens.push(local(
                    2.,
                    (&arena.flag_bases[team]).into(),
                    0.,
                    0.,
                    [side, 0., 0.],
                ));
            }
            for q in world.drivers().filter(|q| q.id != id && q.alive) {
                if q.team != p.team && !visible(q.kart.into()) {
                    continue;
                }
                let mut other = local(
                    3.,
                    q.kart.into(),
                    q.kart.vx,
                    q.kart.vz,
                    [
                        if q.team == p.team { 1. } else { -1. },
                        q.hp / 100.,
                        f64::from(u8::from(q.carrying)),
                    ],
                );
                // Relative heading matters even when an opponent is stationary.
                // A concealed pickup looks identical to empty hands.
                (other[9], other[10]) = (q.kart.yaw - k.yaw).sin_cos();
                other[11] = f64::from(u8::from(q.frozen_until > now));
                other[12] = f64::from(u8::from(q.shield_until > now));
                other[13] = q
                    .weapon
                    .filter(|&w| !rules().weapons.spec(w).secret)
                    .map_or(0., |w| 1. + w as usize as f64);
                tokens.push(other);
            }
            let mut nearby = |mut points: Vec<[f64; 14]>, limit: usize| {
                let dist = |x: &[f64; 14]| x[1] * x[1] + x[2] * x[2];
                points.sort_by(|a, b| dist(a).total_cmp(&dist(b)));
                tokens.extend(points.into_iter().take(limit));
            };
            nearby(
                world
                    .boxes()
                    .filter(|b| b.active && visible(b.into()))
                    .map(|b| local(4., (&b).into(), 0., 0., [0.; 3]))
                    .collect(),
                3,
            );
            nearby(
                shots
                    .iter()
                    .filter(|s| s.team != p.team)
                    .filter_map(|s| {
                        let f = &s.flight;
                        let at = Point {
                            x: f.x,
                            y: f.y,
                            z: f.z,
                        };
                        visible(at).then(|| {
                            local(
                                5.,
                                at,
                                f.vx,
                                f.vz,
                                [f.vy / 30., s.kind as u8 as f64 / 16., 0.],
                            )
                        })
                    })
                    .collect(),
                4,
            );
            nearby(
                traps
                    .iter()
                    .filter(|t| t.team != p.team && !t.decoy)
                    .filter_map(|t| {
                        let [x, y, z] = t.at;
                        let at = Point { x, y, z };
                        visible(at).then(|| local(6., at, 0., 0., [0.; 3]))
                    })
                    .collect(),
                2,
            );
            tokens.resize(20, [0.; 14]);
            observations.push(json!([ego, tokens]));
        }
        json!({"obs":observations,"reward":reward,"potential":potential,"score":scores,
               "frames":frames,"tick":self.tick,"control":self.controlled})
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut games = Vec::<Match>::new();
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let result: Vec<_> = match serde_json::from_str::<Request>(&line?)? {
            Request::Reset { games: starts } => {
                games = starts.into_iter().map(Match::new).collect();
                games.iter_mut().map(|g| g.step(None)).collect()
            }
            Request::Step { actions } => {
                assert_eq!(games.len(), actions.len());
                games
                    .iter_mut()
                    .zip(actions)
                    .map(|(g, a)| g.step(Some(a)))
                    .collect()
            }
        };
        serde_json::to_writer(&mut out, &result)?;
        writeln!(out)?;
        out.flush()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use innerkarts_sim::rules::Weapon;

    #[test]
    fn teammates_share_status_and_concealed_weapons_stay_hidden() {
        let mut game = Match::new(Start {
            arena: "showdown".into(),
            seed: 912,
            control: "all".into(),
            record: false,
        });
        let teammate = game.ids[1];
        for w in [Weapon::Mine, Weapon::Rocket] {
            let mut lab = game.g.lab();
            lab.give_weapon(teammate, w, NOW);
            lab.set_frozen_until(teammate, NOW + 900.);
            lab.set_shield_until(teammate, NOW + 400.);
            let obs = game.step(None);
            let token = &obs["obs"][0][1][4];
            assert_eq!(token[0], 3.);
            assert_eq!(token[6], 1.);
            assert_eq!(token[11], 1.);
            assert_eq!(token[12], 1.);
            assert_eq!(
                token[13],
                if w == Weapon::Mine {
                    0.
                } else {
                    1. + w as usize as f64
                }
            );
        }
        assert_eq!(game.step(Some([[1, 3, 3]; N]))["tick"], DT);
    }
}
