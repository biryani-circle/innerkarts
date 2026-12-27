//! What the environment asks for, read once at startup.
//!
//! The variables, their names and their defaults are those of `server/index.js`, so a
//! deployment that set them for the Node server gets the same game from this one. Three
//! are new: `STATIC_DIR`, and the pair `MANUAL_CLOCK` and `SEED` that tests use.
//! `DEBUG_TOOLS` and `RENDER` are those of `server/super.js`.

use std::fmt;
use std::path::PathBuf;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::game::GameConfig;
use innerkarts_sim::rules::Weapon;
use serde::Deserialize;
use serde::de::IntoDeserializer;
use serde::de::value::{Error as ValueError, StrDeserializer};

/// The port of a server that is not told one.
const DEFAULT_PORT: u16 = 3000;

/// Everything the server is started with.
#[derive(Clone, Debug)]
pub struct Config {
    /// `PORT`: where to listen. 3000 unless set.
    pub port: u16,
    /// `ARENA`: "stormspire", or anything else for Showdown.
    pub arena: &'static Arena,
    /// `STATIC_DIR`: the directory that holds `public/`, `shared/` and
    /// `node_modules/three/build/`. The current directory unless set, which is right when
    /// the server is started from the repository. In a container the binary lives
    /// elsewhere and this says where the files were copied to.
    pub static_dir: PathBuf,
    /// The quick match everyone shares, from `PRESET`, `TEAM_SIZE`, `CAPTURE_LIMIT`,
    /// `MATCH_SECONDS`, `BOTS`, `BOT_LEVEL`, `ITEMS` and the pacing variables.
    pub quick: GameConfig,
    /// What every private room starts from: the pacing, the items and the password. The
    /// room's own settings fill in the rest.
    pub room: GameConfig,
    /// `MANUAL_CLOCK=1`: time stands still until a test steps it. See [`crate::clock`].
    pub manual_clock: bool,
    /// `SEED`: with the manual clock, the seed of every match's dice.
    pub seed: Option<u32>,
    /// `DEBUG_TOOLS`: whether there is a super user, who may take any weapon, put
    /// enemies on the track and send the bots away. `1` turns the tools on and anything
    /// else off. Left out, they are on, except on Render (`RENDER` set), where everyone
    /// plays.
    pub debug_tools: bool,
}

/// A setting the server cannot start with.
#[derive(Debug, PartialEq, Eq)]
pub struct ConfigError(String);

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ConfigError {}

impl Config {
    /// Reads the process environment.
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    /// Reads settings from wherever `lookup` finds them, so tests need no real environment.
    /// A variable that is set but empty counts as not set, as it does in JavaScript, where
    /// an empty string is false.
    pub fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let var = |name: &str| lookup(name).filter(|value| !value.is_empty());
        let number = |name: &str| var(name).map_or(f64::NAN, |value| js_number(&value));
        // A count of something. JavaScript would take 2.5 karts a side or -1 captures and
        // play a strange match. Here anything but a whole positive number is the fallback.
        let count = |name: &str, fallback: u32| {
            let value = number(name);
            let whole = value >= 1.0 && value <= f64::from(u32::MAX) && value.fract() == 0.0;
            if whole { value as u32 } else { fallback }
        };
        // `seconds()` of server/index.js: zero is a real choice here, such as no overtime
        // or no time limit.
        let seconds = |name: &str, fallback: f64| {
            Some(number(name)).filter(|v| *v >= 0.0).unwrap_or(fallback)
        };

