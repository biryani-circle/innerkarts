//! One piece of an arena and what a kart can do against it: stand on it, fit beside it,
//! or leave it through its nearest side.
//!
//! This is the half of `shared/surfaces.js` that looks at a single platform or wall.
//! [`crate::surfaces`] has the half that searches all of them. Every function keeps the
//! JavaScript's order of tests and of arithmetic, because the results are compared with it
//! bit for bit.

use serde::Deserialize;

use crate::js;

/// Half the width of a kart.
pub const KART_RADIUS: f64 = 1.3;
/// Nose and tail reach this much further than the sides.
pub const KART_REACH: f64 = 0.85;
/// How tall a kart is.
pub const KART_HEIGHT: f64 = 1.5;
/// The highest edge the wheels roll onto.
pub const STEP: f64 = 0.7;
/// The nose is ahead of the wheels, so near the top of a ramp it sees a taller step.
pub(crate) const NOSE_STEP: f64 = 1.0;

/// What a piece is. Only the deck, the wing and the apron change a rule (see
/// [`crate::surfaces::Surfaces::reverse_ledge`]). The rest are named for the renderer, and
/// listed so that a kind nobody has heard of fails to load.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
#[allow(missing_docs)]
pub enum Kind {
    // Showdown
    Hub,
    Under,
    Bollard,
    Rail,
    Baffle,
    Tower,
    Court,
    Ramp,
    Block,
    Fin,
    Apron,
    Deck,
    Wing,
    Bank,
    Pillar,
    Bridge,
    Access,
    Post,
    // Stormspire Isles
    Grass,
    Wood,
    Stone,
    Crate,
}

/// The direction a slope rises along.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Axis {
    /// From `x0` to `x1`.
    X,
    /// From `z0` to `z1`.
    Z,
    /// Along the [`Line`] that comes with the slope.
    Line,
}

/// Where a slope that faces neither along x nor along z begins, and which way it goes.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
pub struct Line {
    /// The direction it runs in.
    pub nx: f64,
    /// See [`Line::nx`].
    pub nz: f64,
    /// How far along that direction it begins.
    pub c: f64,
    /// How long it is.
    pub run: f64,
}

/// A sloped top: `y0` high at the low edge of the axis and `y1` at the high edge.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(try_from = "SlopeEntry")]
pub struct Slope {
    /// The direction it rises or falls along.
    pub axis: Axis,
    /// The height at the low edge.
    pub y0: f64,
    /// The height at the high edge.
    pub y1: f64,
    /// Only with [`Axis::Line`].
    pub line: Option<Line>,
}

/// A slope as the export writes it.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SlopeEntry {
    axis: Axis,
    y0: f64,
    y1: f64,
    nx: Option<f64>,
    nz: Option<f64>,
    c: Option<f64>,
    run: Option<f64>,
}

impl TryFrom<SlopeEntry> for Slope {
    type Error = &'static str;

    fn try_from(e: SlopeEntry) -> Result<Self, Self::Error> {
        let line = match (e.axis, e.nx, e.nz, e.c, e.run) {
            (Axis::Line, Some(nx), Some(nz), Some(c), Some(run)) => Some(Line { nx, nz, c, run }),
            (Axis::X | Axis::Z, None, None, None, None) => None,
            _ => {
                return Err(
                    "a slope along a line needs nx, nz, c and run, and no other slope has them",
                );
            }
        };
        Ok(Slope {
            axis: e.axis,
            y0: e.y0,
            y1: e.y1,
            line,
        })
    }
}

/// One side of an outline: the points with `x * nx + z * nz >= c` are on the inside.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Face {
    /// The normal, pointing inward.
    pub nx: f64,
    /// See [`Face::nx`].
    pub nz: f64,
    /// How far along the normal the side lies.
    pub c: f64,
}

