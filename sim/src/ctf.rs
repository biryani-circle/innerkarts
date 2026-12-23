//! Capture the Flag rules that the server, bots and browser must agree on: the functions
//! of `shared/ctf.js`. Its tables are data and live in [`crate::rules`].

use crate::rules::Phase;

/// Karts can drive and fight: `isLive`. Before the match starts this is a warm-up.
pub const fn is_live(phase: Phase) -> bool {
    matches!(phase, Phase::Waiting | Phase::Playing | Phase::Overtime)
}

/// Flags can be taken and captured: `isScoring`.
pub const fn is_scoring(phase: Phase) -> bool {
    matches!(phase, Phase::Playing | Phase::Overtime)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rules::rules;

    #[test]
    fn a_match_that_scores_is_live() {
        for phase in &rules().ctf.phases {
            assert!(is_live(*phase) || !is_scoring(*phase));
        }
        assert!(is_live(Phase::Waiting) && !is_scoring(Phase::Waiting));
        assert!(!is_live(Phase::Countdown) && !is_live(Phase::Ended));
    }
}
