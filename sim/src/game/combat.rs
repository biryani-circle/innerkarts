//! The use button and what follows from it: one pickup, one action.
//!
//! A pickup goes empty -> ready -> (charging | executing) -> empty. A straight shot leaves
//! at once, a sequence (bullets, the Machine Gun, mines, spikes, a star, a cannon volley)
//! runs its course over the next ticks, and a throw is aimed while the button is held.
//! Here too: damage, wrecks, ice and running karts over.

use super::Game;
use super::events::{Cause, Event};
use super::lagcomp::At;
use super::messages::Fire;
use super::mixed::Unleashed;
use super::player::{Action, By, Charge, MixAsked, Ram};
use super::roster::{KILLCAM_MS, RESPAWN_MS};
use super::shots::shake_off;
use super::sight::los;
use super::traps::{StrikeCall, StrikeOver};
use crate::arena::kill_y;
use crate::js;
use crate::mixes::{Hit, Mix, MixTrail, mixes, roll_mix};
use crate::net::net;
use crate::physics::{freeze_kart, knock_kart};
use crate::rules::{Family, ProjKind, Weapon, rules};
use crate::solid::KART_RADIUS;
use crate::surfaces::{Pose, bodies_touch, body_dist2};
use crate::team::Team;
use crate::weapons::{
    ball_launch, carpet_power, charge_power, lob_launch, orbit_ball, slash_hits, slash_kart,
};

/// Damage this recent earns credit for a wreck (`ASSIST_MS`).
const ASSIST_MS: f64 = 6000.0;
/// A claim of having run someone over counts if the star or the spikes were active this
/// recently.
const RAM_CLAIM_MS: f64 = 350.0;
/// The driver's own word on how long a throw was held is taken unless it is further than
/// this from what the server measured, in seconds. The time between two messages wobbles.
const HELD_TRUST: f64 = 0.2;
/// A katana driver who comes out this soon after a Spiky drove onto the exit dies with it,
/// in ms.
const EXIT_MS: f64 = 50.0;
/// What a star or a Spiky leaves behind lies this far behind the middle of the kart.
const TRAIL_BEHIND: f64 = 3.0;

/// A gun that picks its own target: a Machine Gun on a kart, or a Lob Sentry.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Muzzle {
    /// What the tracer names as its source: the kart or the sentry.
    pub id: u32,
    /// Who gets the credit.
    pub owner: u32,
    /// Whose side it is on.
    pub team: Team,
    /// Where it fires from.
    pub at: [f64; 3],
}

impl Game {
    // ---------- the button ----------

    /// A press or a release whose turn has come: `fire`.
    pub(super) fn fire(&mut self, slot: usize, m: &Fire, now: f64) {
        let weapons = &rules().weapons;
        let p = &self.players[slot];
        if m.pickup != Some(f64::from(p.pickup_id)) {
            if m.press {
                self.refuse(slot, Some(m.seq));
            }
            return;
        }
        if p.carrying.is_some() {
            if m.press && p.alive && self.phase.live() && p.frozen_until <= now {
                self.drop_flag(slot, false, now);
            }
            return;
        }
        let p = &mut self.players[slot];
        p.view = m.view.map_or(weapons.view_delay_ms, |b| {
            js::max(weapons.view_delay_ms, js::min(weapons.max_view_delay_ms, b))
        });
        p.lag = m.seen.map_or(0.0, |v| {
            js::max(0.0, js::min(weapons.max_catch_up_ms, now - v))
        });
        if m.press {
            self.press(slot, m.seq, now);
        } else {
            self.release(slot, m.cancel, m.held, now);
        }
    }

    /// The super user takes a weapon: `give`. Counted even when nothing is given, so the
    /// browser knows its request was dealt with. `mix` is the mix asked for with it.
    pub(super) fn give(&mut self, slot: usize, weapon: Option<Weapon>, mix: MixAsked, now: f64) {
        let p = &mut self.players[slot];
        p.gives += 1;
        let able = p.alive && p.carrying.is_none() && p.frozen_until <= now;
        let (Some(weapon), true) = (weapon, able && self.phase.live()) else {
            return;
        };
        self.cancel_actions(slot);
        match mix {
            MixAsked::Loot => self.give_loot(slot, weapon, now),
            MixAsked::This(mix) => self.give_weapon(slot, weapon, mix, now),
        }
    }

    /// Hands a kart a pickup as a loot box does: with a mix drawn for it when the
    /// Randomizer is on. `giveWeapon` without a mix named.
    pub(super) fn give_loot(&mut self, slot: usize, weapon: Weapon, now: f64) {
        let mix = (self.config.random).then(|| roll_mix(weapon, &mut self.rng));
        self.give_weapon(slot, weapon, mix, now);
    }

