//! What a bot wants: `BOT_STYLES` and `pickStyle` of `server/bots.js`, and the jobs a team
//! hands out.

use crate::rng::Rng;

/// What a bot is doing for its team right now.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Job {
    /// Fetch the enemy flag.
    Attack,
    /// Stay near the home flag.
    Defend,
    /// Ride with the teammate who carries the enemy flag.
    Escort,
    /// Pick up the home flag where it lies.
    Return,
    /// Chase whoever carries the home flag.
    Hunt,
    /// Go after one enemy.
    Kill,
    /// Lie in wait beside a road.
    Camp,
}

impl Job {
    /// All of them.
    pub const ALL: [Job; 7] = [
        Job::Attack,
        Job::Defend,
        Job::Escort,
        Job::Return,
        Job::Hunt,
        Job::Kill,
        Job::Camp,
    ];

    /// The name `server/bots.js` knows it by.
    pub const fn name(self) -> &'static str {
        match self {
            Job::Attack => "attack",
            Job::Defend => "defend",
            Job::Escort => "escort",
            Job::Return => "return",
            Job::Hunt => "hunt",
            Job::Kill => "kill",
            Job::Camp => "camp",
        }
    }
}

/// A personality. The scoreboard shows its [`Style::label`] beside a bot's name.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Style {
    /// Goes for the flag and keeps out of trouble.
    Runner,
    /// Settles on one enemy and trades its own life for the kill.
    Hunter,
    /// Likes to defend and to bring the flag back.
    Guard,
    /// Lies in wait.
    Camper,
    /// Does whatever is needed.
    Allround,
}

impl Style {
    /// All of them, in the order of `BOT_STYLES`.
    pub const ALL: [Style; 5] = [
        Style::Runner,
        Style::Hunter,
        Style::Guard,
        Style::Camper,
        Style::Allround,
    ];

    /// Its key in `BOT_STYLES`.
    pub const fn name(self) -> &'static str {
        match self {
            Style::Runner => "runner",
            Style::Hunter => "hunter",
            Style::Guard => "guard",
            Style::Camper => "camper",
            Style::Allround => "allround",
        }
    }

    /// What the scoreboard calls it (`label`).
    pub const fn label(self) -> &'static str {
        match self {
            Style::Runner => "Runner",
            Style::Hunter => "Hunter",
            Style::Guard => "Guard",
            Style::Camper => "Camper",
            Style::Allround => "All-rounder",
        }
    }

    /// The job it takes when nothing urgent is going on (`free`).
    pub const fn free(self) -> Job {
        match self {
            Style::Runner | Style::Allround => Job::Attack,
            Style::Hunter => Job::Kill,
            Style::Guard => Job::Defend,
            Style::Camper => Job::Camp,
        }
    }

    /// Units of distance added to a job when a team shares out the work, so a negative
    /// cost means keen (`cost[job] || 0`).
    pub const fn cost(self, job: Job) -> f64 {
        match (self, job) {
            (Style::Runner, Job::Defend) => 60.0,
            (Style::Runner, Job::Hunt) => 10.0,
            (Style::Hunter, Job::Hunt) => -50.0,
            (Style::Hunter, Job::Defend) => 50.0,
            (Style::Hunter, Job::Return) => 25.0,
            (Style::Guard, Job::Defend) => -90.0,
            (Style::Guard, Job::Return) => -30.0,
            (Style::Guard, Job::Escort) => 40.0,
            (Style::Camper, Job::Defend) => -40.0,
            (Style::Camper, Job::Hunt) => 10.0,
            (Style::Camper, Job::Escort) => 30.0,
            _ => 0.0,
        }
    }

    /// How far away a fight still tempts it, as a share of the usual distance (`reach`).
    pub const fn reach(self) -> f64 {
        match self {
            Style::Runner => 0.55,
            Style::Hunter => 1.7,
            Style::Guard => 0.9,
            Style::Camper | Style::Allround => 1.0,
        }
    }

    /// How far it goes out of its way for a loot box, as a share of what its level allows
    /// (`box`).
    pub const fn box_detour(self) -> f64 {
        match self {
            Style::Runner => 0.7,
            Style::Hunter => 1.6,
            Style::Guard => 1.1,
            Style::Camper => 1.4,
            Style::Allround => 1.3,
        }
    }

    /// How wide it steers around danger (`fear`).
    pub const fn fear(self) -> f64 {
        match self {
            Style::Runner => 1.6,
            Style::Hunter => 0.0,
            Style::Guard | Style::Camper | Style::Allround => 1.0,
        }
    }

    /// Whether it trades its own life for a kill (`reckless`).
    pub const fn reckless(self) -> bool {
        matches!(self, Style::Hunter)
    }
}

