//! JavaScript's number rules, where the game depends on them.
//!
//! The browser predicts its own kart with the JavaScript in `shared/`, and this crate has to
//! reach the same numbers or the kart is corrected on screen. Most arithmetic is the same in
//! both languages. These are the places where it is not.
//!
//! Two kinds of function live here, and `tests/js.rs` checks both against values recorded
//! from Node in `tests/golden/js.json`:
//!
//! * [`round`], [`sign`], [`min`], [`max`], [`clamp`], [`hypot`] and the number formatting
//!   are defined exactly by the language or by V8's own code. They give the same double, or
//!   the same text, as JavaScript every time.
//! * [`sin`], [`cos`], [`tan`], [`atan`], [`atan2`], [`exp`] and [`pow`] agree to within the
//!   last bit and no better, because JavaScript does not agree with itself. V8 computes them
//!   with C code whose last bit depends on how it was compiled: Node on an ARM Mac fuses a
//!   multiplication and an addition where Node on Intel rounds twice, Chrome ships a
//!   different sine than Node, and Safari asks the operating system. About one result in a
//!   hundred differs by one unit in the last place. The game's netcode has always lived
//!   with that between the server and its browsers, and tests must allow for it: compare
//!   what comes out of these within a tolerance, never bit for bit.

use std::fmt::Write as _;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

/// `Math.sin`, to within the last bit.
///
/// No two JavaScript engines promise the same last bit here, and Node itself differs
/// between an Intel and an ARM machine (see the module's notes). `libm` is used and not the
/// standard library, which calls the system's maths library: this way the server at least
/// computes the same match on every machine it runs on.
pub fn sin(x: f64) -> f64 {
    libm::sin(x)
}

/// `Math.cos`, to within the last bit. See [`sin`].
pub fn cos(x: f64) -> f64 {
    libm::cos(x)
}

/// `Math.tan`, to within the last bit. See [`sin`].
pub fn tan(x: f64) -> f64 {
    libm::tan(x)
}

/// `Math.atan`, to within the last bit. See [`sin`].
pub fn atan(x: f64) -> f64 {
    libm::atan(x)
}

/// `Math.atan2`, to within the last bit. See [`sin`].
pub fn atan2(y: f64, x: f64) -> f64 {
    libm::atan2(y, x)
}

/// `Math.exp`, to within the last bit. See [`sin`].
pub fn exp(x: f64) -> f64 {
    libm::exp(x)
}

/// `base ** exponent`, to within the last bit. See [`sin`].
/// A square is exact when written `x * x`, which is also what V8 makes of `x ** 2`.
pub fn pow(base: f64, exponent: f64) -> f64 {
    libm::pow(base, exponent)
}

/// `Math.hypot` of two numbers.
///
/// V8 does not call the C function. It scales by the largest value and adds the squares
/// with a correction for the rounding error, and the result can differ from `f64::hypot` in
/// the last bit, so this does the same steps.
pub fn hypot(a: f64, b: f64) -> f64 {
    hypot_of(&[a, b])
}

/// `Math.hypot` of three numbers. See [`hypot`].
pub fn hypot3(a: f64, b: f64, c: f64) -> f64 {
    hypot_of(&[a, b, c])
}

fn hypot_of(values: &[f64]) -> f64 {
    let mut largest = 0.0_f64;
    let mut any_nan = false;
    for value in values {
        if value.is_nan() {
            any_nan = true;
        } else if value.abs() > largest {
            largest = value.abs();
        }
    }
    // An infinite side wins even over a side that is not a number.
    if largest == f64::INFINITY {
        return f64::INFINITY;
    }
    if any_nan {
        return f64::NAN;
    }
    if largest == 0.0 {
        return 0.0;
    }
    let (mut sum, mut compensation) = (0.0, 0.0);
    for value in values {
        let n = value.abs() / largest;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * largest
}

/// `Math.round`: a half rounds toward positive infinity, so -2.5 becomes -2.
/// `f64::round` rounds a half away from zero and gives -3.
pub fn round(x: f64) -> f64 {
    let floor = x.floor();
    let rounded = if x - floor >= 0.5 { floor + 1.0 } else { floor };
    // Anything from -0.5 up to -0 rounds to negative zero.
    if rounded == 0.0 && x.is_sign_negative() {
        -0.0
    } else {
        rounded
    }
}

/// `Math.sign`: zero stays zero and keeps its sign. `f64::signum` gives 1 for zero.
pub fn sign(x: f64) -> f64 {
    if x.is_nan() || x == 0.0 {
        x
    } else if x > 0.0 {
        1.0
    } else {
        -1.0
    }
}

/// `Math.min`: not a number if either side is, and -0 is smaller than +0.
/// `f64::min` ignores a side that is not a number.
pub fn min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else if b < a {
        b
    } else if a.is_sign_negative() {
        a
    } else {
        b
    }
}

