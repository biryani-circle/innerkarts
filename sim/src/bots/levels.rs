//! How well a bot drives and shoots: `BOT_LEVELS` of `server/bots.js`.

use crate::setup::Level;

/// The numbers behind a [`Level`]. A level sets how well a bot does things, and its
/// [`super::Style`] sets what it wants to do.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Skill {
    /// Seconds between two decisions about where to go.
    pub think: f64,
    /// Milliseconds before a kart or a shot that has just come into view registers.
    pub react: f64,
    /// How far the steering wanders off the line, in radians.
    pub aim: f64,
    /// The most throttle it gives.
    pub pace: f64,
    /// How fast the wheel turns, in full locks a second.
    pub slew: f64,
    /// The share of a target's movement it aims ahead by.
    pub lead: f64,
    /// The chance that it sees a shot coming and evades.
    pub dodge: f64,
    /// How long a detour for a loot box may be.
    pub box_detour: f64,
    /// How far it sees a kart that is in front of it.
    pub sight: f64,
    /// Milliseconds between two plans of its team.
    pub plan: f64,
    /// Whether it escorts, intercepts, steers around danger and saves its shield.
    pub tactics: bool,
}

impl Skill {
    /// `BOT_LEVELS.easy`.
    pub const EASY: Skill = Skill {
        think: 0.9,
        react: 750.0,
        aim: 0.24,
        pace: 0.8,
        slew: 5.0,
        lead: 0.0,
        dodge: 0.0,
        box_detour: 14.0,
        sight: 45.0,
        plan: 4000.0,
        tactics: false,
    };
    /// `BOT_LEVELS.normal`.
    pub const NORMAL: Skill = Skill {
        think: 0.5,
        react: 380.0,
        aim: 0.1,
        pace: 0.94,
        slew: 9.0,
        lead: 0.6,
        dodge: 0.35,
        box_detour: 30.0,
        sight: 65.0,
        plan: 1200.0,
        tactics: true,
    };
    /// `BOT_LEVELS.hard`.
    pub const HARD: Skill = Skill {
        think: 0.25,
        react: 170.0,
        aim: 0.03,
        pace: 1.0,
        slew: 16.0,
        lead: 1.0,
        dodge: 0.85,
        box_detour: 40.0,
        sight: 85.0,
        plan: 500.0,
        tactics: true,
    };

    /// `BOT_LEVELS[level]`.
    pub const fn of(level: Level) -> Skill {
        match level {
            Level::Easy => Skill::EASY,
            Level::Normal => Skill::NORMAL,
            Level::Hard => Skill::HARD,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_harder_level_is_quicker_and_steadier() {
        for pair in Level::ALL.map(Skill::of).windows(2) {
            let (worse, better) = (pair[0], pair[1]);
            assert!(better.think < worse.think && better.react < worse.react);
            assert!(better.aim < worse.aim && better.sight > worse.sight);
        }
    }
}
