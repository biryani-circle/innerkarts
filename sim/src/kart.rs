//! A kart's state, as `newKart` of `shared/physics.js` lays it out.

use serde::{Deserialize, Serialize};

/// The time two karts have to stay clear of each other before a bump counts as a new one.
/// `BUMP_TIME` of `shared/physics.js`, which keeps it to itself.
pub(crate) const BUMP_TIME: f64 = 1.0 / 60.0;

/// Everything the physics remembers about one kart from step to step.
///
/// The fields and their camel-case names in JSON are those of the JavaScript object, so a
/// kart recorded from the browser's physics can be loaded here and compared after a step.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Kart {
    /// Position. `y` is the height of the wheels.
    pub x: f64,
    /// See [`Kart::x`].
    pub y: f64,
    /// See [`Kart::x`].
    pub z: f64,
    /// Heading in radians. Zero faces +z and a quarter turn faces +x.
    pub yaw: f64,
    /// Velocity over the ground and upward.
    pub vx: f64,
    /// See [`Kart::vx`].
    pub vy: f64,
    /// See [`Kart::vx`].
    pub vz: f64,
    /// What the motor has built up along the nose. Negative in reverse.
    pub speed: f64,
    /// How far into a corner the kart is leaning.
    pub corner: f64,
    /// Whether the wheels are on something.
    pub grounded: bool,
    /// Seconds of boost left.
    pub boost_t: f64,
    /// Seconds of Spiky-Go-Round left.
    pub orbit_t: f64,
    /// Seconds of Invincibility left.
    pub star_t: f64,
    /// Seconds left frozen.
    pub ice_t: f64,
    /// Seconds until a pad works on this kart again.
    pub pad_cd: f64,
    /// Seconds since it last touched another kart, up to `BUMP_TIME`.
    pub clear_t: f64,
    /// How the body lies on the ground, and how fast that is changing.
    pub pitch: f64,
    /// See [`Kart::pitch`].
    pub roll: f64,
    /// See [`Kart::pitch`].
    pub pitch_v: f64,
    /// See [`Kart::pitch`].
    pub roll_v: f64,
    /// How far the body hangs below its wheels while it tips over an edge.
    pub dip: f64,
    /// Sonic Slashes made. The server and the browser compare it to tell whether a
    /// position already includes the latest one.
    pub hops: u32,
}

impl Kart {
    /// A kart standing still on its wheels: `newKart`.
    pub const fn new(x: f64, y: f64, z: f64, yaw: f64) -> Self {
        Kart {
            x,
            y,
            z,
            yaw,
            vx: 0.0,
            vy: 0.0,
            vz: 0.0,
            speed: 0.0,
            corner: 0.0,
            grounded: true,
            boost_t: 0.0,
            orbit_t: 0.0,
            star_t: 0.0,
            ice_t: 0.0,
            pad_cd: 0.0,
            clear_t: BUMP_TIME,
            pitch: 0.0,
            roll: 0.0,
            pitch_v: 0.0,
            roll_v: 0.0,
            dip: 0.0,
            hops: 0,
        }
    }
}