/// `Math.max`: not a number if either side is, and +0 is larger than -0. See [`min`].
pub fn max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else if b > a {
        b
    } else if a.is_sign_positive() {
        a
    } else {
        b
    }
}

/// `Math.min(high, Math.max(low, v))`, the clamp of `shared/surfaces.js`.
///
/// `shared/physics.js` has its own, `v < a ? a : v > b ? b : v`, which keeps the sign of a
/// zero where this one does not. Port that one as written when it is needed.
pub fn clamp(v: f64, low: f64, high: f64) -> f64 {
    min(high, max(low, v))
}

/// `Math.round(v * 100) / 100`, how the server shortens positions for the wire (`r2`).
pub fn round2(v: f64) -> f64 {
    round(v * 100.0) / 100.0
}

/// `Math.round(v * 1000) / 1000`, how the server shortens a heading for the wire.
pub fn round3(v: f64) -> f64 {
    round(v * 1000.0) / 1000.0
}

/// `String(x)`: the shortest digits that read back as the same number, laid out by
/// JavaScript's rules. 1 and not 1.0, 0 for negative zero, 1e21 as `1e+21`.
pub fn to_string(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x == 0.0 {
        return "0".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    // Rust's exponent form already has the shortest digits: "1.2345e-7".
    let scientific = format!("{:e}", x.abs());
    let (mantissa, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
    let digits: String = mantissa.chars().filter(char::is_ascii_digit).collect();
    // The number is 0.DIGITS times ten to the power of `point`.
    let point = exponent.parse::<i32>().unwrap_or(0) + 1;
    let count = digits.len() as i32;

    let mut out = String::with_capacity(digits.len() + 8);
    if x < 0.0 {
        out.push('-');
    }
    if (count..=21).contains(&point) {
        out.push_str(&digits);
        out.extend(std::iter::repeat_n('0', (point - count) as usize));
    } else if (1..=21).contains(&point) {
        let (whole, fraction) = digits.split_at(point as usize);
        let _ = write!(out, "{whole}.{fraction}");
    } else if (-5..=0).contains(&point) {
        out.push_str("0.");
        out.extend(std::iter::repeat_n('0', -point as usize));
        out.push_str(&digits);
    } else {
        let (first, rest) = digits.split_at(1);
        out.push_str(first);
        if !rest.is_empty() {
            let _ = write!(out, ".{rest}");
        }
        let _ = write!(
            out,
            "e{}{}",
            if point > 0 { '+' } else { '-' },
            (point - 1).abs()
        );
    }
    out
}

/// `JSON.stringify(x)`: as [`to_string`], and `null` for what JSON cannot write.
pub fn to_json(x: f64) -> String {
    if x.is_finite() {
        to_string(x)
    } else {
        "null".into()
    }
}

/// Whole numbers up to here are written by `serde_json` digit for digit like JavaScript.
const EXACT_INTEGERS: f64 = 9_007_199_254_740_992.0; // 2^53

/// A JavaScript number on its way through JSON.
///
/// Written, it comes out the way `JSON.stringify` writes it: a whole number has no `.0`,
/// negative zero is `0`, and what is not finite is `null`. Two ranges are laid out
/// differently, and parse to the same number all the same: `serde_json` writes 0.000001 up
/// to 0.00001 as `1e-6` where JavaScript writes `0.000001`, and whole numbers from 2^53 up
/// to 1e21 as `1e+16` where JavaScript writes the digits out. Nothing the server sends is
/// that small or that large. Use [`to_json`] where the text itself is compared.
///
/// Read, it also takes the names `"Infinity"`, `"-Infinity"` and `"NaN"`. That is how the
/// exported data and the golden recordings carry them (see `tools/export/json.mjs`).
#[derive(Clone, Copy, Debug, PartialEq, PartialOrd)]
pub struct Num(pub f64);

impl From<f64> for Num {
    fn from(value: f64) -> Self {
        Num(value)
    }
}

impl From<Num> for f64 {
    fn from(value: Num) -> Self {
        value.0
    }
}

impl Serialize for Num {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let x = self.0;
        if x.fract() == 0.0 && x.abs() < EXACT_INTEGERS {
            serializer.serialize_i64(x as i64)
        } else {
            // serde_json writes null here for what is not finite, as JavaScript does.
            serializer.serialize_f64(x)
        }
    }
}

impl<'de> Deserialize<'de> for Num {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        number_or_name(deserializer).map(Num)
    }
}