    /// Hands a kart a pickup, with this mix or none: `giveWeapon`.
    pub(super) fn give_weapon(
        &mut self,
        slot: usize,
        weapon: Weapon,
        mix: Option<&'static Mix>,
        now: f64,
    ) {
        let p = &mut self.players[slot];
        p.kart.orbit_t = 0.0;
        p.kart.star_t = 0.0;
        p.weapon = Some(weapon);
        p.mix = mix;
        p.ammo = rules().weapons.spec(weapon).count;
        if let Some(times) = mix.and_then(|mix| mix.times).filter(|times| *times != 0) {
            p.ammo = times;
        }
        p.cuts = 0;
        p.pickup_id += 1;
        p.trade = None;
        p.charge = None;
        p.action = None;
        p.cd_until = now;
    }

    /// The pickup is used up: `spend`.
    pub(super) fn spend(&mut self, slot: usize) {
        let p = &mut self.players[slot];
        p.kart.orbit_t = 0.0;
        p.kart.star_t = 0.0;
        p.weapon = None;
        p.mix = None;
        p.ammo = 0;
        p.charge = None;
        p.action = None;
    }

    /// Whatever the kart was doing stops, and it thaws: `cancelActions`.
    pub(super) fn cancel_actions(&mut self, slot: usize) {
        let p = &mut self.players[slot];
        p.glove = None;
        p.kart.orbit_t = 0.0;
        p.kart.star_t = 0.0;
        p.charge = None;
        p.action = None;
        p.kart.ice_t = 0.0;
        p.frozen_until = 0.0;
    }

    /// Spawn protection is for getting away, not for attacking or stealing behind it:
    /// `dropGuard`.
    pub(super) fn drop_guard(&mut self, slot: usize) {
        let p = &mut self.players[slot];
        if p.guarded {
            p.guarded = false;
            p.shield_until = 0.0;
        }
    }

    pub(super) fn can_use(&self, slot: usize, now: f64) -> bool {
        let p = &self.players[slot];
        p.alive
            && p.carrying.is_none()
            && p.weapon.is_some()
            && self.phase.live()
            && p.action.is_none()
            && p.charge.is_none()
            && now >= p.cd_until
            && p.frozen_until <= now
    }

    fn shoot_event(&mut self, slot: usize, weapon: Weapon) {
        let p = &self.players[slot];
        self.events.push(Event::Shoot {
            weapon,
            player: p.id,
            x: p.kart.x,
            z: p.kart.z,
        });
    }

    /// The button went down: `press`. `seq` tags the projectiles, so the shooter's
    /// browser can match them to the ones it drew.
    pub(super) fn press(&mut self, slot: usize, seq: f64, now: f64) {
        if !self.can_use(slot, now) {
            self.refuse(slot, Some(seq));
            return;
        }
        self.drop_guard(slot);
        let seq_rules = &rules().weapons.seq;
        let p = &mut self.players[slot];
        p.trade = None;
        p.shot_seq = Some(seq);
        p.shot_n = 0.0;
        let Some(weapon) = p.weapon else {
            return;
        };
        // The mix of what it fires, also once the weapon is spent.
        let mix = p.mix;
        p.using = mix;
        let spec = rules().weapons.spec(weapon);
        match spec.family {
            Family::Lob => {
                p.charge = Some(Charge { t0: now - p.lag });
                let player = p.id;
                self.events.push(Event::Charge { player });
            }
            Family::Seq => {
                // The gun spins up from the moment the driver pressed.
                let t0 = if weapon == Weapon::Minigun {
                    now - js::min(p.lag, seq_rules.minigun_startup)
                } else {
                    now
                };
                p.action = Some(Action::new(weapon, t0, now, mix));
                p.met.clear();
                if weapon == Weapon::Shield {
                    p.shield_until = now + f64::from(spec.count) * 1000.0;
                    p.kart.star_t = f64::from(spec.count);
                }
                if weapon == Weapon::Orbit {
                    p.kart.orbit_t = seq_rules.orbit_ms / 1000.0;
                }
                self.shoot_event(slot, weapon);
            }
            Family::Shot => match weapon {
                Weapon::Decoy => {
                    let open = mix.and_then(|mix| mix.open);
                    self.drop_trap(slot, now, true, None, open, now);
                    self.spend(slot);
                }
                Weapon::Powerpunch => {
                    self.spend(slot);
                    self.punch(slot, now);
                }
                Weapon::Slash => {
                    let cuts = p.cuts + 1;
                    self.spend(slot);
                    self.slash(slot, now);
                    let times = mix.and_then(|mix| mix.times).unwrap_or(1);
                    if times > cuts && self.players[slot].alive {
                        // A new pickup as far as the browser is concerned.
                        self.give_weapon(slot, weapon, mix, now);
                        let p = &mut self.players[slot];
                        p.cuts = cuts;
                        p.ammo = times - cuts;
                        p.cd_until = p.away_until;
                    }
                }
                _ => {
                    self.shoot_event(slot, weapon);
                    self.spend(slot);
                    let kind = match weapon {
                        Weapon::Heavy => ProjKind::Heavy,
                        Weapon::Frost => ProjKind::Frost,
                        _ => ProjKind::Rocket,
                    };
                    self.spawn_shots(slot, kind, false, now);
                }
            },
        }
    }

