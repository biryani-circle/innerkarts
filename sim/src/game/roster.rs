//! Who is in the match: arriving, leaving, choosing a side and being put on the track.

use super::bots::Bot;
use super::events::Event;
use super::messages::Join;
use super::player::{Dummy, DummyKind, Player, Trigger};
use super::seats::Role;
use super::sight::los;
use super::{ConnId, Game};
use crate::garage::{clean_look, preset_look};
use crate::js;
use crate::kart::Kart;
use crate::rules::{Phase, rules};
use crate::team::{PerTeam, Team};
use crate::weapons::KART_LENGTH;

/// A wrecked human can press a button to come back after this long (`RESPAWN_MS`), and
/// nothing hurts a new kart for this long (`SPAWN_GUARD_MS`).
pub(super) const RESPAWN_MS: f64 = 3000.0;
const SPAWN_GUARD_MS: f64 = 2500.0;
/// A human wrecked by someone first sees their own wreck for two seconds and then that
/// driver for three.
pub(super) const KILLCAM_MS: f64 = 5000.0;
/// A driver can change sides this often, so it is no way to dodge a fight.
const SWITCH_MS: f64 = 5000.0;
/// Enemies one super user can have on the track. The oldest makes way (`MAX_DUMMIES`).
const MAX_DUMMIES: usize = 8;
/// A spawn closer than this to another kart is taken. Squared.
const SPAWN_ROOM2: f64 = 9.0;
/// Around a spawn that is taken, karts line up on a grid of this many places each way,
/// this far apart.
const GRID: i32 = 4;
const GRID_STEP: f64 = 3.0;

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

    /// Whether one more human can drive for `wish`, next to the `humans` already there.
    fn has_room(&self, humans: PerTeam<u32>, wish: Team) -> bool {
        let room = humans[wish.other()] + 1; // an even match without any bots
        let limit = match (self.config.bots, self.config.bot_count) {
            (false, _) => room,
            (true, None) => room.max(self.config.team_size),
            (true, Some(bots)) => room + bots,
        };
        humans[wish] < limit
    }

    /// The driver in `slot` changes sides, keeping their name, kart and numbers on the
    /// scoreboard. Bots make up the difference. A driver on the track starts at the new
    /// base at once, a wrecked one when they respawn.
    pub(super) fn switch_team(&mut self, slot: usize, now: f64) {
        let p = &self.players[slot];
        let (Some(conn), id, team, super_user) = (p.conn, p.id, p.team.other(), p.super_user)
        else {
            return;
        };
        if now < p.next_switch {
            self.refuse_team(slot, "wait");
            return;
        }
        let mut others = self.humans();
        others[team.other()] -= 1;
        if !self.has_room(others, team) {
            self.refuse_team(slot, "full");
            return;
        }
        self.drop_flag(slot, false, now);
        self.cancel_actions(slot);
        // The enemies a super user spawned would now be on their own side.
        self.dismiss_dummies(id, now);
        let Some(slot) = self.slot_of(id) else {
            return;
        };
        self.bots.dismiss(id); // what either team knew about this driver
        let p = &mut self.players[slot];
        p.team = team;
        p.next_switch = now + SWITCH_MS;
        let (name, alive) = (p.name.clone(), p.alive);
        self.balance_bots(now);
        self.send_welcome(conn, Some((id, team, super_user)));
        if let Some(slot) = self.slot_of(id).filter(|_| alive) {
            self.spawn(slot, now);
        }
        self.events.push(Event::Join { name, team });
        self.send_roster(now);
    }

    /// The enemies this super user spawned leave.
    fn dismiss_dummies(&mut self, id: u32, now: f64) {
        let owned = |d: &&Player| d.dummy.is_some_and(|dummy| dummy.owner == id);
        let dummies: Vec<u32> = self.players.iter().filter(owned).map(|d| d.id).collect();
        for dummy in dummies {
            self.remove_player(dummy, true, now);
        }
    }

    /// The side a newcomer drives for: `pickTeam`. A chosen team is granted while the
    /// sides stay even, counting the bots that can make up the difference.
    fn pick_team(&mut self, wish: Option<Team>) -> Team {
        let humans = self.humans();
        if let Some(wish) = wish {
            if self.has_room(humans, wish) {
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
        p.super_user = self.config.debug_tools
            && join.wants_super
            && join.password.as_deref() == Some(&self.config.super_password);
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
        self.bots.dismiss(id);
        if let Some(seat) = p.conn.and_then(|conn| self.seats.get_mut(&conn)) {
            seat.role = Role::Nobody;
        }
        if self.bots_kicked == id {
            self.bots_kicked = 0; // whoever kicked them has left
        }
        // The enemies a super user spawned leave with them.
        self.dismiss_dummies(id, now);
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
        let Some(mut best) = best else {
            return; // an arena without spawns, which the export rules out
        };
        // Every spot is taken in a big game: line up on open, level ground around them.
        if best_d < SPAWN_ROOM2 {
            let ground = &self.arena.surfaces;
            let level = |x: f64, z: f64, y: f64| ground.ground_at(x, z, y + 1.0) == y;
            let mut near = f64::INFINITY;
            for s in spawns {
                // Only who stands around this spot can be in the way there.
                let reach = f64::from(GRID) * GRID_STEP + SPAWN_ROOM2;
                let around: Vec<[f64; 2]> = (self.players.iter().enumerate())
                    .filter(|&(other, o)| {
                        let (dx, dz) = (o.kart.x - s.x, o.kart.z - s.z);
                        o.alive && other != slot && dx.abs() < reach && dz.abs() < reach
                    })
                    .map(|(_, o)| [o.kart.x, o.kart.z])
                    .collect();
                let taken = |x: f64, z: f64| {
                    around.iter().any(|&[ox, oz]| {
                        let (dx, dz) = (ox - x, oz - z);
                        dx * dx + dz * dz < SPAWN_ROOM2
                    })
                };
                for i in -GRID..=GRID {
                    for j in -GRID..=GRID {
                        let (x, z) = (
                            s.x + f64::from(i) * GRID_STEP,
                            s.z + f64::from(j) * GRID_STEP,
                        );
                        let far = f64::from(i * i + j * j);
                        if far >= near || taken(x, z) || ground.blocked(x, z, s.y, Some(s.yaw)) {
                            continue;
                        }
                        let flat = [(0.0, 0.0), (2.5, 0.0), (-2.5, 0.0), (0.0, 2.5), (0.0, -2.5)]
                            .into_iter()
                            .all(|(a, b)| level(x + a, z + b, s.y));
                        if !flat {
                            continue;
                        }
                        near = far;
                        best = crate::arena::Spawn { x, z, ..*s };
                    }
                }
            }
        }
        let p = &mut self.players[slot];
        p.kart = Kart::new(best.x, best.y, best.z, best.yaw);
        p.trail.clear();
        p.hp = rules().weapons.max_hp;
        p.alive = true;
        self.cancel_actions(slot);
        // Nobody can move before the start signal, so the protection counts from there.
        let off = match self.phase.phase {
            Phase::Countdown => js::max(now, self.phase.since + self.phase.countdown_ms),
            _ => now,
        };
        let p = &mut self.players[slot];
        p.weapon = None;
        p.ammo = 0;
        p.away_until = 0.0;
        p.blade_until = 0.0;
        p.shield_until = off + SPAWN_GUARD_MS;
        p.guarded = true;
        p.hurt_by.clear();
        p.last_attacker = 0;
        p.spawn_seq += 1;
        p.controls.clear();
        // Gives still waiting count as handled: the browser must not wait for them.
        let waiting = p
            .fires
            .iter()
            .filter(|m| matches!(m.what, Trigger::Give(..)));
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
                self.bots.respawn(p.id, &mut self.rng);
            }
            None => self.tell_respawn(slot, best),
        }
    }

    /// Debugging: an enemy half a kart length in front of the super user in `slot`:
    /// `spawnDummy`. It never shoots, but takes hits, slides and falls like any kart. A
    /// wreck is not replaced.
    pub(super) fn spawn_dummy(&mut self, slot: usize, kind: Option<DummyKind>, now: f64) {
        let Some(kind) = kind else {
            return;
        };
        let p = &self.players[slot];
        if !p.alive || !self.phase.live() {
            return;
        }
        let (owner, team) = (p.id, p.team);
        let k = &p.kart;
        let (sx, sz, yaw) = (js::sin(k.yaw), js::cos(k.yaw), k.yaw);
        let ground = &self.arena.surfaces;
        // Right in front, or just past whoever is there already.
        let mut spot = None;
        for n in 0..4 {
            let d = (1.5 + 1.25 * f64::from(n)) * KART_LENGTH;
            let (x, z) = (k.x + sx * d, k.z + sz * d);
            let y = ground.ground_at(x, z, k.y + 3.0);
            let open = || los(self.arena, [k.x, k.y + 0.9, k.z], [x, y + 0.9, z]);
            let no_way = y == f64::NEG_INFINITY
                || k.y - y > 4.0
                || ground.blocked(x, z, y, Some(yaw))
                || !open();
            if no_way {
                break;
            }
            let taken = self.players.iter().enumerate().any(|(other, o)| {
                let (dx, dz) = (o.kart.x - x, o.kart.z - z);
                o.alive && other != slot && dx * dx + dz * dz < 16.0 && (o.kart.y - y).abs() < 2.0
            });
            if !taken {
                spot = Some([x, y, z]);
                break;
            }
        }
        let Some([x, y, z]) = spot else {
            self.tell_no_room(slot);
            return;
        };
        let owned = |o: &&Player| o.dummy.is_some_and(|dummy| dummy.owner == owner);
        let mine: Vec<u32> = self.players.iter().filter(owned).map(|o| o.id).collect();
        if mine.len() >= MAX_DUMMIES {
            // The oldest joined after its owner, so the owner keeps its slot.
            self.remove_player(mine[0], true, now);
        }
        let id = self.take_id();
        let look = (rules().garage.presets.keys().next())
            .map_or_else(Default::default, |kart| preset_look(kart));
        let mut e = Player::new(id, kind.name().to_owned(), team.other(), look);
        e.bot = Some(Bot::default());
        e.dummy = Some(Dummy { owner, kind, yaw });
        self.dummies = true;
        self.players.push(e);
        self.send_looks(None, Some(id));
        let at = self.players.len() - 1;
        self.spawn(at, now);
        let e = &mut self.players[at];
        e.kart = Kart::new(x, y, z, yaw);
        e.shield_until = 0.0; // can be hit at once
        e.guarded = false;
        if kind == DummyKind::Chase {
            self.bots
                .enlist_chaser(id, team.other(), owner, &mut self.rng);
        }
        self.send_roster(now);
    }

    /// Debugging, on and off: every bot goes, spawned enemies too, and stays away. The
    /// next time the usual ones return: `kickBots`. `id` is the super user who asks.
    pub(super) fn kick_bots(&mut self, id: u32, now: f64) {
        self.bots_kicked = if self.bots_kicked != 0 { 0 } else { id };
        if self.bots_kicked != 0 {
            let bots: Vec<u32> = (self.players.iter())
                .filter(|b| b.is_bot())
                .map(|b| b.id)
                .collect();
            for bot in bots {
                self.remove_player(bot, true, now);
            }
        }
        self.balance_bots(now);
        self.send_roster(now);
        let kicked = self.bots_kicked != 0;
        if let Some(slot) = self.slot_of(id) {
            self.tell_bots_kicked(slot, kicked);
        }
    }
}
