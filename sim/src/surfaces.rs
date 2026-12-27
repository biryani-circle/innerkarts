//! Where the ground is and what stands in the way: `surfaceQueries` of
//! `shared/surfaces.js`, and its two tests of one kart's body against another's.
//!
//! The browser runs the JavaScript to predict its own kart and the server runs this, so the
//! two must agree to the last bit. Each query visits the pieces in the same order as the
//! JavaScript and does the same arithmetic in the same order. Please keep it that way, even
//! where a shorter form looks equal: `tests/surfaces.rs` replays recorded JavaScript results.
//!
//! "No ground here" is `f64::NEG_INFINITY`, as in JavaScript, and not an `Option`. The game
//! compares and subtracts heights without asking first, and minus infinity gives the right
//! answer each time: nothing is below it and everything is far above it.

use crate::js;
use crate::kart::Kart;
use crate::solid::{
    Face, Heading, KART_HEIGHT, KART_RADIUS, KART_REACH, Kind, NOSE_STEP, STEP, Solid,
};

/// A kart held against a wall keeps enough wheel speed to steer at the full rate.
const WALL_SPEED: f64 = 7.0;
/// A kart that scrapes along a wall keeps this much more than the speed it makes along it.
const WALL_SLACK: f64 = 1.5;

/// The side of a square of the index.
const CELL: f64 = 24.0;

/// Where a kart's body is on the ground: what [`body_dist2`] and [`bodies_touch`] need.
/// The server also keeps these for where a kart was a moment ago.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pose {
    /// The middle of the kart.
    pub x: f64,
    /// See [`Pose::x`].
    pub z: f64,
    /// Its heading in radians.
    pub yaw: f64,
}

impl From<&Kart> for Pose {
    fn from(k: &Kart) -> Self {
        Pose {
            x: k.x,
            z: k.z,
            yaw: k.yaw,
        }
    }
}

/// A direction in space: what [`Surfaces::way_out`] answers.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Way {
    /// Along the ground.
    pub x: f64,
    /// Upward. -1 for the way out through an underside.
    pub y: f64,
    /// See [`Way::x`].
    pub z: f64,
}

/// Squared distance on the ground from a point to the middle line of a kart's body.
pub fn body_dist2(k: Pose, x: f64, z: f64) -> f64 {
    let (fx, fz) = (js::sin(k.yaw), js::cos(k.yaw));
    let (dx, dz) = (x - k.x, z - k.z);
    let t = js::clamp(dx * fx + dz * fz, -KART_REACH, KART_REACH);
    let (ox, oz) = (dx - fx * t, dz - fz * t);
    ox * ox + oz * oz
}

/// Do two karts touch, counting their full length? `pad` is the extra room allowed.
pub fn bodies_touch(a: Pose, b: Pose, pad: f64) -> bool {
    let reach = KART_RADIUS * 2.0 + pad;
    // Too far apart whichever way they point: nearly every pair, and quick to tell.
    let (dx, dz, far) = (a.x - b.x, a.z - b.z, reach + KART_REACH * 2.0 + 0.01);
    if dx * dx + dz * dz > far * far {
        return false;
    }
    let r2 = reach * reach;
    for (k, o) in [(a, b), (b, a)] {
        let (fx, fz) = (js::sin(o.yaw) * KART_REACH, js::cos(o.yaw) * KART_REACH);
        for t in [-1.0, 0.0, 1.0] {
            if body_dist2(k, o.x + fx * t, o.z + fz * t) < r2 {
                return true;
            }
        }
    }
    false
}

/// The pieces of an arena, and an index to find the ones near a point.
///
/// Platforms come before walls, each in the order the arena built them. Every query walks
/// them in that order, and where two pieces overlap the earlier one is handled first.
#[derive(Clone, Debug)]
pub struct Surfaces {
    solids: Vec<Solid>,
    platforms: usize,
    /// For each square of the ground, the pieces a kart standing in it could touch.
    /// They lie in columns of `rows` squares, the first one at `corner`.
    grid: Vec<Vec<u32>>,
    corner: [f64; 2],
    rows: usize,
}

impl Surfaces {
    /// Indexes an arena's pieces.
    pub fn new(platforms: Vec<Solid>, walls: Vec<Solid>) -> Self {
        let count = platforms.len();
        let mut solids = platforms;
        solids.extend(walls);

        let r = KART_RADIUS + KART_REACH;
        let (mut corner, mut end) = ([0.0_f64; 2], [0.0_f64; 2]);
        for p in &solids {
            corner = [corner[0].min(cell(p.x0 - r)), corner[1].min(cell(p.z0 - r))];
            end = [end[0].max(cell(p.x1 + r)), end[1].max(cell(p.z1 + r))];
        }
        let rows = (end[1] - corner[1]) as usize + 1;
        let mut grid = vec![Vec::new(); ((end[0] - corner[0]) as usize + 1) * rows];
        for (index, p) in solids.iter().enumerate() {
            let (i0, i1) = (cell(p.x0 - r), cell(p.x1 + r));
            let (j0, j1) = (cell(p.z0 - r), cell(p.z1 + r));
            let mut i = i0;
            while i <= i1 {
                let mut j = j0;
                while j <= j1 {
                    grid[(i - corner[0]) as usize * rows + (j - corner[1]) as usize]
                        .push(index as u32);
                    j += 1.0;
                }
                i += 1.0;
            }
        }
        Surfaces {
            solids,
            platforms: count,
            grid,
            corner,
            rows,
        }
    }

