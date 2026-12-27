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
    /// All contacts for one box are judged on the same physics tick.
    pub(super) fn update_boxes(&mut self, now: f64) {
        let mut eligible = Vec::new();
        for i in 0..self.boxes.len() {
            let b = self.boxes[i];
            if !b.active {
                if now >= b.back_at {
                    self.boxes[i].active = true;
                }
                continue;
            }
            eligible.clear();
            for (slot, p) in self.players.iter().enumerate() {
                if !p.alive
                    || p.dummy.is_some()
                    || p.carrying.is_some()
                    || (p.kart.y - b.at.y).abs() > REACH_UP
                    || !reaches_box(&p.kart, b.at.x, b.at.z)
                {
                    continue;
                }
                if let Some(held) = p.weapon {
                    let requested = p
                        .trade
                        .is_some_and(|(id, until)| id == p.pickup_id && now < until)
                        || self
                            .bots
                            .brain(p.id)
                            .is_some_and(|brain| brain.trading_at(i, now, held));
                    if self.config.random
                        || !requested
                        || !self.can_use(slot, now)
                        || !self.item_pool.iter().any(|&w| w != held)
                    {
                        continue;
                    }
                }
                eligible.push(slot);
                if self.config.random {
                    break;
                }
            }
            if eligible.is_empty() || self.item_pool.is_empty() {
                continue;
            }
            // Uniform winner, then a one-in-four chance of a second winner.
            // Preserve the original random stream for uncontested boxes.
            let contested = eligible.len() > 1;
            let first = if contested {
                self.rng.below(eligible.len())
            } else {
                0
            };
            let first = eligible.swap_remove(first);
            self.award_box(first, now);
            if contested && self.rng.random() < 0.25 {
                let other = eligible[self.rng.below(eligible.len())];
                self.award_box(other, now);
            }
            self.boxes[i].active = false;
            self.boxes[i].back_at = now + BOX_RESPAWN_MS;
        }
    }

    fn award_box(&mut self, slot: usize, now: f64) {
        // Reroll only from the room's pool. Nobody can inspect the draw in advance.
        let held = self.players[slot].weapon;
        let weapons = &rules().weapons;
        let options = self.item_pool.iter().copied().filter(|&w| Some(w) != held);
        let total = options.clone().map(|w| weapons.spec(w).weight).sum::<f64>();
        let mut r = self.rng.random() * total;
        let mut weapon = None;
        for w in options {
            weapon = Some(w);
            r -= weapons.spec(w).weight;
            if r <= 0.0 {
                break;
            }
        }
        if let Some(weapon) = weapon {
            self.give_loot(slot, weapon, now);
            self.events.push(Event::Box {
                player: self.players[slot].id,
                weapon,
            });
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
