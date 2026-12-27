//! Where a bot goes and why: `chooseGoal` of `server/bots.js` and what it calls.

use std::fmt;

use crate::js;
use crate::rng::Rng;
use crate::rules::{FlagState, rules};
use crate::team::Team;

use super::brain::{Brain, Scene, Trails};
use super::place::{Point, gap, heading, wrap};
use super::policy::Play;
use super::sight::line_clear;
use super::style::Job;
use super::tactics::Move;
use super::world::{Driver, DriverId, Flag, World};

/// How long a hunter stays on one enemy, in milliseconds.
const MARK_MS: f64 = 35_000.0;
/// A team's sighting older than this is no trail to follow, in milliseconds.
const TRAIL_MS: f64 = 8000.0;
/// A fight that has lasted this long is boring, for [`BORED_MS`], unless it matters.
const FIGHT_MS: f64 = 6000.0;
/// See [`FIGHT_MS`].
const BORED_MS: f64 = 4000.0;

/// Why a bot is going where it goes: `goalKey`.
///
/// The JavaScript keeps a string, compares it to see whether the errand changed and asks
/// what it starts with. Written out with `{}`, a purpose is that string.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Purpose {
    /// Nothing decided yet: the empty key.
    None,
    /// `home`: carrying the flag to the base.
    Home,
    /// `ret`: fetching the home flag from where it lies.
    Return,
    /// `wait` and when the patrol point changes: holding the enemy flag until its own is
    /// back.
    Wait(f64),
    /// `wait` alone: a super user's Chaser, which is after one kart for good and never
    /// gives up and respawns.
    Dog,
    /// `cut` and the place, rounded: heading the flag thief off.
    Cut(f64, f64),
    /// `chase` and whom: straight after the flag thief.
    Chase(DriverId),
    /// `esc` and whom: riding beside the teammate with the flag.
    Escort(DriverId),
    /// `kill` and whom: the mark is in view.
    Kill(DriverId),
    /// `track` and whom: to where the team last saw the mark.
    Track(DriverId),
    /// `att` and the state of the enemy flag: going for it.
    Attack(FlagState),
    /// `mid`: nothing to hunt, so to the middle of the arena.
    Mid,
    /// `hold` and until when: to a hideout.
    Hold(f64),
    /// `pat` and when the patrol point changes: patrolling around the base.
    Patrol(f64),
    /// `box` and which: picking up a loot box on the way.
    Loot(usize),
    /// `ram` and whom: running over someone frozen.
    Ram(DriverId),
    /// `hunt` and whom: a fight.
    Hunt(DriverId),
}

impl fmt::Display for Purpose {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let n = js::to_string;
        match *self {
            Purpose::None => Ok(()),
            Purpose::Home => f.write_str("home"),
            Purpose::Return => f.write_str("ret"),
            Purpose::Wait(until) => write!(f, "wait{}", n(until)),
            Purpose::Dog => f.write_str("wait"),
            Purpose::Cut(x, z) => write!(f, "cut{},{}", n(x), n(z)),
            Purpose::Chase(id) => write!(f, "chase{id}"),
            Purpose::Escort(id) => write!(f, "esc{id}"),
            Purpose::Kill(id) => write!(f, "kill{id}"),
            Purpose::Track(id) => write!(f, "track{id}"),
            Purpose::Attack(state) => write!(f, "att{}", flag_state_name(state)),
            Purpose::Mid => f.write_str("mid"),
            Purpose::Hold(until) => write!(f, "hold{}", n(until)),
            Purpose::Patrol(until) => write!(f, "pat{}", n(until)),
            Purpose::Loot(index) => write!(f, "box{index}"),
            Purpose::Ram(id) => write!(f, "ram{id}"),
            Purpose::Hunt(id) => write!(f, "hunt{id}"),
        }
    }
}

/// A flag state as `shared/ctf.js` spells it.
const fn flag_state_name(state: FlagState) -> &'static str {
    match state {
        FlagState::Home => "home",
        FlagState::Carried => "carried",
        FlagState::Dropped => "dropped",
        FlagState::Returning => "returning",
        FlagState::Resetting => "resetting",
    }
}

