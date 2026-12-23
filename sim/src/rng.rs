//! The game's only source of chance.
//!
//! Nothing in this crate rolls dice of its own. Whoever runs a game hands it one of these,
//! so a match can be played again from its seed, in Rust or in JavaScript.

/// The generator `server/simtest.js` puts in place of `Math.random` when it is given a
/// SEED: `seed = (imul(seed, 1664525) + 1013904223) >>> 0`, then `seed / 2 ** 32`.
///
/// Seeded alike and asked the same questions in the same order, this and the JavaScript
/// give the same answers, which is what lets a recorded JavaScript match be replayed here
/// call for call. It repeats after 2^32 numbers. A match draws a few thousand.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rng {
    seed: u32,
}

impl Rng {
    /// Starts where `SEED=<seed> node server/simtest.js` starts.
    pub const fn from_seed(seed: u32) -> Self {
        Self { seed }
    }

    /// Starts from whatever the caller could gather: the time, the operating system's
    /// random numbers. All 64 bits are stirred into the seed, so entropies that differ
    /// only in their high half still start different games.
    pub const fn from_entropy(entropy: u64) -> Self {
        // The finishing steps of SplitMix64.
        let mut z = entropy.wrapping_add(0x9e37_79b9_7f4a_7c15);
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        Self::from_seed((z ^ (z >> 31)) as u32)
    }

    /// The seed that would continue from here. Log it to replay from this point.
    pub const fn seed(&self) -> u32 {
        self.seed
    }

    /// `Math.random()`: at least 0 and less than 1.
    pub fn random(&mut self) -> f64 {
        self.seed = self
            .seed
            .wrapping_mul(1_664_525)
            .wrapping_add(1_013_904_223);
        f64::from(self.seed) / 4_294_967_296.0
    }

    /// `Math.floor(Math.random() * count)`: a place in a list that long.
    /// Zero for an empty list, where JavaScript would also compute 0.
    pub fn below(&mut self, count: usize) -> usize {
        (self.random() * count as f64).floor() as usize
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_below_one_and_inside_the_list() {
        let mut rng = Rng::from_seed(7);
        for _ in 0..10_000 {
            let x = rng.random();
            assert!((0.0..1.0).contains(&x));
            assert!(rng.below(3) < 3);
        }
        assert_eq!(rng.below(0), 0);
    }

    #[test]
    fn entropy_in_the_high_half_counts() {
        assert_ne!(Rng::from_entropy(1), Rng::from_entropy(1 << 32));
    }
}
