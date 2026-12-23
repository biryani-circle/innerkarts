//! Chance that has to be unguessable: room codes, and the seed of each match's dice.
//!
//! A match itself rolls its own [`innerkarts_sim::rng::Rng`], which is quick and
//! repeatable and not at all secret. Where it starts, and the code that lets someone into
//! a private room, come from the operating system.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};

/// Thirty-two random bits.
fn bits() -> u32 {
    getrandom::u32().unwrap_or_else(|_| fallback() as u32)
}

/// Random bits for the day the operating system has none to give, which on the systems
/// this runs on does not happen. The standard library keys its hash maps at random, and a
/// fresh map's hasher hands that key back out.
fn fallback() -> u64 {
    RandomState::new().build_hasher().finish()
}

/// A whole number from 0 up to, not including, `count`, every one equally likely.
/// `randomInt(count)` of `node:crypto`. Zero when `count` is zero.
pub fn below(count: usize) -> usize {
    below_with(count, bits)
}

/// [`below`] with the random bits passed in.
fn below_with(count: usize, mut bits: impl FnMut() -> u32) -> usize {
    let Ok(count) = u32::try_from(count) else {
        return 0;
    };
    if count == 0 {
        return 0;
    }
    // Taking the remainder of any 32 bits would favour the small numbers a little. Bits
    // from the uneven stretch at the top are thrown away and drawn again.
    let even = u32::MAX - u32::MAX % count;
    loop {
        let draw = bits();
        if draw < even {
            return (draw % count) as usize;
        }
    }
}

/// Sixty-four random bits to start a match's dice from.
pub fn entropy() -> u64 {
    getrandom::u64().unwrap_or_else(|_| fallback())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_inside_the_range() {
        for count in [1, 2, 28, 1000] {
            for _ in 0..200 {
                assert!(below(count) < count);
            }
        }
        assert_eq!(below(0), 0);
    }

    #[test]
    fn draws_again_rather_than_favouring_small_numbers() {
        // With three choices the top of the range, from 4294967295, is uneven.
        let mut draws = [u32::MAX, 7].into_iter();
        assert_eq!(below_with(3, || draws.next().unwrap()), 1);
    }

    #[test]
    fn the_fallback_differs_from_call_to_call() {
        assert_ne!(fallback(), fallback());
    }
}
