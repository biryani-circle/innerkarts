//! The one place the time comes from.
//!
//! Every game is told the time with each call and reads no clock itself. All of those
//! times come from the [`Clock`] the engine owns, so replacing it replaces time for the
//! whole server.

use std::time::{Instant, SystemTime, UNIX_EPOCH};

use innerkarts_sim::net::net;

/// The time a manual clock starts at: 14 November 2023, 22:13:20 UTC. Any fixed moment
/// would do. This one is easy to recognise in a log.
pub const MANUAL_EPOCH_MS: f64 = 1_700_000_000_000.0;

/// Tells the games what time it is.
#[derive(Debug)]
pub enum Clock {
    /// Real time: the wall clock as it stood at startup, moved on by a clock that only
    /// runs forwards. A correction of the machine's wall clock while the server runs
    /// therefore never reaches a match as a jump or a step backwards.
    Real {
        /// Milliseconds since the Unix epoch when the server started.
        epoch_ms: f64,
        /// The moment that was read.
        started: Instant,
    },
    /// Test time: it starts at [`MANUAL_EPOCH_MS`] and moves by exactly one tick whenever
    /// a test steps the engine, and never otherwise. With a seed this makes a whole
    /// session repeat itself message for message.
    Manual {
        /// Ticks stepped so far.
        ticks: u64,
    },
}

impl Clock {
    /// A clock that follows real time.
    pub fn real() -> Self {
        // A machine whose clock stands before 1970 gets 1970. Matches only use differences.
        let epoch = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        Clock::Real {
            epoch_ms: epoch.as_secs_f64() * 1000.0,
            started: Instant::now(),
        }
    }

    /// A clock that only a test moves.
    pub const fn manual() -> Self {
        Clock::Manual { ticks: 0 }
    }

    /// Whether a test drives this clock.
    pub const fn is_manual(&self) -> bool {
        matches!(self, Clock::Manual { .. })
    }

    /// Milliseconds since the Unix epoch.
    ///
    /// Real time is given in whole milliseconds, like `Date.now()`, which is what the
    /// JavaScript game was written and recorded against. So is manual time, however
    /// many ticks have passed.
    pub fn now_ms(&self) -> f64 {
        match self {
            Clock::Real { epoch_ms, started } => {
                (epoch_ms + started.elapsed().as_secs_f64() * 1000.0).floor()
            }
            Clock::Manual { ticks } => MANUAL_EPOCH_MS + (*ticks as f64 * net().tick_ms).round(),
        }
    }

    /// Moves a manual clock on by one tick. Real time moves by itself.
    pub fn step(&mut self) {
        if let Clock::Manual { ticks } = self {
            *ticks += 1;
        }
    }

    /// How long something that began at `began` has taken, in milliseconds, for a game's
    /// own measure of its load. A manual clock says zero, because real durations differ
    /// from run to run and would make two runs of a test send different messages.
    pub fn cost_ms(&self, began: Instant) -> f64 {
        match self {
            Clock::Real { .. } => began.elapsed().as_secs_f64() * 1000.0,
            Clock::Manual { .. } => 0.0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_time_moves_only_when_stepped() {
        let mut clock = Clock::manual();
        assert_eq!(clock.now_ms(), MANUAL_EPOCH_MS);
        assert_eq!(clock.now_ms(), MANUAL_EPOCH_MS);
        for _ in 0..net().tick_hz {
            clock.step();
        }
        assert_eq!(clock.now_ms(), MANUAL_EPOCH_MS + 1000.0);
        assert_eq!(clock.cost_ms(Instant::now()), 0.0);
    }

    #[test]
    fn real_time_is_whole_milliseconds_and_does_not_run_backwards() {
        let mut clock = Clock::real();
        let first = clock.now_ms();
        clock.step();
        let second = clock.now_ms();
        assert_eq!(first.fract(), 0.0);
        assert!(second >= first && second - first < 1000.0);
        assert!(first > MANUAL_EPOCH_MS, "this test was written after 2023");
    }
}
