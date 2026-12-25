//! Loot boxes: where they hover, who collects them and what is inside.

use super::Game;
use super::events::Event;
use crate::arena::Spot;
use crate::rules::rules;

/// A collected box is back after this long (`BOX_RESPAWN_MS`).
const BOX_RESPAWN_MS: f64 = 7000.0;
/// How close a kart has to come, on the ground and in height.
const REACH: f64 = 2.7;
const REACH_UP: f64 = 2.5;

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
                let (dx, dz) = (p.kart.x - b.at.x, p.kart.z - b.at.z);
                let far = dx * dx + dz * dz > REACH * REACH || (p.kart.y - b.at.y).abs() > REACH_UP;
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
