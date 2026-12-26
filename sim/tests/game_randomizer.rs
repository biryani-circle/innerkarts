//! The Randomizer, whose loot boxes hold weapons that do something else than usual: a
//! port of the tests of `tests/randomizer.test.js` that make a `Game`.
//!
//! Each test has the name the JavaScript gives it. Upstream's clock makes 30 ticks a
//! second and this game 60, so every count of ticks is written here as the time it
//! stands for: `tick(12)` is `run(400.0)`.
//!
//! Not here:
//!
//! * What only reads `shared/*.js` or the browser's `Shots` stays in
//!   `tests/randomizer.test.js`: "every weapon has its mixes, and the game knows how to
//!   play them", "frostbite slows a kart down" and "a browser never draws the usual blast
//!   of a mixed shot".
//! * `game_multiplayer/newrules.rs` asserts all that the JavaScript does of "a Triple
//!   Slash cuts three times, then it is gone", "the Airstrike Cannon throws nothing and
//!   bombs a line, the Grenuke Cannon throws real Lob-Grenukes", "thirty bots play the
//!   Randomizer without trouble" and "nothing hits a driver whose slash only waits for
//!   the drive commands before it".

mod support;

use std::collections::BTreeSet;
use std::f64::consts::PI;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::game::GameConfig;
use innerkarts_sim::game::lab::Driver;
use innerkarts_sim::kart::Kart;
use innerkarts_sim::mixes::{Hit, mixes, mixes_of};
use innerkarts_sim::net::net;
use innerkarts_sim::rules::{ProjKind, Weapon, rules};
use innerkarts_sim::team::Team;
use serde_json::{Value, json};
use support::table::{Seat, Table, in_each_arena};

const EAST: f64 = PI / 2.0;

/// One of upstream's ticks, in ms.
const TICK30: f64 = 1000.0 / 30.0;

/// `match(t)`: a match without bots, red 12 behind blue on open ground, both facing east,
/// nothing to pick up and no spawn guard.
struct Match {
    table: Table,
    red: Seat,
    blue: Seat,
    /// Where blue stands.
    x: f64,
    z: f64,
    /// The number of blue's last drive command.
    s: u32,
}

impl Match {
    fn new(arena: &'static Arena) -> Match {
        let mut table = Table::plain(arena);
        let (red, blue) = (table.join("red"), table.join("blue"));
        let (x, z) = match arena.name.as_str() {
            "showdown" => (60.0, 48.0),
            _ => (44.0, -48.0),
        };
        let mut lab = table.lab();
        lab.set_shield_until(red.id, 0.0);
        lab.set_shield_until(blue.id, 0.0);
        lab.clear_boxes();
        lab.put(red.id, Kart::new(x - 12.0, 0.0, z, EAST));
        lab.put(blue.id, Kart::new(x, 0.0, z, EAST));
        Match {
            table,
            red,
            blue,
            x,
            z,
            s: 0,
        }
    }

    // ---------- the clock ----------

    fn now(&self) -> f64 {
        self.table.now
    }

    /// One update of this game, blue sending a drive command for each of its ticks with
    /// the throttle let go: the body of `tick`. Afterwards every event has been sent and
    /// the newest snapshot shows the game as it is.
    fn update(&mut self) {
        for _ in 0..net().snapshot_every {
            let p = self.driver(self.blue);
            if p.alive {
                self.s += 1;
                let drive = json!({ "t": "input", "q": p.spawn_seq, "s": self.s, "throttle": 0, "steer": 0 });
                self.table.send(self.blue.conn, drive);
            }
            self.table.tick(1);
        }
    }

    /// `tick(n)` for the `ms` that upstream's `n` ticks take, in whole updates.
    fn run(&mut self, ms: f64) {
        for _ in 0..(ms / net().snapshot_ms).round() as u32 {
            self.update();
        }
    }

    // ---------- looking into the game ----------

    fn driver(&mut self, seat: Seat) -> Driver {
        self.table.lab().driver(seat.id)
    }

    fn kart(&mut self, seat: Seat) -> Kart {
        self.table.lab().kart(seat.id).clone()
    }

