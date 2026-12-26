//! Private games, each with its own rules, reached through a link with `?room=CODE`.
//!
//! `server/rooms.js` in Rust. A room is a match and the settings it was made with. It
//! only runs while someone is in it, its link stays good for ten minutes after the last
//! person leaves, and whoever comes back in that time finds a fresh match.

use std::collections::BTreeMap;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::game::{Game, GameConfig};
use innerkarts_sim::rng::Rng;
use innerkarts_sim::setup::{GameSetup, Pickups, clean_setup, pickup_list};
use serde_json::Value;

use crate::random;

/// Rooms the server holds at once. Each is a whole match in memory.
pub const MAX_ROOMS: usize = 40;
/// The letters of a code: no vowels, so no words, and nothing that looks like something else.
const LETTERS: &[u8] = b"BCDFGHJKLMNPQRSTVWXZ23456789";
/// The length of a code. 28^5 is seventeen million codes for forty rooms.
const CODE_LENGTH: usize = 5;
/// How long a link stays good after everyone has left.
const EMPTY_MS: f64 = 10.0 * 60.0 * 1000.0;

/// One private game.
#[derive(Debug)]
pub struct Room {
    /// What the link says after `?room=`.
    pub code: String,
    /// The settings it was created with, already brought inside their limits.
    pub setup: GameSetup,
    /// The match.
    pub game: Game,
    /// When someone was last in it.
    used_at: f64,
    /// Whether it has run since it was last fresh.
    played: bool,
}

/// Every private game on this server.
#[derive(Debug)]
pub struct Rooms {
    max: usize,
    /// What every room's match starts from: pacing, items, build and password.
    base: GameConfig,
    arena: &'static Arena,
    /// By code. Ordered, so that rooms tick in the same order on every run.
    all: BTreeMap<String, Room>,
    /// Codes of rooms that expired and whose stragglers have not been told yet.
    ended: Vec<String>,
}

impl Rooms {
    /// No rooms yet, and space for `max`.
    pub fn new(max: usize, base: GameConfig, arena: &'static Arena) -> Self {
        Rooms {
            max,
            base,
            arena,
            all: BTreeMap::new(),
            ended: Vec::new(),
        }
    }

    /// Opens a room for the settings a browser sent, whatever it sent, or says no when
    /// the server is full. `rng` becomes the new match's dice.
    pub fn create(&mut self, raw: &Value, now_ms: f64, rng: Rng) -> Option<&Room> {
        self.sweep(now_ms);
        if self.all.len() >= self.max {
            return None;
        }
        let setup = clean_setup(raw);
        let config = GameConfig {
            cap_limit: setup.captures,
            match_seconds: f64::from(setup.minutes) * 60.0,
            bots: setup.bots > 0,
            bot_count: Some(setup.bots),
            bot_styles: setup.styles.clone().unwrap_or_default(),
            // What the boxes hold: the game's own choice, or else the server's.
            items: pickup_list(&setup).map_or_else(|| self.base.items.clone(), <[_]>::to_vec),
            random: setup.pickups == Pickups::Random,
            ..self.base.clone()
        }
        .with_bot_level(setup.level);
        let code = loop {
            let code = random_code(random::below);
            if !self.all.contains_key(&code) {
                break code;
            }
        };
        let room = Room {
            code: code.clone(),
            setup,
            game: Game::new(config, self.arena, rng, now_ms),
            used_at: now_ms,
            played: false,
        };
        Some(self.all.entry(code).or_insert(room))
    }

    /// The room with this code, in capitals or not.
    pub fn find(&self, code: &str) -> Option<&Room> {
        self.all.get(&code.to_uppercase())
    }

    /// The match of the room with exactly this code.
    pub fn game_mut(&mut self, code: &str) -> Option<&mut Game> {
        self.all.get_mut(code).map(|room| &mut room.game)
    }

