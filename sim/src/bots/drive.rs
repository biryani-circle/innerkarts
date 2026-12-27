//! Getting there: the driving half of `BotBrain` in `server/bots.js`. Routes over the
//! waypoints, the line along them, the swerves around danger, and the hands on the wheel.

use crate::js;
use crate::physics::Input;
use crate::rules::{Weapon, rules};

use super::brain::{Brain, Scene, Target};
use super::goal::{Goal, Purpose};
use super::place::{Point, clamp, gap, heading, or_one, wrap};
use super::policy::Play;
use super::sight::line_clear;
use super::tactics::Move;
use super::world::{Driver, Hazard, World, Zone};

/// Seconds between two looks at whether the goal can be driven to in a straight line.
const LOOK_EVERY: f64 = 0.2;
/// Seconds between two plans of the route.
const REPATH_EVERY: f64 = 1.2;
/// A kart on a road keeps to it unless starting over is this much shorter.
const TURN_BACK: f64 = 8.0;
/// The deepest step down ahead that is no reason to brake.
const LEDGE: f64 = 1.5;
/// Seconds of pushing without moving before backing out, and seconds of backing out.
const STUCK_AFTER: f64 = 1.0;
/// See [`STUCK_AFTER`].
const REVERSE_FOR: f64 = 0.8;

/// A stretch of road between two waypoints.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Segment {
    from: usize,
    to: usize,
}

impl Brain {
    /// The drive toward a target: the second half of `update`, from the line of sight on.
    pub(super) fn drive<W: World>(
        &mut self,
        scene: &Scene<W>,
        target: &Target,
        distance: f64,
        dt: f64,
    ) -> Input {
        let (k, gp) = (scene.me.kart, target.at);
        self.look_in -= dt;
        if self.look_in <= 0.0 {
            self.look_in = LOOK_EVERY;
            self.direct = distance < 50.0
                && (gp.y - k.y).abs() < 2.5
                && line_clear(scene.nav.arena(), k.x, k.y, k.z, gp.x, gp.z);
        }

        self.corner_slow = false;
        let aim = if self.direct || distance < 3.0 {
            self.straight_at(scene, target, distance)
        } else {
            self.repath_in -= dt;
            if self.repath_in <= 0.0 || self.at >= self.path.len() {
                self.repath_in = REPATH_EVERY;
                self.plan_route(scene, gp);
            }
            self.pursue(scene, gp)
        };
        // The learned action can spend speed to turn the nose. The ordinary
        // hazard and cliff checks still have priority over the shot.
        let track = self.decision.focus.as_ref().filter(|_| {
            matches!(self.decision.action, Move::Sight | Move::Wait)
                && scene.me.weapon.is_some()
                && !scene.me.carrying
        });
        let aim = track.map_or(aim, |e| {
            let t = self.intercept_time(k, e, scene.me.weapon, gap(k, e));
            (e.x + t * e.vx, e.z + t * e.vz)
        });
        let tracking = track.is_some();
        let (tx, tz) = self.avoid(scene, aim);

        let mut input = self.steer_to(scene, tx, tz, dt, distance);
        if tracking && !self.careful && (tx, tz) == aim {
            let off = wrap(js::atan2(tx - k.x, tz - k.z) - k.yaw);
            input.throttle = if k.speed > 5.0 {
                -0.7
            } else if off.abs() > 0.09 {
                0.32
            } else {
                0.0
            };
        }
        if input.throttle > 0.0 {
            input.throttle = js::min(input.throttle, self.skill.pace);
        }
        let slew = self.skill.slew * dt;
        self.wheel += clamp(input.steer - self.wheel, -slew, slew);
        if !self.careful {
            input.steer = self.wheel;
        }
        input
    }

