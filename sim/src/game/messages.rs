//! What a browser sends, read leniently.
//!
//! A message is whatever someone typed into a WebSocket. Each field is checked the way
//! `server/index.js` and `Game.onMessage` check it (`typeof`, `Number.isFinite`,
//! `Number.isSafeInteger`), and a field that fails is simply not there: nothing in here can
//! fail loudly, and nothing costs the sender its connection.
//!
//! Two things JavaScript reads and this does not, both dropped whole: a message with a
//! number too large for a double, such as `1e999`, which `JSON.parse` reads as infinity,
//! and one with half of a surrogate pair written as `\ud83d`.

use serde_json::{Map, Value};

use super::player::{DummyKind, MixAsked};
use crate::mixes::mix_of;
use crate::rules::Weapon;
use crate::setup::{is_js_space, is_super_name, is_super_name_json, js_string};
use crate::team::Team;

/// The longest name a driver can have, in UTF-16 units, which is how JavaScript counts.
const NAME_LENGTH: usize = 16;
/// The largest whole number a double holds exactly: `Number.MAX_SAFE_INTEGER`.
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// One message, by its `t`.
#[derive(Clone, Debug, PartialEq)]
pub(super) enum Inbound {
    /// `join`: become a driver.
    Join(Join),
    /// `spectate`: watch without a kart.
    Spectate,
    /// `input`: the drive commands of one frame.
    Drive(Drive),
    /// `fire`: the use button went down or up.
    Fire(Fire),
    /// Opt into trading the pickup identified by the snapshot.
    Trade(u32),
    /// `ping`: time the trip here and back. `c` comes back in the answer.
    Ping {
        /// The sender's own counter or clock.
        c: Option<f64>,
    },
    /// `ram`: the sender's screen showed them running this driver over.
    Ram {
        /// The driver's id.
        victim: Option<f64>,
    },
    /// `emote`: hold up a sign.
    Emote {
        /// Its place in `EMOTES`, if it is one.
        index: Option<usize>,
    },
    /// `give`: the super user takes a weapon.
    Give {
        /// The weapon, if it names one.
        weapon: Option<Weapon>,
        /// The mix asked for with it (`x`).
        mix: MixAsked,
        /// The last drive command sent before it.
        after: Option<f64>,
    },
    /// `dummy`: the super user puts an enemy in front of their kart.
    Dummy {
        /// Its kind (`k`): `still` when left out, nothing for a name that is no kind.
        kind: Option<DummyKind>,
        /// The last drive command sent before it.
        after: Option<f64>,
    },
    /// `bots`: the super user sends every bot away, or lets them back in.
    Bots,
    /// `team`: drive for the other side from now on.
    SwitchTeam,
    /// `respawn`: a wrecked driver has pressed a button to go on.
    Respawn,
}

/// What `join` asks for.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Join {
    /// The name others will see, already cleaned.
    pub name: String,
    /// The side asked for.
    pub team: Option<Team>,
    /// The kart's look, as sent. [`crate::garage::clean_look`] makes it safe.
    pub look: Value,
    /// The name of the login, if one was sent and it asks for the super user.
    pub wants_super: bool,
    /// The password of the login.
    pub password: Option<String>,
}

/// The fields of `input`. Each is there only if it was a number.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Drive {
    /// The life of the kart these commands are for (`q`).
    pub spawn_seq: Option<f64>,
    /// The number of the last command in the message (`s`), if it is a safe integer.
    pub seq: Option<f64>,
    /// How many commands the message carries (`n`), if it is a safe integer.
    pub count: Option<f64>,
    /// From -1 to 1, not yet clamped.
    pub throttle: Option<f64>,
    /// From -1 to 1, not yet clamped.
    pub steer: Option<f64>,
}

/// The fields of `fire`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Fire {
    /// The button went down (`d` is 1). Anything else is a release.
    pub press: bool,
    /// The fire sequence number (`s`), a whole number of any size.
    pub seq: f64,
    /// The pickup the sender believes it holds (`w`).
    pub pickup: Option<f64>,
    /// A release that only stops the aiming (`c`).
    pub cancel: bool,
    /// The last drive command sent before it (`i`), if it is a safe integer.
    pub after: Option<f64>,
    /// The server time on the sender's screen (`v`).
    pub seen: Option<f64>,
    /// How far behind the sender draws the other karts, in milliseconds (`b`).
    pub view: Option<f64>,
    /// With a release: how long the sender's own browser says the button was held, in
    /// seconds (`h`).
    pub held: Option<f64>,
}

