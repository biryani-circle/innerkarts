//! The two sides of a match.

use std::ops::{Index, IndexMut};

use serde::Deserialize;

/// A side. Red comes first wherever the two are listed or numbered, as in `TEAMS` of
/// `shared/map.js`, and a snapshot sends red as 0 and blue as 1.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Team {
    /// Home on the -x side.
    Red,
    /// Home on the +x side.
    Blue,
}

impl Team {
    /// Both, in the order the game lists them.
    pub const ALL: [Team; 2] = [Team::Red, Team::Blue];

    /// The name the browser knows it by.
    pub const fn name(self) -> &'static str {
        match self {
            Team::Red => "red",
            Team::Blue => "blue",
        }
    }

    /// Its number in a snapshot.
    pub const fn index(self) -> usize {
        self as usize
    }

    /// The opponents.
    pub const fn other(self) -> Team {
        match self {
            Team::Red => Team::Blue,
            Team::Blue => Team::Red,
        }
    }
}

/// One of something for each side: a flag base, a list of spawns, a score.
#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PerTeam<T> {
    /// Red's.
    pub red: T,
    /// Blue's.
    pub blue: T,
}

impl<T> Index<Team> for PerTeam<T> {
    type Output = T;

    fn index(&self, team: Team) -> &T {
        match team {
            Team::Red => &self.red,
            Team::Blue => &self.blue,
        }
    }
}

impl<T> IndexMut<Team> for PerTeam<T> {
    fn index_mut(&mut self, team: Team) -> &mut T {
        match team {
            Team::Red => &mut self.red,
            Team::Blue => &mut self.blue,
        }
    }
}