    /// The button came up: `release`. `held` is how long the driver's own browser says
    /// it was down, in seconds. It is used unless it is far off, since the time between
    /// two messages wobbles.
    pub(super) fn release(&mut self, slot: usize, cancel: bool, held: Option<f64>, now: f64) {
        let p = &mut self.players[slot];
        let Some(charge) = p.charge else {
            // Ice or a flag ended the aiming first.
            if !cancel && p.weapon.is_some() && p.action.is_none() {
                let seq = p.shot_seq;
                self.refuse(slot, seq);
            }
            return;
        };
        if cancel || !p.alive || !self.phase.live() {
            p.charge = None;
            return;
        }
        let own = js::max(0.0, now - p.lag - charge.t0) / 1000.0;
        let held = held.filter(|held| (held - own).abs() < HELD_TRUST);
        self.throw_lob(slot, held.unwrap_or(own), now);
    }

    /// Throws what was being aimed, after `held_s` seconds of holding: `throwLob`.
    pub(super) fn throw_lob(&mut self, slot: usize, held_s: f64, now: f64) {
        let p = &mut self.players[slot];
        p.charge = None;
        let Some(weapon) = p.weapon else {
            return;
        };
        let power = charge_power(held_s, weapon);
        let using = p.using;
        if let Some(carpet) = using.and_then(|mix| mix.carpet).filter(|n| *n != 0) {
            // A carpet of airstrikes along the aimed line, from the near end to the far
            // one, without anything being thrown.
            let line = &mixes().carpet;
            self.shoot_event(slot, Weapon::Airstrike);
            self.spend(slot);
            for i in 0..carpet {
                let p = &self.players[slot];
                let aim = carpet_power(power, i, carpet, line.gap);
                let s = lob_launch(&p.kart, aim, Weapon::Cannon);
                let call = StrikeCall {
                    at: [
                        s.flight.x + s.flight.vx * s.time,
                        p.kart.y,
                        s.flight.z + s.flight.vz * s.time,
                    ],
                    vx: s.flight.vx,
                    vz: s.flight.vz,
                    owner: p.id,
                    team: p.team,
                    fx: None,
                };
                let over = StrikeOver {
                    delay_ms: Some(line.delay_ms + f64::from(i) * line.every_ms),
                    ..StrikeOver::small()
                };
                self.call_strike(call, over, now);
            }
            return;
        }
        if weapon == Weapon::Cannon {
            let volley = self.next_volley;
            self.next_volley += 1;
            self.players[slot].action = Some(Action {
                power,
                volley: Some(volley),
                ..Action::new(weapon, now, now, using)
            });
            return;
        }
        self.shoot_event(slot, weapon);
        let p = &self.players[slot];
        let lob = lob_launch(&p.kart, power, weapon);
        if weapon == Weapon::Airstrike {
            // Everyone is warned about the zone before the first rocket falls.
            let strike = &rules().weapons.strike;
            let lands = js::round(now - p.lag + lob.time * 1000.0);
            self.events.push(Event::Zone {
                player: p.id,
                team: p.team,
                x: lob.flight.x + lob.flight.vx * lob.time,
                z: lob.flight.z + lob.flight.vz * lob.time,
                until: lands + strike.delay_ms + strike.ms,
            });
        }
        self.spend(slot);
        let (kind, life) = match weapon {
            Weapon::Sentry => (ProjKind::Sentry, None),
            // The call is through when it is back at the height it was made from.
            Weapon::Airstrike => (ProjKind::Airstrike, Some(lob.time)),
            Weapon::Molotov => (ProjKind::Molotov, None),
            _ => (ProjKind::Sticky, None),
        };
        self.spawn_shot(slot, kind, lob.flight, None, lob.arm, life, now);
    }

