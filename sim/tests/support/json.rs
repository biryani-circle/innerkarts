//! JSON as the recordings are written: `tools/export/json.mjs`, for the recordings that
//! the Rust tests write themselves (`BLESS=1`, see `tools/export/blessed.mjs`).
//!
//! A [`Json`] keeps the keys of an object in the order they were written, which a
//! `serde_json::Value` of this build does not, and that order is data: the Node tests hold
//! the server to the order of a recorded message's keys. [`stringify`] lays a file out as
//! `stringify` of `json.mjs` does, with every number as JavaScript writes it, so a file
//! reads the same whichever language wrote it.

// Each test file uses its own part of this.
#![allow(dead_code)]

use std::fmt;

use innerkarts_sim::js;
use serde::de::{Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};

/// A JSON value whose objects remember the order of their keys.
#[derive(Clone, Debug, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    /// Reads JSON text. Panics on text that is not JSON: a test wrote it.
    pub fn parse(text: &str) -> Json {
        serde_json::from_str(text).unwrap_or_else(|error| panic!("not JSON ({error}): {text}"))
    }

    /// Any value that `serde` can write, with its keys in the order it writes them.
    pub fn of(value: &impl serde::Serialize) -> Json {
        Json::parse(&serde_json::to_string(value).expect("a value that JSON can carry"))
    }

    pub fn str(text: &str) -> Json {
        Json::Str(text.to_owned())
    }

    /// The entry of an object under a key.
    pub fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Obj(entries) => entries.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }

    /// The items of an array, or none for anything else.
    pub fn items(&self) -> &[Json] {
        match self {
            Json::Arr(items) => items,
            _ => &[],
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Json::Str(text) => Some(text),
            _ => None,
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Json::Num(n) => Some(*n),
            _ => None,
        }
    }

    /// On one line: `compact` of `json.mjs`.
    pub fn compact(&self) -> String {
        let mut out = String::new();
        self.write(&mut out);
        out
    }

    fn write(&self, out: &mut String) {
        match self {
            Json::Null => out.push_str("null"),
            Json::Bool(yes) => out.push_str(if *yes { "true" } else { "false" }),
            Json::Num(n) => out.push_str(&number(*n)),
            Json::Str(text) => out.push_str(&quoted(text)),
            Json::Arr(items) => {
                out.push('[');
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    item.write(out);
                }
                out.push(']');
            }
            Json::Obj(entries) => {
                out.push('{');
                for (i, (key, value)) in entries.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    out.push_str(&quoted(key));
                    out.push(':');
                    value.write(out);
                }
                out.push('}');
            }
        }
    }
}

impl From<f64> for Json {
    fn from(n: f64) -> Json {
        Json::Num(n)
    }
}

impl From<u64> for Json {
    fn from(n: u64) -> Json {
        Json::Num(n as f64)
    }
}

impl From<u32> for Json {
    fn from(n: u32) -> Json {
        Json::Num(f64::from(n))
    }
}

impl From<bool> for Json {
    fn from(yes: bool) -> Json {
        Json::Bool(yes)
    }
}

impl From<&str> for Json {
    fn from(text: &str) -> Json {
        Json::str(text)
    }
}

impl From<String> for Json {
    fn from(text: String) -> Json {
        Json::Str(text)
    }
}

impl From<Vec<Json>> for Json {
    fn from(items: Vec<Json>) -> Json {
        Json::Arr(items)
    }
}

impl<T: Into<Json>> From<Option<T>> for Json {
    fn from(value: Option<T>) -> Json {
        value.map_or(Json::Null, Into::into)
    }
}

/// `JSON.stringify(text)`.
fn quoted(text: &str) -> String {
    serde_json::to_string(text).expect("a string is JSON")
}

/// `scalar` of `json.mjs`: what JSON cannot write travels under its JavaScript name, and a
/// negative zero keeps its sign.
fn number(n: f64) -> String {
    if !n.is_finite() {
        format!("\"{}\"", js::to_string(n))
    } else if n == 0.0 && n.is_sign_negative() {
        "-0".to_owned()
    } else {
        js::to_string(n)
    }
}

/// `stringify` of `json.mjs`: the first `depth` levels get a line for every entry and
/// everything below is on one line.
pub fn stringify(value: &Json, depth: usize) -> String {
    fn write(value: &Json, level: usize, depth: usize, out: &mut String) {
        let entries: Vec<(Option<&str>, &Json)> = match value {
            Json::Arr(items) => items.iter().map(|item| (None, item)).collect(),
            Json::Obj(entries) => (entries.iter())
                .map(|(key, value)| (Some(key.as_str()), value))
                .collect(),
            _ => Vec::new(),
        };
        if level >= depth || entries.is_empty() {
            value.write(out);
            return;
        }
        let (open, close) = if matches!(value, Json::Arr(_)) {
            ('[', ']')
        } else {
            ('{', '}')
        };
        out.push(open);
        for (i, (key, entry)) in entries.into_iter().enumerate() {
            out.push_str(if i > 0 { ",\n" } else { "\n" });
            out.push_str(&"  ".repeat(level + 1));
            if let Some(key) = key {
                out.push_str(&quoted(key));
                out.push_str(": ");
            }
            write(entry, level + 1, depth, out);
        }
        out.push('\n');
        out.push_str(&"  ".repeat(level));
        out.push(close);
    }
    let mut out = String::new();
    write(value, 0, depth, &mut out);
    out.push('\n');
    out
}

/// An object, written `obj! { "key" => value, ... }`, with its keys in that order.
#[macro_export]
macro_rules! obj {
    ($($key:literal => $value:expr),* $(,)?) => {
        $crate::json::Json::Obj(vec![$(($key.to_owned(), $crate::json::Json::from($value))),*])
    };
}

/// An array, written `arr![a, b, ...]`.
#[macro_export]
macro_rules! arr {
    ($($value:expr),* $(,)?) => {
        $crate::json::Json::Arr(vec![$($crate::json::Json::from($value)),*])
    };
}

impl<'de> Deserialize<'de> for Json {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Json, D::Error> {
        struct Reader;
        impl<'de> Visitor<'de> for Reader {
            type Value = Json;

            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("JSON")
            }
            fn visit_unit<E>(self) -> Result<Json, E> {
                Ok(Json::Null)
            }
            fn visit_bool<E>(self, yes: bool) -> Result<Json, E> {
                Ok(Json::Bool(yes))
            }
            fn visit_u64<E>(self, n: u64) -> Result<Json, E> {
                Ok(Json::Num(n as f64))
            }
            fn visit_i64<E>(self, n: i64) -> Result<Json, E> {
                Ok(Json::Num(n as f64))
            }
            fn visit_f64<E>(self, n: f64) -> Result<Json, E> {
                Ok(Json::Num(n))
            }
            fn visit_str<E>(self, text: &str) -> Result<Json, E> {
                Ok(Json::str(text))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Json, A::Error> {
                let mut items = Vec::new();
                while let Some(item) = seq.next_element()? {
                    items.push(item);
                }
                Ok(Json::Arr(items))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Json, A::Error> {
                let mut entries = Vec::new();
                while let Some(entry) = map.next_entry()? {
                    entries.push(entry);
                }
                Ok(Json::Obj(entries))
            }
        }
        deserializer.deserialize_any(Reader)
    }
}