/// Reads one message. Nothing for text that is not JSON, JSON that is not an object, or a
/// `t` this game does not know.
pub(super) fn parse(text: &str) -> Option<Inbound> {
    let Ok(Value::Object(m)) = serde_json::from_str::<Value>(text) else {
        return None;
    };
    Some(match m.get("t")?.as_str()? {
        "join" => Inbound::Join(join(&m)),
        "spectate" => Inbound::Spectate,
        "input" => Inbound::Drive(Drive {
            spawn_seq: number(&m, "q"),
            seq: safe_integer(&m, "s"),
            count: safe_integer(&m, "n"),
            throttle: number(&m, "throttle"),
            steer: number(&m, "steer"),
        }),
        "fire" => Inbound::Fire(Fire {
            press: number(&m, "d") == Some(1.0),
            // `Number.isInteger`: a fire without a whole sequence number is no fire.
            seq: number(&m, "s").filter(|s| s.fract() == 0.0)?,
            pickup: number(&m, "w"),
            cancel: m.get("c").is_some_and(truthy),
            after: safe_integer(&m, "i"),
            seen: number(&m, "v"),
            view: number(&m, "b"),
            held: number(&m, "h"),
        }),
        "trade" => Inbound::Trade(u32::try_from(m.get("pid")?.as_u64()?).ok()?),
        "ping" => Inbound::Ping { c: number(&m, "c") },
        "ram" => Inbound::Ram {
            victim: number(&m, "v"),
        },
        "emote" => Inbound::Emote {
            index: number(&m, "index")
                .filter(|i| i.fract() == 0.0 && *i >= 0.0 && *i < usize::MAX as f64)
                .map(|i| i as usize),
        },
        "give" => {
            let weapon: Option<Weapon> = m
                .get("w")
                .filter(|w| w.is_string())
                .and_then(|w| serde_json::from_value(w.clone()).ok());
            // `x === undefined ? undefined : mixOf(w, x)`: anything sent, `null` too, asks
            // for that mix or for none.
            let mix = match m.get("x") {
                None => MixAsked::Loot,
                Some(key) => MixAsked::This(
                    weapon
                        .zip(key.as_str())
                        .and_then(|(weapon, key)| mix_of(weapon, key)),
                ),
            };
            Inbound::Give {
                weapon,
                mix,
                after: safe_integer(&m, "i"),
            }
        }
        "dummy" => Inbound::Dummy {
            kind: match m.get("k") {
                None => Some(DummyKind::Still),
                Some(kind) => match kind.as_str() {
                    Some("still") => Some(DummyKind::Still),
                    Some("drive") => Some(DummyKind::Drive),
                    Some("chase") => Some(DummyKind::Chase),
                    _ => None,
                },
            },
            after: safe_integer(&m, "i"),
        },
        "bots" => Inbound::Bots,
        "team" => Inbound::SwitchTeam,
        "respawn" => Inbound::Respawn,
        _ => return None,
    })
}

/// A field that is a number. JSON cannot write one that is not finite, so every number
/// here passes `Number.isFinite`.
fn number(m: &Map<String, Value>, key: &str) -> Option<f64> {
    m.get(key)?.as_f64()
}

/// A field that passes `Number.isSafeInteger`.
fn safe_integer(m: &Map<String, Value>, key: &str) -> Option<f64> {
    number(m, key).filter(|v| v.fract() == 0.0 && v.abs() <= MAX_SAFE_INTEGER)
}

/// `!!value`.
fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(yes) => *yes,
        Value::Number(n) => n.as_f64().is_some_and(|n| n != 0.0),
        Value::String(text) => !text.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

fn join(m: &Map<String, Value>) -> Join {
    let login = m.get("login");
    Join {
        name: clean_name(m.get("name")),
        team: match m.get("team").and_then(Value::as_str) {
            Some("red") => Some(Team::Red),
            Some("blue") => Some(Team::Blue),
            _ => None,
        },
        look: m.get("look").cloned().unwrap_or(Value::Null),
        // `login?.name`: a login that is not an object has no name, and no name is the
        // text "undefined", which asks for nothing.
        wants_super: login
            .and_then(|login| login.as_object()?.get("name"))
            .is_some_and(is_super_name_json),
        password: login
            .and_then(|login| login.as_object()?.get("password")?.as_str())
            .map(str::to_owned),
    }
}

