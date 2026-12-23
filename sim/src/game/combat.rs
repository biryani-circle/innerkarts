//! The use button and what follows from it: one pickup, one action.
//!
//! A pickup goes empty -> ready -> (charging | executing) -> empty. A straight shot leaves
//! at once, a sequence (bullets, the Machine Gun, mines, spikes, a star, a cannon volley)
//! runs its course over the next ticks, and a throw is aimed while the button is held.
//! Here too: damage, wrecks, ice and running karts over.

use super::Game;
use super::events::{Cause, Event};
use super::messages::Fire;
use super::player::{Action, Charge, Ram};
use super::roster::RESPAWN_MS;
use super::sight::los;
use crate::arena::kill_y;
use crate::js;
use crate::net::net;
use crate::physics::{freeze_kart, knock_kart};
use crate::rules::{Family, ProjKind, Weapon, rules};
use crate::surfaces::{Pose, bodies_touch, body_dist2};
use crate::team::Team;
use crate::weapons::{charge_power, lob_launch, orbit_ball, slash_hits, slash_kart, volley_power};

/// Damage this recent earns credit for a wreck (`ASSIST_MS`).
const ASSIST_MS: f64 = 6000.0;
/// A claim of having run someone over counts if the star or the spikes were active this
/// recently.
const RAM_CLAIM_MS: f64 = 350.0;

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
            self.press(slot, m.seq, m.seen.is_some(), now);
        } else {
            self.release(slot, m.cancel, now);
        }
    }

    /// The super user takes a weapon: `give`. Counted even when nothing is given, so the
    /// browser knows its request was dealt with.
    pub(super) fn give(&mut self, slot: usize, weapon: Option<Weapon>, now: f64) {
        let p = &mut self.players[slot];
        p.gives += 1;
        let able = p.alive && p.carrying.is_none() && p.frozen_until <= now;
        let (Some(weapon), true) = (weapon, able && self.phase.live()) else {
            return;
        };
        self.cancel_actions(slot);
        self.give_weapon(slot, weapon, now);
    }

    /// Hands a kart a pickup: `giveWeapon`.
    pub(super) fn give_weapon(&mut self, slot: usize, weapon: Weapon, now: f64) {
        let p = &mut self.players[slot];
        p.kart.orbit_t = 0.0;
        p.kart.star_t = 0.0;
        p.weapon = Some(weapon);
        p.ammo = rules().weapons.spec(weapon).count;
        p.pickup_id += 1;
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
        p.ammo = 0;
        p.charge = None;
        p.action = None;
    }

    /// Whatever the kart was doing stops, and it thaws: `cancelActions`.
    pub(super) fn cancel_actions(&mut self, slot: usize) {
        let p = &mut self.players[slot];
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

    fn can_use(&self, slot: usize, now: f64) -> bool {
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
    /// browser can match them to the ones it drew. `timed`: the browser also releases a
    /// throw at full charge by itself.
    pub(super) fn press(&mut self, slot: usize, seq: f64, timed: bool, now: f64) {
        if !self.can_use(slot, now) {
            self.refuse(slot, Some(seq));
            return;
        }
        self.drop_guard(slot);
        let seq_rules = &rules().weapons.seq;
        let p = &mut self.players[slot];
        p.shot_seq = Some(seq);
        p.shot_n = 0.0;
        let Some(weapon) = p.weapon else {
            return;
        };
        let spec = rules().weapons.spec(weapon);
        match spec.family {
            Family::Lob => {
                p.charge = Some(Charge {
                    t0: now - p.lag,
                    timed,
                });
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
                p.action = Some(Action::new(weapon, t0, now));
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
                    self.drop_trap(slot, now, true);
                    self.spend(slot);
                }
                Weapon::Slash => {
                    self.spend(slot);
                    self.slash(slot, now);
                }
                _ => {
                    self.shoot_event(slot, weapon);
                    self.spend(slot);
                    let kind = match weapon {
                        Weapon::Heavy => ProjKind::Heavy,
                        Weapon::Frost => ProjKind::Frost,
                        _ => ProjKind::Rocket,
                    };
                    self.spawn_shots(slot, kind, now);
                }
            },
        }
    }

    /// The button came up: `release`.
    pub(super) fn release(&mut self, slot: usize, cancel: bool, now: f64) {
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
        let held_s = js::max(0.0, now - p.lag - charge.t0) / 1000.0;
        self.throw_lob(slot, held_s, now);
    }

    /// Throws what was being aimed, after `held_s` seconds of holding: `throwLob`.
    pub(super) fn throw_lob(&mut self, slot: usize, held_s: f64, now: f64) {
        let p = &mut self.players[slot];
        p.charge = None;
        let Some(weapon) = p.weapon else {
            return;
        };
        let power = charge_power(held_s, weapon);
        if weapon == Weapon::Cannon {
            let volley = self.next_volley;
            self.next_volley += 1;
            self.players[slot].action = Some(Action {
                power,
                volley: Some(volley),
                ..Action::new(weapon, now, now)
            });
            return;
        }
        self.shoot_event(slot, weapon);
        let lob = lob_launch(&self.players[slot].kart, power);
        self.spend(slot);
        let (kind, life) = match weapon {
            Weapon::Sentry => (ProjKind::Sentry, None),
            // The flare is gone when it is back at the height it was thrown from.
            Weapon::Airstrike => (ProjKind::Airstrike, Some(lob.time)),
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
            let cut = self
                .poses(e, slot, now)
                .any(|o| slash_hits(self.arena, &path, o.pose(), o.y));
            if cut {
                self.damage(e, weapons.max_hp, id, Cause::Slash, now);
            }
        }
    }

    // ---------- weapons that take time ----------

    /// One tick of every throw being aimed and every sequence running: `updateActions`.
    pub(super) fn update_actions(&mut self, now: f64) {
        let weapons = &rules().weapons;
        let seq = &weapons.seq;
        for slot in 0..self.players.len() {
            let p = &self.players[slot];
            // A throw at full charge leaves by itself. A browser that times its own
            // release is given the longest catch-up to do so first.
            let cap = p.weapon.and_then(|w| weapons.spec(w).auto_at);
            if let (Some(charge), Some(cap)) = (p.charge, cap.filter(|cap| *cap != 0.0)) {
                let grace = if charge.timed {
                    weapons.max_catch_up_ms + 100.0
                } else {
                    0.0
                };
                if now - charge.t0 >= cap * 1000.0 + grace {
                    self.throw_lob(slot, cap, now);
                }
            }
            let Some(action) = self.players[slot].action else {
                continue;
            };
            let count = weapons.spec(action.weapon).count;
            match action.weapon {
                Weapon::Burst => {
                    // Heading is sampled for each volley, so turning while it runs sprays
                    // the shots.
                    while self.round_due(slot, count, seq.burst_gap, now).is_some() {
                        self.spawn_shots(slot, ProjKind::Bullet, now);
                        self.shoot_event(slot, Weapon::Burst);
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
                        let rest = self.fire_at(gun, action.rest, fired, Cause::Minigun, now);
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
                    while let Some(due) = self.round_due(slot, count, seq.mine_gap, now) {
                        self.drop_trap(slot, due, false);
                    }
                    self.count_down(slot, count);
                }
                Weapon::Shield | Weapon::Orbit => {
                    let end = action.t0 + f64::from(count) * 1000.0;
                    let p = &mut self.players[slot];
                    p.ammo = js::max(0.0, ((end - now) / 1000.0).ceil()) as u32;
                    if now >= end {
                        self.spend(slot);
                    } else {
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
                }
                Weapon::Cannon => {
                    let balls = seq.cannon_balls;
                    while self.round_due(slot, balls, seq.cannon_gap, now).is_some() {
                        // `round_due` has counted this ball already.
                        let ball = self.players[slot]
                            .action
                            .map_or(0.0, |action| f64::from(action.done) - 1.0);
                        self.shoot_event(slot, Weapon::Cannon);
                        let power = volley_power(action.power, ball);
                        let lob = lob_launch(&self.players[slot].kart, power);
                        let volley = action.volley;
                        self.spawn_shot(
                            slot,
                            ProjKind::Shell,
                            lob.flight,
                            volley,
                            lob.arm,
                            None,
                            now,
                        );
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
                let (clash, enemy_id) = (enemy.acts(Weapon::Orbit), enemy.id);
                self.damage(e, weapons.max_hp, id, Cause::Orbit, now);
                if clash {
                    self.damage(slot, weapons.max_hp, enemy_id, Cause::Orbit, now);
                    return;
                }
            }
        }
    }

    /// A gun fires `rounds` at the closest enemy in view, in any direction: `fireAt`.
    /// `rest` is the part of a health point its earlier rounds left over. Returns what is
    /// left over now.
    pub(super) fn fire_at(
        &mut self,
        gun: Muzzle,
        rest: f64,
        rounds: f64,
        how: Cause,
        now: f64,
    ) -> f64 {
        let spec = &rules().weapons.gun;
        let mut best = None;
        let mut best_d = spec.range;
        for (slot, e) in self.players.iter().enumerate() {
            if !e.alive || e.team == gun.team || e.away_until > now {
                continue;
            }
            let chest = [e.kart.x, e.kart.y + 0.9, e.kart.z];
            let d = js::hypot3(
                chest[0] - gun.at[0],
                chest[1] - gun.at[1],
                chest[2] - gun.at[2],
            );
            if d > best_d || !los(self.arena, gun.at, chest) {
                continue;
            }
            best = Some((slot, e.id, chest));
            best_d = d;
        }
        let Some((slot, victim, chest)) = best else {
            return rest;
        };
        self.events.push(Event::Tracer {
            gun: gun.id,
            victim,
            from: gun.at,
            to: chest,
        });
        let due = rest + rounds * spec.power;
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
        let t = &mut self.players[slot];
        if !t.alive || t.shield_until > now || t.away_until > now {
            return;
        }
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
        v.respawn_at = now + RESPAWN_MS;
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
        if !t.alive || t.shield_until > now || t.away_until > now {
            return;
        }
        t.frozen_until = now + ms;
        freeze_kart(&mut t.kart, ms / 1000.0);
        t.charge = None;
        let victim = t.id;
        if t.acts(Weapon::Orbit) {
            self.spend(slot); // ice knocks the spikes off
        }
        self.events.push(Event::Freeze { victim });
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
        if how == Cause::Ram {
            let victim = &mut self.players[t];
            victim.frozen_until = 0.0;
            victim.kart.ice_t = 0.0;
            let k = &victim.kart;
            let shatter = Event::Shatter {
                victim: victim.id,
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
        for t in 0..self.players.len() {
            let victim = &self.players[t];
            if !victim.alive || victim.shield_until > now || victim.away_until > now {
                continue;
            }
            for e in 0..self.players.len() {
                let (victim, enemy) = (&self.players[t], &self.players[e]);
                if !enemy.alive || enemy.team == victim.team {
                    continue;
                }
                let star = enemy.acts(Weapon::Shield) && enemy.shield_until > now;
                // Spikes reach past the bodywork, but nobody slips in between them either.
                let spiky = enemy.acts(Weapon::Orbit) && !victim.acts(Weapon::Orbit);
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

/// The body of a kart where it once was.
fn pose_of(s: &super::player::Footprint) -> Pose {
    Pose {
        x: s.x,
        z: s.z,
        yaw: s.yaw,
    }
}
