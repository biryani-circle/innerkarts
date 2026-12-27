//! Short-horizon action values. The offline trainer compares alternate actions
//! from the same situation. At runtime we only score a few dot products.
use super::brain::{Scene, Trails};
use super::place::{heading, wrap};
use super::{Brain, Point, World, clear_shot, gap};
use crate::{js, kart::Kart, rules::rules};
use std::sync::LazyLock;

/// Local maneuvers available to the driver.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Move {
    /// Continue the current team assignment and take opportunistic shots.
    #[default]
    Drive,
    /// Slow down and turn toward a firing solution.
    Sight,
    /// Track without firing for part of a decision interval.
    Wait,
    /// Use the pickup at the current opportunity.
    Use,
    /// Break line of sight and seek support.
    Evade,
}

/// Order in the exported model.
pub const MOVES: [Move; 5] = [Move::Drive, Move::Sight, Move::Wait, Move::Use, Move::Evade];
/// Inputs seen by the driver, in the same order in training and play.
pub type Features = [f32; 16];
/// One coefficient vector per maneuver for each weapon, carrier and empty hands.
pub type Model = [[Features; 5]; 18];
/// Elapsed milliseconds between local choices.
pub const INTERVAL: f64 = 1200.0;
static MODEL: LazyLock<Model> = LazyLock::new(|| {
    serde_json::from_str(include_str!("tactics.json")).expect("checked-in maneuver policy")
});

/// What the driver knew at a choice. No drill or map identifiers.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Observation {
    /// Weapon ordinal, 16 for carrying a flag, 17 for empty hands.
    pub slot: usize,
    /// Relative geometry, pressure, health and flag news.
    pub x: Features,
}

impl Observation {
    /// Expected relative return of one action.
    pub fn score(self, model: &Model, action: Move) -> f32 {
        self.x
            .iter()
            .zip(&model[self.slot][action as usize])
            .map(|(x, w)| x * w)
            .sum()
    }

    /// Highest valued available action. Ties favor continuing the team assignment.
    pub fn choose(self, model: &Model, ready: bool) -> Move {
        let mut best = Move::Drive;
        // Short encounters omit the cost of leaving the team's route. Require
        // a margin in estimated return before interrupting the current job.
        let mut value = self.score(model, best) + 0.25;
        for action in MOVES.into_iter().skip(1) {
            if !ready || (self.slot >= 16 && action != Move::Evade) {
                continue;
            }
            let candidate = self.score(model, action);
            if candidate > value {
                value = candidate;
                best = action;
            }
        }
        best
    }
}

/// The target here is an estimate, never a live reference to an unseen kart.
#[derive(Clone, Debug, Default)]
pub(super) struct Decision {
    pub action: Move,
    pub focus: Option<Kart>,
    pub cover: Option<Point>,
    pub next: f64,
    pub(super) context: Option<(usize, bool, bool, bool)>,
    pub trial: Option<Move>,
    pub sample: Option<Observation>,
}

impl Brain {
    /// The most recent learned individual choice.
    pub fn maneuver(&self) -> Move {
        self.decision.action
    }

    /// First observation of an offline comparison trial.
    pub fn trial_observation(&self) -> Option<Observation> {
        self.decision.sample
    }