    fn hp(&mut self, seat: Seat) -> f64 {
        self.driver(seat).hp
    }

    fn alive(&mut self, seat: Seat) -> bool {
        self.driver(seat).alive
    }

    /// The row of a kart in the newest snapshot its driver got.
    fn row(&self, seat: Seat) -> Vec<Value> {
        let rows = self.table.last_snapshot(seat.conn)["p"].as_array();
        let own = rows.and_then(|rows| rows.iter().find(|row| row[0] == seat.id));
        own.and_then(Value::as_array).expect("its row").clone()
    }

    /// `log.filter((e) => e.k === kind)`: every event of one kind that the snapshots have
    /// told red of, which is every one there was once an update has passed.
    fn log(&self, kind: &str) -> Vec<Value> {
        let snapshots = self.table.got(self.red.conn, "s");
        let events = snapshots
            .iter()
            .flat_map(|s| s["e"].as_array().expect("events").iter());
        events.filter(|e| e["k"] == kind).cloned().collect()
    }

    /// How many Nukes have gone off at their full size.
    fn nukes(&self) -> usize {
        let full = rules().weapons.projectile(ProjKind::Heavy).blast.blast;
        let nuke = |e: &&Value| e["w"] == "heavy" && e["r"].as_f64() == Some(full);
        self.log("explode").iter().filter(nuke).count()
    }

    // ---------- reaching into the game ----------

    fn put(&mut self, seat: Seat, kart: Kart) {
        self.table.lab().put(seat.id, kart);
    }

    /// `Object.assign(blue, { alive: true, hp: 100, shieldUntil: 0 })`.
    fn heal(&mut self, seat: Seat) {
        let mut lab = self.table.lab();
        lab.set_alive(seat.id, true);
        lab.set_hp(seat.id, 100.0);
        lab.set_shield_until(seat.id, 0.0);
    }

    /// `use(w, key, held)`: red is handed the weapon with this mix and presses, and lets
    /// go of a lob after `held` seconds.
    fn use_mix(&mut self, weapon: Weapon, key: &str, held: f64) {
        let (red, now) = (self.red, self.now());
        let mut lab = self.table.lab();
        lab.give_mixed(red.id, weapon, key, now);
        assert_eq!(lab.driver(red.id).mix, Some(key), "{weapon:?} has this mix");
        lab.press(red.id, 0.0, now);
        if lab.driver(red.id).charging {
            lab.throw_lob(red.id, held, now);
        }
        self.table.pump();
    }

    /// `game.unleash(fx, x, y, z, { owner: red.id, team: 'red' })`.
    fn unleash(&mut self, fx: Hit, at: [f64; 3]) {
        let (red, now) = (self.red, self.now());
        self.table.lab().unleash(red.id, fx, at, now);
        self.table.pump();
    }
}

#[test]
fn only_a_randomizer_game_mixes_its_weapons_and_only_their_owner_is_told() {
    // Upstream makes its two rooms with `{ pickups: 'random' }` and without. What a
    // room's settings make of that is the server's (`server/src/rooms.rs`): the game is
    // told `random`.
    in_each_arena(|arena| {
        for random in [true, false] {
            let config = GameConfig {
                bots: false,
                random,
                ..GameConfig::default()
            };
            let mut table = Table::new(arena, config);
            let p = table.join_with(json!({ "t": "join", "name": "A", "team": "red" }));
            let mut got = BTreeSet::new();
            for _ in 0..60 {
                let now = table.now;
                table.lab().give_loot(p.id, Weapon::Orbit, now);
                got.insert(table.lab().driver(p.id).mix);
            }
            let wanted: &[Option<&str>] = if random {
                &[Some("nukes"), Some("strikes")]
            } else {
                &[None]
            };
            assert_eq!(got.into_iter().collect::<Vec<_>>(), wanted);
            table.update(1);
            let mix = table.lab().driver(p.id).mix;
            let snap = table.last_snapshot(p.conn);
            assert_eq!(snap["self"].get("mix").and_then(Value::as_str), mix);
            let rows = snap["p"].as_array().expect("karts");
            assert_eq!(rows.len(), 1);
            let row = rows[0].as_array().expect("a row");
            assert_eq!(row.len(), if random { 14 } else { 12 });
            if random {
                let place = row[13].as_u64().expect("a place") as usize;
                assert_eq!(Some(mixes_of(Weapon::Orbit)[place - 1].key.as_str()), mix);
            }
        }
    });
}

