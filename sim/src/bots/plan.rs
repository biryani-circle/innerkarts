//! Sharing the work between the bots of one team: `TeamPlan` of `server/bots.js`.
//!
//! Humans choose for themselves, but a human guarding the base or holding the flag counts.

use std::collections::HashMap;

use crate::ctf::is_scoring;
use crate::js;
use crate::rng::Rng;
use crate::rules::{FlagState, Weapon};
use crate::team::Team;

use super::brain::{Brain, Trails};
use super::levels::Skill;
use super::nav::Nav;
use super::place::{Point, gap};
use super::style::Job;
use super::world::{Driver, DriverId, World};

/// A match with less than this left is late: the side behind throws everything forward.
const LATE_MS: f64 = 90_000.0;
/// A bot that already has a job counts as this much closer to it, so bots do not keep
/// swapping.
const KEEP_JOB: f64 = 15.0;
/// A human this close to the base counts as a guard.
const HUMAN_GUARD: f64 = 25.0;

/// What everyone is told about the flags, and how many of the team are alive. A plan
/// follows a change after a short delay.
#[derive(Clone, Copy, Debug, PartialEq)]
struct News {
    own: (FlagState, Option<DriverId>),
    enemy: (FlagState, Option<DriverId>),
    alive: usize,
}

/// One team's plan.
#[derive(Clone, Debug)]
pub(super) struct TeamPlan {
    team: Team,
    skill: Skill,
    /// When to plan next: `next`.
    next: f64,
    /// The news the current plan was made for: `key`.
    news: Option<News>,
    /// Where a teammate last saw each enemy: `sight`.
    pub trails: Trails,
}

/// Gives a job to the `count` free bots it costs least, and takes them off the list:
/// `take(count, job, cost)`. Of two it costs the same, the first.
fn hand_out<'a>(
    free: &mut Vec<Driver<'a>>,
    brains: &mut HashMap<DriverId, Brain>,
    count: i32,
    job: Job,
    cost: impl Fn(&Driver<'a>) -> f64,
) {
    for _ in 0..count {
        let score = |p: &Driver<'a>| {
            let Some(brain) = brains.get(&p.id) else {
                return f64::INFINITY;
            };
            let has_it = if brain.job == job { KEEP_JOB } else { 0.0 };
            cost(p) + brain.style.cost(job) - has_it
        };
        let Some(best) = (0..free.len()).reduce(|a, b| {
            if score(&free[b]) < score(&free[a]) {
                b
            } else {
                a
            }
        }) else {
            return;
        };
        let chosen = free.remove(best);
        if let Some(brain) = brains.get_mut(&chosen.id) {
            brain.set_job(job);
        }
    }
}

impl TeamPlan {
    /// `new TeamPlan(game, team, level)`.
    pub fn new(team: Team, skill: Skill) -> Self {
        TeamPlan {
            team,
            skill,
            next: 0.0,
            news: None,
            trails: Trails::new(),
        }
    }

    /// Plans at the next chance: `plan.next = 0`, which the game does when a match begins.
    pub fn hurry(&mut self) {
        self.next = 0.0;
    }

    /// Hands out jobs if it is time to: `update(now)`. Draws once when it does.
    pub fn update<W: World>(
        &mut self,
        world: &W,
        nav: &Nav,
        brains: &mut HashMap<DriverId, Brain>,
        now: f64,
        rng: &mut Rng,
    ) {
        let (team, skill) = (self.team, self.skill);
        let (own, enemy) = (world.flag(team), world.flag(team.other()));
        let alive: Vec<Driver> = (world.drivers())
            .filter(|p| p.alive && p.team == team && !world.is_dummy(p.id))
            .collect();
        // Flag news is announced to everyone, so a plan can follow it after a short delay.
        let news = Some(News {
            own: (own.state, own.carrier),
            enemy: (enemy.state, enemy.carrier),
            alive: alive.len(),
        });
        if news != self.news {
            self.news = news;
            self.next = js::min(self.next, now + skill.react);
        }
        if now < self.next {
            return;
        }
        self.next = now + skill.plan;

        let is_bot = |p: &Driver| brains.contains_key(&p.id);
        let mut free: Vec<Driver> = (alive.iter().copied())
            .filter(|p| is_bot(p) && !p.carrying)
            .collect();
        let base = Point::from(&nav.arena().flag_bases[team]);
        let n = free.len();
        let carrier = alive.iter().find(|p| p.carrying);
        let lead = i64::from(world.score(team)) - i64::from(world.score(team.other()));
        let late =
            is_scoring(world.phase()) && world.match_ms() - (now - world.started_at()) < LATE_MS;
        let few = if n > 3 { 2 } else { 1 };
        let to = |p: &Driver, at: Point| nav.travel(p.kart.into(), at);

        if own.state == FlagState::Dropped {
            hand_out(&mut free, brains, few, Job::Return, |p| {
                to(p, (&own).into())
            });
        }
        if own.state == FlagState::Carried {
            let share = if carrier.is_some() { 0.75 } else { 0.5 };
            let hunters = (n as f64 * share).ceil() as i32;
            hand_out(&mut free, brains, hunters, Job::Hunt, |p| {
                to(p, (&own).into()) - if p.weapon.is_some() { 20.0 } else { 0.0 }
            });
        }
        if let Some(carrier) = carrier.filter(|_| skill.tactics) {
            hand_out(&mut free, brains, few, Job::Escort, |p| {
                to(p, carrier.kart.into())
            });
        }
        if own.safe() {
            let mut guards = match n {
                0 | 1 => 0,
                2..=4 => 1,
                _ => 2,
            };
            if skill.tactics {
                if carrier.is_some() {
                    guards += 1;
                }
                if late && lead > 0 {
                    guards += 1;
                }
                if late && lead < 0 {
                    guards = 0;
                }
                let humans_home = (alive.iter())
                    .filter(|p| !brains.contains_key(&p.id) && gap(p.kart, &base) < HUMAN_GUARD)
                    .count();
                guards -= humans_home as i32;
            }
            hand_out(&mut free, brains, guards, Job::Defend, |p| {
                let trap = matches!(
                    p.weapon,
                    Some(Weapon::Mine | Weapon::Decoy | Weapon::Sentry)
                );
                to(p, base) - if trap { 25.0 } else { 0.0 }
            });
        }

        // Everyone left follows their own nature, as long as somebody goes for the flag.
        let first = rng.below(nav.lanes().len());
        let push = late && lead < 0;
        let nature = |p: &Driver| {
            brains
                .get(&p.id)
                .map_or(Job::Attack, |brain| brain.style.free())
        };
        let mut jobs: Vec<Job> = (free.iter())
            .map(|p| if push { Job::Attack } else { nature(p) })
            .collect();
        if !free.is_empty() && carrier.is_none() && !jobs.contains(&Job::Attack) {
            let killer = free.iter().position(|p| nature(p) == Job::Kill);
            jobs[killer.unwrap_or(0)] = Job::Attack;
        }
        for (i, (p, job)) in free.iter().zip(jobs).enumerate() {
            let Some(brain) = brains.get_mut(&p.id) else {
                continue;
            };
            if brain.job != job {
                brain.lane = nav.lane(first + i);
            }
            brain.set_job(job);
        }
    }
}
