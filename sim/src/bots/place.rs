//! Places on the ground, and the small sums the bots do with them.

use crate::arena::{Spawn, Spot, Waypoint};
use crate::js;
use crate::kart::Kart;

/// A point in the arena: somewhere a bot can head for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Point {
    /// Over the ground.
    pub x: f64,
    /// Up.
    pub y: f64,
    /// Over the ground.
    pub z: f64,
}

/// Anything that is somewhere on the map, whatever else it is.
pub trait Placed {
    /// Its place over the ground.
    fn x(&self) -> f64;
    /// See [`Placed::x`].
    fn z(&self) -> f64;
}

/// Says where on the map a type is by its `x` and `z` fields, and with `=> Point` also
/// how to make a [`Point`] of it by its `y`.
macro_rules! placed {
    ($($type:ty $(=> $point:ident)?),+ $(,)?) => {$(
        impl $crate::bots::place::Placed for $type {
            fn x(&self) -> f64 {
                self.x
            }

            fn z(&self) -> f64 {
                self.z
            }
        }

        $(impl From<&$type> for $crate::bots::place::$point {
            fn from(at: &$type) -> Self {
                Self {
                    x: at.x,
                    y: at.y,
                    z: at.z,
                }
            }
        })?
    )+};
}
pub(crate) use placed;

placed!(Point, Kart => Point, Waypoint => Point, Spot => Point, Spawn => Point);

/// The distance between two things over the ground, whatever their heights: `gap`.
pub fn gap(a: &impl Placed, b: &impl Placed) -> f64 {
    js::hypot(a.x() - b.x(), a.z() - b.z())
}

/// An angle brought into the half turn either side of zero: `wrap`.
pub(crate) fn wrap(a: f64) -> f64 {
    js::atan2(js::sin(a), js::cos(a))
}

/// The direction from one thing to another, as a heading.
pub(crate) fn heading(from: &impl Placed, to: &impl Placed) -> f64 {
    js::atan2(to.x() - from.x(), to.z() - from.z())
}

/// `v < a ? a : v > b ? b : v`, the clamp of `server/bots.js`.
///
/// Unlike [`js::clamp`] it hands back what is not a number as it came and keeps the sign
/// of a zero, and a bot's steering goes through it.
pub(crate) fn clamp(v: f64, low: f64, high: f64) -> f64 {
    if v < low {
        low
    } else if v > high {
        high
    } else {
        v
    }
}

/// `v || 1`: a length to divide by, with one in place of none at all.
pub(crate) fn or_one(v: f64) -> f64 {
    if v == 0.0 || v.is_nan() { 1.0 } else { v }
}

/// The values a JavaScript loop `for (let v = 0; v < end; v += step)` walks through, each
/// the sum of the steps before it, rounding included.
pub(crate) fn steps(end: f64, step: f64) -> impl Iterator<Item = f64> {
    std::iter::successors(Some(0.0), move |v| Some(v + step)).take_while(move |v| *v < end)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_gap_ignores_height() {
        let (a, b) = (
            Point {
                x: 0.0,
                y: 9.0,
                z: 0.0,
            },
            Point {
                x: 3.0,
                y: -4.0,
                z: 4.0,
            },
        );
        assert_eq!(gap(&a, &b), 5.0);
        assert_eq!(heading(&a, &a), 0.0);
    }

    #[test]
    fn a_loop_adds_its_steps_up_as_javascript_does() {
        let angles: Vec<f64> = steps(6.25, 0.524).collect();
        assert_eq!(angles.len(), 12);
        assert_eq!(angles[3], 0.524 + 0.524 + 0.524);
        let last = (0..11).fold(0.0, |sum, _| sum + 0.524);
        assert_eq!(angles[11], last);
    }

    #[test]
    fn the_clamp_leaves_what_is_inside_alone() {
        assert!(clamp(-0.0, -1.0, 1.0).is_sign_negative());
        assert!(clamp(f64::NAN, -1.0, 1.0).is_nan());
        assert_eq!(clamp(7.0, -1.0, 1.0), 1.0);
    }
}