#[test]
fn every_mix_does_something_and_nothing_of_it_hurts_its_own_driver() {
    in_each_arena(|arena| {
        for &weapon in &rules().weapons.weapon_list {
            for mix in mixes_of(weapon) {
                let mut d = Match::new(arena);
                let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
                match weapon {
                    // Drops it right in front of blue.
                    Weapon::Mine | Weapon::Decoy => d.put(red, Kart::new(x + 4.5, 0.0, z, EAST)),
                    Weapon::Orbit => d.put(red, Kart::new(x - 3.5, 0.0, z, EAST)),
                    Weapon::Shield => {
                        d.put(red, Kart::new(x - 5.0, 0.0, z, EAST));
                        d.put(blue, Kart::new(x - 9.0, 0.0, z, EAST));
                    }
                    Weapon::Slash | Weapon::Powerpunch => {
                        d.put(red, Kart::new(x - 5.0, 0.0, z, EAST));
                    }
                    _ => {}
                }
                d.use_mix(weapon, &mix.key, 0.0);
                let (mut effect, mut frozen) = (false, false);
                for _ in 0..net().ticks_in(260.0 * TICK30) / net().snapshot_every {
                    d.update();
                    let p = d.driver(blue);
                    frozen |= p.frozen_until > d.now();
                    let mines = mix.hit == Some(Hit::Mines) && !d.table.lab().traps().is_empty();
                    effect = p.hp < 100.0 || !p.alive || frozen || mines;
                    if effect {
                        break;
                    }
                }
                let thrown = !d.log("slam").is_empty();
                assert!(effect || thrown, "{weapon:?} {} did nothing", mix.key);
                let me = d.driver(red);
                assert!(
                    me.alive && me.hp == 100.0,
                    "{weapon:?} {} hurts its driver",
                    mix.key
                );
            }
        }
    });
}

#[test]
fn the_flamethrower_and_the_freeze_ray_aim_by_themselves_and_hurt_less_than_the_machine_gun() {
    in_each_arena(|arena| {
        for key in ["burn", "freeze"] {
            let mut d = Match::new(arena);
            let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
            d.put(red, Kart::new(x - 12.0, 0.0, z, -EAST)); // facing away
            d.use_mix(Weapon::Minigun, key, 0.0);
            let from = d.now();
            d.run(400.0);
            let hp = d.hp(blue);
            assert!(hp < 100.0 && hp > 75.0, "{key} {hp}");
            assert!(d.log("tracer").iter().any(|e| e["m"] == key));
            if key == "freeze" {
                assert!(d.kart(blue).cold_t > 0.0 && d.driver(blue).frozen_until <= d.now());
                while d.driver(blue).frozen_until <= d.now() && d.now() - from < 3000.0 {
                    d.update();
                }
                let after = d.now() - from;
                assert!(after > 850.0 && after < 1200.0, "{after}");
                d.run(80.0 * TICK30);
                assert!(d.alive(blue), "it does not kill alone");
            } else {
                // Out of range: it keeps burning.
                d.put(red, Kart::new(x - 12.0, 60.0, z, 0.0));
                let hp = d.hp(blue);
                d.table.lab().rest(red.id);
                d.run(2000.0);
                let left = d.hp(blue);
                assert!(left < hp - 10.0 && left > hp - 30.0, "{hp} {left}");
            }
        }
    });
}

#[test]
fn a_mine_punch_makes_the_kart_it_hits_drop_mines_of_the_puncher() {
    in_each_arena(|arena| {
        let mut d = Match::new(arena);
        let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
        d.put(red, Kart::new(x - 5.0, 0.0, z, EAST));
        d.use_mix(Weapon::Powerpunch, "mines", 0.0);
        d.run(1100.0);
        assert!(d.kart(blue).x > x + 4.0, "it flies");
        let lab = d.table.lab();
        let (mines, owners) = (lab.traps(), lab.trap_owners());
        assert!(mines.len() > 2, "{}", mines.len());
        assert!(mines.iter().all(|m| m.team == Team::Red));
        assert!(owners.iter().all(|owner| *owner == red.id));
        assert!(d.alive(blue), "its own trail does not kill it");
    });
}