    /// Where to steer when nothing is in the way: at the target, ahead of it if it moves.
    fn straight_at<W: World>(
        &self,
        scene: &Scene<W>,
        target: &Target,
        distance: f64,
    ) -> (f64, f64) {
        let (mut tx, mut tz) = (target.at.x, target.at.z);
        if let Some(kart) = target.kart {
            let t = self.intercept_time(scene.me.kart, kart, scene.me.weapon, distance);
            tx += kart.vx * t;
            tz += kart.vz * t;
            // An escort drives alongside so it does not shove the carrier.
            if matches!(self.purpose, Purpose::Escort(_)) && distance < 12.0 {
                let side = if self.play.is_some() {
                    self.wing * 5.0
                } else if scene.me.id % 2 == 1 {
                    5.0
                } else {
                    -5.0
                };
                if self.play.is_some() {
                    let x = kart.x + js::sin(kart.yaw) * 8.0 + js::cos(kart.yaw) * side;
                    let z = kart.z + js::cos(kart.yaw) * 8.0 - js::sin(kart.yaw) * side;
                    let k = scene.me.kart;
                    if line_clear(scene.nav.arena(), k.x, k.y, k.z, x, z) {
                        return (x, z);
                    }
                    return (kart.x, kart.z);
                }
                tx += js::sin(kart.yaw) * 6.0 + js::cos(kart.yaw) * side;
                tz += js::cos(kart.yaw) * 6.0 - js::sin(kart.yaw) * side;
            }
        }
        (tx, tz)
    }

    /// Plans the route to a point: the inside of the `repathT` block of `update`.
    fn plan_route<W: World>(&mut self, scene: &Scene<W>, gp: Point) {
        let (nav, p) = (scene.nav, scene.me);
        let (k, points) = (Point::from(p.kart), nav.points());
        let start = nav.nearest_waypoint(k, true);
        let end = nav.nearest_waypoint(gp, false);
        let lane = if p.carrying { None } else { self.lane };
        let danger = self.danger(scene);
        let danger = danger.as_deref();
        // Part way along a road, carry on unless turning back is really shorter.
        // Starting over from the closest point would swing the kart round every time.
        let carry_on = self.segment(scene).filter(|on| {
            gap(&k, &points[on.to]) + nav.route(on.to, end)
                <= gap(&k, &points[start]) + nav.route(start, end) + TURN_BACK
        });
        match carry_on {
            Some(on) => {
                self.path = vec![on.from];
                self.path.extend(nav.find_path(on.to, end, lane, danger));
                self.at = 1;
            }
            None => {
                self.path = nav.find_path(start, end, lane, danger);
                self.at = 0;
                self.set_off = Some((k.x, k.z));
            }
        }
        // Skip nodes behind us if a later one is directly reachable.
        while let Some(&next) = self.path.get(self.at + 1) {
            let w = points[next];
            if !line_clear(nav.arena(), k.x, k.y, k.z, w.x, w.z) {
                break;
            }
            self.at += 1;
            self.set_off = Some((k.x, k.z));
        }
    }

    /// Sits still in a hiding place: `park(face, now)`. A kart cannot turn on the spot,
    /// so it shuffles back and forth to face the road.
    pub(super) fn park<W: World>(&mut self, scene: &Scene<W>, face: f64) -> Input {
        let k = scene.me.kart;
        let diff = wrap(face - k.yaw);
        self.wheel = 0.0;
        if diff.abs() > 0.3 {
            self.shuffle = true;
        }
        if diff.abs() < 0.1 {
            self.shuffle = false;
        }
        if !self.shuffle {
            return Input::STILL;
        }
        let way = if scene.now % 1400.0 < 700.0 {
            0.25
        } else {
            -0.25
        };
        let backing = if k.speed < 0.0 { -1.0 } else { 1.0 };
        Input {
            throttle: way,
            steer: clamp(-diff * 3.0, -1.0, 1.0) * backing,
        }
    }