    /// A Sonic Slash: the kart is at the end of its line at once, and everyone on the
    /// line is cut: `slash`.
    fn slash(&mut self, slot: usize, now: f64) {
        let weapons = &rules().weapons;
        let p = &mut self.players[slot];
        let path = slash_kart(self.arena, &mut p.kart);
        p.away_until = now + weapons.slash.away_ms; // nothing touches it until it is back
        // And spikes lose to the blade for a moment longer.
        p.blade_until = p.away_until + weapons.slash.guard_ms;
        let (id, team) = (p.id, p.team);
        let last = path.points.len() - 1;
        let sketch = path.points.iter().enumerate();
        self.events.push(Event::Slash {
            player: id,
            path: sketch
                .filter(|(i, _)| i % 5 == 0 || *i == last)
                .map(|(_, at)| *at)
                .collect(),
        });
        for e in 0..self.players.len() {
            let victim = &self.players[e];
            if !victim.alive || victim.team == team {
                continue;
            }
            let spiky = victim.acts(Weapon::Orbit);
            let poses = self.poses(e, slot, now);
            if poses.any(|o| slash_hits(self.arena, &path, o.pose(), o.y)) {
                self.damage(e, weapons.max_hp, id, Cause::Slash, now);
            }
            // As the driver saw it: whoever comes out on top of a Spiky dies with it.
            let (p, victim) = (&self.players[slot], &self.players[e]);
            if spiky && !victim.alive && p.alive && on_top(At::from(&p.kart), poses.last()) {
                self.impale(slot, e, now);
            }
        }
        // Shots that were already on their way have lost the kart.
        let p = &self.players[slot];
        for shot in &mut self.shots {
            shake_off(p, shot, now);
        }
    }

    /// Whoever comes out on top of a Spiky dies with it: `impale`.
    fn impale(&mut self, slot: usize, spiky: usize, now: f64) {
        let p = &mut self.players[slot];
        p.away_until = 0.0;
        p.blade_until = 0.0;
        let by = self.players[spiky].id;
        self.damage(slot, rules().weapons.max_hp, by, Cause::Orbit, now);
    }

    // ---------- weapons that take time ----------

    /// One tick of every throw being aimed and every sequence running: `updateActions`.
    pub(super) fn update_actions(&mut self, now: f64) {
        let weapons = &rules().weapons;
        let seq = &weapons.seq;
        for slot in 0..self.players.len() {
            if self.players[slot].glove.is_some() {
                self.update_glove(slot, now);
            }
            let Some(action) = self.players[slot].action else {
                continue;
            };
            let mix = action.mix;
            let count = weapons.spec(action.weapon).count;
            match action.weapon {
                Weapon::Burst => {
                    // Heading is sampled for each volley, so turning while it runs sprays
                    // the shots.
                    // A mix fires only the middle shot of each volley, as boxing gloves.
                    let single = mix.is_some_and(|mix| mix.single);
                    let named = if single {
                        Weapon::Powerpunch
                    } else {
                        Weapon::Burst
                    };
                    while self.round_due(slot, count, seq.burst_gap, now).is_some() {
                        self.spawn_shots(slot, ProjKind::Bullet, single, now);
                        self.shoot_event(slot, named);
                    }
                    self.count_down(slot, count);
                }
                Weapon::Minigun => {
                    let elapsed = js::max(0.0, now - action.t0 - seq.minigun_startup);
                    let rounds = js::min(
                        f64::from(count),
                        (elapsed * weapons.gun.rate / 1000.0).floor(),
                    ) as u32;
                    // Only the rounds due this tick, so the HUD and the damage use the
                    // same clock. They are spent whether or not there is anyone to hit.
                    if rounds > action.done {
                        let p = &self.players[slot];
                        let k = &p.kart;
                        let gun = Muzzle {
                            id: p.id,
                            owner: p.id,
                            team: p.team,
                            at: [k.x, k.y + 1.7, k.z],
                        };
                        let fired = f64::from(rounds - action.done);
                        let seared = mix.map(|mix| (mix, slot));
                        let rest =
                            self.fire_at(gun, action.rest, fired, Cause::Minigun, seared, now);
                        if let Some(action) = &mut self.players[slot].action {
                            action.rest = rest;
                        }
                    }
                    let p = &mut self.players[slot];
                    if let Some(action) = &mut p.action {
                        action.done = rounds;
                    }
                    p.ammo = count - rounds;
                    if p.ammo == 0 {
                        self.spend(slot);
                    }
                }
                Weapon::Mine => {
                    let drop = mix.and_then(|mix| mix.drop);
                    while let Some(due) = self.round_due(slot, count, seq.mine_gap, now) {
                        self.drop_trap(slot, due, false, drop, None, now);
                    }
                    self.count_down(slot, count);
                }
                Weapon::Shield | Weapon::Orbit => {
                    let end = action.t0 + f64::from(count) * 1000.0;
                    let p = &mut self.players[slot];
                    p.ammo = js::max(0.0, ((end - now) / 1000.0).ceil()) as u32;
                    if now >= end {
                        self.spend(slot);
                    } else if mix.is_none_or(|mix| mix.touch.is_none()) {
                        p.ram = Some(Ram {
                            how: if action.weapon == Weapon::Orbit {
                                Cause::Orbit
                            } else {
                                Cause::Shield
                            },
                            at: now,
                        });
                    }
                    if action.weapon == Weapon::Orbit && self.players[slot].action.is_some() {
                        self.orbit_contacts(slot, now - action.t0, now);
                    }
                    // What a mixed star leaves behind while it lasts.
                    let trail = mix.and_then(|mix| mix.trail.zip(mix.gap));
                    let p = &mut self.players[slot];
                    if let (Some((trail, gap)), Some(running)) = (trail, &mut p.action) {
                        if now >= running.next {
                            running.next = now + gap;
                            let k = &p.kart;
                            let at = [
                                k.x - js::sin(k.yaw) * TRAIL_BEHIND,
                                k.y + 0.3,
                                k.z - js::cos(k.yaw) * TRAIL_BEHIND,
                            ];
                            let by = By {
                                owner: p.id,
                                team: p.team,
                            };
                            let fx = match trail {
                                MixTrail::Fire => Hit::Fire,
                                MixTrail::Lay => Hit::Lay,
                            };
                            self.unleash(fx, at, by, Unleashed::default(), now);
                        }
                    }
                }
                Weapon::Cannon => {
                    let balls = seq.cannon_balls;
                    while self.round_due(slot, balls, seq.cannon_gap, now).is_some() {
                        // `round_due` has counted this ball already.
                        let ball = self.players[slot]
                            .action
                            .map_or(0, |action| action.done.saturating_sub(1));
                        self.shoot_event(slot, Weapon::Cannon);
                        // A mix fires Lob-Grenukes, which fly their own arc.
                        let fires = mix.and_then(|mix| mix.fires);
                        let kind = match fires {
                            Some(Weapon::Sticky) => ProjKind::Sticky,
                            _ => ProjKind::Shell,
                        };
                        let thrown = fires.unwrap_or(Weapon::Cannon);
                        let k = &self.players[slot].kart;
                        let lob = ball_launch(k, action.power, ball, thrown);
                        let volley = action.volley;
                        self.spawn_shot(slot, kind, lob.flight, volley, lob.arm, None, now);
                    }
                    let done = self.players[slot].action.map(|action| action.done);
                    if done == Some(balls) {
                        self.spend(slot);
                    }
                }
                // No other weapon runs as a sequence.
                _ => {}
            }
        }
    }

