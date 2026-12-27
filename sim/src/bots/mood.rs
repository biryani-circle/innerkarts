//! Short-lived reactions to events the driver can perceive. These have no
//! effect on physical abilities, visibility, damage or spawn protection.

use super::{Driver, DriverId, gap};
use crate::rules::{Weapon, rules};

/// The driver's current disposition.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Mood {
    /// No recent pressure.
    #[default]
    Focused,
    /// Surrounded or being hurt.
    Stressed,
    /// Low health and an enemy close by.
    Scared,
    /// Recently wrecked by a rival.
    Angry,
    /// Just scored, won a fight or activated Invincibility.
    Confident,
}

#[derive(Clone, Debug, Default)]
pub(super) struct Temper {
    pub mood: Mood,
    pub rival: Option<DriverId>,
    grudge_until: f64,
    bold_until: f64,
    stress_until: f64,
    emote_after: f64,
    pub sign: Option<usize>,
    kills: u32,
    deaths: u32,
    caps: u32,
    hp: f64,
}

impl Temper {
    pub fn update(&mut self, me: Driver, seen: &[Driver], now: f64) {
        let scored = me.captures > self.caps;
        let won = me.kills > self.kills;
        if me.deaths > self.deaths {
            self.rival = me.killed_by;
            self.grudge_until = now + 15_000.0;
            self.bold_until = 0.0;
            self.stress_until = 0.0;
        }
        if now >= self.grudge_until || won {
            self.rival = None;
        }
        if scored || won {
            self.bold_until = now + 4_000.0;
        }
        let close = seen.iter().filter(|e| gap(me.kart, e.kart) < 32.0).count();
        if close >= 2 || me.hp < self.hp {
            self.stress_until = now + 2_500.0;
        }
        let next = if me.running == Some(Weapon::Shield) {
            Mood::Confident
        } else if me.hp <= rules().weapons.max_hp * 0.35 && (close > 0 || now < self.stress_until) {
            Mood::Scared
        } else if now < self.stress_until {
            Mood::Stressed
        } else if now < self.bold_until {
            Mood::Confident
        } else if self.rival.is_some() {
            Mood::Angry
        } else {
            Mood::Focused
        };
        // Indices into the same emote wheel as the player. Stagger repeat
        // intervals so a group under fire does not keep calling out together.
        if (scored || next != self.mood) && now >= self.emote_after {
            self.sign = match next {
                _ if scored => Some(11),
                Mood::Confident => Some(8),
                Mood::Angry => Some(5),
                Mood::Scared => Some(10),
                Mood::Stressed if me.carrying => Some(7),
                _ => None,
            };
            if self.sign.is_some() {
                self.emote_after = now + 14_000.0 + f64::from(me.id % 5) * 1_000.0;
            }
        }
        self.mood = next;
        (self.kills, self.deaths, self.caps, self.hp) = (me.kills, me.deaths, me.captures, me.hp);
    }

    pub fn aggression(&self) -> f64 {
        match self.mood {
            Mood::Scared => 0.3,
            Mood::Stressed => 0.65,
            Mood::Confident => 1.3,
            Mood::Angry => 1.1,
            Mood::Focused => 1.0,
        }
    }
}