#[test]
fn a_mixed_nuke_still_kills_whoever_it_hits_at_once() {
    in_each_arena(|arena| {
        for key in ["strike", "scatter"] {
            let mut d = Match::new(arena);
            let (red, blue) = (d.red, d.blue);
            d.use_mix(Weapon::Heavy, key, 0.0);
            for _ in 0..net().ticks_in(1000.0) / net().snapshot_every {
                if !d.log("spark").is_empty() {
                    break;
                }
                d.update();
            }
            assert!(!d.log("spark").is_empty(), "{key}: it hit");
            assert!(!d.alive(blue) && d.alive(red), "{key}");
        }
        let mut d = Match::new(arena);
        let (blue, x, z) = (d.blue, d.x, d.z);
        d.unleash(Hit::Nuke, [x - 4.8, 0.6, z]);
        assert!(!d.alive(blue), "so does one that lands a kart length away");
    });
}

#[test]
fn a_boxing_grenuke_punches_harder_the_closer_it_is() {
    in_each_arena(|arena| {
        let speed = [1.5, 4.0, 6.5].map(|far| {
            let mut d = Match::new(arena);
            let (blue, x, z) = (d.blue, d.x, d.z);
            d.unleash(Hit::Punch, [x - far, 0.6, z]);
            d.kart(blue).vx
        });
        assert!(
            speed[0] > 1.3 * speed[1] && speed[1] > 1.3 * speed[2] && speed[2] > 5.0,
            "{speed:?}"
        );
    });
}

#[test]
fn a_boxing_sentry_throws_karts_back_again_and_again_without_killing_in_the_open() {
    in_each_arena(|arena| {
        let mut d = Match::new(arena);
        let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
        let now = d.now();
        d.table
            .lab()
            .deploy_mixed_sentry(red.id, [x - 14.0, 1.0, z], "punch", now);
        for _ in 0..net().ticks_in(6000.0) / net().snapshot_every {
            let k = d.kart(blue);
            // Written as the JavaScript's `!(k.slideT > 0)`.
            #[allow(clippy::neg_cmp_op_on_partial_ord)]
            if k.x > x + 12.0 && !(k.slide_t > 0.0) {
                d.put(blue, Kart::new(x, 0.0, z, EAST));
            }
            d.update();
        }
        let slams = d.log("slam").len();
        assert!(slams >= 3, "{slams}");
        assert!(d.alive(blue));
    });
}

#[test]
fn ten_nukes_five_airstrikes_three_sentries_and_seven_mines_come_out_where_they_should() {
    in_each_arena(|arena| {
        let mut d = Match::new(arena);
        let (x, z) = (d.x, d.z);
        let showdown = arena.name == "showdown";
        d.unleash(Hit::Strikes, [x, 0.5, z]);
        assert_eq!(d.table.lab().barrages(), 5);
        d.unleash(Hit::Sentries, [x, 0.5, z]);
        let folds = d.table.lab().turret_expiries();
        assert_eq!(folds.len(), 3);
        let now = d.now();
        assert!(
            folds.iter().all(|at| at - now == 5000.0),
            "half as long as a normal one"
        );
        d.unleash(Hit::Mines, [x, 0.5, z]);
        // Those over the void are left out.
        let mines = d.table.lab().traps().len();
        assert!(if showdown { mines == 7 } else { mines >= 5 }, "{mines}");
        d.table.lab().clear_field();
        d.use_mix(Weapon::Airstrike, "nukes", 0.0);
        d.run(4000.0);
        // None is wasted on the void beside the ground.
        let strikes = d.log("strike");
        let own = strikes.last().expect("the strike was called");
        let drops = own["d"].as_array().expect("its landing spots").len();
        assert!(if showdown { drops == 10 } else { drops > 5 }, "{drops}");
        assert_eq!(d.nukes(), drops);
    });
}