    /// The road between two route points that this kart is driving along right now:
    /// `segment()`.
    fn segment<W: World>(&self, scene: &Scene<W>) -> Option<Segment> {
        let (k, points) = (scene.me.kart, scene.nav.points());
        let from = *self.path.get(self.at.checked_sub(1)?)?;
        let to = *self.path.get(self.at)?;
        let (a, b) = (points[from], points[to]);
        let length = or_one(gap(&a, &b));
        let along = ((k.x - a.x) * (b.x - a.x) + (k.z - a.z) * (b.z - a.z)) / length;
        let off = ((k.x - a.x) * (b.z - a.z) - (k.z - a.z) * (b.x - a.x)).abs() / length;
        let (low, high) = (js::min(a.y, b.y) - 2.0, js::max(a.y, b.y) + 2.0);
        (along > -2.0 && along < length && off < 7.0 && k.y > low && k.y < high)
            .then_some(Segment { from, to })
    }

    /// Extra route cost near known enemies and visible enemy mines: `danger(now)`, one
    /// number for each waypoint. Nothing for a bot that does not care.
    fn danger<W: World>(&self, scene: &Scene<W>) -> Option<Vec<f64>> {
        if self.chaser.is_some() || !self.skill.tactics || self.reckless {
            return None;
        }
        let (world, p) = (scene.world, scene.me);
        let fear = if p.carrying {
            3.0
        } else {
            0.8 * self.style.fear()
        };
        let fear = if self.play.is_some() {
            fear.max(0.45) / self.temper.aggression()
        } else {
            fear
        };
        let foes = self.enemies(scene);
        let theirs = |hazard: &Hazard| hazard.team != p.team;
        let traps: Vec<Hazard> = world.mines().filter(theirs).collect();
        let sentries: Vec<Hazard> = world.sentries().filter(theirs).collect();
        let strikes: Vec<Hazard> = world.strikes().filter(theirs).collect();
        let fires: Vec<Zone> = world.fires().filter(|f| f.team != p.team).collect();
        let weapons = &rules().weapons;
        let cost = |w: &Point| {
            let mut cost = 0.0;
            for e in &foes {
                cost += js::max(0.0, 24.0 - gap(e.kart, w)) * fear;
            }
            for s in &sentries {
                cost += js::max(0.0, weapons.sentry.range - gap(s, w));
            }
            for s in &strikes {
                if gap(s, w) < weapons.strike.radius {
                    cost += 60.0;
                }
            }
            for m in &traps {
                if gap(m, w) < 5.0 {
                    cost += 30.0;
                }
            }
            for f in &fires {
                if gap(f, w) < f.radius + 2.0 {
                    cost += 60.0;
                }
            }
            cost
        };
        Some(scene.nav.points().iter().map(cost).collect())
    }

