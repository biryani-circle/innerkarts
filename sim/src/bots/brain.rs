//! One bot's mind: `BotBrain` of `server/bots.js`. What it remembers from think to think,
//! what it notices, and the think itself.
//!
//! The rest of the class is in the modules beside this one: [`super::goal`] decides where
//! to go, [`super::drive`] how to get there and [`super::combat`] when to fire.

use std::collections::HashMap;

use crate::js;
use crate::kart::Kart;
use crate::physics::Input;
use crate::rng::Rng;
use crate::team::Team;

use super::goal::{Goal, Purpose};
use super::levels::Skill;
use super::mood::{Mood, Temper};
use super::nav::{Lane, Nav};
use super::place::{Point, gap, heading, wrap};
use super::policy::Play;
use super::sight::clear_shot;
use super::style::{Job, Style};
use super::world::{Act, Driver, DriverId, ShotId, Thought, World};

/// An enemy closer than this is noticed whichever way the bot faces.
const NOTICED_AT: f64 = 14.0;
/// How far to either side of its nose a bot sees, in radians.
const VIEW: f64 = 1.5;
/// An enemy out of view for this long has to be noticed afresh, in milliseconds.
const FORGOTTEN_MS: f64 = 2000.0;
/// An enemy not seen for this long is no longer reacted to, in milliseconds.
const STALE_MS: f64 = 900.0;
/// A shot further away than this is not worth judging yet.
const SHOT_WATCH: f64 = 45.0;
/// More remembered shots than this and the memory is wiped.
const SHOTS_REMEMBERED: usize = 40;
/// A kart that has not moved this far in [`WEDGED_MS`] gives up and respawns.
const WEDGED: f64 = 5.0;
/// See [`WEDGED`].
const WEDGED_MS: f64 = 9000.0;

/// When an enemy came into view and when it was last in view.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Seen {
    since: f64,
    last: f64,
}

/// Where a kart stood, and when it got there.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Stand {
    pub x: f64,
    pub z: f64,
    pub since: f64,
}

/// Where a team last saw an enemy: an entry of `game.plans[team].sight`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Trail {
    pub at: Point,
    pub seen_at: f64,
}

/// Where a team last saw each enemy. Every bot of the team writes to it and hunters read.
pub(super) type Trails = HashMap<DriverId, Trail>;

/// Everything a think looks at besides the brain itself.
pub(super) struct Scene<'a, W: World> {
    /// The match.
    pub world: &'a W,
    /// The arena's road map.
    pub nav: &'static Nav,
    /// The bot's own player: `this.p`.
    pub me: Driver<'a>,
    /// `Date.now()`.
    pub now: f64,
    /// The brains of every other bot. A driver without one is human.
    pub others: &'a HashMap<DriverId, Brain>,
}

impl<W: World> Scene<'_, W> {
    /// The brain of a driver, if it is another bot of this bot's team, alive or not. A
    /// super user's dummy is no teammate.
    pub fn teammate_bot(&self, m: &Driver) -> Option<&Brain> {
        (m.id != self.me.id && m.team == self.me.team && !self.world.is_dummy(m.id))
            .then(|| self.others.get(&m.id))
            .flatten()
    }
}

/// Where a bot is heading right now, as `goalPos()` gives it: a place, or a kart.
#[derive(Clone, Copy, Debug)]
pub(super) struct Target<'a> {
    /// Where it is.
    pub at: Point,
    /// The heading to park at, when it is a hideout: `gp.face`.
    pub face: Option<f64>,
    /// The kart, when it is one: its speed and heading are aimed ahead of.
    pub kart: Option<&'a Kart>,
}

