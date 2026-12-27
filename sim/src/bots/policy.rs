//! A team chooses a play every few seconds. Steering, reaction delays and the
//! individual jobs still run at their usual rates between decisions.

use super::World;
use crate::{arena::Arena, rules::FlagState, team::Team};
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

/// Length of one transition in the trainer and in a live match.
pub const STEP_SECONDS: u32 = 3;

/// A coordinated instruction for the whole squad.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Play {
    /// Take the shortest line, skip optional fights and push the flag.
    Rush,
    /// Split the approach and send a second escort on the way back.
    Flank,
    /// Cover home approaches and cut off the opposing carrier.
    Cover,
}

/// Column order of the Q table.
pub const PLAYS: [Play; 3] = [Play::Rush, Play::Flank, Play::Cover];

/// Flag possession crossed with whether a teammate is waiting to respawn.
pub fn state(world: &impl World, team: Team) -> usize {
    state_at(world, team, f64::INFINITY)
}

/// Include drivers temporarily unable to move in the missing-teammate state.
pub fn state_at(world: &impl World, team: Team, now: f64) -> usize {
    let own = world.flag(team).state;
    let enemy = world.flag(team.other()).state;
    let down = world
        .drivers()
        .any(|p| p.team == team && (!p.alive || p.frozen_until > now) && !world.is_dummy(p.id));
    let flags = if own == FlagState::Dropped || enemy == FlagState::Dropped {
        4
    } else {
        usize::from(own == FlagState::Carried) + 2 * usize::from(enemy == FlagState::Carried)
    };
    flags + 5 * usize::from(down)
}

/// Estimated discounted team return per state and play on one map.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Policy(pub [[f64; 3]; 10]);

impl Policy {
    /// The best known play, resolving ties in column order.
    pub fn best(&self, row: usize) -> usize {
        (1..PLAYS.len()).fold(0, |best, i| {
            if self.0[row][i] > self.0[row][best] {
                i
            } else {
                best
            }
        })
    }

    /// Frozen weights produced by the offline trainer. Parsed once per process.
    pub fn trained(arena: &Arena) -> Self {
        static WEIGHTS: LazyLock<[Policy; 2]> = LazyLock::new(|| {
            serde_json::from_str(include_str!("policy.json")).expect("checked-in bot policy")
        });
        WEIGHTS[usize::from(arena.name == Arena::NAMES[1])]
    }
}
