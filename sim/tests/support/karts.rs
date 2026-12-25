//! Karts in a golden file. One is written as the values of `newKart`'s fields in that
//! order, without their names, because a file holds thousands
//! (see `tools/export/golden/karts.mjs`).

use innerkarts_sim::js::{self, Num};
use innerkarts_sim::kart::Kart;
use serde::de::Error as _;
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value};

use super::{Agree, Compare};

/// The fields of a row, in order. The golden file of the physics names them too, and
/// `tests/physics.rs` holds the two lists against each other.
pub const FIELDS: [&str; 32] = [
    "x", "y", "z", "yaw", "vx", "vy", "vz", "speed", "corner", "bite", "thrown", "grounded",
    "boostT", "orbitT", "starT", "iceT", "coldT", "slideT", "spin", "padCd", "pitch", "roll",
    "pitchV", "rollV", "dip", "hops", "climb", "climbY", "climbX", "climbZ", "hop", "hopY",
];

/// A kart read from a row.
#[derive(Clone, Debug, PartialEq)]
pub struct Row(pub Kart);

impl<'de> Deserialize<'de> for Row {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let values = Vec::<Value>::deserialize(deserializer)?;
        if values.len() != FIELDS.len() {
            return Err(D::Error::invalid_length(
                values.len(),
                &"a kart's 32 fields",
            ));
        }
        // Put the names back and let the kart read itself, so a field that changes its
        // name or its type fails here.
        let named: Map<String, Value> = FIELDS.iter().map(|f| f.to_string()).zip(values).collect();
        serde_json::from_value(Value::Object(named))
            .map(Row)
            .map_err(D::Error::custom)
    }
}

/// Every field of a kart as a number, a yes being 1.
pub fn numbers(k: &Kart) -> [f64; 32] {
    [
        k.x,
        k.y,
        k.z,
        k.yaw,
        k.vx,
        k.vy,
        k.vz,
        k.speed,
        k.corner,
        k.bite,
        k.thrown,
        f64::from(u8::from(k.grounded)),
        k.boost_t,
        k.orbit_t,
        k.star_t,
        k.ice_t,
        k.cold_t,
        k.slide_t,
        k.spin,
        k.pad_cd,
        k.pitch,
        k.roll,
        k.pitch_v,
        k.roll_v,
        k.dip,
        f64::from(k.hops),
        k.climb,
        k.climb_y,
        k.climb_x,
        k.climb_z,
        k.hop,
        k.hop_y,
    ]
}

impl Agree for Row {
    fn agrees(&self, want: &Self, compare: Compare) -> bool {
        numbers(&self.0)
            .map(Num)
            .agrees(&numbers(&want.0).map(Num), compare)
    }
}

/// How far two karts that should be the same are from each other.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Gap {
    /// The distance between them.
    pub position: f64,
    /// The angle between their headings.
    pub heading: f64,
    /// The largest difference in any one field, whatever its unit.
    pub any: f64,
}

impl Gap {
    /// The gap between what a port made of a kart and what the JavaScript made of it.
    pub fn between(got: &Kart, want: &Kart) -> Gap {
        let fields = numbers(got).into_iter().zip(numbers(want));
        Gap {
            position: js::hypot3(got.x - want.x, got.y - want.y, got.z - want.z),
            heading: (got.yaw - want.yaw).abs(),
            any: fields.map(|(a, b)| (a - b).abs()).fold(0.0, f64::max),
        }
    }

    /// The larger of two gaps, measure by measure.
    pub fn widest(self, other: Gap) -> Gap {
        Gap {
            position: self.position.max(other.position),
            heading: self.heading.max(other.heading),
            any: self.any.max(other.any),
        }
    }
}