/// One bot.
///
/// The fields are those of the JavaScript object. Like there, a respawn wipes most of
/// them (see [`super::Bots::respawn`]) and leaves the rest.
#[derive(Clone, Debug)]
pub struct Brain {
    /// `p.team`. A driver never changes sides.
    pub(super) team: Team,
    pub(super) skill: Skill,
    pub(super) style: Style,
    pub(super) job: Job,
    pub(super) play: Option<Play>,
    pub(super) temper: Temper,
    pub(super) decision: super::tactics::Decision,
    /// Which shoulder of the carrier to cover.
    pub(super) wing: f64,
    /// The closest hunter applies pressure while others intercept.
    pub(super) pursue_thief: bool,
    /// The one enemy a hunter is after. It survives dying.
    pub(super) mark: Option<DriverId>,
    /// When the hunter looks for a new mark: `markT`.
    pub(super) mark_until: f64,
    pub(super) kills_at: u32,
    pub(super) deaths_at: u32,
    /// How eagerly this driver picks fights.
    pub(super) nerve: f64,
    /// The driver a super user's Chaser is after: `owner` of `Chaser` in `server/bots.js`.
    /// Such a brain sees nobody, dodges nothing and never fires.
    pub(super) chaser: Option<DriverId>,

    // The JavaScript first sets these while driving and never clears them on a respawn.
    /// Whether it stands in its hideout.
    pub(super) parked: bool,
    /// Whether it is shuffling back and forth to face the road.
    pub(super) shuffle: bool,
    /// Whether the wheel is needed at once: at an edge, or backing out.
    pub(super) careful: bool,
    /// Whether the kart it chases is worth dying for.
    pub(super) reckless: bool,
    /// When to let go of the throw it is charging. Never, before it has charged one.
    pub(super) release_at: f64,

    // Everything below starts afresh with each life.
    /// The waypoints of the route it drives, and how far along it is: `path` and `pi`.
    pub(super) path: Vec<usize>,
    pub(super) at: usize,
    pub(super) goal: Option<Goal>,
    /// Why it goes there: `goalKey`.
    pub(super) purpose: Purpose,
    /// The kart it follows instead of a place: `chaseId`.
    pub(super) chase: Option<DriverId>,
    /// Seconds until it decides again where to go: `thinkT`.
    pub(super) think_in: f64,
    /// Seconds until it plans its route again: `repathT`.
    pub(super) repath_in: f64,
    /// Seconds until it checks again whether it can drive straight there: `losT`.
    pub(super) look_in: f64,
    pub(super) direct: bool,
    /// Where the kart was when it set off for the first waypoint: `segStart`.
    pub(super) set_off: Option<(f64, f64)>,
    pub(super) corner_slow: bool,
    /// Seconds spent pushing without moving, and seconds of backing out left.
    pub(super) stuck_for: f64,
    pub(super) reverse_for: f64,
    /// Seconds left of working itself free, and how. See [`super::Bots::work_free`].
    pub(super) escape_for: f64,
    pub(super) escape: Input,
    pub(super) patrol: Option<Point>,
    /// When to pick the next patrol point: `patrolT`.
    pub(super) patrol_until: f64,
    /// The hideout it holds, by its place among its team's: `spot`.
    pub(super) spot: Option<usize>,
    /// When to move to another: `spotT`.
    pub(super) spot_until: f64,
    pub(super) lane: Option<Lane>,
    /// The enemies it has noticed, in the order it noticed them: `seen`.
    seen: Vec<(DriverId, Seen)>,
    /// The loot box it is going for, by its place in `game.boxes`: `box`.
    pub(super) loot: Option<usize>,
    /// When the fight it is in began, or zero: `fightT`.
    pub(super) fight_since: f64,
    /// Until when it has had enough of circling one kart: `bored`.
    pub(super) bored_until: f64,
    /// Where the steering wheel is. It cannot be turned faster than the level allows.
    pub(super) wheel: f64,
    /// Hands are never perfectly steady: the line drifts toward `wobble_to`.
    pub(super) wobble: f64,
    wobble_to: f64,
    wobble_in: f64,
    /// Since when the target has been in the sights, or zero: `lined`.
    pub(super) lined: f64,
    /// For each incoming shot, when this driver spots it. Infinity: it never does.
    pub(super) judged: HashMap<ShotId, f64>,
    /// Where the kart stood when it last got anywhere: `moved`.
    moved: Option<Stand>,
    /// How often it has thought, in all its lives.
    thoughts: u64,
}