    /// What karts drive on.
    pub fn platforms(&self) -> &[Solid] {
        &self.solids[..self.platforms]
    }

    /// What only stands in the way.
    pub fn walls(&self) -> &[Solid] {
        &self.solids[self.platforms..]
    }

    /// Platforms, then walls.
    pub fn solids(&self) -> &[Solid] {
        &self.solids
    }

    /// The pieces a kart at this point could touch, in the order the arena built them.
    fn near(&self, x: f64, z: f64) -> impl Iterator<Item = &Solid> + Clone {
        let (i, j) = (cell(x) - self.corner[0], cell(z) - self.corner[1]);
        // Nothing is out there, and "not a number" is no square either.
        let found = if i >= 0.0 && j >= 0.0 && j < self.rows as f64 {
            self.grid.get(i as usize * self.rows + j as usize)
        } else {
            None
        };
        found
            .map_or(&[][..], Vec::as_slice)
            .iter()
            .map(|&index| &self.solids[index as usize])
    }

    /// The highest top at this point that a kart at height `y` stands on or can step onto.
    /// `f64::NEG_INFINITY` over the void.
    pub fn ground_at(&self, x: f64, z: f64, y: f64) -> f64 {
        let mut best = f64::NEG_INFINITY;
        for p in self.near(x, z) {
            if !p.contains(x, z, 0.0) {
                continue;
            }
            let t = p.top_at(x, z);
            if t <= y + STEP && t > best {
                best = t;
            }
        }
        best
    }

    /// The top of a ledge that the rear wheels can climb when `k` backs up to `(x, z)`:
    /// a side triangle, or the step between the flag and the pillars.
    pub fn reverse_ledge(&self, k: &Kart, x: f64, z: f64) -> Option<f64> {
        let heading = Heading::new(k.yaw);
        for p in self.near(x, z) {
            // Only the front lip of the home deck can be climbed from the flag.
            let deck = p.kind == Kind::Deck;
            if !deck && p.kind != Kind::Wing {
                continue;
            }
            if deck
                && (p.top - k.y > KART_HEIGHT
                    || !self
                        .near(k.x, k.z)
                        .any(|base| base.kind == Kind::Apron && base.contains(k.x, k.z, 0.0)))
            {
                continue;
            }
            if !p.touches(x, z, heading) || p.contains(k.x, k.z, 0.0) {
                continue;
            }
            let Some(exit) = p.exit(x, z, heading) else {
                continue;
            };
            let face = exit.face;
            if deck && face.nx * js::sign(x) < 0.99 {
                continue;
            }
            if heading.sin * face.nx + heading.cos * face.nz > -0.35 {
                continue;
            }
            if (x - k.x) * face.nx + (z - k.z) * face.nz <= 0.0 {
                continue;
            }
            if p.top >= k.y - STEP {
                return Some(p.top);
            }
        }
        None
    }

    /// Whether something stops a kart at this point and height.
    /// With a heading, the kart's full length has to fit.
    pub fn blocked(&self, x: f64, z: f64, y: f64, yaw: Option<f64>) -> bool {
        let heading = yaw.map(Heading::new);
        for p in self.near(x, z) {
            if p.bottom >= y + KART_HEIGHT || p.top <= y + STEP {
                continue;
            }
            if p.stops(x, z, y, heading) {
                return true;
            }
        }
        false
    }

    /// Rolling off an edge leaves the tail over the platform. Ease the kart clear
    /// while it is still within a step of the top, before the side turns solid.
    pub fn slide_off(&self, k: &mut Kart, distance: f64) {
        let heading = Heading::new(k.yaw);
        // The kart is looked up once. It stays among the same pieces while it is eased.
        for p in self.near(k.x, k.z) {
            let above = p.top_at(k.x, k.z) - k.y;
            if above <= 0.0
                || above > NOSE_STEP
                || !p.touches(k.x, k.z, heading)
                || p.contains(k.x, k.z, 0.0)
            {
                continue;
            }
            let Some(exit) = p.exit(k.x, k.z, heading) else {
                continue;
            };
            let (face, step) = (exit.face, js::min(distance, exit.depth + 0.001));
            if self.blocked(k.x - face.nx * step, k.z - face.nz * step, k.y, Some(k.yaw)) {
                continue;
            }
            k.x -= face.nx * step;
            k.z -= face.nz * step;
        }
    }