    pub(super) fn decide<W: World>(&mut self, scene: &Scene<W>, trails: &Trails) {
        let (p, k, now) = (scene.me, scene.me.kart, scene.now);
        let own = scene.world.flag(p.team);
        let enemy = scene.world.flag(p.team.other());
        let slot = if p.carrying {
            16
        } else {
            p.weapon.map_or(17, |w| w as usize)
        };
        let mut down = false;
        let mut ally = 100.0_f64;
        let mut report = None;
        let mut nearest = 75.0;
        for m in scene
            .world
            .drivers()
            .filter(|m| m.id != p.id && !scene.world.is_dummy(m.id))
        {
            if m.team == p.team {
                down |= !m.alive;
                if m.alive {
                    ally = ally.min(gap(k, m.kart));
                }
            } else if let Some(t) = trails.get(&m.id) {
                let d = gap(k, &t.at);
                if now - t.seen_at < 1250.0 && now - t.seen_at >= self.skill.react && d < nearest {
                    nearest = d;
                    report = Some(t.at);
                }
            }
        }
        let visible = self.pick_target(scene);
        let flag = if gap(k, &own) < gap(k, &enemy) {
            own
        } else {
            enemy
        };
        let target = visible.map(|e| e.kart.clone()).unwrap_or_else(|| {
            let at = report.unwrap_or_else(|| Point::from(&flag));
            Kart::new(at.x, at.y, at.z, 0.0)
        });
        let d = gap(k, &target);
        let height = target.y - k.y;
        let angle = wrap(heading(k, &target) - k.yaw);
        let roof = scene
            .nav
            .arena()
            .surfaces
            .ground_at(k.x, k.z, f64::INFINITY)
            > k.y + 2.5;
        let contact = visible.is_some() || report.is_some();
        let bit = |v: bool| if v { 1.0 } else { 0.0 };
        let obs = Observation {
            slot,
            x: [
                1.0,
                (d / 65.0).min(1.0) as f32,
                js::cos(angle) as f32,
                (height / 8.0).clamp(-1.0, 1.0) as f32,
                bit(roof),
                bit(contact),
                bit(d < 15.0),
                bit(gap(k, &flag) < 25.0),
                bit(gap(&target, &flag) < 14.0),
                bit(!own.safe()),
                bit(!enemy.safe()),
                bit(down),
                (ally / 60.0).min(1.0) as f32,
                (p.hp / rules().weapons.max_hp) as f32,
                (k.speed / rules().physics.max_speed) as f32,
                bit(visible.is_some_and(|e| e.shield_until > now)),
            ],
        };
        let decision = &mut self.decision;
        if d < 80.0 && (contact || !flag.safe() || height.abs() > 2.5 || gap(k, &flag) < 35.0) {
            decision.focus = Some(target);
        } else {
            decision.focus = None;
        }
        let context = (slot, down, own.safe(), enemy.safe());
        let changed = decision.context != Some(context);
        if now < decision.next && (!changed || decision.trial.is_some()) {
            return;
        }
        decision.context = Some(context);
        // In a matched trial the trainer supplies the first choice.
        if let Some(action) = decision.trial {
            if decision.sample.is_some() {
                decision.action = Move::Drive;
            } else {
                decision.sample = Some(obs);
                decision.action = action;
            }
        } else {
            // Evasion needs a threat. A flag marker alone is a possible
            // firing solution, but it isn't an attacker to run away from.
            let ready = (changed || decision.action == Move::Drive)
                && (contact || (slot < 16 && (decision.focus.is_some() || roof)));
            decision.action = obs.choose(&MODEL, ready);
        }
        decision.next = now + INTERVAL;
        decision.cover = None;
        if decision.action == Move::Evade && contact {
            // Score nearby road nodes instead of authoring retreats for a map.
            let mut best = f64::NEG_INFINITY;
            for &point in scene.nav.points() {
                let distance = gap(k, &point);
                if !(7.0..48.0).contains(&distance) || (point.y - k.y).abs() > 4.0 {
                    continue;
                }
                let travel = scene.nav.travel(k.into(), point);
                if travel > 65.0 {
                    continue;
                }
                let mut value = -travel * 0.55;
                if let Some(t) = &decision.focus {
                    value += gap(t, &point) - gap(t, k);
                    if !clear_shot(scene.nav.arena(), point, t.into()) {
                        value += 24.0;
                    }
                }
                let support = scene
                    .world
                    .drivers()
                    .filter(|m| {
                        m.alive && m.team == p.team && m.id != p.id && !scene.world.is_dummy(m.id)
                    })
                    .map(|m| gap(m.kart, &point))
                    .fold(60.0, f64::min);
                value -= 0.35 * support;
                if value > best {
                    best = value;
                    decision.cover = Some(point);
                }
            }
        }
    }
}