/// A heading with its sine and cosine worked out once. The JavaScript takes them again
/// for every face. They come out the same, so this only saves the work.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Heading {
    /// `Math.sin(yaw)`, the x part of forward.
    pub sin: f64,
    /// `Math.cos(yaw)`, the z part of forward.
    pub cos: f64,
}

impl Heading {
    /// The heading of a kart with this yaw.
    pub fn new(yaw: f64) -> Self {
        Heading {
            sin: js::sin(yaw),
            cos: js::cos(yaw),
        }
    }

    /// Room a kart at this heading needs in front of a face: a capsule along its length.
    fn reach(self, face: &Face) -> f64 {
        KART_RADIUS + KART_REACH * (self.sin * face.nx + self.cos * face.nz).abs()
    }
}

/// The face a kart is closest to leaving through, and how far that is.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Exit {
    /// How far the kart has to move to be clear.
    pub depth: f64,
    /// The side it leaves through.
    pub face: Face,
}

/// A platform or a wall: a convex outline between two heights.
///
/// Showdown gives every piece an outline of faces. Stormspire's are plain boxes, and
/// [`Solid::contains`] rounds a box's corners where it cuts an outline's square.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(from = "SolidEntry")]
pub struct Solid {
    /// What it is.
    pub kind: Kind,
    /// The box around it.
    pub x0: f64,
    /// See [`Solid::x0`].
    pub x1: f64,
    /// See [`Solid::x0`].
    pub z0: f64,
    /// See [`Solid::x0`].
    pub z1: f64,
    /// The underside. `bottom ?? y0` in the JavaScript.
    pub bottom: f64,
    /// The top where there is no slope. `top ?? y1` in the JavaScript.
    pub top: f64,
    /// The slope of the top, if it has one.
    pub slope: Option<Slope>,
    /// Its sides: the outline it came with, or else the four sides of its box.
    pub faces: Vec<Face>,
    /// Whether the faces are an outline it came with. A plain box is tested differently.
    pub outlined: bool,
}

/// A piece as the arenas write it. Showdown's have `bottom`, `top` and `edges`. Stormspire's
/// walls have `y0` and `y1` instead and no `ramp`.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SolidEntry {
    kind: Kind,
    x0: f64,
    x1: f64,
    z0: f64,
    z1: f64,
    #[serde(alias = "y0")]
    bottom: f64,
    #[serde(alias = "y1")]
    top: f64,
    #[serde(default)]
    ramp: Option<Slope>,
    #[serde(default)]
    edges: Option<Vec<Face>>,
}

impl From<SolidEntry> for Solid {
    fn from(e: SolidEntry) -> Self {
        let outlined = e.edges.is_some();
        // The order of a box's sides decides which one wins a tie in `exit`.
        let faces = e.edges.unwrap_or_else(|| {
            vec![
                Face {
                    nx: 1.0,
                    nz: 0.0,
                    c: e.x0,
                },
                Face {
                    nx: -1.0,
                    nz: 0.0,
                    c: -e.x1,
                },
                Face {
                    nx: 0.0,
                    nz: 1.0,
                    c: e.z0,
                },
                Face {
                    nx: 0.0,
                    nz: -1.0,
                    c: -e.z1,
                },
            ]
        });
        Solid {
            kind: e.kind,
            x0: e.x0,
            x1: e.x1,
            z0: e.z0,
            z1: e.z1,
            bottom: e.bottom,
            top: e.top,
            slope: e.ramp,
            faces,
            outlined,
        }
    }
}

impl Solid {
    /// The height of the top at a point: `topAt`. A slope continues level past its ends.
    pub fn top_at(&self, x: f64, z: f64) -> f64 {
        let Some(slope) = self.slope else {
            return self.top;
        };
        let t = match (slope.line, slope.axis) {
            (Some(line), _) => (x * line.nx + z * line.nz - line.c) / line.run,
            (None, Axis::X) => (x - self.x0) / (self.x1 - self.x0),
            (None, _) => (z - self.z0) / (self.z1 - self.z0),
        };
        slope.y0 + (slope.y1 - slope.y0) * js::clamp(t, 0.0, 1.0)
    }

