//! Loot boxes: where they hover, who collects them and what is inside.

use super::Game;
use super::events::Event;
use crate::arena::Spot;
use crate::kart::Kart;
use crate::rules::rules;
use crate::surfaces::{Pose, body_dist2};

/// A collected box is back after this long (`BOX_RESPAWN_MS`).
const BOX_RESPAWN_MS: f64 = 7000.0;
/// How close any part of a kart has to come, from nose to tail. A little more than it takes
/// to touch the box, so one that is clipped with a corner counts.
const REACH: f64 = 3.2;
/// And in height.
const REACH_UP: f64 = 2.5;

/// Whether a kart is close enough on the ground to a box at this point to set it off or
/// collect it. A Fake Loot Box goes off where a real one would be collected.
pub(super) fn reaches_box(k: &Kart, x: f64, z: f64) -> bool {
    body_dist2(Pose::from(k), x, z) <= REACH * REACH
}

/// One loot box.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct LootBox {
    /// Where it hovers.
    pub at: Spot,
    /// There to be collected.
    pub active: bool,
    /// When a collected one comes back.
    back_at: f64,
}

impl LootBox {
    /// A box ready to be collected.
    pub fn at(spot: &Spot) -> Self {
        LootBox {
            at: *spot,
            active: true,
            back_at: 0.0,
        }
    }
}

impl Game {
    /// Hands each box to the first kart on it that has its hands free: `updateBoxes`.
    pub(super) fn update_boxes(&mut self, now: f64) {
        let weapons = &rules().weapons;
        for i in 0..self.boxes.len() {
            let b = self.boxes[i];
            if !b.active {
                if now >= b.back_at {
                    self.boxes[i].active = true;
                }
                continue;
            }
            let taker = self.players.iter().position(|p| {
                let far =
                    !reaches_box(&p.kart, b.at.x, b.at.z) || (p.kart.y - b.at.y).abs() > REACH_UP;
                let free = p.weapon.is_none() && p.carrying.is_none() && p.dummy.is_none();
                p.alive && free && !far
            });
            let Some(taker) = taker else {
                continue;
            };
            // Drawn by weight: a common weapon is three times as likely as a rare one.
            let pool = &self.item_pool;
            let total = pool
                .iter()
                .fold(0.0, |sum, w| sum + weapons.spec(*w).weight);
            let mut r = self.rng.random() * total;
            let Some(mut weapon) = pool.first().copied() else {
                continue;
            };
            for candidate in pool {
                r -= weapons.spec(*candidate).weight;
                if r <= 0.0 {
                    weapon = *candidate;
                    break;
                }
            }
            self.give_loot(taker, weapon, now);
            self.boxes[i].active = false;
            self.boxes[i].back_at = now + BOX_RESPAWN_MS;
            let player = self.players[taker].id;
            self.events.push(Event::Box { player, weapon });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_box_is_reached_with_any_part_of_the_kart() {
        // Facing along z: its nose and tail reach further than its sides.
        let kart = Kart::new(0.0, 0.0, 0.0, 0.0);
        assert!(reaches_box(&kart, 0.0, 4.0) && reaches_box(&kart, 0.0, -4.0));
        assert!(reaches_box(&kart, 3.1, 0.0) && !reaches_box(&kart, 3.3, 0.0));
        assert!(!reaches_box(&kart, 0.0, 4.2));
    }
}