#[test]
fn a_super_user_takes_any_mix_in_any_game_or_the_normal_weapon_in_a_randomizer() {
    in_each_arena(|arena| {
        let mut d = Match::new(arena);
        let red = d.red;
        d.table.lab().set_super_user(red.id, true);
        let give = |d: &mut Match, message: Value| {
            d.table.send(red.conn, message);
            let p = d.driver(red);
            (p.weapon, p.mix)
        };
        assert_eq!(
            give(
                &mut d,
                json!({ "t": "give", "w": "sticky", "x": "sentries" })
            ),
            (Some(Weapon::Sticky), Some("sentries"))
        );
        d.table.lab().set_random(true);
        for x in [Value::Null, json!("nope")] {
            let (weapon, mix) = give(&mut d, json!({ "t": "give", "w": "sticky", "x": x }));
            assert_eq!((weapon, mix), (Some(Weapon::Sticky), None));
        }
        let (_, mix) = give(&mut d, json!({ "t": "give", "w": "sticky" }));
        assert!(mix.is_some());
        d.table.lab().set_super_user(red.id, false);
        let (weapon, _) = give(&mut d, json!({ "t": "give", "w": "orbit", "x": "nukes" }));
        assert_eq!(weapon, Some(Weapon::Sticky));
    });
}

#[test]
fn each_nuke_around_a_spiky_goes_off_once_and_is_gone_on_every_screen() {
    in_each_arena(|arena| {
        let mut d = Match::new(arena);
        let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
        d.put(red, Kart::new(x - 3.4, 0.0, z, EAST));
        d.use_mix(Weapon::Orbit, "nukes", 0.0);
        for _ in 0..net().ticks_in(1000.0) / net().snapshot_every {
            if !d.alive(blue) {
                break;
            }
            d.update();
        }
        assert!(!d.alive(blue));
        assert_eq!(d.nukes(), 1);
        let balls = rules().weapons.seq.orbit_balls;
        let bits = d.row(red)[12].as_u64().expect("its balls");
        let nuke = mixes().hits.iter().position(|hit| *hit == Hit::Nuke);
        assert_eq!(Some((bits >> 5) as usize), nuke.map(|place| place + 1));
        let left = (0..balls).filter(|i| bits >> i & 1 == 0).count();
        assert_eq!(left as u32, balls - 1);
        d.table.lab().set_balls_used(red.id, 31); // all of them gone
        let me = d.kart(red);
        d.heal(blue);
        d.put(blue, Kart::new(me.x + 2.4, 0.0, z, EAST));
        d.run(5.0 * TICK30);
        assert!(d.alive(blue), "nothing left to ram with");
    });
}

#[test]
fn a_frost_molotov_gives_frostbite_at_once_then_freezes_whoever_stays_until_it_is_gone() {
    in_each_arena(|arena| {
        let mut d = Match::new(arena);
        let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
        d.unleash(Hit::Ice, [x, 0.5, z]);
        let until = d.table.lab().fires()[0].until;
        d.run(100.0);
        assert!(d.kart(blue).cold_t > 0.0 && d.driver(blue).frozen_until <= d.now());
        let flags = d.row(blue)[6].as_u64().expect("flags");
        assert_eq!(flags & 512, 512, "everyone sees it turn blue");
        d.run(20.0 * TICK30);
        assert!((d.driver(blue).frozen_until - until).abs() < 50.0);
        assert_eq!(d.hp(blue), 100.0);
        assert_eq!(d.log("cold").len(), 1);
        while d.now() < until + 50.0 {
            d.update();
        }
        assert!(d.driver(blue).frozen_until <= d.now() && d.kart(blue).cold_t > 0.0);
        let bite = mixes().ice_pool.bite_s;
        d.run(bite * 1000.0 + 5.0 * TICK30);
        assert_eq!(d.kart(blue).cold_t, 0.0);
        assert_eq!(d.kart(red).cold_t, 0.0);
    });
}

