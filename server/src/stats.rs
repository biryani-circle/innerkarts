//! How well the server keeps up with its tick rate.
//!
//! One tick has 7.8 ms at 128 a second. The engine times every tick and this keeps the
//! figures that tell whether the machine is big enough: the average, the worst, and how
//! often a tick took longer than its slot.

use std::fmt;
use std::time::Duration;

/// The figures for one stretch of time.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Window {
    /// Ticks run.
    pub ticks: u64,
    /// Time spent in them altogether.
    pub busy: Duration,
    /// The longest one.
    pub worst: Duration,
    /// Ticks that took longer than the time between two ticks.
    pub overruns: u64,
    /// Times the engine fell so far behind that it gave up catching up and started over.
    pub stalls: u64,
}

impl Window {
    fn record(&mut self, took: Duration, budget: Duration) {
        self.ticks += 1;
        self.busy += took;
        self.worst = self.worst.max(took);
        self.overruns += u64::from(took > budget);
    }

    /// The average time of a tick in milliseconds. Zero before the first.
    pub fn average_ms(&self) -> f64 {
        if self.ticks == 0 {
            0.0
        } else {
            self.busy.as_secs_f64() * 1000.0 / self.ticks as f64
        }
    }
}

impl fmt::Display for Window {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{} ticks, average {:.3} ms, worst {:.3} ms, {} over budget, {} stalls",
            self.ticks,
            self.average_ms(),
            self.worst.as_secs_f64() * 1000.0,
            self.overruns,
            self.stalls
        )
    }
}

/// The figures since the last report and since the server started.
#[derive(Debug)]
pub struct TickStats {
    /// The time between two ticks, which one tick should stay under.
    budget: Duration,
    recent: Window,
    total: Window,
}

impl TickStats {
    /// Starts counting. `budget` is the time between two ticks.
    pub fn new(budget: Duration) -> Self {
        TickStats {
            budget,
            recent: Window::default(),
            total: Window::default(),
        }
    }

    /// Counts one tick that took this long, games and sending together.
    pub fn record(&mut self, took: Duration) {
        self.recent.record(took, self.budget);
        self.total.record(took, self.budget);
    }

    /// Counts one time the engine gave up catching up.
    pub fn stall(&mut self) {
        self.recent.stalls += 1;
        self.total.stalls += 1;
    }

    /// The figures since the last call, which starts a new stretch.
    pub fn take_recent(&mut self) -> Window {
        std::mem::take(&mut self.recent)
    }

    /// The figures since the server started.
    pub fn total(&self) -> Window {
        self.total
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: Duration = Duration::from_millis(1);

    #[test]
    fn counts_average_worst_and_overruns() {
        let mut stats = TickStats::new(8 * MS);
        for took in [MS, 3 * MS, 8 * MS, 12 * MS] {
            stats.record(took);
        }
        stats.stall();
        let recent = stats.take_recent();
        assert_eq!((recent.ticks, recent.overruns, recent.stalls), (4, 1, 1));
        assert_eq!(recent.average_ms(), 6.0);
        assert_eq!(recent.worst, 12 * MS);
        assert_eq!(
            recent.to_string(),
            "4 ticks, average 6.000 ms, worst 12.000 ms, 1 over budget, 1 stalls"
        );
    }

    #[test]
    fn a_report_starts_a_new_stretch_but_keeps_the_total() {
        let mut stats = TickStats::new(8 * MS);
        stats.record(MS);
        stats.take_recent();
        stats.record(3 * MS);
        assert_eq!(stats.take_recent().ticks, 1);
        assert_eq!(stats.total().ticks, 2);
        assert_eq!(Window::default().average_ms(), 0.0);
    }
}