        // PRESET=showdown: long 20-capture matches with bots off unless BOTS=1.
        let showdown = var("PRESET").as_deref() == Some("showdown");
        // Never on Render, where everyone plays. DEBUG_TOOLS=1 or 0 overrides that.
        let debug_tools = match var("DEBUG_TOOLS") {
            Some(value) => value == "1",
            None => var("RENDER").is_none(),
        };
        let room = GameConfig {
            trained_bots: var("BOT_RL").as_deref() != Some("0"),
            items: var("ITEMS").map(|list| weapons(&list)).unwrap_or_default(),
            countdown_seconds: seconds("COUNTDOWN_SECONDS", 3.0),
            overtime_seconds: seconds("OVERTIME_SECONDS", 120.0),
            flag_return_seconds: seconds("FLAG_RETURN_SECONDS", 20.0),
            super_password: var("SUPER_PASSWORD")
                .unwrap_or_else(|| GameConfig::DEFAULT_SUPER_PASSWORD.to_owned()),
            debug_tools,
            ..GameConfig::default()
        };
        let quick = GameConfig {
            team_size: count("TEAM_SIZE", 4),
            cap_limit: count("CAPTURE_LIMIT", if showdown { 20 } else { 10 }),
            // 0 is no time limit.
            match_seconds: seconds("MATCH_SECONDS", if showdown { 900.0 } else { 0.0 }),
            bots: var("BOTS").map_or(!showdown, |value| value != "0"),
            ..room.clone()
        }
        .with_bot_level(
            var("BOT_LEVEL")
                .and_then(|name| named(&name))
                .unwrap_or_default(),
        );

        let manual_clock = var("MANUAL_CLOCK").as_deref() == Some("1");
        let seed = match var("SEED") {
            Some(text) if manual_clock => Some(text.trim().parse().map_err(|_| {
                ConfigError(format!(
                    "SEED must be a whole number below 2^32, not {text:?}."
                ))
            })?),
            _ => None,
        };

        Ok(Config {
            port: port(number("PORT"))?,
            arena: Arena::selected(var("ARENA").as_deref()),
            static_dir: var("STATIC_DIR").map_or_else(|| PathBuf::from("."), PathBuf::from),
            quick,
            room,
            manual_clock,
            seed,
            debug_tools,
        })
    }
}

/// `Number(process.env.PORT) || 3000`, and then it has to be a port. Node refuses to listen
/// on 80.5 or 70000 with a stack trace. This says what is wrong.
fn port(value: f64) -> Result<u16, ConfigError> {
    if value.is_nan() || value == 0.0 {
        Ok(DEFAULT_PORT)
    } else if value.fract() == 0.0 && (1.0..=f64::from(u16::MAX)).contains(&value) {
        Ok(value as u16)
    } else {
        Err(ConfigError(format!(
            "PORT must be a whole number from 1 to 65535, not {value}."
        )))
    }
}

/// `ITEMS`: weapon names between commas. Names the game does not know are left out, and a
/// list with none left means every weapon, as in the JavaScript.
fn weapons(list: &str) -> Vec<Weapon> {
    list.split(',')
        .filter_map(|name| named(name.trim()))
        .collect()
}

/// The weapon or bot level the JavaScript knows by this name, if there is one.
fn named<'a, T: Deserialize<'a>>(name: &'a str) -> Option<T> {
    let name: StrDeserializer<'a, ValueError> = name.into_deserializer();
    T::deserialize(name).ok()
}