#[test]
fn a_fake_box_cracks_open_into_a_lob_sentry_when_someone_comes_near() {
    in_each_arena(|arena| {
        let mut d = Match::new(arena);
        let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
        d.put(red, Kart::new(x + 20.0, 0.0, z, EAST));
        d.use_mix(Weapon::Decoy, "sentry", 0.0);
        d.run(40.0 * TICK30);
        let on_field = |d: &mut Match| {
            let lab = d.table.lab();
            (lab.traps().len(), lab.turrets().len())
        };
        assert_eq!(on_field(&mut d), (1, 0), "closed while nobody is there");
        let box_x = d.table.lab().traps()[0].at[0];
        d.put(blue, Kart::new(box_x - 6.0, 0.0, z, EAST));
        d.run(2.0 * TICK30);
        assert_eq!(on_field(&mut d), (0, 1));
        assert_eq!(d.hp(blue), 100.0);
    });
}

// In every game, not only the Randomizer.
#[test]
fn a_rocket_behind_a_driver_loses_them_when_they_slash_one_that_comes_at_them_does_not() {
    in_each_arena(|arena| {
        let ahead = rules().weapons.slash.range + 24.0;
        for (from, dir, safe) in [(-25.0, 1.0, true), (ahead, -1.0, false)] {
            let mut d = Match::new(arena);
            let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
            d.put(red, Kart::new(x - 11.0, 0.0, z, EAST));
            d.put(blue, Kart::new(x - 11.0 + from, 0.0, z, EAST * dir));
            let now = d.now();
            d.table.lab().spawn_shots(blue.id, ProjKind::Rocket, now);
            d.run(TICK30);
            let now = d.now();
            let mut lab = d.table.lab();
            lab.give_weapon(red.id, Weapon::Slash, now);
            lab.press(red.id, 0.0, now);
            d.table.pump();
            d.run(1500.0);
            assert_eq!(d.alive(red), safe, "{from}");
        }
    });
}

/// Blue, and three of blue's teammates in a row behind it, each `gap` from the next.
fn with_teammates(arena: &'static Arena, gap: f64) -> (Match, Vec<Seat>) {
    let mut d = Match::new(arena);
    let (x, z) = (d.x, d.z);
    let mates: Vec<Seat> = (1..=3)
        .map(|i| {
            // The sides stay even, so another red comes along each time and waits elsewhere.
            if i > 1 {
                let other = d.table.join("red");
                let spawn = arena.spawns.red[i as usize];
                d.put(other, Kart::new(spawn.x, spawn.y, spawn.z, 0.0));
            }
            let seat = d.table.join("blue");
            assert!(d.driver(seat).team == Team::Blue);
            d.table.lab().set_shield_until(seat.id, 0.0);
            d.put(seat, Kart::new(x + gap * f64::from(i), 0.0, z, EAST));
            seat
        })
        .collect();
    (d, mates)
}

#[test]
fn a_mixed_punch_does_the_same_to_everyone_the_kart_is_knocked_into() {
    in_each_arena(|arena| {
        // An airstrike for each kart that flies.
        let (mut d, mates) = with_teammates(arena, 6.0);
        let (red, x, z) = (d.red, d.x, d.z);
        d.put(red, Kart::new(x - 5.0, 0.0, z, EAST));
        d.use_mix(Weapon::Powerpunch, "strike", 0.0);
        d.run(5000.0);
        let thrown = d.log("slam").len();
        assert!(thrown >= 2, "blue flies into the next one: {thrown}");
        assert_eq!(d.log("strike").len(), thrown);

        // Mines from each of them, all red's.
        let (mut d, _) = with_teammates(arena, 6.0);
        d.put(d.red, Kart::new(x - 5.0, 0.0, z, EAST));
        d.use_mix(Weapon::Powerpunch, "mines", 0.0);
        let mut alone = 0;
        for _ in 0..net().ticks_in(3000.0) / net().snapshot_every {
            d.update();
            alone = alone.max(d.table.lab().traps().len());
        }
        let thrown = d.log("slam").len();
        assert!(
            thrown >= 2 && alone >= thrown,
            "{thrown} karts, {alone} mines"
        );
        assert!(mates.len() == 3 && d.table.lab().trap_owners().iter().all(|o| *o == d.red.id));
    });
}