    /// Bends the driving line around shots, mines and karts that kill on contact:
    /// `avoid(tx, tz, now)`.
    fn avoid<W: World>(&self, scene: &Scene<W>, (tx, tz): (f64, f64)) -> (f64, f64) {
        if self.chaser.is_some() || !self.skill.tactics {
            return (tx, tz);
        }
        let (world, arena, p, k, now) = (
            scene.world,
            scene.nav.arena(),
            scene.me,
            scene.me.kart,
            scene.now,
        );
        if p.shield_until > now || self.reckless {
            return (tx, tz);
        }
        let clear = |x: f64, z: f64| line_clear(arena, k.x, k.y, k.z, x, z);
        let d = or_one(js::hypot(tx - k.x, tz - k.z));
        let (dx, dz) = ((tx - k.x) / d, (tz - k.z) / d);
        // Under an airstrike or in a fire, get out by the shortest way.
        for s in world.strike_zones().chain(world.fires()) {
            let from = gap(&s, k);
            if s.team == p.team || from > s.radius + 2.0 {
                continue;
            }
            let away = or_one(from);
            let (x, z) = (
                k.x + (k.x - s.x) / away * 12.0,
                k.z + (k.z - s.z) / away * 12.0,
            );
            if clear(x, z) {
                return (x, z);
            }
        }
        let (mut side, mut push) = (0.0, 0.0);
        for r in world.shots() {
            // Only a shot this driver has spotted by now.
            if !self
                .judged
                .get(&r.id)
                .is_some_and(|&spotted| spotted <= now)
            {
                continue;
            }
            let (rx, rz) = (k.x - r.x, k.z - r.z);
            let (vx, vz) = (r.vx - k.vx, r.vz - k.vz);
            let v2 = or_one(vx * vx + vz * vz);
            let t = (rx * vx + rz * vz) / v2;
            // `t` is when the shot passes closest, in seconds from now. Two tests, as the
            // JavaScript has them: a range would also turn away what is not a number.
            #[allow(clippy::manual_range_contains)]
            if t < 0.0 || t > 0.9 {
                continue;
            }
            let (mx, mz) = (rx - vx * t, rz - vz * t);
            if js::hypot(mx, mz) > 3.5 {
                continue;
            }
            side = if mx * dz - mz * dx >= 0.0 { 1.0 } else { -1.0 };
            push = 7.0;
        }
        for m in world.mines() {
            if m.team == p.team {
                continue;
            }
            let (rx, rz) = (m.x - k.x, m.z - k.z);
            let (ahead, across) = (rx * dx + rz * dz, rx * dz - rz * dx);
            #[allow(clippy::manual_range_contains)]
            if ahead < 0.0 || ahead > 16.0 || ahead > d + 2.0 || across.abs() > 3.4 {
                continue;
            }
            side = if across > 0.0 { -1.0 } else { 1.0 };
            push = 5.0;
        }
        let foes = self.enemies(scene);
        for e in &foes {
            let apart = gap(e.kart, k);
            if apart > 20.0 || !deadly(e, &p, now) {
                continue;
            }
            let (ax, az) = ((k.x - e.kart.x) / apart, (k.z - e.kart.z) / apart);
            let (fx, fz) = (k.x + (ax * 1.5 + dx) * 6.0, k.z + (az * 1.5 + dz) * 6.0);
            if clear(fx, fz) {
                return (fx, fz);
            }
        }
        // Keep moving down the route while leaving an opponent's firing line.
        // The same road tests below veto swerves into walls and off edges.
        if push == 0.0 && self.decision.action == Move::Dodge {
            let t = (self.decision.next - now) / super::tactics::INTERVAL;
            let offset = self
                .decision
                .focus
                .as_ref()
                .map_or(0., |foe| (foe.x - k.x) * dz - (foe.z - k.z) * dx);
            side = if (offset > 0.) == (t > 0.45) { -1. } else { 1. };
            push = 4.0;
        }
        // A chased carrier weaves to spoil the aim behind it.
        if push == 0.0 && p.carrying && foes.iter().any(|e| gap(e.kart, k) < 30.0) {
            side = if js::sin(now / 350.0 + f64::from(p.id)) > 0.0 {
                1.0
            } else {
                -1.0
            };
            push = 2.5;
        }
        if push == 0.0 {
            return (tx, tz);
        }
        let ahead = js::min(d, 9.0);
        for s in [side, -side] {
            let (x, z) = (
                k.x + dx * ahead + dz * s * push,
                k.z + dz * ahead - dx * s * push,
            );
            if clear(x, z) {
                return (x, z);
            }
            if push < 3.0 {
                break;
            }
        }
        (tx, tz)
    }

