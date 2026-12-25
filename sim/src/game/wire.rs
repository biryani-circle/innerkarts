//! JSON text, written the way `JSON.stringify` writes it.
//!
//! Sixty-four times a second every game encodes its whole state, so a snapshot is not built
//! as a tree of `serde_json::Value`s and then printed: it is written straight into one
//! buffer. Numbers come out as JavaScript prints them (see [`crate::js`]), so the browser
//! reads the same text whichever server sent it.

use std::sync::Arc;

use serde::Serialize;

use super::Frame;
use crate::js;

/// Whole numbers up to here are exact in a double, and print digit for digit.
const EXACT_INTEGERS: f64 = 9_007_199_254_740_992.0; // 2^53
/// Between these `serde_json` lays a number out as JavaScript does: digits, a point, digits.
/// Below, it switches to an exponent one decimal place earlier than JavaScript, and above
/// it writes `1e16` where JavaScript still writes the digits out.
const PLAIN_FROM: f64 = 1e-5;
const PLAIN_BELOW: f64 = 1e16;
/// A rounded number is printed from its whole hundredths or thousandths. Up to here those
/// fit in the fifteen digits a double keeps exactly.
const SCALED_BELOW: f64 = 1e15;

/// A buffer that JSON is appended to, value by value.
#[derive(Debug, Default)]
pub(crate) struct Wire {
    out: Vec<u8>,
}

impl Wire {
    /// An empty buffer with room for `bytes`.
    pub fn with_capacity(bytes: usize) -> Self {
        Wire {
            out: Vec::with_capacity(bytes),
        }
    }

    /// Empties the buffer and keeps its memory.
    pub fn clear(&mut self) {
        self.out.clear();
    }

    /// How much has been written.
    pub fn len(&self) -> usize {
        self.out.len()
    }

    /// What has been written so far.
    pub fn as_str(&self) -> &str {
        // Only whole strings and ASCII are ever appended, so this cannot fail. Should it,
        // an empty text shows in the browser as a message it cannot read.
        std::str::from_utf8(&self.out).unwrap_or_default()
    }

    /// What has been written, as a frame ready to send.
    pub fn frame(&self) -> Frame {
        Arc::from(self.as_str())
    }

    /// Text that is already JSON.
    pub fn raw(&mut self, text: &str) -> &mut Self {
        self.out.extend_from_slice(text.as_bytes());
        self
    }

    /// A whole number that was never anything else: an id, a count.
    pub fn int(&mut self, v: impl Into<i64>) -> &mut Self {
        let v: i64 = v.into();
        if v < 0 {
            self.out.push(b'-');
        }
        self.digits(v.unsigned_abs(), 1);
        self
    }

    /// 1 for yes and 0 for no, as a snapshot sends them.
    pub fn bit(&mut self, yes: bool) -> &mut Self {
        self.out.push(if yes { b'1' } else { b'0' });
        self
    }

    /// `true` or `false`.
    pub fn boolean(&mut self, yes: bool) -> &mut Self {
        self.raw(if yes { "true" } else { "false" })
    }

    /// `null`.
    pub fn null(&mut self) -> &mut Self {
        self.raw("null")
    }

    /// Any number, as `JSON.stringify` prints it: no `.0` on a whole one, `0` for negative
    /// zero and `null` for what is not finite.
    pub fn num(&mut self, v: f64) -> &mut Self {
        let size = v.abs();
        if !v.is_finite() {
            self.null();
        } else if v.fract() == 0.0 && size < EXACT_INTEGERS {
            self.int(v as i64);
        } else if (PLAIN_FROM..PLAIN_BELOW).contains(&size) {
            // Shortest digits that read back as the same double, which is JavaScript's rule
            // too. Writing a number into memory cannot fail.
            let _ = serde_json::to_writer(&mut self.out, &v);
        } else {
            let text = js::to_json(v);
            self.raw(&text);
        }
        self
    }

    /// `Math.round(v * 100) / 100`, printed: a position on the wire.
    pub fn r2(&mut self, v: f64) -> &mut Self {
        self.scaled(v, 100, 2)
    }

    /// `Math.round(v * 1000) / 1000`, printed: a heading on the wire.
    pub fn r3(&mut self, v: f64) -> &mut Self {
        self.scaled(v, 1000, 3)
    }

    /// A string, quoted and escaped.
    pub fn string(&mut self, text: &str) -> &mut Self {
        // Writing a string into memory cannot fail.
        let _ = serde_json::to_writer(&mut self.out, text);
        self
    }

    /// Anything that knows how to write itself as JSON: a kart's look.
    pub fn json(&mut self, value: &impl Serialize) -> &mut Self {
        let before = self.out.len();
        if serde_json::to_writer(&mut self.out, value).is_err() {
            self.out.truncate(before);
            self.null();
        }
        self
    }