/// The place a bot is going to: `goal`.
///
/// The JavaScript keeps the object itself, so a flag that moves is followed. Here a goal
/// names the thing, and [`Goal::resolve`] looks up where it is now.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Goal {
    /// A fixed place: a base, a waypoint, a patrol point, where an enemy was seen.
    Place(Point),
    /// A team's flag, wherever it is.
    Flag(Team),
    /// A loot box, by its place in `game.boxes`.
    Loot(usize),
    /// One of the team's hideouts, by its place in the list.
    Hideout(usize),
}

impl Goal {
    /// Where the goal is now, and for a hideout the heading to park at.
    pub fn resolve<W: World>(self, scene: &Scene<W>) -> Option<(Point, Option<f64>)> {
        match self {
            Goal::Place(at) => Some((at, None)),
            Goal::Flag(team) => Some((Point::from(&scene.world.flag(team)), None)),
            Goal::Loot(index) => {
                let found = scene.world.boxes().nth(index)?;
                Some((Point::from(&found), None))
            }
            Goal::Hideout(index) => {
                let spot = scene.nav.hideouts(scene.me.team).get(index)?;
                Some((Point::from(spot), Some(spot.face)))
            }
        }
    }
}

/// What a bot settles on: a place to go or a kart to follow, and why.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Errand {
    goal: Option<Goal>,
    chase: Option<DriverId>,
    purpose: Purpose,
}

impl Errand {
    const fn to(goal: Goal, purpose: Purpose) -> Self {
        Errand {
            goal: Some(goal),
            chase: None,
            purpose,
        }
    }

    const fn after(id: DriverId, purpose: Purpose) -> Self {
        Errand {
            goal: None,
            chase: Some(id),
            purpose,
        }
    }
}

