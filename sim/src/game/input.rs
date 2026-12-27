//! What a driver sends while driving, and the queue of commands that moves their kart.
//!
//! A browser sends one command for every step it predicts. The server runs one per tick,
//! so the kart moves here exactly as it did on the driver's screen. Commands describe
//! intent only: a backlog cannot buy extra simulation time, and a gap is covered by
//! repeating the last command for a short while.

use std::collections::HashMap;

use super::Game;
use super::events::Event;
use super::messages::{Drive, Fire, Inbound};
use super::player::{Command, Player, Queued, Trigger};
use crate::js;
use crate::net::net;
use crate::physics::{Input, Stood, collide_karts, ramming, step_kart};
use crate::rules::rules;

/// A shot waits this long for the drive commands sent before it (`FIRE_WAIT_MS`).
const FIRE_WAIT_MS: f64 = 250.0;
/// Presses and releases a driver can have waiting, and gives on top of them.
const FIRES_MAX: usize = 32;
const GIVES_MAX: usize = 64;

/// `Math.max(-1, Math.min(1, v))`: a control, brought into its range.
fn axis(v: f64) -> f64 {
    js::max(-1.0, js::min(1.0, v))
}

/// With more karts than this, bumps are looked for square by square.
const CROWD: usize = 100;

/// How wide such a square is.
const BUMP_SQUARE: f64 = 8.0;

impl Game {
    /// One message from the driver in `slot`: `onMessage`.
    pub(super) fn on_message(&mut self, slot: usize, message: Inbound, now: f64) {
        match message {
            Inbound::Drive(drive) => self.on_drive(slot, drive, now),
            Inbound::Fire(fire) => self.on_fire(slot, fire, now),
            Inbound::Trade(pid) => {
                if !self.config.random
                    && self.can_use(slot, now)
                    && self.players[slot].pickup_id == pid
                {
                    self.players[slot].trade = Some((pid, now + 1500.0));
                }
            }
            Inbound::Ping { c } => {
                if let Some(conn) = self.players[slot].conn {
                    self.on_ping(conn, c, now);
                }
            }
            Inbound::Ram { victim } => self.claim_ram(slot, victim, now),
            Inbound::Emote { index } => {
                let p = &self.players[slot];
                if !self.phase.live() || !p.alive || now < p.next_emote {
                    return;
                }
                let Some(index) = index.filter(|i| *i < rules().garage.emotes.len()) else {
                    return;
                };
                let player = p.id;
                self.players[slot].next_emote = now + rules().garage.emote_ms;
                self.events.push(Event::Emote { player, index });
            }
            // Debugging: a super user takes any weapon. In line with the shots before it,
            // or it would take the weapon of a shot that is still waiting.
            Inbound::Give { weapon, mix, after } => {
                let p = &mut self.players[slot];
                if !p.super_user || p.fires.len() >= GIVES_MAX {
                    return;
                }
                p.fires.push_back(Queued {
                    until: now + FIRE_WAIT_MS,
                    after,
                    what: Trigger::Give(weapon, mix),
                });
                self.flush_fires(slot, now);
            }
            // In line with the drive commands, so it appears where the driver saw the
            // empty spot.
            Inbound::Dummy { kind, after } => {
                let p = &mut self.players[slot];
                if !p.super_user || p.fires.len() >= GIVES_MAX {
                    return;
                }
                p.fires.push_back(Queued {
                    until: now + FIRE_WAIT_MS,
                    after,
                    what: Trigger::Dummy(kind),
                });
                self.flush_fires(slot, now);
            }
            Inbound::Bots => {
                let p = &self.players[slot];
                if p.super_user {
                    self.kick_bots(p.id, now);
                }
            }
            Inbound::SwitchTeam => self.switch_team(slot, now),
            Inbound::Respawn => {
                let p = &self.players[slot];
                if !p.alive && self.phase.live() && now >= p.respawn_at {
                    self.spawn(slot, now);
                }
            }
            // The shell's dispatch has dealt with these before a driver's message gets here.
            Inbound::Join(_) | Inbound::Spectate => {}
        }
    }