    /// Whether a point is inside the outline, or within `r` of it.
    ///
    /// An outline is a set of inward-facing half planes. Testing against them moved out by
    /// `r` gives a kart a small clearance around angled curbs and the sides of pillars.
    pub fn contains(&self, x: f64, z: f64, r: f64) -> bool {
        if x < self.x0 - r || x > self.x1 + r || z < self.z0 - r || z > self.z1 + r {
            return false;
        }
        if self.outlined {
            for e in &self.faces {
                if x * e.nx + z * e.nz < e.c - r - 1e-7 {
                    return false;
                }
            }
        } else if r != 0.0 && !r.is_nan() {
            let dx = x - js::clamp(x, self.x0, self.x1);
            let dz = z - js::clamp(z, self.z0, self.z1);
            if dx * dx + dz * dz > r * r {
                return false;
            }
        }
        true
    }

    /// Whether a kart at this heading reaches into the outline with its nose, tail or side.
    pub fn touches(&self, x: f64, z: f64, heading: Heading) -> bool {
        let r = KART_RADIUS + KART_REACH;
        if x < self.x0 - r || x > self.x1 + r || z < self.z0 - r || z > self.z1 + r {
            return false;
        }
        for e in &self.faces {
            if x * e.nx + z * e.nz < e.c - heading.reach(e) - 1e-7 {
                return false;
            }
        }
        true
    }

    /// Does the side stop a kart here, rather than being low enough to drive onto?
    /// Without a heading only the kart's width counts, not its length.
    pub fn stops(&self, x: f64, z: f64, y: f64, heading: Option<Heading>) -> bool {
        let above = self.top_at(x, z) - y;
        if above <= STEP {
            return false;
        }
        self.contains(x, z, KART_RADIUS)
            || heading.is_some_and(|heading| above > NOSE_STEP && self.touches(x, z, heading))
    }

    /// The face a kart is closest to leaving through, and how far that is.
    ///
    /// Nothing when the position is not a number, where the JavaScript finds no face and
    /// throws. Callers skip the piece.
    pub fn exit(&self, x: f64, z: f64, heading: Heading) -> Option<Exit> {
        let mut nearest: Option<Exit> = None;
        for face in &self.faces {
            let overlap = x * face.nx + z * face.nz - face.c + heading.reach(face);
            if overlap < nearest.map_or(f64::INFINITY, |exit| exit.depth) {
                nearest = Some(Exit {
                    depth: overlap,
                    face: *face,
                });
            }
        }
        nearest
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rules::rules;

    #[test]
    fn the_constants_are_those_of_surfaces_js() {
        let size = &rules().surfaces;
        assert_eq!(KART_RADIUS, size.kart_radius);
        assert_eq!(KART_REACH, size.kart_reach);
        assert_eq!(KART_HEIGHT, size.kart_height);
        assert_eq!(STEP, size.step);
    }

    #[test]
    fn a_wall_reads_its_heights_under_either_name() {
        let wall: Solid =
            serde_json::from_str(r#"{"x0":1,"x1":3,"z0":-2,"z1":2,"y0":0,"y1":4,"kind":"stone"}"#)
                .unwrap();
        assert_eq!((wall.bottom, wall.top), (0.0, 4.0));
        assert!(!wall.outlined && wall.faces.len() == 4);
        assert_eq!(wall.top_at(2.0, 0.0), 4.0);
    }

    #[test]
    fn a_box_has_round_corners_for_a_kart() {
        let wall: Solid =
            serde_json::from_str(r#"{"x0":0,"x1":2,"z0":0,"z1":2,"y0":0,"y1":4,"kind":"crate"}"#)
                .unwrap();
        assert!(wall.contains(-0.9, 1.0, 1.0));
        assert!(!wall.contains(-0.9, -0.9, 1.0));
        assert!(wall.contains(0.0, 0.0, 0.0));
    }
}