#[test]
fn an_airstrike_punch_goes_off_every_time_also_over_the_edge() {
    in_each_arena(|arena| {
        for turn in 0..16 {
            let mut d = Match::new(arena);
            let yaw = f64::from(turn) * PI / 8.0;
            let (x, z) = (d.x, d.z);
            d.put(
                d.red,
                Kart::new(x - yaw.sin() * 5.0, 0.0, z - yaw.cos() * 5.0, yaw),
            );
            d.use_mix(Weapon::Powerpunch, "strike", 0.0);
            d.run(6000.0);
            let strikes = d.log("strike");
            assert_eq!(d.log("slam").len(), 1, "toward {yaw}");
            assert_eq!(strikes.len(), 1, "toward {yaw}");
            let drops = strikes[0]["d"].as_array().expect("its landing spots").len();
            assert!(drops > 0, "toward {yaw} all of it fell into the void");
        }
    });
}

#[test]
fn ice_and_fire_from_a_mix_jump_over_to_the_teammates_a_kart_touches() {
    in_each_arena(|arena| {
        for key in ["freeze", "burn"] {
            // Within reach of each other, the next one in the sights of nobody's burst.
            let (mut d, mates) = with_teammates(arena, 3.9);
            d.use_mix(Weapon::Minigun, key, 0.0);
            let mut caught = [false; 3];
            for _ in 0..net().ticks_in(3000.0) / net().snapshot_every {
                d.update();
                for (i, mate) in mates.iter().enumerate() {
                    let p = d.driver(*mate);
                    caught[i] |= p.frozen_until > d.now() || (key == "burn" && p.hp < 100.0);
                }
            }
            assert_eq!(caught, [true; 3], "{key}");
        }
        // An ordinary snowball stays with whoever it hits.
        let (mut d, mates) = with_teammates(arena, 3.9);
        let (red, now) = (d.red, d.now());
        d.table.lab().give_weapon(red.id, Weapon::Frost, now);
        d.table.lab().press(red.id, 0.0, now);
        d.run(1000.0);
        assert!(d.driver(d.blue).frozen_until > d.now());
        assert!(
            mates
                .iter()
                .all(|mate| d.driver(*mate).frozen_until <= d.now())
        );
    });
}

#[test]
fn a_fireball_hurts_at_once_and_burns_the_ground_ahead_of_the_kart() {
    in_each_arena(|arena| {
        let hit = |speed: f64, stay: bool| {
            let mut d = Match::new(arena);
            let (red, blue, x, z) = (d.red, d.blue, d.x, d.z);
            let mut k = Kart::new(x, 0.0, z, -EAST);
            (k.vx, k.speed) = (-speed, speed);
            d.put(blue, k);
            // Far enough off that only one of the three hits, and out of the way.
            d.put(red, Kart::new(x - 40.0, 0.0, z, EAST));
            d.use_mix(Weapon::Frost, "fire", 0.0);
            let mut before = 100.0;
            for _ in 0..60 {
                d.update();
                if d.hp(blue) < 100.0 {
                    before = d.hp(blue);
                    break;
                }
            }
            assert!(before <= 55.0, "the hit alone: {before}");
            let k = d.kart(blue);
            let fires = d.table.lab().fires();
            assert!(!fires.is_empty(), "the ground burns");
            if !stay {
                d.table.lab().clear_field();
            }
            let ahead = (k.x - fires[0].at[0]) * speed.signum();
            (ahead, before)
        };
        let (ahead, _) = hit(20.0, true);
        assert!(ahead > 10.0, "{ahead}");
    });
}

#[test]
fn an_airstrike_cannon_covers_a_long_line_without_falling_on_one_spot() {
    in_each_arena(|arena| {
        let mut d = Match::new(arena);
        d.use_mix(Weapon::Cannon, "strike", 0.35);
        d.run(100.0);
        let strikes = d.log("strike");
        assert_eq!(strikes.len(), 4);
        let spots: Vec<f64> = strikes
            .iter()
            .map(|s| s["x"].as_f64().expect("a place"))
            .collect();
        for pair in spots.windows(2) {
            assert!((pair[1] - pair[0] - 16.0).abs() < 0.1, "{spots:?}");
        }
    });
}