/// `Number(text)` for the text of an environment variable: blanks around it are ignored,
/// nothing at all is 0, `0x`, `0o` and `0b` start whole numbers in other bases, and
/// anything else that is not a decimal number is NaN.
fn js_number(text: &str) -> f64 {
    let text = text.trim();
    if text.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [
        ("0x", 16),
        ("0X", 16),
        ("0o", 8),
        ("0O", 8),
        ("0b", 2),
        ("0B", 2),
    ] {
        if let Some(digits) = text.strip_prefix(prefix) {
            // A sign after the prefix is not a number in JavaScript. Rust would take it.
            let unsigned = !digits.starts_with(['+', '-']);
            return u64::from_str_radix(digits, radix)
                .ok()
                .filter(|_| unsigned)
                .map_or(f64::NAN, |n| n as f64);
        }
    }
    // Rust also reads "inf", "nan" and "infinity" in any case. JavaScript knows one name.
    let unsigned = text.trim_start_matches(['+', '-']);
    if unsigned == "Infinity" {
        return if text.starts_with('-') {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }
    if !unsigned.starts_with(|c: char| c.is_ascii_digit() || c == '.') {
        return f64::NAN;
    }
    text.parse().unwrap_or(f64::NAN)
}

#[cfg(test)]
mod tests {
    use super::*;
    use innerkarts_sim::setup::Level;

    fn config(vars: &[(&str, &str)]) -> Config {
        try_config(vars).unwrap()
    }

    fn try_config(vars: &[(&str, &str)]) -> Result<Config, ConfigError> {
        Config::from_lookup(|name| {
            vars.iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_owned())
        })
    }

    #[test]
    fn nothing_set_gives_the_defaults_of_index_js() {
        let config = config(&[]);
        assert_eq!(config.port, 3000);
        assert_eq!(config.arena.name, "showdown");
        assert_eq!(config.static_dir, PathBuf::from("."));
        let quick = &config.quick;
        assert_eq!(
            (quick.team_size, quick.cap_limit, quick.match_seconds),
            (4, 10, 0.0)
        );
        assert!(quick.bots && quick.bot_count.is_none() && quick.items.is_empty());
        assert!(!quick.random && quick.bot_styles.is_empty());
        assert!(config.debug_tools && quick.debug_tools && config.room.debug_tools);
        assert_eq!(quick.bot_level.red, Level::Hard);
        assert!(quick.trained_bots);
        assert_eq!(
            (
                quick.countdown_seconds,
                quick.overtime_seconds,
                quick.flag_return_seconds
            ),
            (3.0, 120.0, 20.0)
        );
        assert_eq!(quick.super_password, "super user");
        assert!(!config.manual_clock && config.seed.is_none());
    }

    #[test]
    fn the_showdown_preset_is_long_and_without_bots() {
        let preset = config(&[("PRESET", "showdown")]).quick;
        assert_eq!(
            (preset.cap_limit, preset.match_seconds, preset.bots),
            (20, 900.0, false)
        );
        assert!(config(&[("PRESET", "showdown"), ("BOTS", "1")]).quick.bots);
        let own = config(&[
            ("PRESET", "showdown"),
            ("CAPTURE_LIMIT", "5"),
            ("MATCH_SECONDS", "60"),
        ])
        .quick;
        assert_eq!((own.cap_limit, own.match_seconds), (5, 60.0));
    }

    #[test]
    fn bots_are_off_only_for_zero() {
        assert!(!config(&[("BOTS", "0")]).quick.bots);
        assert!(config(&[("BOTS", "no")]).quick.bots);
        assert!(
            config(&[("BOTS", "")]).quick.bots,
            "empty counts as not set"
        );
    }

    #[test]
    fn zero_seconds_is_a_real_choice() {
        let config = config(&[
            ("OVERTIME_SECONDS", "0"),
            ("COUNTDOWN_SECONDS", "-1"),
            ("FLAG_RETURN_SECONDS", "soon"),
        ]);
        assert_eq!(config.quick.overtime_seconds, 0.0);
        assert_eq!(config.quick.countdown_seconds, 3.0);
        assert_eq!(config.room.flag_return_seconds, 20.0);
        assert_eq!(config.room.overtime_seconds, 0.0, "rooms share the pacing");
    }

    #[test]
    fn counts_fall_back_when_they_are_not_counts() {
        for bad in ["0", "-2", "2.5", "many", "NaN"] {
            let quick = config(&[
                ("TEAM_SIZE", bad),
                ("CAPTURE_LIMIT", bad),
                ("MATCH_SECONDS", "0"),
            ])
            .quick;
            assert_eq!(
                (quick.team_size, quick.cap_limit, quick.match_seconds),
                (4, 10, 0.0),
                "{bad}"
            );
        }
        let timed = config(&[("MATCH_SECONDS", "300")]).quick;
        assert_eq!(timed.match_seconds, 300.0);
        let unlimited = config(&[("PRESET", "showdown"), ("MATCH_SECONDS", "0")]).quick;
        assert_eq!(unlimited.match_seconds, 0.0, "0 is no time limit");
        assert_eq!(config(&[("MATCH_SECONDS", "-5")]).quick.match_seconds, 0.0);
        assert_eq!(config(&[("TEAM_SIZE", " 6 ")]).quick.team_size, 6);
    }

    #[test]
    fn items_keep_the_weapons_the_game_knows() {
        let items = config(&[("ITEMS", "rocket, mine ,laser,")]).room.items;
        assert_eq!(items, [Weapon::Rocket, Weapon::Mine]);
        assert_eq!(config(&[("ITEMS", "rocket")]).quick.items, [Weapon::Rocket]);
    }

    #[test]
    fn the_trained_bot_switch_applies_to_quick_and_private_games() {
        let enabled = config(&[]);
        let classic = config(&[("BOT_RL", "0")]);
        assert!(enabled.quick.trained_bots && enabled.room.trained_bots);
        assert!(!classic.quick.trained_bots && !classic.room.trained_bots);
    }

    #[test]
    fn rooms_do_not_inherit_the_quick_match() {
        let config = config(&[
            ("TEAM_SIZE", "2"),
            ("BOT_LEVEL", "easy"),
            ("SUPER_PASSWORD", "s3cret"),
        ]);
        assert_eq!(config.quick.bot_level.blue, Level::Easy);
        assert_eq!(
            (config.room.team_size, config.room.bot_level.blue),
            (4, Level::Normal)
        );
        let unknown = super::tests::config(&[("BOT_LEVEL", "godlike")]);
        assert_eq!(unknown.quick.bot_level.red, Level::Hard);
        assert_eq!(config.room.super_password, "s3cret");
    }

    #[test]
    fn the_debug_tools_are_off_on_render_unless_asked_for() {
        assert!(config(&[]).debug_tools);
        let render = config(&[("RENDER", "true")]);
        assert!(!render.debug_tools && !render.quick.debug_tools && !render.room.debug_tools);
        assert!(config(&[("RENDER", "true"), ("DEBUG_TOOLS", "1")]).debug_tools);
        assert!(!config(&[("DEBUG_TOOLS", "0")]).debug_tools);
        assert!(
            !config(&[("DEBUG_TOOLS", "yes")]).debug_tools,
            "only 1 is on"
        );
        assert!(
            config(&[("DEBUG_TOOLS", "")]).debug_tools,
            "empty is not set"
        );
    }

    #[test]
    fn the_port_is_a_port_or_an_error() {
        assert_eq!(config(&[("PORT", "8080")]).port, 8080);
        assert_eq!(config(&[("PORT", "0")]).port, 3000);
        assert_eq!(config(&[("PORT", "http")]).port, 3000);
        assert_eq!(config(&[("PORT", "0x50")]).port, 80);
        assert!(try_config(&[("PORT", "70000")]).is_err());
        assert!(try_config(&[("PORT", "80.5")]).is_err());
        assert!(try_config(&[("PORT", "-1")]).is_err());
    }

    #[test]
    fn the_seed_needs_the_manual_clock() {
        assert_eq!(config(&[("SEED", "7")]).seed, None);
        let manual = config(&[("MANUAL_CLOCK", "1"), ("SEED", "7")]);
        assert!(manual.manual_clock);
        assert_eq!(manual.seed, Some(7));
        assert!(
            !config(&[("MANUAL_CLOCK", "true")]).manual_clock,
            "only 1 turns it on"
        );
        assert!(try_config(&[("MANUAL_CLOCK", "1"), ("SEED", "x")]).is_err());
    }

    #[test]
    fn numbers_read_as_javascript_reads_them() {
        for (text, value) in [
            ("12", 12.0),
            (" 1e3 ", 1000.0),
            ("", 0.0),
            (".5", 0.5),
            ("-3", -3.0),
            ("0b11", 3.0),
        ] {
            assert_eq!(js_number(text), value, "{text:?}");
        }
        assert_eq!(js_number("-Infinity"), f64::NEG_INFINITY);
        for text in ["inf", "nan", "infinity", "12px", "1 2", "0x-5", "0x", "--1"] {
            assert!(js_number(text).is_nan(), "{text:?}");
        }
    }
}