    /// Pure pursuit along the current stretch of the route, so bots hold the middle of
    /// the lane: `pursue(gp)`.
    fn pursue<W: World>(&mut self, scene: &Scene<W>, gp: Point) -> (f64, f64) {
        let (k, points) = (scene.me.kart, scene.nav.points());
        let sp = js::hypot(k.vx, k.vz);
        loop {
            let Some(&to) = self.path.get(self.at) else {
                return (gp.x, gp.z);
            };
            // Before the first waypoint the stretch starts where the kart set off. That
            // is always known by then: the fallback is only there instead of a panic.
            let (ax, az) = match self.at.checked_sub(1) {
                Some(before) => (points[self.path[before]].x, points[self.path[before]].z),
                None => self.set_off.unwrap_or((k.x, k.z)),
            };
            let b = points[to];
            let (sx, sz) = (b.x - ax, b.z - az);
            let length = or_one(js::hypot(sx, sz));
            let t = clamp(
                ((k.x - ax) * sx + (k.z - az) * sz) / (length * length),
                0.0,
                1.0,
            );
            if t > 1.0 - 2.5 / length || js::hypot(b.x - k.x, b.z - k.z) < 3.0 {
                self.at += 1;
                continue;
            }
            let look = match self.play {
                Some(Play::Rush) => 5.0 + sp * 0.19,
                Some(Play::Cover) if !scene.me.carrying => 4.0 + sp * 0.12,
                _ => 4.5 + sp * 0.14,
            };
            let remain = (1.0 - t) * length;
            let after = self.path.get(self.at + 1).map(|&next| points[next]);
            self.corner_slow = false;
            if let Some(after) = after.filter(|_| remain < 6.0 + sp * 0.52) {
                let turn = wrap(heading(&b, &after) - js::atan2(sx, sz)).abs();
                self.corner_slow = turn > 0.6 && sp > 11.0;
            }
            if look < remain {
                return (
                    ax + sx * t + (sx / length) * look,
                    az + sz * t + (sz / length) * look,
                );
            }
            let Some(after) = after else {
                return (b.x, b.z);
            };
            let (nx, nz) = (after.x - b.x, after.z - b.z);
            let next_length = or_one(js::hypot(nx, nz));
            let extra = js::min(look - remain, 3.0);
            return (
                b.x + (nx / next_length) * extra,
                b.z + (nz / next_length) * extra,
            );
        }
    }

    /// Whether the ground ahead disappears within the distance the kart needs to stop.
    /// A one-way drop on the route is driven off on purpose.
    fn cliff_ahead<W: World>(&self, scene: &Scene<W>, sp: f64, (vx, vz): (f64, f64)) -> bool {
        let (k, surfaces) = (scene.me.kart, &scene.nav.arena().surfaces);
        let stretch = self
            .at
            .checked_sub(1)
            .and_then(|before| Some((*self.path.get(before)?, *self.path.get(self.at)?)));
        let dropping =
            !self.direct && stretch.is_some_and(|(from, to)| scene.nav.is_drop(from, to));
        // Reserve room for both tire slip and the motor's stopping distance.
        let look = 1.5 + sp * 0.24 + sp * sp / 62.0;
        let mut y = k.y;
        let mut i = 1.0;
        while i <= look.ceil() {
            let g = surfaces.ground_at(k.x + vx * i, k.z + vz * i, y);
            if g == f64::NEG_INFINITY || (!dropping && g < y - LEDGE) {
                return true;
            }
            y = g;
            i += 1.0;
        }
        false
    }

    /// Whether there is ground to back onto for the length of a short reverse.
    fn room_behind<W: World>(&self, scene: &Scene<W>) -> bool {
        let (k, surfaces) = (scene.me.kart, &scene.nav.arena().surfaces);
        let clearance = 3.0 + js::max(0.0, -k.speed) * 0.25;
        let mut y = k.y;
        let mut i = 1.0;
        while i <= clearance.ceil() {
            let g = surfaces.ground_at(k.x - js::sin(k.yaw) * i, k.z - js::cos(k.yaw) * i, y);
            if g < y - LEDGE {
                return false;
            }
            y = g;
            i += 1.0;
        }
        true
    }