    /// `{ ... }`, with `fill` naming each key and writing its value.
    pub fn object(&mut self, fill: impl FnOnce(&mut Object<'_>)) -> &mut Self {
        self.out.push(b'{');
        fill(&mut Object {
            wire: self,
            first: true,
        });
        self.out.push(b'}');
        self
    }

    /// `[ ... ]`, with `fill` writing each item.
    pub fn array(&mut self, fill: impl FnOnce(&mut Array<'_>)) -> &mut Self {
        self.out.push(b'[');
        fill(&mut Array {
            wire: self,
            first: true,
        });
        self.out.push(b']');
        self
    }

    /// `[x, y, z]`, each rounded to hundredths.
    pub fn point(&mut self, [x, y, z]: [f64; 3]) -> &mut Self {
        self.array(|a| {
            a.item().r2(x);
            a.item().r2(y);
            a.item().r2(z);
        })
    }

    /// A number rounded to a whole count of `1 / scale`, printed without going back
    /// through a double: 1234 hundredths are "12.34". That is what JavaScript prints for
    /// `1234 / 100`, because no shorter text reads back as that double.
    fn scaled(&mut self, v: f64, scale: u32, places: usize) -> &mut Self {
        let parts = js::round(v * f64::from(scale));
        if !parts.is_finite() {
            return self.null();
        }
        if parts.abs() >= SCALED_BELOW {
            return self.num(parts / f64::from(scale));
        }
        let parts = parts as i64;
        if parts < 0 {
            self.out.push(b'-');
        }
        let (whole, rest) = (
            parts.unsigned_abs() / u64::from(scale),
            parts.unsigned_abs() % u64::from(scale),
        );
        self.digits(whole, 1);
        if rest != 0 {
            self.out.push(b'.');
            self.digits(rest, places);
            while self.out.last() == Some(&b'0') {
                self.out.pop();
            }
        }
        self
    }

    /// The digits of a whole number, with zeros in front up to `at_least` of them.
    fn digits(&mut self, mut v: u64, at_least: usize) {
        let mut text = [b'0'; 20];
        let mut start = text.len();
        while v > 0 || text.len() - start < at_least {
            start -= 1;
            text[start] = b'0' + (v % 10) as u8;
            v /= 10;
        }
        self.out.extend_from_slice(&text[start..]);
    }
}

/// An object being written. See [`Wire::object`].
pub(crate) struct Object<'a> {
    wire: &'a mut Wire,
    first: bool,
}

impl Object<'_> {
    /// Names the next entry. Write its value to what comes back.
    pub fn key(&mut self, name: &str) -> &mut Wire {
        if !std::mem::take(&mut self.first) {
            self.wire.out.push(b',');
        }
        self.wire.out.push(b'"');
        self.wire.raw(name);
        self.wire.raw("\":")
    }
}

/// A list being written. See [`Wire::array`].
pub(crate) struct Array<'a> {
    wire: &'a mut Wire,
    first: bool,
}

impl Array<'_> {
    /// Makes room for the next item. Write it to what comes back.
    pub fn item(&mut self) -> &mut Wire {
        if !std::mem::take(&mut self.first) {
            self.wire.out.push(b',');
        }
        self.wire
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn written(fill: impl FnOnce(&mut Wire)) -> String {
        let mut wire = Wire::default();
        fill(&mut wire);
        wire.as_str().to_owned()
    }

    #[test]
    fn numbers_print_as_json_stringify_prints_them() {
        for (v, text) in [
            (0.0, "0"),
            (-0.0, "0"),
            (7.0, "7"),
            (-12.5, "-12.5"),
            (7.8125, "7.8125"),
            (0.1 + 0.2, "0.30000000000000004"),
            (1.5e-6, "0.0000015"),
            (1.5e-7, "1.5e-7"),
            (1e21, "1e+21"),
            (1e16, "10000000000000000"),
            (6.4e301, "6.4e+301"),
            (f64::NAN, "null"),
            (f64::INFINITY, "null"),
        ] {
            assert_eq!(
                written(|w| {
                    w.num(v);
                }),
                text,
                "{v}"
            );
            assert_eq!(text, js::to_json(v), "{v} against js::to_json");
        }
    }

    #[test]
    fn rounded_numbers_print_like_the_rounded_double() {
        let mut seed = 1_u32;
        let mut next = || {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            f64::from(seed) / 4_294_967_296.0
        };
        for _ in 0..20_000 {
            let v = (next() - 0.5) * 10f64.powi((next() * 8.0) as i32 - 3);
            assert_eq!(
                written(|w| {
                    w.r2(v);
                }),
                js::to_json(js::round2(v)),
                "{v}"
            );
            assert_eq!(
                written(|w| {
                    w.r3(v);
                }),
                js::to_json(js::round3(v)),
                "{v}"
            );
        }
        for (v, text) in [
            (-0.004, "0"),
            (-0.005, "0"),
            (-0.006, "-0.01"),
            (12.3, "12.3"),
            (1e9 + 7.8125, "1000000007.81"),
            (-3.999, "-4"),
            (f64::NAN, "null"),
            (1e300, "1e+300"),
        ] {
            assert_eq!(
                written(|w| {
                    w.r2(v);
                }),
                text,
                "{v}"
            );
            assert_eq!(text, js::to_json(js::round2(v)), "{v} against js::round2");
        }
    }

    #[test]
    fn objects_and_lists_get_their_commas() {
        let text = written(|w| {
            w.object(|o| {
                o.key("t").string("a \"b\"\n");
                o.key("list").array(|a| {
                    a.item().int(1);
                    a.item().bit(true);
                    a.item().array(|_| {});
                });
                o.key("at").point([1.006, -2.0, 0.333]);
                o.key("none").null();
                o.key("yes").boolean(true);
            });
        });
        assert_eq!(
            text,
            r#"{"t":"a \"b\"\n","list":[1,1,[]],"at":[1.01,-2,0.33],"none":null,"yes":true}"#
        );
    }
}