    /// `input`: one message carries the commands of one frame, `count` of them, the last
    /// numbered `seq`, all with the same controls. Each moves the kart by one step.
    fn on_drive(&mut self, slot: usize, m: Drive, now: f64) {
        let p = &mut self.players[slot];
        if !p.alive || m.spawn_seq != Some(f64::from(p.spawn_seq)) {
            return;
        }
        let (Some(seq), Some(throttle), Some(steer)) = (m.seq, m.throttle, m.steer) else {
            return;
        };
        if seq <= p.last_input {
            return;
        }
        let batch_max = f64::from(net().batch_max);
        let sent = m.count.map_or(1.0, |n| js::max(1.0, js::min(batch_max, n)));
        let fresh = js::min(sent, seq - p.last_input); // the rest arrived before
        let (throttle, steer) = (axis(throttle), axis(steer));
        // Both are whole and `fresh` is at most a message's worth, so this counts exactly.
        let mut s = seq - fresh + 1.0;
        while s <= seq {
            p.controls.push_back(Command {
                seq: s,
                time: now,
                throttle,
                steer,
            });
            s += 1.0;
        }
        p.last_input = seq;
        while p.controls.len() > net().input_queue as usize {
            p.controls.pop_front();
            p.owed = p.owed.saturating_sub(1);
        }
    }

    /// `fire`: the use button went down or up. It is queued, to shoot from the pose the
    /// driver saw: it waits until the commands sent before it have run.
    fn on_fire(&mut self, slot: usize, m: Fire, now: f64) {
        let p = &mut self.players[slot];
        if m.seq <= p.last_seq {
            return;
        }
        p.last_seq = m.seq;
        if p.fires.len() < FIRES_MAX {
            p.fires.push_back(Queued {
                until: now + FIRE_WAIT_MS,
                after: m.after,
                what: Trigger::Fire(m),
            });
        } else if m.press {
            self.refuse(slot, Some(m.seq));
        }
        self.flush_fires(slot, now);
    }

    /// Runs the presses, releases and gives whose turn has come: `flushFires`.
    pub(super) fn flush_fires(&mut self, slot: usize, now: f64) {
        use crate::rules::Weapon::{Burst, Cannon, Mine};
        loop {
            let p = &self.players[slot];
            let Some(m) = p.fires.front().copied() else {
                return;
            };
            // Wait for the drive commands before it, unless they never came.
            let waits_for_commands = m
                .after
                .is_some_and(|i| i > p.ack && i <= p.last_input && now < m.until);
            if waits_for_commands {
                return;
            }
            // Rounds of the last press still leaving the kart. Another weapon waits for
            // them.
            let rounds_leaving = matches!(p.acting(), Some(Burst | Cannon | Mine));
            if matches!(m.what, Trigger::Give(..)) && rounds_leaving {
                return;
            }
            self.players[slot].fires.pop_front();
            match m.what {
                Trigger::Give(weapon, mix) => self.give(slot, weapon, mix, now),
                // The enemy joins behind everyone, and one that makes way for it joined
                // after this driver: the slot stays this driver's.
                Trigger::Dummy(kind) => self.spawn_dummy(slot, kind, now),
                Trigger::Fire(fire) => self.fire(slot, &fire, now),
            }
        }
    }

    /// One step for every kart, then what touching each other does to them: `moveKarts`.
    pub(super) fn move_karts(&mut self, now: f64, playing: bool) {
        let step = net().step;
        // Who is on the track is settled first, and then everyone's controls, before any
        // kart moves. A bot that fires while it thinks can wreck a kart further down the
        // list: that kart is still asked for its controls (a bot still thinks, a human's
        // queue still moves on), as in the JavaScript, and then stays where it was.
        let mut steering = std::mem::take(&mut self.steering);
        steering.clear();
        let on_track = |(slot, p): (usize, &Player)| p.alive.then_some((slot, Input::STILL));
        steering.extend(self.players.iter().enumerate().filter_map(on_track));
        for (slot, input) in &mut steering {
            *input = self.input_for(*slot, now, playing);
        }
        for &(slot, input) in &steering {
            let p = &mut self.players[slot];
            if !p.alive {
                continue;
            }
            // A kart in a punch flight is hurt by what it slams into. The physics says how
            // hard, at most once in a step, and the game takes the health off when the
            // step is done: where the JavaScript does so in the middle of it, the kart is
            // at the wall either way.
            let mut slammed = None;
            let mut note = |into: f64| slammed = Some(into);
            let crashed: Option<&mut dyn FnMut(f64)> = match p.flight {
                Some(_) => Some(&mut note),
                None => None,
            };
            step_kart(self.arena, &mut p.kart, input, step, crashed);
            if let Some(into) = slammed {
                self.crash(slot, into, now);
            }
        }
        self.steering = steering;
        // Measure the incoming ram before collision response removes the impact speed.
        if playing {
            self.update_contacts(now);
            self.update_flights(now);
            self.update_spreads(now);
        }
        self.bump_karts();
    }