    /// The throttle and the wheel that take the kart toward a point:
    /// `steerTo(tx, tz, dt, goalDist)`.
    fn steer_to<W: World>(
        &mut self,
        scene: &Scene<W>,
        tx: f64,
        tz: f64,
        dt: f64,
        goal_dist: f64,
    ) -> Input {
        let k = scene.me.kart;
        // Edge and stuck recovery need the wheel immediately.
        self.careful = false;
        let diff = wrap(js::atan2(tx - k.x, tz - k.z) - k.yaw + self.wobble);
        let ad = diff.abs();
        let mut steer = clamp(-diff * 2.4, -1.0, 1.0);
        let mut throttle = 1.0;
        let sp = js::hypot(k.vx, k.vz);
        if ad > 1.3 {
            throttle = 0.35;
        } else if ad > 0.6 {
            throttle = if sp > 15.0 { 0.0 } else { 0.7 };
        }
        if self.corner_slow {
            throttle = js::min(throttle, if sp > 15.0 { -0.4 } else { 0.2 });
        }
        if self.play.is_none() && goal_dist < 5.0 && matches!(self.purpose, Purpose::Patrol(_)) {
            throttle = 0.0;
        }
        // A target inside the turning circle can only be orbited. Slow down until the
        // kart turns tightly enough.
        let (near, radius) = (js::hypot(tx - k.x, tz - k.z), sp / 2.34);
        if near < 2.0 * radius && ad > 0.35 {
            let (side, ahead) = (near * js::sin(diff).abs(), near * js::cos(diff));
            if js::hypot(side - radius, ahead) < radius - 1.0 {
                throttle = if sp > 9.0 {
                    -0.4
                } else {
                    js::min(throttle, 0.28)
                };
            }
        }
        // Roll up to a hiding place instead of overshooting it.
        let to_hideout = self.chase.is_none() && matches!(self.goal, Some(Goal::Hideout(_)));
        if to_hideout && sp > 4.0 + goal_dist * 1.1 {
            throttle = -0.3;
        }

        // Edge safety: brake if the ground ahead disappears.
        if k.grounded {
            let (vx, vz) = if sp > 1.0 {
                (k.vx / sp, k.vz / sp)
            } else {
                (js::sin(k.yaw), js::cos(k.yaw))
            };
            if self.cliff_ahead(scene, sp, (vx, vz)) {
                self.careful = true;
                let rolling_back = vx * js::sin(k.yaw) + vz * js::cos(k.yaw) < 0.0;
                if sp > 1.0 && k.speed < -1.0 && rolling_back {
                    self.reverse_for = 0.0;
                    return Input {
                        throttle: 1.0,
                        steer,
                    };
                }
                throttle = -0.38;
                // Reversing flips steering, so this swings the nose toward the target
                // (three-point turn). At speed, steer gently so the tires can still brake.
                let grip = if sp > 6.0 { 0.3 } else { 1.0 };
                let way = if k.speed > 0.5 { -1.0 } else { 1.0 };
                steer = clamp(way * diff * 4.0, -grip, grip);
                self.stuck_for = 0.0;
            }
        }

        // Wedged for a long time: full lock one way, in reverse where there is ground.
        if self.escape_for > 0.0 {
            self.escape_for -= dt;
            self.careful = true;
            let mut way = self.escape;
            if way.throttle < 0.0 && !self.room_behind(scene) {
                way.throttle = 1.0;
            }
            return way;
        }

        // Stuck recovery: a short, controlled reverse on a clear stretch, ramps included.
        if self.reverse_for > 0.0 {
            self.reverse_for -= dt;
            if !self.room_behind(scene) {
                self.reverse_for = 0.0;
            }
            if self.reverse_for > 0.0 {
                self.careful = true;
                return Input {
                    throttle: -0.45,
                    steer: -steer,
                };
            }
        }
        if throttle > 0.0 && sp < 1.5 && k.grounded {
            self.stuck_for += dt;
        } else {
            self.stuck_for = js::max(0.0, self.stuck_for - dt);
        }
        if self.stuck_for > STUCK_AFTER {
            self.stuck_for = 0.0;
            self.reverse_for = REVERSE_FOR;
        }
        Input { throttle, steer }
    }
}

/// Whether touching this enemy kills: it is spinning spikes or invincible, and this bot
/// has no shield of its own. `deadly(e, now)`.
fn deadly(e: &Driver, me: &Driver, now: f64) -> bool {
    matches!(e.running, Some(Weapon::Shield | Weapon::Orbit)) && me.shield_until <= now
}