/// A driver's name as others will see it:
/// `String(name || '').replace(/[<>&"]/g, '').trim().slice(0, 16) || 'Racer'`, and "Racer"
/// too for the super user's login name, which nobody gets to see.
///
/// JavaScript cuts after sixteen UTF-16 units, which can leave half of an emoji. A Rust
/// string cannot hold half, so a character that would straddle the cut is left out whole.
fn clean_name(raw: Option<&Value>) -> String {
    let text = match raw {
        Some(value) if truthy(value) => js_string(value),
        _ => "".into(),
    };
    let stripped: String = text
        .chars()
        .filter(|c| !matches!(c, '<' | '>' | '&' | '"'))
        .collect();
    let mut name = String::new();
    let mut units = 0;
    for c in stripped.trim_matches(is_js_space).chars() {
        units += c.len_utf16();
        if units > NAME_LENGTH {
            break;
        }
        name.push(c);
    }
    if name.is_empty() || is_super_name(&name) {
        "Racer".to_owned()
    } else {
        name
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn name(raw: Value) -> String {
        clean_name(Some(&raw))
    }

    #[test]
    fn names_are_cleaned_and_cut() {
        assert_eq!(name(json!(" <b>Ada</b> ")), "bAda/b");
        assert_eq!(name(json!("")), "Racer");
        assert_eq!(name(json!("  \u{feff}")), "Racer");
        assert_eq!(name(json!(0)), "Racer");
        assert_eq!(name(json!(42)), "42");
        assert_eq!(name(json!(true)), "true");
        assert_eq!(name(json!({})), "[object Object]");
        assert_eq!(name(json!(["a", "b"])), "a,b");
        assert_eq!(name(json!("Super User")), "Racer");
        assert_eq!(
            name(json!("abcdefghijklmnopqrstuvwxyz")),
            "abcdefghijklmnop"
        );
        // Cut first, so a name can end in a space, as in JavaScript
        assert_eq!(name(json!("abcdefghijklmno pq")), "abcdefghijklmno ");
        // An emoji is two units: seven fit after two letters, and half of one is not kept
        assert_eq!(name(json!("ab😀😀😀😀😀😀😀😀")), "ab😀😀😀😀😀😀😀");
        assert_eq!(name(json!("abc😀😀😀😀😀😀😀😀")), "abc😀😀😀😀😀😀");
        assert_eq!(clean_name(None), "Racer");
    }

    #[test]
    fn fields_of_the_wrong_type_are_not_there() {
        let Some(Inbound::Drive(drive)) =
            parse(r#"{"t":"input","q":"1","s":2.5,"n":1e300,"throttle":true,"steer":-0.5}"#)
        else {
            panic!("an input");
        };
        assert_eq!(drive.spawn_seq, None);
        assert_eq!(drive.seq, None);
        assert_eq!(drive.count, None);
        assert_eq!(drive.throttle, None);
        assert_eq!(drive.steer, Some(-0.5));
    }

    #[test]
    fn a_fire_needs_a_whole_sequence_number() {
        assert_eq!(parse(r#"{"t":"fire","d":1,"s":1.5}"#), None);
        assert_eq!(parse(r#"{"t":"fire","d":1}"#), None);
        let Some(Inbound::Fire(fire)) =
            parse(r#"{"t":"fire","d":"1","s":1e300,"c":"x","i":7,"v":null}"#)
        else {
            panic!("a fire");
        };
        assert!(!fire.press && fire.cancel);
        assert_eq!((fire.seq, fire.after, fire.seen), (1e300, Some(7.0), None));
    }

    #[test]
    fn nonsense_is_nothing() {
        for text in [
            "",
            "{",
            "null",
            "[1]",
            "7",
            r#"{"t":7}"#,
            r#"{"t":"fly"}"#,
            "{}",
        ] {
            assert_eq!(parse(text), None, "{text}");
        }
        // Respawning by hand is gone. An old tab that still asks for it is not answered.
        assert_eq!(parse(r#"{"t":"reset"}"#), None);
        assert_eq!(parse(r#"{"t":"team","x":[{}]}"#), Some(Inbound::SwitchTeam));
        assert_eq!(
            parse(r#"{"t":"emote","index":-1}"#),
            Some(Inbound::Emote { index: None })
        );
        assert_eq!(
            parse(r#"{"t":"give","w":"nuke","i":3}"#),
            Some(Inbound::Give {
                weapon: None,
                mix: MixAsked::Loot,
                after: Some(3.0)
            })
        );
        let Some(Inbound::Give { weapon, mix, .. }) =
            parse(r#"{"t":"give","w":"heavy","x":"scatter"}"#)
        else {
            panic!("a give");
        };
        assert_eq!(weapon, Some(Weapon::Heavy));
        assert_eq!(mix, MixAsked::This(mix_of(Weapon::Heavy, "scatter")));
        assert!(mix != MixAsked::This(None));
        let Some(Inbound::Give { mix, .. }) = parse(r#"{"t":"give","w":"heavy","x":null}"#) else {
            panic!("a give");
        };
        assert_eq!(mix, MixAsked::This(None));
        assert_eq!(
            parse(r#"{"t":"dummy","i":2}"#),
            Some(Inbound::Dummy {
                kind: Some(DummyKind::Still),
                after: Some(2.0)
            })
        );
        assert_eq!(
            parse(r#"{"t":"dummy","k":"toString"}"#),
            Some(Inbound::Dummy {
                kind: None,
                after: None
            })
        );
        assert_eq!(parse(r#"{"t":"bots"}"#), Some(Inbound::Bots));
    }

    #[test]
    fn only_a_login_object_can_ask_for_the_super_user() {
        let asks = |login: Value| match parse(&json!({ "t": "join", "login": login }).to_string()) {
            Some(Inbound::Join(join)) => (join.wants_super, join.password),
            _ => panic!("a join"),
        };
        assert_eq!(
            asks(json!({ "name": " SuperUser ", "password": "pw" })),
            (true, Some("pw".to_owned()))
        );
        assert_eq!(asks(json!({ "name": "me", "password": 7 })), (false, None));
        assert_eq!(asks(json!("superuser")), (false, None));
        assert_eq!(asks(json!(["superuser"])), (false, None));
    }
}