    /// Move a kart out through the closest face. Overlap left by falling or turning is
    /// released at most `limit` units at a time, so it never jumps sideways.
    ///
    /// `slide` also takes away the speed into the wall. The JavaScript's defaults are
    /// `false` and `Infinity`.
    pub fn separate_kart(&self, k: &mut Kart, slide: bool, mut limit: f64) {
        let heading = Heading::new(k.yaw);
        for _pass in 0..4 {
            let mut moved = false;
            for p in self.near(k.x, k.z) {
                if p.bottom >= k.y + KART_HEIGHT || !p.stops(k.x, k.z, k.y, Some(heading)) {
                    continue;
                }
                let Some(exit) = p.exit(k.x, k.z, heading) else {
                    continue;
                };
                let (face, step) = (exit.face, js::min(exit.depth + 0.001, limit));
                if step <= 0.0 {
                    continue;
                }
                limit -= step;
                k.x -= face.nx * step;
                k.z -= face.nz * step;
                if slide {
                    // Strip only inward velocity. A glancing hit keeps the tangential
                    // component and a square hit cannot store speed against the wall.
                    let into = k.vx * face.nx + k.vz * face.nz;
                    if into > 0.0 {
                        k.vx -= into * face.nx;
                        k.vz -= into * face.nz;
                        let along = js::hypot(k.vx, k.vz);
                        k.speed = js::sign(k.speed)
                            * js::min(k.speed.abs(), js::max(along + WALL_SLACK, WALL_SPEED));
                    }
                }
                moved = true;
            }
            if !moved {
                break;
            }
        }
    }

    /// Where on its body a kart touches the solids in its way: `[ahead of its middle,
    /// beside it]`, where beside is positive on the side yaw grows toward. It is the average
    /// over the parts that are about as deep in as the deepest one, and `[0, 0]` when
    /// nothing is in the way.
    pub fn touch_point(&self, k: &Kart) -> [f64; 2] {
        let heading = Heading::new(k.yaw);
        let (sy, cy) = (heading.sin, heading.cos);
        let long = KART_RADIUS + KART_REACH;
        let mut points: Vec<[f64; 3]> = Vec::new();
        let mut most = f64::NEG_INFINITY;
        for p in self.near(k.x, k.z) {
            if p.bottom >= k.y + KART_HEIGHT || !p.stops(k.x, k.z, k.y, Some(heading)) {
                continue;
            }
            let Some(exit) = p.exit(k.x, k.z, heading) else {
                continue;
            };
            let face = exit.face;
            for i in -4..=4 {
                for j in -2..=2 {
                    let a = f64::from(i) / 4.0 * long;
                    let b = f64::from(j) / 2.0 * KART_RADIUS;
                    let x = k.x + sy * a + cy * b;
                    let z = k.z + cy * a - sy * b;
                    // How far it is past the face the kart hit. Parts that pass beside the
                    // solid do not count.
                    let mut outside = 0.0;
                    for e in &p.faces {
                        if (e.nx != face.nx || e.nz != face.nz)
                            && e.nx * face.nx + e.nz * face.nz > -0.7
                        {
                            outside = js::max(outside, e.c - x * e.nx - z * e.nz);
                        }
                    }
                    let depth = x * face.nx + z * face.nz - face.c - 4.0 * outside;
                    points.push([a, b, depth]);
                    most = js::max(most, depth);
                }
            }
        }
        let (mut ahead, mut beside, mut sum) = (0.0, 0.0, 0.0);
        for [a, b, depth] in points {
            let w = js::max(0.0, depth - most + 0.4);
            ahead += a * w;
            beside += b * w;
            sum += w;
        }
        // `sum ? ... : [0, 0]`
        if sum == 0.0 || sum.is_nan() {
            [0.0, 0.0]
        } else {
            [ahead / sum, beside / sum]
        }
    }

    /// Whether a point in space is inside a piece. Shots and sight lines stop there.
    pub fn solid_at(&self, x: f64, y: f64, z: f64) -> bool {
        self.near(x, z)
            .any(|p| y >= p.bottom && y <= p.top_at(x, z) && p.contains(x, z, 0.0))
    }

    /// The way out of the solid a point has just entered: the outward direction of its
    /// nearest side, or straight down for its underside. Nothing outside of solids.
    pub fn way_out(&self, x: f64, y: f64, z: f64) -> Option<Way> {
        for p in self.near(x, z) {
            // Three tests, as the JavaScript has them: what is not a number passes each.
            if y < p.bottom || y > p.top_at(x, z) || !p.contains(x, z, 0.0) {
                continue;
            }
            let mut depth = f64::INFINITY;
            let mut nearest: Option<Face> = None;
            for e in &p.faces {
                let d = x * e.nx + z * e.nz - e.c;
                if d < depth {
                    depth = d;
                    nearest = Some(*e);
                }
            }
            if y - p.bottom < depth {
                return Some(Way {
                    x: 0.0,
                    y: -1.0,
                    z: 0.0,
                });
            }
            // No side is nearest only where the position is not a number, and there the
            // JavaScript throws.
            let face = nearest?;
            return Some(Way {
                x: -face.nx,
                y: 0.0,
                z: -face.nz,
            });
        }
        None
    }
}

/// The row or column of the index a coordinate falls in.
fn cell(v: f64) -> f64 {
    (v / CELL).floor()
}
