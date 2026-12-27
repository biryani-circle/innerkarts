//! The choices a match is created with.

use crate::rules::Weapon;
use crate::setup::{BotKind, Level};
use crate::team::PerTeam;

/// What `new Game({...})` takes in `server/game.js`, and two things the JavaScript reads
/// from globals: the build fingerprint and the super user's password.
///
/// [`GameConfig::default`] gives the JavaScript constructor's own defaults. The quick match
/// and each private room start from it and change what their settings say.
#[derive(Clone, Debug, PartialEq)]
pub struct GameConfig {
    /// Karts on each side when bots fill the teams (`teamSize`).
    pub team_size: u32,
    /// Captures that win the match (`capLimit`).
    pub cap_limit: u32,
    /// Length of a match before overtime, or 0 for a match without a time limit
    /// (`matchSeconds`).
    pub match_seconds: f64,
    /// Whether bots play at all (`bots`).
    pub bots: bool,
    /// An exact number of bots, or `None` to fill both teams up to
    /// [`GameConfig::team_size`] (`botCount`).
    pub bot_count: Option<u32>,
    /// How well each team's bots drive (`botLevel`, which in JavaScript is one name for
    /// both teams or one per team). Whoever reads a name from outside turns one it does
    /// not know into [`Level::Normal`], as `BOT_LEVELS[name] || BOT_LEVELS.normal` does.
    pub bot_level: PerTeam<Level>,
    /// Use the embedded CTF policy on Hard teams outside the Randomizer.
    pub trained_bots: bool,
    /// The kinds of bots that may join. Empty means all of them (`botStyles`).
    pub bot_styles: Vec<BotKind>,
    /// The weapons loot boxes may hold. Empty means all of them (`items`).
    pub items: Vec<Weapon>,
    /// The Randomizer: every pickup gets a mix (`random`).
    pub random: bool,
    /// Seconds between the first driver arriving and the start (`countdownSeconds`).
    pub countdown_seconds: f64,
    /// Longest overtime. Zero means none (`overtimeSeconds`).
    pub overtime_seconds: f64,
    /// Seconds a dropped flag lies before it goes home (`flagReturnSeconds`).
    pub flag_return_seconds: f64,
    /// Keep simulating with nobody connected, for tests and soak runs (`alwaysRun`).
    pub always_run: bool,
    /// The fingerprint of the rules this server runs, sent in `welcome` so that a browser
    /// holding older scripts reloads (`BUILD` of `server/build.js`).
    pub build: String,
    /// What the super user has to enter (`SUPER_PASSWORD`, see `server/super.js`).
    pub super_password: String,
    /// Whether anyone can be the super user at all (`DEBUG_TOOLS` of `server/super.js`).
    /// Off where everyone plays.
    pub debug_tools: bool,
}

impl GameConfig {
    /// The password of `server/super.js` when `SUPER_PASSWORD` is not set.
    pub const DEFAULT_SUPER_PASSWORD: &'static str = "super user";

    /// The same bot level for both teams.
    pub fn with_bot_level(mut self, level: Level) -> Self {
        self.bot_level = PerTeam {
            red: level,
            blue: level,
        };
        self
    }
}

impl Default for GameConfig {
    fn default() -> Self {
        GameConfig {
            team_size: 4,
            cap_limit: 10,
            match_seconds: 0.0,
            bots: true,
            bot_count: None,
            trained_bots: false,
            bot_level: PerTeam {
                red: Level::Normal,
                blue: Level::Normal,
            },
            bot_styles: Vec::new(),
            items: Vec::new(),
            random: false,
            countdown_seconds: 0.0,
            overtime_seconds: 120.0,
            flag_return_seconds: 20.0,
            always_run: false,
            build: String::new(),
            super_password: Self::DEFAULT_SUPER_PASSWORD.to_owned(),
            debug_tools: true,
        }
    }
}
