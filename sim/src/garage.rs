//! What a kart wears: the functions of `shared/garage.js`. Its lists of parts and
//! ready-made karts are data and live in [`crate::rules`].
//!
//! A look arrives from a browser and is sent on to every other browser, so nothing in it
//! is taken on trust. [`clean_look`] keeps what the JavaScript keeps and replaces the rest:
//! `tests/rules.rs` replays what `cleanLook` makes of a list of hostile inputs.

use serde::ser::SerializeMap;
use serde::{Serialize, Serializer};
use serde_json::Value;

use crate::rules::rules;

/// How a driver's own picture is put on the kart.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// On the hood. What a look gets when nothing else is asked for.
    #[default]
    Sticker,
    /// Around the whole body.
    Wrap,
}

/// Everything a driver bolted on, checked.
///
/// Written as JSON it is the object `cleanLook` returns: one entry for each slot of
/// `PARTS` in that order, then `mode` and `image`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Look {
    /// The part in each slot, in the order of `PARTS`.
    parts: Vec<&'static str>,
    /// How the picture is put on.
    pub mode: Mode,
    /// The picture: a square of `DECAL_SIZE` RGBA pixels in base64, or empty for none.
    pub image: String,
}

impl Look {
    /// Each slot with the part in it, in the order of `PARTS`.
    pub fn parts(&self) -> impl Iterator<Item = (&'static str, &'static str)> + '_ {
        let slots = rules().garage.parts.keys().map(String::as_str);
        slots.zip(self.parts.iter().copied())
    }

    /// The part in a slot. Nothing for a slot the garage does not have.
    pub fn part(&self, slot: &str) -> Option<&'static str> {
        self.parts()
            .find(|(name, _)| *name == slot)
            .map(|(_, part)| part)
    }
}

impl Default for Look {
    /// The kart nobody has touched: the first part of every list and no picture.
    fn default() -> Self {
        dressed(|_| None, Mode::default(), String::new())
    }
}

impl Serialize for Look {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(self.parts.len() + 2))?;
        for (slot, part) in self.parts() {
            map.serialize_entry(slot, part)?;
        }
        map.serialize_entry("mode", &self.mode)?;
        map.serialize_entry("image", &self.image)?;
        map.end()
    }
}

/// A look with, in each slot, the part that `asked` names if the garage has it there, and
/// the slot's first part otherwise.
fn dressed<'a>(asked: impl Fn(&str) -> Option<&'a str>, mode: Mode, image: String) -> Look {
    let parts = rules().garage.parts.iter().map(|(slot, list)| {
        let wanted = asked(slot).and_then(|want| list.iter().find(|part| *part == want));
        wanted.or(list.first()).map_or("", String::as_str)
    });
    Look {
        parts: parts.collect(),
        mode,
        image,
    }
}

/// Whether a picture is exactly a decal's worth of base64. Only a fixed square of RGBA
/// pixels can cross the wire: browsers never fetch arbitrary URLs or open other players'
/// files.
///
/// The JavaScript counts the string's UTF-16 units. Every character it then lets through
/// is one unit and one byte, so counting bytes gives the same answer.
fn is_decal(image: &str) -> bool {
    let side = f64::from(rules().garage.decal_size);
    let pixel_length = (side * side * 4.0 * 4.0) / 3.0;
    image.len() as f64 == pixel_length
        && image
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
}

/// What a browser sent as its kart's look, made safe to pass on: `cleanLook`.
///
/// Anything may come in. A part the garage does not list in that slot becomes the slot's
/// first, a mode that is not `"wrap"` is a sticker, and a picture of the wrong size or with
/// a character outside base64 is dropped.
pub fn clean_look(input: &Value) -> Look {
    let mode = if input.get("mode").and_then(Value::as_str) == Some("wrap") {
        Mode::Wrap
    } else {
        Mode::Sticker
    };
    let image = input.get("image").and_then(Value::as_str);
    dressed(
        |slot| input.get(slot).and_then(Value::as_str),
        mode,
        image
            .filter(|image| is_decal(image))
            .unwrap_or_default()
            .to_owned(),
    )
}

/// One of the ready-made karts of `PRESETS`: `presetLook`. A name that is not on the list
/// gives the kart nobody has touched.
pub fn preset_look(name: &str) -> Look {
    let preset = rules().garage.presets.get(&name.to_owned());
    dressed(
        |slot| preset?.get(&slot.to_owned()).map(String::as_str),
        Mode::default(),
        String::new(),
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn an_untouched_kart_wears_the_first_of_everything() {
        let look = Look::default();
        for (slot, list) in rules().garage.parts.iter() {
            assert_eq!(look.part(slot), list.first().map(String::as_str));
        }
        assert_eq!(look.part("spoiler"), None);
        assert_eq!(clean_look(&json!("hat")), look);
        assert_eq!(preset_look("Classic"), look);
        assert_eq!(preset_look("No Such Kart"), look);
    }

    #[test]
    fn a_part_has_to_be_listed_in_its_own_slot() {
        let look =
            clean_look(&json!({ "hat": "Crown", "face": "Crown", "trim": 7, "mode": "wrap" }));
        assert_eq!(look.part("hat"), Some("Crown"));
        assert_eq!(look.part("face"), Some("None"));
        assert_eq!(look.part("trim"), Some("Pearl"));
        assert_eq!(look.mode, Mode::Wrap);
    }

    #[test]
    fn a_picture_has_to_be_a_whole_decal() {
        let decal = "A".repeat(12288);
        assert_eq!(clean_look(&json!({ "image": decal })).image, decal);
        assert_eq!(clean_look(&json!({ "image": &decal[1..] })).image, "");
        assert_eq!(
            clean_look(&json!({ "image": format!("{}=", &decal[1..]) })).image,
            ""
        );
    }

    #[test]
    fn a_look_is_written_in_the_order_of_the_garage() {
        let text = serde_json::to_string(&preset_look("Shark")).unwrap();
        assert!(text.starts_with(r#"{"hat":"Shark Fin","face":"None","front":"Shark","#));
        assert!(text.ends_with(r#""mode":"sticker","image":""}"#));
    }
}