    /// If the next round of the sequence in `slot` is due, counts it and returns the time
    /// it was due at. The loops of `updateActions` that read
    /// `while (now >= a.next && a.i < count) { ...; a.i++; a.next += gap; }`.
    ///
    /// The JavaScript counts after the round has left and this counts before. Nothing a
    /// round does reads the count, and a round cannot end the sequence of its own kart.
    fn round_due(&mut self, slot: usize, count: u32, gap: f64, now: f64) -> Option<f64> {
        let action = self.players[slot].action.as_mut()?;
        if now < action.next || action.done >= count {
            return None;
        }
        let due = action.next;
        action.done += 1;
        action.next += gap;
        Some(due)
    }

    /// Shows what is left of a sequence that counts rounds, and ends it after the last.
    fn count_down(&mut self, slot: usize, count: u32) {
        let p = &mut self.players[slot];
        let done = p.action.map_or(count, |action| action.done);
        p.ammo = count.saturating_sub(done);
        if done >= count {
            self.spend(slot);
        }
    }

    /// The spikes of a Spiky-Go-Round wreck whoever they reach, `elapsed` ms into their
    /// spin: `orbitContacts`. Two sets of spikes wreck each other.
    fn orbit_contacts(&mut self, slot: usize, elapsed: f64, now: f64) {
        let weapons = &rules().weapons;
        let (id, team) = (self.players[slot].id, self.players[slot].team);
        for i in 0..weapons.seq.orbit_balls {
            let k = &self.players[slot].kart;
            let centre = [k.x, k.y + 0.8, k.z];
            let ball = orbit_ball(k.x, k.y, k.z, elapsed, i);
            for e in 0..self.players.len() {
                let enemy = &self.players[e];
                if !enemy.alive || enemy.team == team || enemy.shield_until > now {
                    continue;
                }
                let ek = &enemy.kart;
                let out_of_reach = (ek.y + 0.6 - ball.y).abs() > 2.0;
                let reached = !out_of_reach
                    && self
                        .poses(e, slot, now)
                        .any(|o| body_dist2(o.pose(), ball.x, ball.z) < 2.2 * 2.2);
                if !reached || !los(self.arena, centre, [ek.x, ek.y + 0.8, ek.z]) {
                    continue;
                }
                // The balls of a mixed Spiky go off instead, each once.
                if self.players[slot].acting_mix().is_some() {
                    self.touch_off(slot, e, Some(i), now);
                    continue;
                }
                let (clash, enemy_id) = (enemy.acts(Weapon::Orbit), enemy.id);
                self.damage(e, weapons.max_hp, id, Cause::Orbit, now);
                if !self.players[slot].alive {
                    return; // cut by a katana
                }
                if clash {
                    self.damage(slot, weapons.max_hp, enemy_id, Cause::Orbit, now);
                    return;
                }
            }
        }
    }