/// The style for a team's next bot: `pickStyle`. `used` holds the styles its bots have.
///
/// Every team gets a scorer, a guard and a killer before a camper or an all-rounder joins
/// in. Of the styles the team has least of, the first in that order wins, and a coin
/// decides which of the last two comes first.
pub fn pick_style(used: &[Style], rng: &mut Rng) -> Style {
    pick_style_of(used, None, rng)
}

/// [`pick_style`] among the kinds of bots that may join: `pickStyle(used, allowed)`.
/// Nothing for `allowed` is all of them.
///
/// A list that allows none is the game's to rule out (it reads an empty list as all, as
/// `botStyles?.length ? botStyles : null` does). Should one get here all the same, the
/// answer is an all-rounder, where the JavaScript throws.
pub fn pick_style_of(used: &[Style], allowed: Option<&[Style]>, rng: &mut Rng) -> Style {
    let count = |style: Style| used.iter().filter(|u| **u == style).count();
    let extra = if rng.random() < 0.5 {
        [Style::Camper, Style::Allround]
    } else {
        [Style::Allround, Style::Camper]
    };
    [
        Style::Runner,
        Style::Guard,
        Style::Hunter,
        extra[0],
        extra[1],
    ]
    .into_iter()
    .filter(|style| allowed.is_none_or(|allowed| allowed.contains(style)))
    .reduce(|least, next| {
        if count(next) < count(least) {
            next
        } else {
            least
        }
    })
    .unwrap_or(Style::Allround)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_team_gets_a_runner_a_guard_and_a_hunter_before_styles_repeat() {
        let mut rng = Rng::from_seed(7);
        for _ in 0..20 {
            let mut team = Vec::new();
            while team.len() < 5 {
                team.push(pick_style(&team, &mut rng));
            }
            assert_eq!(team[..3], [Style::Runner, Style::Guard, Style::Hunter]);
            for style in Style::ALL {
                assert!(team.contains(&style));
            }
        }
    }

    #[test]
    fn only_the_kinds_that_may_join_are_picked() {
        let mut rng = Rng::from_seed(7);
        let allowed = [Style::Camper, Style::Guard];
        let mut team = Vec::new();
        for _ in 0..6 {
            team.push(pick_style_of(&team, Some(&allowed), &mut rng));
        }
        assert_eq!(team[..2], [Style::Guard, Style::Camper]);
        assert!(team.iter().all(|style| allowed.contains(style)));
        assert_eq!(team.iter().filter(|s| **s == Style::Guard).count(), 3);
        assert_eq!(pick_style_of(&[], Some(&[]), &mut rng), Style::Allround);
    }

    #[test]
    fn a_style_is_keen_on_the_job_it_takes_when_free() {
        assert!(Style::Guard.cost(Job::Defend) < 0.0);
        assert!(Style::Hunter.cost(Job::Hunt) < 0.0);
        assert_eq!(Style::Allround.cost(Job::Defend), 0.0);
        assert!(Style::ALL.into_iter().any(|s| s.free() == Job::Attack));
    }
}