impl Brain {
    /// `new BotBrain(game, p, level, style)`. Draws how eager it is, then what
    /// [`Brain::reset`] draws.
    pub(super) fn new(team: Team, skill: Skill, style: Style, nav: &Nav, rng: &mut Rng) -> Brain {
        let mut brain = Brain {
            team,
            skill,
            style,
            job: Job::Attack,
            play: None,
            temper: Temper::default(),
            decision: Default::default(),
            wing: 1.0,
            pursue_thief: false,
            mark: None,
            mark_until: 0.0,
            kills_at: 0,
            deaths_at: 0,
            nerve: 0.75 + rng.random() * 0.5,
            chaser: None,
            parked: false,
            shuffle: false,
            careful: false,
            reckless: false,
            release_at: f64::INFINITY,
            path: Vec::new(),
            at: 0,
            goal: None,
            purpose: Purpose::None,
            chase: None,
            think_in: 0.0,
            repath_in: 0.0,
            look_in: 0.0,
            direct: false,
            set_off: None,
            corner_slow: false,
            stuck_for: 0.0,
            reverse_for: 0.0,
            escape_for: 0.0,
            escape: Input::STILL,
            patrol: None,
            patrol_until: 0.0,
            spot: None,
            spot_until: 0.0,
            lane: None,
            seen: Vec::new(),
            loot: None,
            fight_since: 0.0,
            bored_until: 0.0,
            wheel: 0.0,
            wobble: 0.0,
            wobble_to: 0.0,
            wobble_in: 0.0,
            lined: 0.0,
            judged: HashMap::new(),
            moved: None,
            thoughts: 0,
        };
        brain.reset(nav, rng);
        brain
    }

    /// A new life: `reset()`. Forgets the route, the goal and everyone it saw, and draws
    /// a lane. The job, the mark and the nerve stay.
    pub(super) fn reset(&mut self, nav: &Nav, rng: &mut Rng) {
        // A comparison trial stays on its neutral continuation after a wreck.
        let trial = self.decision.trial;
        let sample = self.decision.sample;
        self.decision = super::tactics::Decision {
            trial,
            sample,
            ..Default::default()
        };
        self.path.clear();
        self.at = 0;
        self.goal = None;
        self.purpose = Purpose::None;
        self.chase = None;
        self.think_in = 0.0;
        self.repath_in = 0.0;
        self.look_in = 0.0;
        self.direct = false;
        self.set_off = None;
        self.corner_slow = false;
        self.stuck_for = 0.0;
        self.reverse_for = 0.0;
        self.escape_for = 0.0;
        self.patrol = None;
        self.patrol_until = 0.0;
        self.spot = None;
        self.spot_until = 0.0;
        self.lane = nav.lane(rng.below(nav.lanes().len()));
        self.seen.clear();
        self.loot = None;
        self.fight_since = 0.0;
        self.bored_until = 0.0;
        self.wheel = 0.0;
        (self.wobble, self.wobble_to, self.wobble_in) = (0.0, 0.0, 0.0);
        self.lined = 0.0;
        self.judged.clear();
        self.moved = None;
    }

    /// A driver has left the game: it is no longer among those this one has noticed.
    pub(super) fn forget(&mut self, id: DriverId) {
        self.seen.retain(|(seen, _)| *seen != id);
        if self.temper.rival == Some(id) {
            self.temper.rival = None;
        }
    }

    /// Current learned instruction, absent for classic bots.
    pub fn play(&self) -> Option<Play> {
        self.play
    }

    /// Current response to danger and recent events.
    pub fn mood(&self) -> Mood {
        self.temper.mood
    }

    /// What it is doing for its team.
    pub fn job(&self) -> Job {
        self.job
    }

    /// Its personality.
    pub fn style(&self) -> Style {
        self.style
    }

    /// The enemy a hunter has settled on.
    pub fn mark(&self) -> Option<DriverId> {
        self.mark
    }

    /// The lane it prefers.
    pub fn lane(&self) -> Option<Lane> {
        self.lane
    }

    /// Why it is going where it goes.
    pub fn purpose(&self) -> Purpose {
        self.purpose
    }