impl Brain {
    /// The enemy to deal with first: `pickTarget(now)`. The closest in front, with a
    /// preference for flag carriers, the mark, whoever it is already chasing and whoever
    /// shot it last.
    pub(super) fn pick_target<'a, W: World>(&self, scene: &Scene<'a, W>) -> Option<Driver<'a>> {
        let (p, k, now) = (scene.me, scene.me.kart, scene.now);
        let (mut best, mut lowest) = (None, f64::INFINITY);
        for e in self.enemies(scene) {
            let off = wrap(heading(k, e.kart) - k.yaw).abs();
            let mut score = gap(e.kart, k) + off * 8.0;
            if e.carrying {
                score -= 30.0;
            }
            if Some(e.id) == self.chase {
                score -= 10.0;
            }
            if Some(e.id) == self.mark {
                score -= 40.0;
            }
            if Some(e.id) == self.temper.rival {
                score -= 16.0;
            }
            if Some(e.id) == p.last_attacker {
                score -= 8.0;
            }
            if self.skill.tactics {
                score += e.hp * 0.12;
                if e.frozen_until > now {
                    score -= 25.0;
                }
                if e.shield_until > now {
                    score += 60.0;
                }
            }
            if score < lowest {
                (lowest, best) = (score, Some(e));
            }
        }
        best
    }

    /// A hunter settles on one enemy: whoever killed it last, or else the biggest threat.
    /// `pickMark(now)`. Draws once for each enemy when it chooses anew.
    pub(super) fn pick_mark<'a, W: World>(
        &mut self,
        scene: &Scene<'a, W>,
        rng: &mut Rng,
    ) -> Option<Driver<'a>> {
        let (p, now) = (scene.me, scene.now);
        let foes: Vec<Driver> = (scene.world.drivers())
            .filter(|e| e.team != p.team)
            .collect();
        let killer = (p.deaths > self.deaths_at)
            .then(|| foes.iter().find(|e| Some(e.id) == p.killed_by))
            .flatten();
        if let Some(killer) = killer {
            self.mark = Some(killer.id);
            self.mark_until = now + MARK_MS;
        } else if p.kills > self.kills_at
            || now > self.mark_until
            || !foes.iter().any(|e| Some(e.id) == self.mark)
        {
            let mut worst: Option<(f64, DriverId)> = None;
            for e in &foes {
                let carrying = if e.carrying { 10.0 } else { 0.0 };
                let threat = f64::from(e.kills)
                    + f64::from(e.captures) * 3.0
                    + carrying
                    + rng.random() * 5.0;
                if worst.is_none_or(|(most, _)| threat > most) {
                    worst = Some((threat, e.id));
                }
            }
            self.mark = worst.map(|(_, id)| id);
            self.mark_until = now + MARK_MS;
        }
        self.kills_at = p.kills;
        self.deaths_at = p.deaths;
        scene.world.driver(self.mark?)
    }

    /// Holds a hiding place for a while, then moves to another before the enemy learns
    /// it: `lieInWait(now, home)`. `home` asks for one that guards the flag. Nothing when
    /// every spot is taken.
    fn lie_in_wait<W: World>(
        &mut self,
        scene: &Scene<W>,
        home: bool,
        rng: &mut Rng,
    ) -> Option<usize> {
        let spots = scene.nav.hideouts(scene.me.team);
        if self.play.is_some() {
            // Rotate through different firing positions. Prefer a short route
            // to a sight line on an approaching driver over a static perch.
            let held = self.spot.filter(|&i| {
                scene.now < self.spot_until
                    && (!home || spots[i].home)
                    && gap(scene.me.kart, &spots[i]) > 5.0
            });
            if held.is_some() {
                return held;
            }
            let enemies = self.enemies(scene);
            let mut best = f64::NEG_INFINITY;
            let mut next = None;
            for (i, spot) in spots.iter().enumerate() {
                if (home && !spot.home)
                    || self.spot == Some(i)
                    || scene.world.drivers().any(|m| {
                        m.alive && scene.teammate_bot(&m).is_some_and(|b| b.spot == Some(i))
                    })
                {
                    continue;
                }
                let at = Point::from(spot);
                let travel = scene.nav.travel(scene.me.kart.into(), at);
                let angle = enemies.iter().any(|e| {
                    gap(spot, e.kart) < 50.0
                        && super::clear_shot(scene.nav.arena(), at, e.kart.into())
                });
                let score = spot.score + if angle { 10.0 } else { 0.0 } + rng.random() * 3.0
                    - travel * 0.08;
                if score > best {
                    next = Some(i);
                    best = score;
                }
            }
            self.spot = next;
            self.spot_until = scene.now + 6_000.0;
            return next;
        }
        let held = self.spot.and_then(|index| spots.get(index));
        let stay = held.is_some_and(|spot| scene.now <= self.spot_until && (!home || spot.home));
        if stay {
            return self.spot;
        }
        let taken: Vec<usize> = (scene.world.drivers())
            .filter_map(|m| scene.teammate_bot(&m)?.spot)
            .collect();
        let all: Vec<usize> = (0..spots.len())
            .filter(|&i| Some(i) != self.spot && !taken.contains(&i) && (!home || spots[i].home))
            .collect();
        if all.is_empty() {
            return None;
        }
        let spot = all[rng.below(all.len().min(if home { 5 } else { 10 }))];
        self.spot = Some(spot);
        let drive = scene
            .nav
            .travel(scene.me.kart.into(), Point::from(&spots[spot]));
        self.spot_until = scene.now
            + 9000.0
            + rng.random() * 9000.0
            + (drive / rules().physics.max_speed) * 1500.0;
        self.spot
    }

    /// Heads for the point on the carrier's way home that this kart reaches first:
    /// `intercept(c)`. Nothing when the carrier is close enough to chase.
    fn intercept<W: World>(&self, scene: &Scene<W>, c: &Driver) -> Option<Point> {
        let (nav, k) = (scene.nav, Point::from(scene.me.kart));
        if self.pursue_thief || !self.skill.tactics || gap(c.kart, &k) < 25.0 {
            return None;
        }
        let home = Point::from(&nav.arena().flag_bases[c.team]);
        let from = nav.closest(c.kart.into());
        let route = nav.find_path(from, nav.closest(home), None, None);
        let first = (route.into_iter())
            .find(|&node| nav.travel(k, nav.points()[node]) < nav.route(from, node) * 0.9);
        Some(first.map_or(home, |node| nav.points()[node]))
    }

    /// Somewhere to drive to around a centre, changed every few seconds:
    /// `patrolPoint(now, centre, spread)`.
    fn patrol_point<W: World>(
        &mut self,
        scene: &Scene<W>,
        centre: Point,
        spread: f64,
        rng: &mut Rng,
    ) -> Point {
        let surfaces = &scene.nav.arena().surfaces;
        let keep = self.patrol.filter(|patrol| {
            let strayed = gap(patrol, &centre) > 45.0;
            scene.now <= self.patrol_until
                && !strayed
                && (self.play.is_none() || gap(patrol, scene.me.kart) > 5.0)
        });
        if let Some(patrol) = keep {
            return patrol;
        }
        for _ in 0..12 {
            let a = rng.random() * 2.0 * std::f64::consts::PI;
            let r = 6.0 + rng.random() * spread;
            let (x, z) = (centre.x + js::sin(a) * r, centre.z + js::cos(a) * r);
            let y = surfaces.ground_at(x, z, centre.y);
            if y > centre.y - 3.0 && !surfaces.blocked(x, z, y, None) {
                self.patrol = Some(Point { x, y, z });
                break;
            }
        }
        let patrol = *self.patrol.get_or_insert(centre);
        self.patrol_until = scene.now + 2500.0 + rng.random() * 3000.0;
        patrol
    }

    /// What to do with the enemy flag in hand: take it home, or stay alive until that is
    /// possible.
    fn carry<W: World>(&mut self, scene: &Scene<W>, mine: &Flag, rng: &mut Rng) -> Errand {
        let (nav, p) = (scene.nav, scene.me);
        let k = Point::from(p.kart);
        let base = Point::from(&nav.arena().flag_bases[p.team]);
        if mine.safe() || !self.skill.tactics {
            return Errand::to(Goal::Place(base), Purpose::Home);
        }
        if mine.state == FlagState::Dropped && nav.travel(k, mine.into()) < 60.0 {
            return Errand::to(Goal::Flag(p.team), Purpose::Return);
        }
        // Cannot score yet: stay on the move near the spawn instead of parking on the
        // flag ring.
        let goal = if nav.travel(k, base) > 50.0 {
            base
        } else if self.play == Some(Play::Rush) {
            // Minimize the dash to score. Other plays trade that distance
            // for more space to dodge, or a surveyed position behind cover.
            self.patrol_point(scene, base, 9.0, rng)
        } else if self.play == Some(Play::Cover) {
            let spot = self.lie_in_wait(scene, true, rng);
            let centre = spot.map_or(base, |i| Point::from(&nav.hideouts(p.team)[i]));
            self.patrol_point(scene, centre, 5.0, rng)
        } else {
            let spawn = nav.arena().spawns[p.team].first().map_or(base, Point::from);
            self.patrol_point(scene, spawn, 14.0, rng)
        };
        Errand::to(Goal::Place(goal), Purpose::Wait(self.patrol_until))
    }

    /// What a hunter does: after its mark if it can see it, else to where the team last
    /// saw it, else for the flag or to the middle.
    fn stalk<W: World>(
        &mut self,
        scene: &Scene<W>,
        trails: &Trails,
        theirs: &Flag,
        rng: &mut Rng,
    ) -> Errand {
        let (p, k) = (scene.me, Point::from(scene.me.kart));
        let mark = self.pick_mark(scene, rng).filter(|mark| mark.alive);
        if let Some(mark) = mark {
            let in_view = || self.enemies(scene).iter().any(|e| e.id == mark.id);
            if self.armed(&p) && in_view() {
                return Errand::after(mark.id, Purpose::Kill(mark.id));
            }
            let trail = trails.get(&mark.id);
            if let Some(trail) = trail
                .filter(|trail| scene.now - trail.seen_at < TRAIL_MS && gap(&trail.at, &k) > 6.0)
            {
                return Errand::to(Goal::Place(trail.at), Purpose::Track(mark.id));
            }
        }
        if theirs.state != FlagState::Carried {
            return Errand::to(Goal::Flag(p.team.other()), Purpose::Attack(theirs.state));
        }
        let middle = scene.nav.closest(Point {
            x: 0.0,
            y: k.y,
            z: 0.0,
        });
        Errand::to(Goal::Place(scene.nav.points()[middle]), Purpose::Mid)
    }

    /// What to do without a flag in hand, before loot and fights are considered. Flags
    /// within reach matter more than the assigned job.
    fn errand<W: World>(
        &mut self,
        scene: &Scene<W>,
        trails: &Trails,
        (mine, theirs): (&Flag, &Flag),
        rng: &mut Rng,
    ) -> Errand {
        let (world, nav, p) = (scene.world, scene.nav, scene.me);
        let k = Point::from(p.kart);
        let carrier = |flag: &Flag| {
            (flag.state == FlagState::Carried)
                .then(|| world.driver(flag.carrier?))
                .flatten()
        };
        let (holder, friend) = (carrier(mine), carrier(theirs));

        if mine.state == FlagState::Dropped
            && (self.job == Job::Return || nav.travel(k, mine.into()) < 30.0)
        {
            return Errand::to(Goal::Flag(p.team), Purpose::Return);
        }
        if let Some(holder) =
            holder.filter(|holder| self.job == Job::Hunt || gap(&k, holder.kart) < 35.0)
        {
            return match self.intercept(scene, &holder) {
                Some(at) => {
                    let purpose = Purpose::Cut(js::round(at.x), js::round(at.z));
                    Errand::to(Goal::Place(at), purpose)
                }
                None => Errand::after(holder.id, Purpose::Chase(holder.id)),
            };
        }
        if let Some(friend) = friend
            .filter(|friend| friend.id != p.id && matches!(self.job, Job::Escort | Job::Attack))
        {
            // Ride beside the carrier, and clear the way home when well ahead.
            return Errand::after(friend.id, Purpose::Escort(friend.id));
        }
        if self.play.is_some() && self.job == Job::Defend && mine.safe() {
            // A teammate's recent sighting near home takes priority over patrol.
            let home = Point::from(&nav.arena().flag_bases[p.team]);
            let threat = world
                .drivers()
                .filter_map(|e| Some((e.id, trails.get(&e.id)?)))
                .filter(|(_, t)| scene.now - t.seen_at < 1_500.0 && gap(&home, &t.at) < 50.0)
                .min_by(|(_, a), (_, b)| gap(&home, &a.at).total_cmp(&gap(&home, &b.at)));
            if let Some((id, trail)) = threat {
                return Errand::to(Goal::Place(trail.at), Purpose::Track(id));
            }
        }
        let enemy_flag_taken = theirs.state == FlagState::Carried;
        if self.job == Job::Kill
            || (self.play.is_none() && self.style.free() == Job::Kill && enemy_flag_taken)
        {
            return self.stalk(scene, trails, theirs, rng);
        }
        if matches!(self.job, Job::Defend | Job::Camp) || enemy_flag_taken {
            let spot = self.lie_in_wait(scene, self.job != Job::Camp, rng);
            return match spot {
                Some(spot) if self.play.is_some() => {
                    let at = Point::from(&nav.hideouts(p.team)[spot]);
                    Errand::to(Goal::Place(at), Purpose::Patrol(self.spot_until))
                }
                Some(spot) => Errand::to(Goal::Hideout(spot), Purpose::Hold(self.spot_until)),
                None => {
                    // The key is made before the patrol point, so it names the old one.
                    let purpose = Purpose::Patrol(self.patrol_until);
                    let base = Point::from(&nav.arena().flag_bases[p.team]);
                    Errand::to(
                        Goal::Place(self.patrol_point(scene, base, 18.0, rng)),
                        purpose,
                    )
                }
            };
        }
        Errand::to(Goal::Flag(p.team.other()), Purpose::Attack(theirs.state))
    }

    /// Arms up on the way when the detour is short: the loot box worth going for, if
    /// there is one. Teammates do not race for the same box.
    fn loot_on_the_way<W: World>(&self, scene: &Scene<W>, errand: &Errand) -> Option<usize> {
        let (world, nav, p) = (scene.world, scene.nav, scene.me);
        let k = Point::from(p.kart);
        // The JavaScript would throw for an errand with neither a place nor a kart.
        let to = match errand.goal {
            Some(goal) => goal.resolve(scene)?.0,
            None => Point::from(world.driver(errand.chase?)?.kart),
        };
        let direct = nav.travel(k, to);
        let taken = |i: usize| {
            (world.drivers()).any(|m| {
                m.alive && (scene.teammate_bot(&m)).is_some_and(|mate| mate.loot == Some(i))
            })
        };
        let keen = if self.job == Job::Defend { 1.6 } else { 1.0 };
        let preference = if self.play.is_some() {
            1.0
        } else {
            self.style.box_detour()
        };
        let mut best = self.skill.box_detour * preference * keen;
        if self.play.is_some() {
            best = best.min(match (self.play, self.job) {
                (_, Job::Escort | Job::Hunt) => 12.0,
                (Some(Play::Rush), _) => 6.0,
                (_, Job::Attack) => 16.0,
                _ => 32.0,
            });
        }
        let mut pick = None;
        for (i, b) in world.boxes().enumerate() {
            if !b.active || gap(&b, &k) > 60.0 {
                continue;
            }
            let at = Point::from(&b);
            let extra = nav.travel(k, at) + nav.travel(at, to) - direct;
            // Asked last, because it takes a walk through the whole team.
            if extra < best && !taken(i) {
                (best, pick) = (extra, Some(i));
            }
        }
        pick
    }

    /// Whether to drop the errand for a fight with the enemy at hand: someone frozen to
    /// run over, or someone in reach while armed.
    fn pick_fight<W: World>(&mut self, scene: &Scene<W>) -> Option<Errand> {
        let (p, k, now) = (scene.me, scene.me.kart, scene.now);
        let foe = self.pick_target(scene)?;
        let d = gap(foe.kart, k);
        let near = (foe.kart.y - k.y).abs() < 3.0
            && line_clear(scene.nav.arena(), k.x, k.y, k.z, foe.kart.x, foe.kart.z);
        let frozen = self.skill.tactics
            && foe.frozen_until - now > (d / rules().physics.max_speed) * 1000.0
            && foe.shield_until <= now;
        let marked = Some(foe.id) == self.mark && self.style.reckless();
        let eager = if self.job == Job::Attack { 24.0 } else { 38.0 };
        let preference = if self.play.is_some() {
            1.0
        } else {
            self.style.reach()
        };
        let reach = eager * self.nerve * preference * self.temper.aggression();
        if self.play.is_some() && !foe.carrying {
            let leash = match self.job {
                Job::Attack if self.play == Some(Play::Rush) => 8.0,
                Job::Attack | Job::Escort => 18.0,
                _ => 40.0,
            };
            if d > leash {
                return None;
            }
        }
        if frozen && near && d < 40.0 {
            return Some(Errand::after(foe.id, Purpose::Ram(foe.id)));
        }
        if self.armed(&p) && near && (d < reach || foe.carrying) && now > self.bored_until {
            if self.fight_since == 0.0 {
                self.fight_since = now;
            }
            // Do not circle one kart forever while there is a job to do.
            if now - self.fight_since > FIGHT_MS && !foe.carrying && !marked {
                self.bored_until = now + BORED_MS;
                self.fight_since = 0.0;
                return None;
            }
            return Some(Errand::after(foe.id, Purpose::Hunt(foe.id)));
        }
        if now > self.bored_until {
            self.fight_since = 0.0;
        }
        None
    }

    /// Some kills are worth dying for: a marked enemy, or the thief about to get home
    /// with the flag.
    fn worth_dying_for<W: World>(&self, scene: &Scene<W>, chase: Option<DriverId>) -> bool {
        let Some(prey) = chase.and_then(|id| scene.world.driver(id)) else {
            return false;
        };
        let home = Point::from(&scene.nav.arena().flag_bases[prey.team]);
        prey.team != scene.me.team
            && ((self.style.reckless() && Some(prey.id) == self.mark)
                || (prey.carrying && scene.nav.travel(prey.kart.into(), home) < 70.0))
    }

    /// Decides where to go: `chooseGoal(now)`.
    pub(super) fn choose_goal<W: World>(
        &mut self,
        scene: &Scene<W>,
        trails: &Trails,
        rng: &mut Rng,
    ) {
        let p = scene.me;
        // A Chaser's own `chooseGoal`: after its owner, whatever happens.
        if let Some(owner) = self.chaser {
            self.chase = Some(owner);
            self.purpose = Purpose::Dog;
            return;
        }
        let mine = scene.world.flag(p.team);
        let theirs = scene.world.flag(p.team.other());
        self.loot = None;

        let mut errand = if p.carrying {
            self.carry(scene, &mine, rng)
        } else {
            self.errand(scene, trails, (&mine, &theirs), rng)
        };
        if !p.carrying {
            let urgent = matches!(errand.purpose, Purpose::Return | Purpose::Chase(_))
                || (theirs.state == FlagState::Dropped && gap(p.kart, &theirs) < 30.0);
            // An unarmed chaser needs a weapon to stop the thief. Let one
            // take a nearby box unless the thief is within ramming distance.
            let arm = matches!(self.play, Some(Play::Rush | Play::Flank))
                && matches!(errand.purpose, Purpose::Chase(_))
                && gap(p.kart, &mine) > 12.0;
            let taking = self.play.is_some()
                && matches!(errand.purpose, Purpose::Attack(_))
                && gap(p.kart, &theirs) < 25.0;
            if p.weapon.is_none() && !taking && (!urgent || arm) {
                self.loot = self.loot_on_the_way(scene, &errand);
                if let Some(index) = self.loot {
                    errand = Errand::to(Goal::Loot(index), Purpose::Loot(index));
                }
            }
            let committed = self.play.is_some()
                && (urgent || taking || matches!(errand.purpose, Purpose::Cut(..)));
            let decision = &self.decision;
            let trade = decision.trade.filter(|&(i, w)| {
                decision.action == Move::Trade
                    && p.weapon == Some(w)
                    && scene.world.boxes().nth(i).is_some_and(|b| b.active)
            });
            let engage = decision.opponent.filter(|&id| {
                decision.action == Move::Engage
                    && p.weapon.is_some()
                    && self.enemies(scene).iter().any(|e| e.id == id)
            });
            if let Some((i, _)) = trade.filter(|_| !taking && errand.purpose != Purpose::Return) {
                self.loot = Some(i);
                errand = Errand::to(Goal::Loot(i), Purpose::Loot(i));
            } else if let Some(id) = engage.filter(|_| !committed) {
                self.loot = None;
                errand = Errand::after(id, Purpose::Hunt(id));
            } else if errand.purpose != Purpose::Return
                && !committed
                && !matches!(decision.action, Move::Dodge | Move::Evade)
            {
                errand = self.pick_fight(scene).unwrap_or(errand);
            }
        }

        if let Some(at) = self.decision.cover {
            errand = Errand::to(
                Goal::Place(at),
                Purpose::Cut(js::round(at.x), js::round(at.z)),
            );
        }
        self.reckless = self.worth_dying_for(scene, errand.chase);
        self.chase = errand.chase;
        self.goal = errand.goal;
        if errand.purpose != self.purpose {
            self.purpose = errand.purpose;
            self.repath_in = 0.0;
            self.look_in = 0.0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_purpose_is_written_as_the_javascript_key() {
        for (purpose, key) in [
            (Purpose::None, ""),
            (Purpose::Home, "home"),
            (Purpose::Cut(-0.0, 12.0), "cut0,12"),
            (Purpose::Attack(FlagState::Dropped), "attdropped"),
            (Purpose::Hold(1_000_500.25), "hold1000500.25"),
            (Purpose::Loot(3), "box3"),
            (Purpose::Escort(7), "esc7"),
        ] {
            assert_eq!(purpose.to_string(), key);
        }
    }
}