    /// The slot of the closest enemy of `team` in view of a gun at `at`, no further than
    /// `range`: `gunTarget`.
    pub(super) fn gun_target(
        &self,
        team: Team,
        at: [f64; 3],
        range: f64,
        now: f64,
    ) -> Option<usize> {
        let mut best = None;
        let mut best_d = range;
        for (slot, e) in self.players.iter().enumerate() {
            if !e.alive || e.team == team || e.away_until > now {
                continue;
            }
            let chest = [e.kart.x, e.kart.y + 0.9, e.kart.z];
            let d = js::hypot3(chest[0] - at[0], chest[1] - at[1], chest[2] - at[2]);
            if d > best_d || !los(self.arena, at, chest) {
                continue;
            }
            best = Some(slot);
            best_d = d;
        }
        best
    }

    /// A gun fires `rounds` at the closest enemy in view, in any direction: `fireAt`.
    /// `rest` is the part of a health point its earlier rounds left over. Returns what is
    /// left over now.
    ///
    /// `mix` is the mix of a Machine Gun and the slot of its gunner: its rounds do less
    /// damage and something else besides.
    pub(super) fn fire_at(
        &mut self,
        gun: Muzzle,
        rest: f64,
        rounds: f64,
        how: Cause,
        mix: Option<(&'static Mix, usize)>,
        now: f64,
    ) -> f64 {
        let weapons = &rules().weapons;
        let (range, full) = if how == Cause::Sentry {
            (weapons.sentry.range, weapons.sentry.power)
        } else {
            (weapons.gun.range, weapons.gun.power)
        };
        let power = full * mix.and_then(|(mix, _)| mix.power).unwrap_or(1.0);
        let Some(slot) = self.gun_target(gun.team, gun.at, range, now) else {
            return rest;
        };
        let e = &self.players[slot];
        self.events.push(Event::Tracer {
            gun: gun.id,
            victim: e.id,
            from: gun.at,
            to: [e.kart.x, e.kart.y + 0.9, e.kart.z],
            mix: mix.and_then(|(mix, _)| mix.gun),
        });
        if let Some((mix, gunner)) = mix {
            self.sear(gunner, slot, mix, rounds, now);
        }
        let due = rest + rounds * power;
        if due >= 100.0 {
            self.damage(slot, (due / 100.0).floor(), gun.owner, how, now);
        }
        due % 100.0
    }

    // ---------- harm ----------

    /// Takes health off a kart, and wrecks it at zero: `damage`. `attacker` is an id, or
    /// 0 for nobody.
    pub(super) fn damage(&mut self, slot: usize, amount: f64, attacker: u32, how: Cause, now: f64) {
        let max_hp = rules().weapons.max_hp;
        let t = &self.players[slot];
        if !t.alive || t.shield_until > now || t.away_until > now || self.leaving(slot, now) {
            return;
        }
        if how == Cause::Orbit && t.blade_until > now {
            // Spikes lose to the blade of a Sonic Slash that has just come out.
            let Some(spiky) = self.slot_of(attacker) else {
                return;
            };
            let other = &self.players[spiky];
            if !other.acts(Weapon::Orbit) {
                return;
            }
            // It drove onto the exit while the blade was away.
            let both =
                now - t.away_until < EXIT_MS && on_top(At::from(&t.kart), At::from(&other.kart));
            let id = t.id;
            self.damage(spiky, max_hp, id, Cause::Slash, now);
            if both && !self.players[spiky].alive {
                self.impale(slot, spiky, now);
            }
            return;
        }
        let t = &mut self.players[slot];
        let mut amount = amount;
        if let Some(action) = t.action.as_mut().filter(|a| a.weapon == Weapon::Orbit) {
            if amount < max_hp {
                // A tenth is blocked. Tallied across hits, so health stays a whole number.
                let spared = action.spared + amount;
                action.spared = spared % 10.0;
                amount -= (spared / 10.0).floor();
            }
        }
        t.hp -= amount;
        if attacker != 0 && attacker != t.id {
            t.last_attacker = attacker;
            t.last_attack_t = now;
            t.hurt_by(attacker, now);
        }
        let (victim, wrecked) = (t.id, t.hp <= 0.0);
        self.events.push(Event::Hit { victim, attacker });
        if wrecked {
            let by = self.slot_of(attacker);
            self.kill(slot, by, how, now);
        }
    }

    /// A blast throws a kart: `knock`.
    pub(super) fn knock(&mut self, slot: usize, [vx, vy, vz]: [f64; 3], now: f64) {
        let t = &mut self.players[slot];
        if !t.alive || js::max(t.shield_until, t.away_until) > now {
            return;
        }
        knock_kart(&mut t.kart, vx, vy, vz);
        self.tell_knocked(slot, [vx, vy, vz]);
    }

    /// Wrecks a kart: `kill`. `attacker` is the slot of whoever did it, if anyone did.
    pub(super) fn kill(&mut self, slot: usize, attacker: Option<usize>, how: Cause, now: f64) {
        let v = &self.players[slot];
        if !v.alive {
            return;
        }
        // Nobody did it, but someone hurt the kart a moment ago: theirs.
        let attacker = attacker.or_else(|| {
            let recent = v.last_attacker != 0 && now - v.last_attack_t < ASSIST_MS;
            let last = self.slot_of(v.last_attacker).filter(|_| recent)?;
            (self.players[last].team != v.team).then_some(last)
        });
        let credited = attacker.filter(|a| *a != slot);
        let credit = credited.map_or(0, |a| self.players[a].id);
        let (team, id) = (v.team, v.id);

        let v = &mut self.players[slot];
        v.alive = false;
        v.hp = 0.0;
        v.deaths += 1;
        // A bot is back at once. A human can take as long as they like after their wait.
        v.respawn_at = now
            + match (v.is_bot() && v.dummy.is_none(), v.conn, credited) {
                (true, ..) => 0.0,
                (false, Some(_), Some(_)) => KILLCAM_MS,
                _ => RESPAWN_MS,
            };
        self.cancel_actions(slot);
        let v = &mut self.players[slot];
        v.weapon = None;
        v.ammo = 0;
        v.killed_by = credit;
        v.last_attacker = 0;
        let helpers = std::mem::take(&mut v.hurt_by);
        if let Some(a) = credited {
            self.players[a].kills += 1;
        }
        for &(helper, t) in &helpers {
            let Some(h) = self.slot_of(helper) else {
                continue;
            };
            if Some(h) != attacker && self.players[h].team != team && now - t < ASSIST_MS {
                self.players[h].assists += 1;
            }
        }
        // Emptied and handed back, so the list keeps its memory for the next life.
        let v = &mut self.players[slot];
        v.hurt_by = helpers;
        v.hurt_by.clear();
        let k = &v.kart;
        self.events.push(Event::Kill {
            attacker: credit,
            victim: id,
            cause: how,
            at: [k.x, js::max(k.y, kill_y()), k.z],
            flag: v.carrying,
        });
        self.drop_flag(slot, true, now);
    }

    /// Freezes a kart for `ms`: `freeze`.
    pub(super) fn freeze(&mut self, slot: usize, ms: f64, now: f64) {
        let t = &mut self.players[slot];
        // Another hit does not freeze it for longer.
        let safe = t.shield_until > now || t.away_until > now || t.frozen_until > now;
        if !t.alive || safe {
            return;
        }
        t.frozen_until = now + ms;
        freeze_kart(&mut t.kart, ms / 1000.0);
        t.charge = None;
        let victim = t.id;
        if t.acts(Weapon::Orbit) {
            self.spend(slot); // ice knocks the spikes off
        }
        let usual = rules().weapons.projectile(ProjKind::Frost).freeze;
        self.events.push(Event::Freeze {
            victim,
            ms: Some(ms).filter(|ms| Some(*ms) != usual),
        });
        self.tell_frozen(slot, ms);
    }

    // ---------- running karts over ----------

    /// A driver's screen showed them running an enemy over. It counts if the two karts
    /// were about that close, so a wreck on that screen does not come back to life:
    /// `claimRam`.
    pub(super) fn claim_ram(&mut self, slot: usize, victim: Option<f64>, now: f64) {
        let weapons = &rules().weapons;
        let Some(e) = victim.and_then(|id| self.players.iter().position(|p| f64::from(p.id) == id))
        else {
            return;
        };
        let (p, enemy) = (&self.players[slot], &self.players[e]);
        if !p.alive
            || !enemy.alive
            || enemy.team == p.team
            || enemy.shield_until > now
            || enemy.away_until > now
            || !self.phase.live()
        {
            return;
        }
        let how = match p.ram.filter(|ram| now - ram.at < RAM_CLAIM_MS) {
            Some(ram) => ram.how,
            None if enemy.frozen_until > now => Cause::Ram,
            None => return,
        };
        if how == Cause::Orbit && enemy.acts(Weapon::Orbit) {
            return;
        }
        // Where each of the two has been lately: the attacker in the last moments, the
        // victim for as long as the attacker's screen can lag behind.
        let window = weapons.max_catch_up_ms + p.view + 100.0;
        let reach = if how == Cause::Orbit { 2.6 } else { 1.2 };
        let here = |k: &crate::kart::Kart| (k.y, Pose::from(k));
        let lately = p.trail.len().saturating_sub(net().ram_trail as usize);
        let mut mine = std::iter::once(here(&p.kart))
            .chain(p.trail.iter().skip(lately).map(|s| (s.y, pose_of(s))));
        let theirs = || {
            let recent = enemy.trail.iter().filter(|s| now - s.t < window);
            std::iter::once(here(&enemy.kart)).chain(recent.map(|s| (s.y, pose_of(s))))
        };
        let near = mine.any(|(ky, k)| {
            theirs().any(|(oy, o)| (ky - oy).abs() < 2.2 && bodies_touch(k, o, reach))
        });
        let (a, b) = (&p.kart, &enemy.kart);
        if near && los(self.arena, [a.x, a.y + 0.8, a.z], [b.x, b.y + 0.8, b.z]) {
            self.run_over(e, slot, how, now);
        }
    }

    /// The kart in slot `t` is run over by the one in slot `by`: `runOver`.
    fn run_over(&mut self, t: usize, by: usize, how: Cause, now: f64) {
        let touches = |mix: &'static Mix| mix.touch.is_some();
        if how == Cause::Orbit && self.players[by].acting_mix().is_some_and(touches) {
            self.touch_off(by, t, None, now);
            return;
        }
        if how == Cause::Ram {
            let victim = &mut self.players[t];
            victim.frozen_until = 0.0;
            victim.kart.ice_t = 0.0;
            let k = &victim.kart;
            let shatter = Event::Shatter {
                victim: Some(victim.id),
                at: [k.x, k.y, k.z],
            };
            self.tell_frozen(t, 0.0);
            self.events.push(shatter);
        }
        let attacker = self.players[by].id;
        self.damage(t, rules().weapons.max_hp, attacker, how, now);
    }

    /// Lethal contact, resolved before ordinary kart separation: `updateContacts`. A star
    /// or spikes wreck whoever they touch, and anyone wrecks a frozen kart.
    pub(super) fn update_contacts(&mut self, now: f64) {
        let all_balls = (1_u32 << rules().weapons.seq.orbit_balls) - 1;
        // A kart that is not frozen can only be run over by a star or a Spiky, and few are.
        let everyone: Vec<usize> = (0..self.players.len()).collect();
        let armed: Vec<usize> = (everyone.iter().copied())
            .filter(|&e| {
                let p = &self.players[e];
                p.acts(Weapon::Shield) || p.acts(Weapon::Orbit)
            })
            .collect();
        for t in 0..self.players.len() {
            let victim = &self.players[t];
            if !victim.alive || victim.shield_until > now || victim.away_until > now {
                continue;
            }
            let frozen = victim.frozen_until > now;
            for &e in if frozen { &everyone } else { &armed } {
                let (victim, enemy) = (&self.players[t], &self.players[e]);
                if !enemy.alive || enemy.team == victim.team {
                    continue;
                }
                let star = enemy.acts(Weapon::Shield) && enemy.shield_until > now;
                // Spikes reach past the bodywork, but nobody slips in between them either.
                // A mixed Spiky whose balls have all gone off is harmless, and its balls
                // leave a frozen kart to be run over.
                let spent = (enemy.action.filter(|action| action.mix.is_some()))
                    .is_some_and(|action| action.used == all_balls || victim.frozen_until > now);
                let spiky = enemy.acts(Weapon::Orbit) && !victim.acts(Weapon::Orbit) && !spent;
                if !star && !spiky && victim.frozen_until <= now {
                    continue;
                }
                // Judged by the bodies, so nose and tail count as soon as they touch.
                let body = Pose::from(&enemy.kart);
                let apart = (enemy.kart.y - victim.kart.y).abs() > 1.6;
                let touching = !apart
                    && self
                        .poses(t, e, now)
                        .any(|o| bodies_touch(body, o.pose(), 0.3));
                if !touching {
                    continue;
                }
                let how = if star {
                    Cause::Shield
                } else if spiky {
                    Cause::Orbit
                } else {
                    Cause::Ram
                };
                self.run_over(t, e, how, now);
                break;
            }
        }
    }
}

/// Does a katana driver at `k` come out right on top of the kart at `o`? More than
/// touching: well inside it. `onTop`.
fn on_top(k: At, o: At) -> bool {
    (k.y - o.y).abs() < 1.6 && bodies_touch(k.pose(), o.pose(), -KART_RADIUS)
}

/// The body of a kart where it once was.
fn pose_of(s: &super::player::Footprint) -> Pose {
    Pose {
        x: s.x,
        z: s.z,
        yaw: s.yaw,
    }
}
