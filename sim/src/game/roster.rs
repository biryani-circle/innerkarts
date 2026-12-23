//! Who is in the match: arriving, leaving, choosing a side and being put on the track.

use super::events::Event;
use super::messages::Join;
use super::player::{Player, Trigger};
use super::seats::Role;
use super::{ConnId, Game};
use crate::garage::clean_look;
use crate::js;
use crate::kart::Kart;
use crate::rules::rules;
use crate::team::Team;

/// A wrecked kart is back after this long (`RESPAWN_MS`), and nothing hurts it for this
/// long after (`SPAWN_GUARD_MS`).
pub(super) const RESPAWN_MS: f64 = 3000.0;
const SPAWN_GUARD_MS: f64 = 2500.0;

impl Game {
    /// The first visitor to an idle server gets a full match, not one whose clock already
    /// ran down: `wake`.
    fn wake(&mut self, now: f64) {
        if self.config.always_run || self.occupied() {
            return;
        }
        self.events.clear();
        self.reset_match(now);
    }

    /// The side a newcomer drives for: `pickTeam`. A chosen team is granted while the
    /// sides stay even, counting the bots that can make up the difference.
    fn pick_team(&mut self, wish: Option<Team>) -> Team {
        let humans = self.humans();
        if let Some(wish) = wish {
            let room = humans[wish.other()] + 1; // an even match without any bots
            let limit = match (self.config.bots, self.config.bot_count) {
                (false, _) => room,
                (true, None) => room.max(self.config.team_size),
                (true, Some(bots)) => room + bots,
            };
            if humans[wish] < limit {
                return wish;
            }
        }
        if humans.red != humans.blue {
            return if humans.red < humans.blue {
                Team::Red
            } else {
                Team::Blue
            };
        }
        if self.rng.random() < 0.5 {
            Team::Red
        } else {
            Team::Blue
        }
    }

    /// A socket becomes a driver: `addHuman`.
    pub(super) fn add_human(&mut self, conn: ConnId, join: Join, now: f64) {
        self.wake(now);
        let team = self.pick_team(join.team);
        let id = self.take_id();
        let mut p = Player::new(id, join.name, team, clean_look(&join.look));
        p.conn = Some(conn);
        p.super_user =
            join.wants_super && join.password.as_deref() == Some(&self.config.super_password);
        let (name, super_user) = (p.name.clone(), p.super_user);
        self.players.push(p);
        if let Some(seat) = self.seats.get_mut(&conn) {
            seat.role = Role::Driver(id);
        }
        self.balance_bots(now);
        self.send_welcome(conn, Some((id, team, super_user)));
        self.send_looks(Some(conn), Some(id));
        if let Some(slot) = self.slot_of(id) {
            self.spawn(slot, now);
        }
        self.events.push(Event::Join { name, team });
        self.send_roster(now);
    }

    /// A socket starts to watch: `addWatcher`.
    pub(super) fn add_watcher(&mut self, conn: ConnId, now: f64) {
        self.wake(now);
        self.watchers.push(conn);
        if let Some(seat) = self.seats.get_mut(&conn) {
            seat.role = Role::Watcher;
        }
        self.send_welcome(conn, None);
        self.send_looks(Some(conn), None);
        self.send_roster(now);
    }

    /// A driver leaves: `removePlayer`. `silent` is for a bot that makes room for a
    /// human, which nobody needs to hear about.
    pub(super) fn remove_player(&mut self, id: u32, silent: bool, now: f64) {
        let Some(slot) = self.slot_of(id) else {
            return;
        };
        self.drop_flag(slot, false, now);
        self.cancel_actions(slot);
        // Out of the middle, keeping the others in the order they joined.
        let p = self.players.remove(slot);
        if let Some(seat) = p.conn.and_then(|conn| self.seats.get_mut(&conn)) {
            seat.role = Role::Nobody;
        }
        if !silent {
            self.events.push(Event::Leave {
                name: p.name,
                team: p.team,
            });
            self.balance_bots(now);
            self.send_roster(now);
        }
    }

    /// Puts a kart on the track, at the spawn of its team that is furthest from everyone
    /// else: `spawn`.
    pub(super) fn spawn(&mut self, slot: usize, now: f64) {
        self.drop_flag(slot, false, now); // a flag must not vanish with the old kart
        let spawns = &self.arena.spawns[self.players[slot].team];
        let mut best = None;
        let mut best_d = -1.0;
        for s in spawns {
            let mut d = f64::INFINITY;
            for (other, o) in self.players.iter().enumerate() {
                if o.alive && other != slot {
                    let (dx, dz) = (s.x - o.kart.x, s.z - o.kart.z);
                    d = js::min(d, dx * dx + dz * dz);
                }
            }
            // A little chance, so the same corner is not always first.
            d += self.rng.random() * 4.0;
            if d > best_d {
                best_d = d;
                best = Some(*s);
            }
        }
        let Some(best) = best else {
            return; // an arena without spawns, which the export rules out
        };
        let p = &mut self.players[slot];
        p.kart = Kart::new(best.x, best.y, best.z, best.yaw);
        p.trail.clear();
        p.hp = rules().weapons.max_hp;
        p.alive = true;
        self.cancel_actions(slot);
        let p = &mut self.players[slot];
        p.weapon = None;
        p.ammo = 0;
        p.away_until = 0.0;
        p.shield_until = now + SPAWN_GUARD_MS;
        p.guarded = true;
        p.hurt_by.clear();
        p.last_attacker = 0;
        p.spawn_seq += 1;
        p.controls.clear();
        // Gives still waiting count as handled: the browser must not wait for them.
        let waiting = p
            .fires
            .iter()
            .filter(|m| matches!(m.what, Trigger::Give(_)));
        p.gives += waiting.count() as u32;
        p.fires.clear();
        p.owed = 0;
        p.lag = 0.0;
        p.held = None;
        p.ack = 0.0;
        p.last_input = 0.0;
        match &mut p.bot {
            Some(bot) => {
                bot.held = None;
                if let Some(brain) = &mut bot.brain {
                    brain.reset();
                }
            }
            None => self.tell_respawn(slot, best),
        }
    }
}
