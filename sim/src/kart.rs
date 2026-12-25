//! A kart's state, as `newKart` of `shared/physics.js` lays it out.

use serde::{Deserialize, Serialize};

/// Everything the physics remembers about one kart from step to step.
///
/// The fields and their camel-case names in JSON are those of the JavaScript object, so a
/// kart recorded from the browser's physics can be loaded here and compared after a step.
/// `thrown` and `hop` are a yes or no that the JavaScript keeps as 1 or 0. They stay numbers
/// here, so a kart reads and writes the same either side.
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
    /// How much of the steering is there, from 0 to 1. It drops when the driver changes
    /// direction and comes back as the kart gets going the new way.
    pub bite: f64,
    /// 1 after a wall threw the kart back, until it rolls the way it is driven again.
    /// Until then the wheels steer in full.
    pub thrown: f64,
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
    /// Seconds of frostbite left, which slows the kart down.
    pub cold_t: f64,
    /// Seconds left of the slide after a punch, without grip or steering.
    pub slide_t: f64,
    /// How fast a punch is still turning the kart, in radians per second.
    pub spin: f64,
    /// Seconds until a pad works on this kart again.
    pub pad_cd: f64,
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
    /// The force of the hit that sent the kart up a wall, and 0 when it is not on one.
    pub climb: f64,
    /// The height of the foot of that wall.
    pub climb_y: f64,
    /// The direction of that wall from the kart.
    pub climb_x: f64,
    /// See [`Kart::climb_x`].
    pub climb_z: f64,
    /// 1 while the kart flies off the top of a ramp or over a drop.
    pub hop: f64,
    /// The height of the ground it left.
    pub hop_y: f64,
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
            bite: 1.0,
            thrown: 0.0,
            grounded: true,
            boost_t: 0.0,
            orbit_t: 0.0,
            star_t: 0.0,
            ice_t: 0.0,
            cold_t: 0.0,
            slide_t: 0.0,
            spin: 0.0,
            pad_cd: 0.0,
            pitch: 0.0,
            roll: 0.0,
            pitch_v: 0.0,
            roll_v: 0.0,
            dip: 0.0,
            hops: 0,
            climb: 0.0,
            climb_y: 0.0,
            climb_x: 0.0,
            climb_z: 0.0,
            hop: 0.0,
            hop_y: 0.0,
        }
    }
}