    /// The kart it follows, if it follows one.
    pub fn chase(&self) -> Option<DriverId> {
        self.chase
    }

    /// How eagerly it picks fights, from 0.75 to 1.25.
    pub fn nerve(&self) -> f64 {
        self.nerve
    }

    /// How often it has thought so far.
    pub fn thoughts(&self) -> u64 {
        self.thoughts
    }

    /// `setJob(job)`. A new job makes it think again soon, after its reaction time.
    pub(super) fn set_job(&mut self, job: Job) {
        if job == self.job {
            return;
        }
        self.job = job;
        if self.play.is_some() && self.decision.trial.is_none() {
            self.decision.context = None;
            self.decision.trade = None;
        }
        self.think_in = js::min(self.think_in, self.skill.react / 1000.0);
    }

    /// Notices the enemies in view: `look(now)`.
    ///
    /// Bots know what a driver could: karts in view, plus the flag carriers everyone sees
    /// on the map. What one bot sees its whole team knows about.
    fn look<W: World>(&mut self, scene: &Scene<W>, trails: &mut Trails) {
        let (k, now) = (scene.me.kart, scene.now);
        self.seen.retain(|(id, _)| {
            (scene.world.driver(*id)).is_none_or(|e| e.alive || e.team == scene.me.team)
        });
        // Where each of them is in the list, by id: in a big game a walk through it for
        // every enemy in view takes too long.
        let mut places: Vec<(DriverId, usize)> = (self.seen.iter().enumerate())
            .map(|(place, (id, _))| (*id, place))
            .collect();
        places.sort_unstable();
        for e in scene.world.drivers() {
            if e.team == scene.me.team || !e.alive {
                continue;
            }
            let d = gap(e.kart, k);
            let in_view = || {
                d < self.skill.sight
                    && wrap(heading(k, e.kart) - k.yaw).abs() < VIEW
                    && clear_shot(scene.nav.arena(), k.into(), e.kart.into())
            };
            let rear = || {
                self.play.is_some()
                    && d < 36.0
                    && clear_shot(scene.nav.arena(), k.into(), e.kart.into())
                    && js::cos(heading(e.kart, k) - e.kart.yaw) > 0.65
            };
            if !(d < NOTICED_AT || in_view() || rear()) {
                continue;
            }
            let known = (places.binary_search_by_key(&e.id, |(id, _)| *id))
                .ok()
                .map(|i| &mut self.seen[places[i].1].1);
            match known {
                Some(seen) if now - seen.last < FORGOTTEN_MS => seen.last = now,
                Some(seen) => {
                    *seen = Seen {
                        since: now,
                        last: now,
                    }
                }
                None => self.seen.push((
                    e.id,
                    Seen {
                        since: now,
                        last: now,
                    },
                )),
            }
            let trail = Trail {
                at: e.kart.into(),
                seen_at: now,
            };
            trails.insert(e.id, trail);
        }
    }

