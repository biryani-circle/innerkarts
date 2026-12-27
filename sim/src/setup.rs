//! Choices offered when creating a game, and the name that asks for the debugging login:
//! the functions of `shared/setup.js`.
//!
//! `cleanSetup` and `isSuperName` read what a browser sent, which can be anything. They take it as the JSON it
//! arrived as and are exactly as lenient as the JavaScript: `tests/rules.rs` replays what
//! it makes of a list of hostile inputs.

use std::borrow::Cow;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::js;
use crate::rules::{Limit, Weapon, rules};

/// How well the bots of a game drive: `LEVELS`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    /// Slow to react and a poor shot.
    Easy,
    /// Leads its shots and dodges.
    Normal,
    /// Quick and accurate, and trained to play as a team. What a game gets when nothing
    /// else is asked for. The menu offers no other: the two above are kept for a server
    /// (`BOT_LEVEL`) or a request that names them.
    #[default]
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

/// What the loot boxes of a game hold: `PICKUPS`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Pickups {
    /// Every weapon, by its weight.
    #[default]
    All,
    /// Only what is thrown: `LOB_LIST`.
    Lobs,
    /// Only what works up close: `MELEE_LIST`.
    Melee,
    /// The Randomizer: every weapon, and each does something else (see [`crate::mixes`]).
    Random,
    /// The weapons listed in [`GameSetup::items`].
    Custom,
}

impl Pickups {
    /// All of them, in the order of `PICKUPS`.
    pub const ALL: [Pickups; 5] = [
        Pickups::All,
        Pickups::Lobs,
        Pickups::Melee,
        Pickups::Random,
        Pickups::Custom,
    ];

    /// The name the browser knows it by.
    pub const fn name(self) -> &'static str {
        match self {
            Pickups::All => "all",
            Pickups::Lobs => "lobs",
            Pickups::Melee => "melee",
            Pickups::Random => "random",
            Pickups::Custom => "custom",
        }
    }

    /// The choice with this name. Nothing for any other value, whatever its type.
    fn named(name: &Value) -> Option<Pickups> {
        let name = name.as_str()?;
        Pickups::ALL
            .into_iter()
            .find(|choice| choice.name() == name)
    }
}

/// A kind of bot a game can ask for: the keys of `BOT_TYPES`, in their order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BotKind {
    /// Goes for the flag and avoids fights.
    Runner,
    /// Protects its own flag and sets traps.
    Guard,
    /// Picks one enemy and keeps after them.
    Hunter,
    /// Hides where you are likely to pass.
    Camper,
    /// Mixes attacking, fighting and defending.
    Allround,
}

impl BotKind {
    /// All of them, in the order of `BOT_TYPES`.
    pub const ALL: [BotKind; 5] = [
        BotKind::Runner,
        BotKind::Guard,
        BotKind::Hunter,
        BotKind::Camper,
        BotKind::Allround,
    ];

    /// The name the browser knows it by.
    pub const fn name(self) -> &'static str {
        match self {
            BotKind::Runner => "runner",
            BotKind::Guard => "guard",
            BotKind::Hunter => "hunter",
            BotKind::Camper => "camper",
            BotKind::Allround => "allround",
        }
    }

    /// What the menu calls it: `BOT_TYPES[kind].label`.
    pub fn label(self) -> &'static str {
        rules()
            .setup
            .bot_types
            .get(&self.name().to_string())
            .map_or("", |kind| kind.label.as_str())
    }
}

/// How a game was set up. Written as JSON it is the object `cleanSetup` returns, with its
/// keys in the same order.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GameSetup {
    /// How well the bots drive.
    pub level: Level,
    /// What the loot boxes hold.
    pub pickups: Pickups,
    /// The weapons of [`Pickups::Custom`], in the order of `WEAPON_LIST`: at least one and
    /// not all of them. Nothing for any other choice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<Weapon>>,
    /// How many bots play along.
    pub bots: u32,
    /// The captures that win the match.
    pub captures: u32,
    /// How long the match lasts at most. Zero is no time limit.
    pub minutes: u32,
    /// The kinds of bots that join, in the order of `BOT_TYPES`, when the game has bots
    /// and asked for some kinds but not all. Nothing means every kind.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub styles: Option<Vec<BotKind>>,
}

/// Whether a list a browser sent has this text in it: `Array.isArray(list) &&
/// list.includes(name)`. Only a string that is exactly the name counts.
fn lists(list: Option<&Value>, name: &str) -> bool {
    list.and_then(Value::as_array)
        .is_some_and(|list| list.iter().any(|entry| entry.as_str() == Some(name)))
}

/// What a browser asked for, brought inside the limits: `cleanSetup`.
///
/// A level that is not one of the three is `hard`, and boxes that are not one of the
/// choices hold everything. Custom boxes keep the weapons that were named, and hold
/// everything when that is none or all of them. A count that is a number is rounded and
/// clamped, and anything else, also a number written as text, is that limit's `start`.
/// A list of bot kinds that names none of them means no bots.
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
    let mut setup = GameSetup {
        level: raw.get("level").and_then(Level::named).unwrap_or_default(),
        pickups: raw
            .get("pickups")
            .and_then(Pickups::named)
            .unwrap_or_default(),
        items: None,
        bots: count("bots", limits.bots),
        captures: count("captures", limits.captures),
        minutes: count("minutes", limits.minutes),
        styles: None,
    };
    if setup.pickups == Pickups::Custom {
        let all = &rules().weapons.weapon_list;
        let named = |w: &&Weapon| lists(raw.get("items"), w.name());
        let items: Vec<Weapon> = all.iter().filter(named).copied().collect();
        if !items.is_empty() && items.len() < all.len() {
            setup.items = Some(items);
        } else {
            // Boxes always hold something.
            setup.pickups = Pickups::All;
        }
    }
    // Which kinds of bots join. No kind at all means no bots.
    if raw.get("styles").is_some_and(Value::is_array) {
        let named = |kind: &BotKind| lists(raw.get("styles"), kind.name());
        let styles: Vec<BotKind> = BotKind::ALL.into_iter().filter(named).collect();
        if styles.is_empty() {
            setup.bots = 0;
        } else if setup.bots != 0 && styles.len() < BotKind::ALL.len() {
            setup.styles = Some(styles);
        }
    }
    setup
}

