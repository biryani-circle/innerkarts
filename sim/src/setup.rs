//! Choices offered when creating a game, and the name that asks for the debugging login:
//! the functions of `shared/setup.js`.
//!
//! Both read what a browser sent, which can be anything. They take it as the JSON it
//! arrived as and are exactly as lenient as the JavaScript: `tests/rules.rs` replays what
//! it makes of a list of hostile inputs.

use std::borrow::Cow;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::js;
use crate::rules::{Limit, rules};

/// How well the bots of a game drive: `LEVELS`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    /// Slow to react and a poor shot.
    Easy,
    /// What a game gets when nothing else is asked for.
    #[default]
    Normal,
    /// Quick and accurate.
    Hard,
}

impl Level {
    /// All of them, in the order of `LEVELS`.
    pub const ALL: [Level; 3] = [Level::Easy, Level::Normal, Level::Hard];

    /// The name the browser knows it by.
    pub const fn name(self) -> &'static str {
        match self {
            Level::Easy => "easy",
            Level::Normal => "normal",
            Level::Hard => "hard",
        }
    }

    /// The level with this name. Nothing for any other value, whatever its type.
    fn named(name: &Value) -> Option<Level> {
        let name = name.as_str()?;
        Level::ALL.into_iter().find(|level| level.name() == name)
    }
}

/// How a game was set up. Written as JSON it is the object `cleanSetup` returns.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GameSetup {
    /// How well the bots drive.
    pub level: Level,
    /// How many bots play along.
    pub bots: u32,
    /// The captures that win the match.
    pub captures: u32,
    /// How long the match lasts at most.
    pub minutes: u32,
}

/// What a browser asked for, brought inside the limits: `cleanSetup`.
///
/// A level that is not one of the three is `normal`. A count that is a number is rounded
/// and clamped, and anything else, also a number written as text, is that limit's `start`.
pub fn clean_setup(raw: &Value) -> GameSetup {
    let limits = &rules().setup.limits;
    let count = |key: &str, limit: Limit| -> u32 {
        // JSON has no way to write a number that is not finite, so every number passes
        // `Number.isFinite`. The limits are small whole numbers and the cast is exact.
        raw.get(key)
            .and_then(Value::as_f64)
            .map_or(limit.start, |v| {
                js::max(limit.min, js::min(limit.max, js::round(v)))
            }) as u32
    };
    GameSetup {
        level: raw.get("level").and_then(Level::named).unwrap_or_default(),
        bots: count("bots", limits.bots),
        captures: count("captures", limits.captures),
        minutes: count("minutes", limits.minutes),
    }
}

/// What `String.prototype.trim` takes off both ends: JavaScript's white space and line
/// ends. Rust's `trim` goes by Unicode's list, which has the "next line" character that
/// JavaScript keeps and lacks the byte order mark that JavaScript removes.
pub(crate) fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

/// Whether a name asks for the debugging login: `isSuperName` for a name that is text.
///
/// Entering it asks for a password and a nickname, and unlocks the weapon menu. It is
/// "superuser" or "super user" in any mix of capitals, with any white space around it.
pub fn is_super_name(name: &str) -> bool {
    let name = name.trim_matches(is_js_space);
    name.eq_ignore_ascii_case("superuser") || name.eq_ignore_ascii_case("super user")
}

/// `isSuperName` for whatever a message held in place of a name.
///
/// The JavaScript makes a string of it first, and a list of one name comes out as that
/// name. So `["superuser"]` asks for the login too, and this says so as well.
pub fn is_super_name_json(name: &Value) -> bool {
    is_super_name(&js_string(name))
}

/// `String(value)` for a value that came out of `JSON.parse`.
///
/// One value has no string in JavaScript: an object with a `toString` of its own, which is
/// then not a function, makes `String` throw. Here it reads like any other object.
pub(crate) fn js_string(value: &Value) -> Cow<'_, str> {
    match value {
        Value::Null => "null".into(),
        Value::Bool(flag) => flag.to_string().into(),
        Value::Number(number) => js::to_string(number.as_f64().unwrap_or(f64::NAN)).into(),
        Value::String(text) => text.into(),
        // A list is its entries with commas between them, and an empty place for a null.
        Value::Array(list) => list
            .iter()
            .map(|entry| match entry {
                Value::Null => "".into(),
                entry => js_string(entry),
            })
            .collect::<Vec<_>>()
            .join(",")
            .into(),
        Value::Object(_) => "[object Object]".into(),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn the_levels_are_those_of_setup_js() {
        assert_eq!(rules().setup.levels, Level::ALL.map(Level::name));
    }

    #[test]
    fn nothing_asked_for_is_the_starting_game() {
        let limits = &rules().setup.limits;
        let setup = clean_setup(&Value::Null);
        assert_eq!(setup.level, Level::Normal);
        assert_eq!(f64::from(setup.bots), limits.bots.start);
        assert_eq!(f64::from(setup.captures), limits.captures.start);
        assert_eq!(f64::from(setup.minutes), limits.minutes.start);
    }

    #[test]
    fn counts_are_rounded_into_their_limits() {
        let setup =
            clean_setup(&json!({ "level": "hard", "bots": 2.5, "captures": -4, "minutes": 1e9 }));
        assert_eq!((setup.level, setup.bots), (Level::Hard, 3));
        assert_eq!((setup.captures, setup.minutes), (1, 30));
        assert_eq!(
            serde_json::to_string(&setup).unwrap(),
            r#"{"level":"hard","bots":3,"captures":1,"minutes":30}"#
        );
    }

    #[test]
    fn the_login_name_is_known_in_any_dress() {
        assert!(is_super_name("  Super User\u{feff}"));
        assert!(is_super_name("SUPERUSER"));
        assert!(!is_super_name("super  user"));
        assert!(!is_super_name("\u{85}superuser"));
        assert!(is_super_name_json(&json!([["superuser"]])));
        assert!(!is_super_name_json(&json!(["super", "user"])));
        assert!(!is_super_name_json(&Value::Null));
    }
}