    /// Karts that touch push each other apart: `collideAll`, as [`collide_all`] does it.
    ///
    /// One after the other, each meets the others where they stand by then, with the speeds
    /// everyone had before the first bump. Karts of one team bump into each other. So do enemies, unless one of them has spikes or a star
    /// and runs the other over instead.
    ///
    /// [`collide_all`]: crate::physics::collide_all
    fn bump_karts(&mut self) {
        let mut stood = std::mem::take(&mut self.stood);
        stood.clear();
        let on_track = |p: &&Player| p.alive;
        let standing = |p: &Player| (Stood::from(&p.kart), p.team, ramming(&p.kart));
        stood.extend(self.players.iter().filter(on_track).map(standing));
        // Only karts in the same square or the ones around it can touch. A square is several
        // times as wide as a bump reaches, which leaves room for how far bumps move them.
        // In a small game a list by square is not worth it.
        let square = |at: &Stood| {
            let of = |v: f64| (v / BUMP_SQUARE).floor() as i32;
            (of(at.x), of(at.z))
        };
        let mut squares: HashMap<(i32, i32), Vec<usize>> = HashMap::new();
        let crowded = stood.len() > CROWD;
        if crowded {
            for (i, (at, _, _)) in stood.iter().enumerate() {
                squares.entry(square(at)).or_default().push(i);
            }
        }
        let mut near: Vec<usize> = (0..stood.len()).collect();
        let karts = self.players.iter_mut().filter(|p| p.alive);
        for (i, p) in karts.enumerate() {
            let (at, team, rams) = stood[i];
            if crowded {
                near.clear();
                let (a, b) = square(&at);
                for a in a - 1..=a + 1 {
                    for b in b - 1..=b + 1 {
                        near.extend(squares.get(&(a, b)).into_iter().flatten());
                    }
                }
                near.sort_unstable();
            }
            let bumps = |&&j: &&usize| {
                let (_, other, other_rams) = stood[j];
                j != i && (team == other || !(rams || other_rams))
            };
            let others = near.iter().filter(bumps).map(|&j| stood[j].0);
            collide_karts(self.arena, &mut p.kart, others);
            let k = &p.kart;
            let place = &mut stood[i].0;
            (place.x, place.y, place.z) = (k.x, k.y, k.z);
        }
        self.stood = stood;
    }

    /// What steers a kart in this tick: `inputFor`. Nobody drives outside a match or on
    /// ice, but the queue of a human moves on all the same.
    fn input_for(&mut self, slot: usize, now: f64, playing: bool) -> Input {
        let p = &self.players[slot];
        let driving = playing && p.frozen_until <= now;
        let input = if p.is_bot() {
            self.bot_input(slot, now, driving)
        } else {
            self.next_command(slot, now).map(|command| Input {
                throttle: command.throttle,
                steer: command.steer,
            })
        };
        input.filter(|_| driving).unwrap_or(Input::STILL)
    }

    /// Takes a driver's next command off the queue and returns the one to drive by, if
    /// there is one: `nextCommand`.
    fn next_command(&mut self, slot: usize, now: f64) -> Option<Command> {
        let p = &mut self.players[slot];
        // A late command was already covered by repeating the one before it. Skip it, or
        // every network hiccup would leave the kart that much further behind.
        while p.owed > 0 && p.controls.len() > 1 {
            if let Some(skipped) = p.controls.pop_front() {
                p.ack = skipped.seq;
            }
            p.owed -= 1;
        }
        if let Some(command) = p.controls.pop_front() {
            p.held = Some(command);
            p.ack = command.seq;
            return p.held;
        }
        // Repeat the last one for a while. The driver is told, and does not run it again.
        let recent = p.held.filter(|held| now - held.time < net().input_hold_ms);
        p.owed = if recent.is_some() {
            (p.owed + 1).min(net().owed_max)
        } else {
            0
        };
        recent
    }
}