    /// Every room's match, for whoever collects what they want sent.
    pub fn games_mut(&mut self) -> impl Iterator<Item = &mut Game> {
        self.all.values_mut().map(|room| &mut room.game)
    }

    /// How many rooms there are.
    pub fn len(&self) -> usize {
        self.all.len()
    }

    /// Closes a room at once, for one whose match has broken.
    pub fn remove(&mut self, code: &str) {
        self.all.remove(code);
    }

    /// Lets every room that has someone in it run one tick through `run`, which is given
    /// the room's code and its match. Empty rooms stand still.
    pub fn tick(&mut self, now_ms: f64, mut run: impl FnMut(&str, &mut Game)) {
        for room in self.all.values_mut() {
            if room.game.occupied() {
                room.used_at = now_ms;
                room.played = true;
                run(&room.code, &mut room.game);
            }
        }
        self.sweep(now_ms);
    }

    /// Forgets rooms that have been empty too long, and gives one that was played in and
    /// then left a fresh match for its next visitor.
    fn sweep(&mut self, now_ms: f64) {
        let ended = &mut self.ended;
        self.all.retain(|code, room| {
            if room.game.occupied() {
                return true;
            }
            if now_ms - room.used_at > EMPTY_MS {
                ended.push(code.clone());
                return false;
            }
            if room.played {
                room.played = false;
                room.game.reset_match(now_ms);
            }
            true
        });
    }

    /// The codes of rooms that expired since the last call. A socket can sit in a room
    /// without ever joining it, which does not keep the room alive, and has to be told.
    pub fn take_ended(&mut self) -> Vec<String> {
        std::mem::take(&mut self.ended)
    }
}

