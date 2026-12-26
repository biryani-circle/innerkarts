//! The Randomizer: every loot box hands out a weapon that does something else. The
//! functions of `shared/mixes.js`.
//!
//! Each weapon has a few mixes, and every pickup draws one of them. The table of them and
//! the numbers of what they do are data and live in [`crate::rules`]: `MIXES`, `HITS`,
//! `SMALL_STRIKE`, `CARPET`, `SMALL_FIRE`, `FIREBALL`, `CHAIN`, `FREEZE_BURST`,
//! `PUNCH_BURST`, `MIX_NUKE`, `NUKE_CORE`, `BURST_SENTRY_MS`, `OPENS`, `ICE_POOL`, `FREEZE_RAY` and `LOOSE_MINES` are the fields of
//! [`Mixes`]. `tests/rules.rs` replays recorded JavaScript results.

use crate::rng::Rng;
pub use crate::rules::{Hit, Mix, MixDrop, MixGun, MixOpen, MixPunch, MixTrail, Mixes};
use crate::rules::{Weapon, rules};

/// The data of `shared/mixes.js`.
pub fn mixes() -> &'static Mixes {
    &rules().mixes
}

/// The mixes of one weapon, in the order of `MIXES[w]`. An empty list for a weapon the
/// table lacks, which the tests rule out.
pub fn mixes_of(w: Weapon) -> &'static [Mix] {
    mixes().mixes.get(&w).map_or(&[], Vec::as_slice)
}

/// Draws one of a weapon's mixes: `rollMix`. It rolls once.
///
/// # Panics
/// If the weapon has no mixes, where the JavaScript answers `undefined`. Every weapon has
/// one, and a test in [`crate::rules`] says so.
pub fn roll_mix(w: Weapon, rng: &mut Rng) -> &'static Mix {
    let list = mixes_of(w);
    &list[rng.below(list.len())]
}

/// The mix of a weapon that goes by this key: `mixOf`. Nothing for a key it does not have.
pub fn mix_of(w: Weapon, key: &str) -> Option<&'static Mix> {
    mixes_of(w).iter().find(|m| m.key == key)
}

/// The place of a hit in `HITS`, which is its number in a snapshot.
pub fn hit_index(hit: Hit) -> usize {
    hit as usize
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_roll_stays_inside_the_list() {
        let mut rng = Rng::from_seed(3);
        for &w in &rules().weapons.weapon_list {
            for _ in 0..20 {
                let mix = roll_mix(w, &mut rng);
                assert_eq!(mix_of(w, &mix.key), Some(mix));
            }
        }
        assert_eq!(
            roll_mix(Weapon::Heavy, &mut Rng::next_is(0.0)).key,
            "strike"
        );
        assert_eq!(
            roll_mix(Weapon::Heavy, &mut Rng::next_is(0.5)).key,
            "scatter"
        );
        assert_eq!(mix_of(Weapon::Heavy, "no such mix"), None);
    }

    #[test]
    fn hits_are_numbered_as_in_javascript() {
        for (index, hit) in mixes().hits.iter().enumerate() {
            assert_eq!(hit_index(*hit), index);
        }
    }
}