/// Reads a number that may be written as one of the names in [`Num`]. For fields that stay
/// a plain `f64`: `#[serde(deserialize_with = "js::number_or_name")]`.
pub fn number_or_name<'de, D: Deserializer<'de>>(deserializer: D) -> Result<f64, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Written {
        Number(f64),
        Name(String),
    }
    match Written::deserialize(deserializer)? {
        Written::Number(x) => Ok(x),
        Written::Name(name) => match name.as_str() {
            "Infinity" => Ok(f64::INFINITY),
            "-Infinity" => Ok(f64::NEG_INFINITY),
            "NaN" => Ok(f64::NAN),
            _ => Err(serde::de::Error::custom(format!(
                "{name:?} is not a number"
            ))),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_half_rounds_up() {
        assert_eq!(round(2.5), 3.0);
        assert_eq!(round(-2.5), -2.0);
        assert_eq!(round(0.499_999_999_999_999_94), 0.0);
        assert!(round(-0.5).is_sign_negative() && round(-0.5) == 0.0);
        assert!(round(f64::NAN).is_nan());
    }

    #[test]
    fn zero_has_no_sign_of_its_own() {
        assert_eq!(sign(0.0).to_bits(), 0.0_f64.to_bits());
        assert_eq!(sign(-0.0).to_bits(), (-0.0_f64).to_bits());
        assert_eq!(sign(-3.0), -1.0);
    }

    #[test]
    fn not_a_number_spreads_through_min_and_max() {
        assert!(min(1.0, f64::NAN).is_nan() && max(f64::NAN, 1.0).is_nan());
        assert!(min(0.0, -0.0).is_sign_negative() && max(-0.0, 0.0).is_sign_positive());
    }

    #[test]
    fn numbers_print_as_in_javascript() {
        for (x, text) in [
            (1.0, "1"),
            (-0.0, "0"),
            (0.1, "0.1"),
            (-12.34, "-12.34"),
            (1e21, "1e+21"),
            (1e20, "100000000000000000000"),
            (0.000001, "0.000001"),
            (1.5e-7, "1.5e-7"),
            (123456789012345680000.0, "123456789012345680000"),
        ] {
            assert_eq!(to_string(x), text);
        }
        assert_eq!(to_json(f64::NEG_INFINITY), "null");
    }

    #[test]
    fn json_numbers_match_stringify() {
        let line = serde_json::to_string(&[Num(1.0), Num(-0.0), Num(2.5), Num(f64::NAN)]).unwrap();
        assert_eq!(line, "[1,0,2.5,null]");
        let back: Vec<Num> = serde_json::from_str(r#"[1, -0, "-Infinity"]"#).unwrap();
        assert_eq!(back[2].0, f64::NEG_INFINITY);
        assert!(back[1].0.is_sign_negative());
    }
}
