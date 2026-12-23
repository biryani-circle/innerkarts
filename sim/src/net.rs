//! How fast the game runs and talks: the rates and limits of `shared/net.js`.
//!
//! The browser takes them from that file and this crate takes them from its export, so the
//! two cannot disagree about how long a step is or how many commands fit in a message.

use serde::Deserialize;

use crate::js;
use crate::rules::rules;

/// Every rate, and every limit that is counted in ticks. The names are those of
/// `shared/net.js`, which explains each one.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "SCREAMING_SNAKE_CASE")]
pub struct Net {
    /// The server moves the karts this many times a second.
    pub tick_hz: u32,
    /// Seconds one step moves a kart.
    pub step: f64,
    /// Milliseconds between two ticks.
    pub tick_ms: f64,
    /// Browsers get the state of the match after every so many ticks.
    pub snapshot_every: u32,
    /// Milliseconds between two snapshots.
    pub snapshot_ms: f64,
    /// Commands the server keeps for a driver. More is a backlog it will not replay.
    pub input_queue_ms: f64,
    /// [`Net::input_queue_ms`] in commands.
    pub input_queue: u32,
    /// Steps the server makes up by repeating the last command while the next are late.
    pub owed_ms: f64,
    /// [`Net::owed_ms`] in steps.
    pub owed_max: u32,
    /// A command older than this is not repeated any more.
    pub input_hold_ms: f64,
    /// The longest frame a browser still drives in full.
    pub longest_frame_ms: f64,
    /// The most commands one message can hold.
    pub batch_max: u32,
    /// Commands a browser keeps until the server confirms them.
    pub pending_ms: f64,
    /// [`Net::pending_ms`] in commands.
    pub pending_max: u32,
    /// After a Sonic Slash, how long until the server has clearly refused it.
    pub slash_give_up_ms: f64,
    /// [`Net::slash_give_up_ms`] in commands.
    pub slash_give_up: u32,
    /// How much of an attacker's recent path counts for a claim of running someone over.
    pub ram_trail_ms: f64,
    /// [`Net::ram_trail_ms`] in ticks.
    pub ram_trail: u32,
    /// Bots decide on every so many ticks and hold the wheel in between.
    pub bot_think_every: u32,
    /// Bot decisions a second.
    pub bot_think_hz: f64,
    /// Seconds between two decisions of a bot.
    pub bot_step: f64,
    /// After a stall the server runs the ticks it missed, up to this much time at once.
    pub catch_up_ms: f64,
    /// [`Net::catch_up_ms`] in ticks.
    pub catch_up_ticks: u32,
}

impl Net {
    /// How many ticks, or commands, fit into a time: `ticksIn` of `shared/net.js`.
    /// Nothing for a time that is negative or not a number.
    pub fn ticks_in(&self, ms: f64) -> u32 {
        js::round(ms / self.tick_ms) as u32
    }
}

/// The rates this build was exported with.
pub fn net() -> &'static Net {
    &rules().net
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_rates_agree_with_each_other() {
        let net = net();
        assert_eq!(net.step, 1.0 / f64::from(net.tick_hz));
        assert_eq!(net.tick_ms, 1000.0 / f64::from(net.tick_hz));
        assert_eq!(net.snapshot_ms, net.tick_ms * f64::from(net.snapshot_every));
        assert_eq!(net.bot_step, net.step * f64::from(net.bot_think_every));
        // The game counts ticks modulo these two.
        assert!(net.snapshot_every > 0 && net.bot_think_every > 0);
    }

    #[test]
    fn limits_are_their_times_in_ticks() {
        let net = net();
        for (ticks, ms) in [
            (net.input_queue, net.input_queue_ms),
            (net.owed_max, net.owed_ms),
            (net.batch_max, net.longest_frame_ms),
            (net.pending_max, net.pending_ms),
            (net.slash_give_up, net.slash_give_up_ms),
            (net.ram_trail, net.ram_trail_ms),
            (net.catch_up_ticks, net.catch_up_ms),
        ] {
            assert_eq!(ticks, net.ticks_in(ms));
        }
    }
}