/// What the boxes of a game hold: `pickupList`. Nothing leaves it to the server, which
/// then draws from every weapon.
pub fn pickup_list(setup: &GameSetup) -> Option<&[Weapon]> {
    let weapons = &rules().weapons;
    match setup.pickups {
        Pickups::Lobs => Some(&weapons.lob_list),
        Pickups::Melee => Some(&weapons.melee_list),
        Pickups::Custom => setup.items.as_deref(),
        Pickups::All | Pickups::Random => None,
    }
}

/// A game in one line, for the list of games: `describeSetup`.
pub fn describe_setup(setup: &GameSetup) -> String {
    let GameSetup {
        level,
        pickups,
        items,
        bots,
        captures,
        minutes,
        styles,
    } = setup;
    let crew = if *bots == 0 {
        "No bots".to_string()
    } else {
        let kinds = styles.as_ref().map_or(String::new(), |styles| {
            let labels: Vec<_> = styles.iter().map(|kind| kind.label()).collect();
            format!(" ({})", labels.join(", "))
        });
        let plural = if *bots == 1 { "" } else { "s" };
        let level = match level {
            Level::Hard => String::new(),
            other => format!("{} ", other.name()),
        };
        format!("{bots} {level}bot{plural}{kinds}")
    };
    let boxes = match pickups {
        Pickups::All => String::new(),
        Pickups::Lobs => "Lobs only · ".to_string(),
        Pickups::Melee => "Melee only · ".to_string(),
        Pickups::Random => "Randomizer · ".to_string(),
        Pickups::Custom => match items.as_deref() {
            Some([only]) => format!("{} only · ", rules().weapons.spec(*only).label),
            // `${items?.length} weapons`, which reads "undefined weapons" without a list.
            Some(items) => format!("{} weapons · ", items.len()),
            None => "undefined weapons · ".to_string(),
        },
    };
    let time = if *minutes == 0 {
        "No time limit".to_string()
    } else {
        format!("{minutes} min")
    };
    format!("{boxes}{crew} · First to {captures} · {time}")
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
    fn the_choices_are_those_of_setup_js() {
        let setup = &rules().setup;
        assert_eq!(setup.pickups, Pickups::ALL.map(Pickups::name));
        let kinds: Vec<_> = setup.bot_types.keys().map(String::as_str).collect();
        assert_eq!(kinds, BotKind::ALL.map(BotKind::name));
        for &w in &rules().weapons.weapon_list {
            assert_eq!(serde_json::to_value(w).unwrap(), w.name());
        }
    }

    #[test]
    fn nothing_asked_for_is_the_starting_game() {
        let limits = &rules().setup.limits;
        let setup = clean_setup(&Value::Null);
        assert_eq!(setup.level, Level::Hard);
        assert_eq!(setup.pickups, Pickups::All);
        assert_eq!(f64::from(setup.bots), limits.bots.start);
        assert_eq!(f64::from(setup.captures), limits.captures.start);
        assert_eq!(f64::from(setup.minutes), limits.minutes.start);
        assert_eq!(pickup_list(&setup), None);
    }

    #[test]
    fn counts_are_rounded_into_their_limits() {
        let setup =
            clean_setup(&json!({ "level": "hard", "bots": 2.5, "captures": -4, "minutes": 1e9 }));
        assert_eq!((setup.level, setup.bots), (Level::Hard, 3));
        assert_eq!((setup.captures, setup.minutes), (1, 30));
        assert_eq!(
            serde_json::to_string(&setup).unwrap(),
            r#"{"level":"hard","pickups":"all","bots":3,"captures":1,"minutes":30}"#
        );
    }

    #[test]
    fn custom_boxes_and_bot_kinds_are_kept_in_their_own_order() {
        let setup = clean_setup(&json!({
            "pickups": "custom", "items": ["slash", "nope", "heavy"], "bots": 2, "styles": ["guard", "runner"]
        }));
        assert_eq!(setup.items, Some(vec![Weapon::Heavy, Weapon::Slash]));
        assert_eq!(setup.styles, Some(vec![BotKind::Runner, BotKind::Guard]));
        assert_eq!(
            pickup_list(&setup),
            Some(&[Weapon::Heavy, Weapon::Slash][..])
        );
        assert_eq!(
            describe_setup(&setup),
            "2 weapons · 2 bots (Runner, Guard) · First to 10 · No time limit"
        );
        let none = clean_setup(&json!({ "pickups": "custom", "items": [], "styles": [] }));
        assert_eq!(
            (none.pickups, none.bots, &none.styles),
            (Pickups::All, 0, &None)
        );
        assert_eq!(
            describe_setup(&none),
            "No bots · First to 10 · No time limit"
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