/// A new code. `pick(n)` chooses a number below `n`.
fn random_code(mut pick: impl FnMut(usize) -> usize) -> String {
    (0..CODE_LENGTH)
        .map(|_| char::from(LETTERS[pick(LETTERS.len()) % LETTERS.len()]))
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use innerkarts_sim::game::ConnId;
    use innerkarts_sim::rules::{Weapon, rules};
    use innerkarts_sim::setup::{BotKind, Level};
    use innerkarts_sim::team::PerTeam;

    const T0: f64 = 1e9;
    const MINUTE: f64 = 60_000.0;

    fn rooms(max: usize) -> Rooms {
        Rooms::new(max, GameConfig::default(), Arena::showdown())
    }

    fn create(rooms: &mut Rooms, raw: Value, now_ms: f64) -> Option<String> {
        rooms
            .create(&raw, now_ms, Rng::from_seed(1))
            .map(|room| room.code.clone())
    }

    /// Puts a driver in a room, the way the engine would.
    fn join(rooms: &mut Rooms, code: &str, conn: ConnId, now_ms: f64) {
        let game = rooms.game_mut(code).unwrap();
        game.connect(conn);
        game.receive(conn, r#"{"t":"join"}"#, now_ms);
    }

    #[test]
    fn codes_are_five_letters_of_the_alphabet() {
        let mut next = 0;
        let code = random_code(|count| {
            next += 9;
            next % count
        });
        assert_eq!(code, "MX9LW");
        for _ in 0..50 {
            let code = random_code(random::below);
            assert_eq!(code.len(), CODE_LENGTH);
            assert!(
                code.bytes().all(|letter| LETTERS.contains(&letter)),
                "{code}"
            );
        }
    }

    #[test]
    fn a_room_plays_by_its_cleaned_settings() {
        let mut rooms = rooms(2);
        let raw = json!({ "bots": 500, "captures": 5, "minutes": 4.4, "level": "hard" });
        let room = rooms.create(&raw, T0, Rng::from_seed(1)).unwrap();
        assert_eq!(
            room.setup,
            GameSetup {
                level: Level::Hard,
                pickups: Pickups::All,
                items: None,
                bots: 100,
                captures: 5,
                minutes: 4,
                styles: None,
            }
        );
        assert_eq!(room.game.cap_limit(), 5);
        assert!(room.game.bots_enabled());

        let quiet = rooms
            .create(&json!({ "bots": 0 }), T0, Rng::from_seed(1))
            .unwrap();
        assert!(!quiet.game.bots_enabled());
    }

    #[test]
    fn a_room_fills_its_boxes_and_picks_its_bots_as_asked() {
        let base = GameConfig {
            items: vec![Weapon::Rocket],
            ..GameConfig::default()
        };
        let mut rooms = Rooms::new(8, base, Arena::showdown());
        let mut pool = |raw: Value| {
            let room = rooms.create(&raw, T0, Rng::from_seed(1)).unwrap();
            let random = room.game.random();
            let code = room.code.clone();
            let game = rooms.game_mut(&code).unwrap();
            (game.lab().item_pool().to_vec(), random)
        };
        // Left to the server, the boxes hold what `ITEMS` says.
        assert_eq!(pool(json!({})), (vec![Weapon::Rocket], false));
        assert_eq!(
            pool(json!({ "pickups": "lobs" })),
            (rules().weapons.lob_list.clone(), false)
        );
        assert_eq!(
            pool(json!({ "pickups": "custom", "items": ["mine", "slash"] })).0,
            [Weapon::Mine, Weapon::Slash]
        );
        // The Randomizer draws from what the server allows, and mixes all of it.
        assert_eq!(
            pool(json!({ "pickups": "random" })),
            (vec![Weapon::Rocket], true)
        );

        let raw = json!({ "bots": 6, "styles": ["camper"] });
        let room = rooms.create(&raw, T0, Rng::from_seed(1)).unwrap();
        assert_eq!(room.setup.styles, Some(vec![BotKind::Camper]));
        let code = room.code.clone();
        let game = rooms.game_mut(&code).unwrap();
        let lab = game.lab();
        let styles: Vec<_> = (lab.drivers().into_iter())
            .filter_map(|id| lab.brain(id).map(|brain| brain.style().name()))
            .collect();
        assert_eq!(styles, ["camper"; 6]);
    }

    #[test]
    fn a_code_is_found_in_any_case_and_a_full_server_says_no() {
        let mut rooms = rooms(2);
        let a = create(&mut rooms, json!({}), T0).unwrap();
        let b = create(&mut rooms, json!(null), T0).unwrap();
        assert_ne!(a, b);
        assert_eq!(rooms.find(&a.to_lowercase()).unwrap().code, a);
        assert!(rooms.find("NOPE").is_none() && rooms.find("").is_none());
        assert_eq!(create(&mut rooms, json!({}), T0), None, "full");
        assert_eq!(rooms.len(), 2);
    }

    #[test]
    fn only_rooms_with_someone_in_them_tick() {
        let mut rooms = rooms(3);
        let busy = create(&mut rooms, json!({}), T0).unwrap();
        let _empty = create(&mut rooms, json!({}), T0).unwrap();
        join(&mut rooms, &busy, ConnId(1), T0);
        let mut ticked = Vec::new();
        rooms.tick(T0 + 8.0, |code, _| ticked.push(code.to_owned()));
        assert_eq!(ticked, [busy]);
    }

    #[test]
    fn an_abandoned_link_expires_after_ten_minutes() {
        let mut rooms = rooms(2);
        let kept = create(&mut rooms, json!({}), T0).unwrap();
        let left = create(&mut rooms, json!({}), T0).unwrap();
        join(&mut rooms, &kept, ConnId(1), T0);

        rooms.tick(T0 + 9.0 * MINUTE, |_, _| {});
        assert!(rooms.find(&left).is_some());
        assert!(rooms.take_ended().is_empty());

        rooms.tick(T0 + 11.0 * MINUTE, |_, _| {});
        assert!(rooms.find(&left).is_none());
        assert!(rooms.find(&kept).is_some(), "someone is in it");
        assert_eq!(rooms.take_ended(), [left]);
        assert!(rooms.take_ended().is_empty(), "told once");

        // The ten minutes count from when the last person left, not from its creation.
        rooms
            .game_mut(&kept)
            .unwrap()
            .disconnect(ConnId(1), T0 + 11.0 * MINUTE);
        rooms.tick(T0 + 20.0 * MINUTE, |_, _| {});
        assert!(rooms.find(&kept).is_some());
        rooms.tick(T0 + 22.0 * MINUTE, |_, _| {});
        assert!(rooms.find(&kept).is_none());
    }

    #[test]
    fn a_room_has_its_bots_before_anyone_joins() {
        let mut rooms = rooms(2);
        let code = create(&mut rooms, json!({ "bots": 3, "level": "hard" }), T0).unwrap();
        let bots = |rooms: &mut Rooms| rooms.game_mut(&code).unwrap().lab().drivers().len();
        assert_eq!(bots(&mut rooms), 3);
        // And keeps them, standing still, while nobody is there.
        rooms.tick(T0 + 9.0 * MINUTE, |_, _| unreachable!("nobody is in it"));
        assert_eq!(bots(&mut rooms), 3);
    }

    #[test]
    fn a_room_that_was_played_in_and_left_starts_over() {
        let mut rooms = rooms(1);
        let code = create(&mut rooms, json!({ "bots": 0, "captures": 1 }), T0).unwrap();
        join(&mut rooms, &code, ConnId(1), T0);
        rooms.tick(T0 + 8.0, |_, game| game.tick(T0 + 8.0));
        let score = |rooms: &mut Rooms| rooms.game_mut(&code).unwrap().lab().score();
        let red_leads = PerTeam { red: 1, blue: 0 };
        rooms.game_mut(&code).unwrap().lab().set_score(red_leads);
        rooms
            .game_mut(&code)
            .unwrap()
            .disconnect(ConnId(1), T0 + 16.0);
        assert_eq!(score(&mut rooms), red_leads);
        rooms.tick(T0 + 24.0, |_, _| unreachable!("nobody is in it"));
        let fresh = PerTeam { red: 0, blue: 0 };
        assert_eq!(
            score(&mut rooms),
            fresh,
            "the next visitor gets a fresh match"
        );
    }

    #[test]
    fn creating_a_room_sweeps_first_and_so_finds_space() {
        let mut rooms = rooms(1);
        let old = create(&mut rooms, json!({}), T0).unwrap();
        assert_eq!(create(&mut rooms, json!({}), T0 + MINUTE), None);
        let new = create(&mut rooms, json!({}), T0 + 11.0 * MINUTE).unwrap();
        assert!(rooms.find(&old).is_none() && rooms.find(&new).is_some());
    }

    /// Runs a test once in each arena, as `npm test` and `ARENA=stormspire npm test` do.
    fn in_each_arena(test: impl Fn(&'static Arena)) {
        for name in Arena::NAMES {
            test(Arena::named(name).unwrap());
        }
    }

    /// `tests/rooms.test.js`, "only the chosen kinds of bots join, and none when no kind
    /// is chosen".
    #[test]
    fn only_the_chosen_kinds_of_bots_join_and_none_when_no_kind_is_chosen() {
        in_each_arena(|arena| {
            let mut rooms = Rooms::new(8, GameConfig::default(), arena);
            // The setup of a room made from this, and the kind of each of its bots once
            // someone has joined.
            let mut kinds = |raw: Value| {
                let room = rooms.create(&raw, T0, Rng::from_seed(1)).unwrap();
                let (code, setup) = (room.code.clone(), room.setup.clone());
                let game = rooms.game_mut(&code).unwrap();
                game.connect(ConnId(1));
                game.receive(ConnId(1), r#"{"t":"join","name":"A","team":"red"}"#, T0);
                let lab = game.lab();
                let styles: Vec<&str> = (lab.drivers().into_iter())
                    .filter(|id| lab.driver(*id).bot)
                    .map(|id| lab.brain(id).unwrap().style().name())
                    .collect();
                (setup, styles)
            };
            let distinct = |mut styles: Vec<&'static str>| {
                styles.sort_unstable();
                styles.dedup();
                styles
            };
            let (setup, some) = kinds(json!({ "bots": 6, "styles": ["hunter", "camper", "nope"] }));
            assert_eq!(some.len(), 6);
            assert_eq!(distinct(some), ["camper", "hunter"]);
            let told = innerkarts_sim::setup::describe_setup(&setup);
            assert!(told.contains("6 normal bots (Hunter, Camper)"), "{told}");
            assert!(kinds(json!({ "bots": 6, "styles": [] })).1.is_empty());
            let all = kinds(json!({ "bots": 11 })).1;
            assert_eq!(distinct(all).len(), 5, "all kinds unless told otherwise");
            let one = kinds(json!({ "bots": 6, "styles": ["runner"] })).1;
            assert_eq!(distinct(one).len(), 1);
        });
    }

    /// `tests/rooms.test.js`, "lobs, melee and custom games hand out every weapon of
    /// theirs and nothing else".
    #[test]
    fn lobs_melee_and_custom_games_hand_out_every_weapon_of_theirs_and_nothing_else() {
        in_each_arena(|arena| {
            let base = GameConfig {
                items: vec![Weapon::Rocket],
                ..GameConfig::default()
            };
            let mut rooms = Rooms::new(8, base, arena);
            let games = [
                (
                    json!({ "pickups": "lobs" }),
                    vec!["airstrike", "cannon", "molotov", "sentry", "sticky"],
                    "Lobs only",
                ),
                (
                    json!({ "pickups": "melee" }),
                    vec!["orbit", "powerpunch", "shield", "slash"],
                    "Melee only",
                ),
                (
                    json!({ "pickups": "custom", "items": ["mine", "heavy", "nope"] }),
                    vec!["heavy", "mine"],
                    "2 weapons",
                ),
                (
                    json!({ "pickups": "custom", "items": ["slash"] }),
                    vec!["slash"],
                    "Sonic Slash only",
                ),
            ];
            for (mut raw, items, title) in games {
                raw["bots"] = json!(0);
                let room = rooms.create(&raw, T0, Rng::from_seed(1)).unwrap();
                let told = innerkarts_sim::setup::describe_setup(&room.setup);
                assert!(told.starts_with(title), "{told}");
                let code = room.code.clone();
                let game = rooms.game_mut(&code).unwrap();
                game.connect(ConnId(1));
                game.receive(ConnId(1), r#"{"t":"join","name":"A","team":"red"}"#, T0);
                let mut lab = game.lab();
                let p = lab.drivers()[0];
                let spot = lab.boxes()[0].0;
                let mut got = std::collections::BTreeSet::new();
                for _ in 0..400 {
                    let k = lab.kart_mut(p);
                    (k.x, k.y, k.z) = (spot.x, spot.y, spot.z);
                    lab.set_alive(p, true);
                    lab.spend(p);
                    // Only this box is there to collect.
                    lab.set_boxes(&[spot]);
                    lab.update_boxes(1.0);
                    let weapon = lab.driver(p).weapon.expect("the box gave something");
                    got.insert(json!(weapon).as_str().unwrap().to_owned());
                }
                assert_eq!(got.into_iter().collect::<Vec<_>>(), items);
            }
            let plain = rooms.create(&json!({}), T0, Rng::from_seed(1)).unwrap();
            let code = plain.code.clone();
            assert_eq!(
                rooms.game_mut(&code).unwrap().lab().item_pool(),
                [Weapon::Rocket],
                "other games keep the server's pickups"
            );
            for raw in [
                json!({ "pickups": "nukes" }),
                json!({ "pickups": "custom" }),
                json!({ "pickups": "custom", "items": [] }),
                json!({ "pickups": "custom", "items": "slash" }),
            ] {
                assert_eq!(clean_setup(&raw).pickups, Pickups::All, "{raw}");
            }
        });
    }
}
