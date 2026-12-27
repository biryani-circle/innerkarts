//! Sharing the work between the bots of one team: `TeamPlan` of `server/bots.js`.
//!
//! Humans choose for themselves, but a human guarding the base or holding the flag counts.

use std::collections::HashMap;

use crate::ctf::is_scoring;
use crate::js;
use crate::rng::Rng;
use crate::rules::{FlagState, Weapon, rules};
use crate::team::Team;

use super::brain::{Brain, Trails};
use super::levels::Skill;
use super::nav::Nav;
use super::place::{Point, gap};
use super::policy::{self, PLAYS, Play, Policy, STEP_SECONDS};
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
    pub policy: Option<Policy>,
    play: Option<Play>,
    ticks_left: u32,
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
            // Trained drivers share the full skill set. Let personality and
            // continuity break close calls, never outweigh a long detour.
            let preference = brain.style.cost(job) - has_it;
            cost(p)
                + if brain.play.is_some() {
                    0.1 * preference
                } else {
                    preference
                }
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
            policy: None,
            play: None,
            ticks_left: 0,
        }
    }

    /// Plans at the next chance: `plan.next = 0`, which the game does when a match begins.
    pub fn hurry(&mut self) {
        self.next = 0.0;
        self.ticks_left = 0;
        self.play = None;
        if self.policy.is_some() {
            self.trails.clear();
        }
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
            .filter(|p| {
                p.alive
                    && p.team == team
                    && !world.is_dummy(p.id)
                    && (self.policy.is_none() || p.carrying || p.frozen_until <= now)
            })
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
        if self.policy.is_some() {
            // Use live simulation ticks, so 60 Hz rounding and server catch-up
            // cannot move a decision across a trainer transition boundary.
            if self.ticks_left == 0 {
                self.ticks_left = STEP_SECONDS * crate::net::net().tick_hz;
                self.next = now;
            }
            self.ticks_left -= 1;
        }
        if now < self.next {
            return;
        }
        self.next = now + skill.plan;
        // Roles and the play respond to flag and roster news together. Waiting
        // for the normal three-second deadline can leave the thief unopposed.
        if let Some(policy) = &self.policy {
            self.play = Some(PLAYS[policy.best(policy::state_at(world, team, now))]);
        }

        let rush = self.play == Some(Play::Rush);
        let flank = self.play == Some(Play::Flank);
        let cover = self.play == Some(Play::Cover);
        if self.play.is_some() {
            for p in &alive {
                if let Some(brain) = brains.get_mut(&p.id) {
                    brain.play = self.play;
                    if p.carrying {
                        brain.lane = None;
                    }
                }
            }
        }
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
            let share = if cover {
                1.0
            } else if rush && carrier.is_none() {
                0.33
            } else if carrier.is_some() && !flank {
                0.75
            } else {
                0.5
            };
            let hunters = (n as f64 * share).ceil() as i32;
            hand_out(&mut free, brains, hunters, Job::Hunt, |p| {
                let eta = to(p, (&own).into());
                if self.play.is_some() {
                    // Count the cost of arming along the way to the interception.
                    let detour = if p.weapon.is_some() {
                        0.0
                    } else {
                        world
                            .boxes()
                            .filter(|b| b.active && gap(p.kart, b) < 45.0)
                            .map(|b| {
                                to(p, (&b).into()) + nav.travel((&b).into(), (&own).into()) - eta
                            })
                            .fold(30.0, f64::min)
                            .clamp(0., 30.)
                            + 7.
                    };
                    eta + detour + (1. - p.hp / rules().weapons.max_hp) * 12.
                } else {
                    eta - if p.weapon.is_some() { 20.0 } else { 0.0 }
                }
            });
        }
        if let Some(carrier) = carrier.filter(|_| skill.tactics) {
            hand_out(
                &mut free,
                brains,
                if flank { 2 } else { few },
                Job::Escort,
                |p| to(p, carrier.kart.into()),
            );
        }
        if own.safe() {
            let mut guards = match n {
                0 | 1 => 0,
                2..=4 => 1,
                _ => 2,
            };
            if skill.tactics {
                if rush {
                    // Keep a defender near the scoring ring on the return leg.
                    guards = i32::from(carrier.is_some() && n >= 3);
                } else if cover && n >= 3 {
                    guards = 2;
                } else if carrier.is_some() {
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
        // Once the play has covered its jobs, free trained drivers push
        // the objective. Their learned local decisions can interrupt it.
        let push = (late && lead < 0) || self.play.is_some();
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
            if self.play.is_none() && brain.job != job {
                brain.lane = nav.lane(first + i);
            }
            brain.set_job(job);
        }
        // Give each escort a distinct shoulder, even when both ids are odd.
        // Split attackers by stable roster order, with the first on the fast route.
        if self.play.is_some() {
            let pursuer = alive
                .iter()
                .filter(|p| !p.carrying && brains.get(&p.id).is_some_and(|b| b.job == Job::Hunt))
                .min_by(|a, b| to(a, (&own).into()).total_cmp(&to(b, (&own).into())))
                .map(|p| p.id);
            let mut wing = 1.0;
            let mut attackers = 0;
            for p in alive.iter().filter(|p| !p.carrying) {
                let Some(brain) = brains.get_mut(&p.id) else {
                    continue;
                };
                brain.pursue_thief = Some(p.id) == pursuer;
                if !matches!(brain.job, Job::Defend | Job::Camp) {
                    brain.spot = None;
                }
                let lane = match brain.job {
                    Job::Escort | Job::Attack if carrier.is_some() => {
                        brain.wing = wing;
                        wing = -wing;
                        None
                    }
                    Job::Attack => {
                        attackers += 1;
                        if rush || attackers == 1 {
                            None
                        } else {
                            nav.lane(attackers - 2)
                        }
                    }
                    _ => None,
                };
                if lane != brain.lane {
                    brain.lane = lane;
                    brain.repath_in = 0.0;
                }
            }
        }
    }
}
