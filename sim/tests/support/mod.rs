//! Replays a golden file: what the JavaScript in `shared/` answered to a fixed set of
//! questions, recorded by `tools/export-golden.mjs`. The format is described in
//! `tools/export/golden/recorder.mjs`.
//!
//! A test names a case and gives the Rust for it. Every recorded call is made again and
//! every answer compared, and the test fails with the calls that came out different.

// Each test file uses its own part of this.
#![allow(dead_code)]

pub mod karts;
pub mod table;

use std::collections::BTreeMap;
use std::fmt::Debug;
use std::path::PathBuf;

use innerkarts_sim::arena::Arena;
use innerkarts_sim::js::Num;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

/// How closely an answer has to agree with the recording.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Compare {
    /// Every number is the same double, down to the sign of a zero.
    Exact,
    /// Within [`CLOSE`]: for numbers that come through a sine, a cosine or their like,
    /// whose last bit JavaScript itself does not fix.
    Close,
}

/// How far apart two numbers may be and still count as [`Compare::Close`].
pub const CLOSE: f64 = 1e-9;

/// An answer that can be held against a recorded one.
pub trait Agree {
    fn agrees(&self, want: &Self, compare: Compare) -> bool;
}

impl Agree for Num {
    fn agrees(&self, want: &Self, compare: Compare) -> bool {
        let (got, want) = (self.0, want.0);
        got.to_bits() == want.to_bits()
            || (got.is_nan() && want.is_nan())
            || (compare == Compare::Close && (got - want).abs() <= CLOSE)
    }
}

impl Agree for bool {
    fn agrees(&self, want: &Self, _: Compare) -> bool {
        self == want
    }
}

impl Agree for usize {
    fn agrees(&self, want: &Self, _: Compare) -> bool {
        self == want
    }
}

impl Agree for String {
    fn agrees(&self, want: &Self, _: Compare) -> bool {
        self == want
    }
}

impl<T: Agree> Agree for Option<T> {
    fn agrees(&self, want: &Self, compare: Compare) -> bool {
        match (self, want) {
            (Some(got), Some(want)) => got.agrees(want, compare),
            (None, None) => true,
            _ => false,
        }
    }
}

impl<T: Agree> Agree for Vec<T> {
    fn agrees(&self, want: &Self, compare: Compare) -> bool {
        self.len() == want.len()
            && self
                .iter()
                .zip(want)
                .all(|(got, want)| got.agrees(want, compare))
    }
}

impl<T: Agree, const N: usize> Agree for [T; N] {
    fn agrees(&self, want: &Self, compare: Compare) -> bool {
        self.iter()
            .zip(want)
            .all(|(got, want)| got.agrees(want, compare))
    }
}

impl<A: Agree, B: Agree> Agree for (A, B) {
    fn agrees(&self, want: &Self, compare: Compare) -> bool {
        self.0.agrees(&want.0, compare) && self.1.agrees(&want.1, compare)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Case {
    compare: Compare,
    args: Vec<Value>,
    want: Vec<Value>,
}

/// One golden file.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Golden {
    pub suite: String,
    pub arena: Option<String>,
    cases: BTreeMap<String, Case>,
}

impl Golden {
    /// Reads `tests/golden/<name>.json`.
    pub fn load(name: &str) -> Golden {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests/golden")
            .join(format!("{name}.json"));
        let text = std::fs::read_to_string(&path).unwrap_or_else(|error| {
            panic!(
                "{}: {error}. Run `node tools/export-golden.mjs`.",
                path.display()
            )
        });
        serde_json::from_str(&text).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
    }

    /// The names of the recorded cases, so a test can show that it replays all of them.
    pub fn cases(&self) -> Vec<&str> {
        self.cases.keys().map(String::as_str).collect()
    }

    /// Every recorded call of a case with its answer, for a test that does more with them
    /// than compare one by one: a drive, where each row carries on from the one before.
    pub fn rows<A: DeserializeOwned, W: DeserializeOwned>(&self, case: &str) -> Vec<(A, W)> {
        let recorded = self
            .cases
            .get(case)
            .unwrap_or_else(|| panic!("{}: no case {case:?} in the golden file", self.suite));
        assert_eq!(recorded.args.len(), recorded.want.len(), "{case}");
        let typed = |args: &Value, want: &Value| {
            let args = serde_json::from_value(args.clone())
                .unwrap_or_else(|error| panic!("{case}: args {args}: {error}"));
            let want = serde_json::from_value(want.clone())
                .unwrap_or_else(|error| panic!("{case}: answer {want}: {error}"));
            (args, want)
        };
        recorded
            .args
            .iter()
            .zip(&recorded.want)
            .map(|(args, want)| typed(args, want))
            .collect()
    }

    /// Makes every recorded call of a case again through `port` and compares the answers.
    ///
    /// `A` is one row of arguments, usually a tuple, and `W` is the answer. Write a number
    /// as [`Num`] wherever the recording may hold an infinity.
    pub fn replay<A, W>(&self, case: &str, port: impl Fn(A) -> W)
    where
        A: DeserializeOwned,
        W: DeserializeOwned + Agree + Debug,
    {
        let label = format!(
            "{}{} / {case}",
            self.suite,
            self.arena
                .as_ref()
                .map(|a| format!(" on {a}"))
                .unwrap_or_default()
        );
        let recorded = self
            .cases
            .get(case)
            .unwrap_or_else(|| panic!("{label}: no such case in the golden file"));
        assert_eq!(
            recorded.args.len(),
            recorded.want.len(),
            "{label}: as many answers as calls"
        );
        assert!(!recorded.args.is_empty(), "{label}: nothing recorded");

        let mut different = Vec::new();
        for (row, (args, want)) in recorded.args.iter().zip(&recorded.want).enumerate() {
            let typed: A = serde_json::from_value(args.clone())
                .unwrap_or_else(|error| panic!("{label}: args {args}: {error}"));
            let want: W = serde_json::from_value(want.clone())
                .unwrap_or_else(|error| panic!("{label}: answer {want}: {error}"));
            let got = port(typed);
            if !got.agrees(&want, recorded.compare) {
                different.push(format!(
                    "  row {row} {args}\n    JavaScript {want:?}\n    Rust       {got:?}"
                ));
            }
        }
        assert!(
            different.is_empty(),
            "{label}: {} of {} calls differ from the JavaScript ({:?})\n{}",
            different.len(),
            recorded.args.len(),
            recorded.compare,
            different
                .iter()
                .take(8)
                .cloned()
                .collect::<Vec<_>>()
                .join("\n"),
        );
    }
}

/// Runs a test once in each arena, with that arena's recording of a suite.
pub fn in_each_arena(suite: &str, test: impl Fn(&Arena, &Golden)) {
    for name in Arena::NAMES {
        let arena = Arena::named(name).expect("a listed arena");
        let golden = Golden::load(&format!("{suite}-{name}"));
        assert_eq!(golden.arena.as_deref(), Some(name));
        test(arena, &golden);
    }
}