    /// The enemies noticed long enough ago to react to: `enemies(now)`, in the order they
    /// were noticed.
    pub(super) fn enemies<'a, W: World>(&self, scene: &Scene<'a, W>) -> Vec<Driver<'a>> {
        let ripe = |seen: &Seen| {
            scene.now - seen.since >= self.skill.react && scene.now - seen.last < STALE_MS
        };
        (self.seen.iter())
            .filter_map(|(id, seen)| {
                let e = scene.world.driver(*id)?;
                (e.alive && ripe(seen)).then_some(e)
            })
            .collect()
    }

    /// Decides once for each incoming shot whether this driver spots it in time:
    /// `watchShots(now)`.
    fn watch_shots<W: World>(&mut self, scene: &Scene<W>, rng: &mut Rng) {
        for shot in scene.world.shots() {
            if shot.team == scene.me.team
                || shot.stuck
                || self.judged.contains_key(&shot.id)
                || gap(&shot, scene.me.kart) > SHOT_WATCH
            {
                continue;
            }
            let spotted = rng.random() < self.skill.dodge;
            let when = if spotted {
                scene.now + self.skill.react
            } else {
                f64::INFINITY
            };
            self.judged.insert(shot.id, when);
        }
        if self.judged.len() > SHOTS_REMEMBERED {
            self.judged.clear();
        }
    }

    /// Where it is heading: `goalPos()`. Nothing when the kart it chased is gone.
    fn target<'a, W: World>(&self, scene: &Scene<'a, W>) -> Option<Target<'a>> {
        if let Some(id) = self.chase {
            let kart = scene.world.driver(id).filter(|c| c.alive)?.kart;
            return Some(Target {
                at: kart.into(),
                face: None,
                kart: Some(kart),
            });
        }
        let (at, face) = self.goal?.resolve(scene)?;
        Some(Target {
            at,
            face,
            kart: None,
        })
    }

    /// Whether the kart has been in one place for too long: the check of `this.moved`.
    /// Patrolling, waiting and parking are standing around on purpose.
    fn wedged<W: World>(&mut self, scene: &Scene<W>) -> bool {
        let (k, now) = (scene.me.kart, scene.now);
        let idle = matches!(
            self.purpose,
            Purpose::Patrol(_) | Purpose::Wait(_) | Purpose::Dog
        ) || self.parked;
        let here = Stand {
            x: k.x,
            z: k.z,
            since: now,
        };
        let stand = self.moved.map_or(here, |stand| {
            let moved_on = js::hypot(stand.x - k.x, stand.z - k.z) > WEDGED;
            if idle || moved_on { here } else { stand }
        });
        self.moved = Some(stand);
        now - stand.since > WEDGED_MS
    }

    /// One think: `update(dt, now)`. `dt` is the time since this bot's last think, in
    /// seconds.
    pub(super) fn think<W: World>(
        &mut self,
        scene: &Scene<W>,
        trails: &mut Trails,
        dt: f64,
        rng: &mut Rng,
    ) -> Thought {
        let (k, skill) = (scene.me.kart, self.skill);
        // A Chaser stands still while the driver it is after is wrecked.
        if let Some(owner) = self.chaser {
            if !scene.world.driver(owner).is_some_and(|owner| owner.alive) {
                return Thought::drive(0.0, 0.0);
            }
        }
        self.thoughts += 1;
        self.think_in -= dt;
        if self.think_in <= 0.0 {
            self.think_in = skill.think * (0.8 + rng.random() * 0.4);
            if self.chaser.is_none() {
                self.look(scene, trails);
                if self.play.is_some() {
                    self.decide(scene, trails);
                    self.temper
                        .update(scene.me, &self.enemies(scene), scene.now);
                }
            }
            self.choose_goal(scene, trails, rng);
        }
        if skill.dodge != 0.0 && self.chaser.is_none() {
            self.watch_shots(scene, rng);
        }
        // Hands are never perfectly steady: drift smoothly around the intended line.
        self.wobble_in -= dt;
        if self.wobble_in <= 0.0 {
            self.wobble_in = 0.3 + rng.random() * 0.5;
            self.wobble_to = (rng.random() * 2.0 - 1.0) * skill.aim;
        }
        self.wobble += (self.wobble_to - self.wobble) * js::min(1.0, dt * 5.0);

        let Some(target) = self.target(scene) else {
            self.think_in = 0.0;
            return Thought::drive(0.4, 0.0);
        };

        // It has not got anywhere for a long time, and says so.
        if self.wedged(scene) {
            self.moved = None;
            return Thought {
                act: Some(Act::GiveUp),
                ..Thought::drive(0.0, 0.0)
            };
        }

        let distance = js::hypot(target.at.x - k.x, target.at.z - k.z);
        let reach = if self.parked { 6.0 } else { 3.5 };
        self.parked = self.chase.is_none() && target.face.is_some() && distance < reach;
        let input = match target.face.filter(|_| self.parked) {
            Some(face) => self.park(scene, face),
            None => self.drive(scene, &target, distance, dt),
        };
        let act = match self.chaser {
            Some(_) => None,
            None => self.combat(scene),
        };
        Thought { input, act }
    }
}
