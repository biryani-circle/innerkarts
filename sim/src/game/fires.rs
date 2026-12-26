//! Burning ground where a Molotov broke, and the pools of ice that a mix leaves in the
//! same way.

use super::Game;
use super::events::{Cause, Event};
use super::player::{Burn, By, Catching};
use crate::js;
use crate::mixes::mixes;
use crate::rules::rules;
use crate::team::Team;
use crate::weapons::{FirePool, Vec3, burn_rate, fire_radius, in_fire};

/// A pool of ice that is this close to melting no longer freezes anyone solid, in ms.
const MELTING_MS: f64 = 200.0;

/// One fire, or one pool of ice: an entry of `game.fires`.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Blaze {
    /// Its number in snapshots.
    pub id: u32,
    /// The id of the driver who lit it.
    pub owner: u32,
    /// Whose side it is on.
    pub team: Team,
    /// The middle of it, on the ground.
    pub at: [f64; 3],
    /// When it has burnt out.
    pub until: f64,
    /// The ids of the drivers who were in it when it broke out, once that has been looked
    /// at. They get off lighter while they head out.
    pub caught: Option<Vec<u32>>,
    /// How big it is next to a real one, if it is not as big.
    pub size: Option<f64>,
    /// A pool of ice instead.
    pub ice: bool,
}

impl Blaze {
    /// The fire as the rules measure it.
    pub fn pool(&self) -> FirePool {
        FirePool {
            x: self.at[0],
            y: self.at[1],
            z: self.at[2],
            size: self.size.unwrap_or(0.0),
        }
    }

    /// The ground to keep off, as a bot is shown it.
    pub fn zone(&self) -> crate::bots::Zone {
        crate::bots::Zone {
            team: self.team,
            x: self.at[0],
            z: self.at[2],
            radius: fire_radius(&self.pool()),
        }
    }
}

/// Where a kart is, for the rules that ask whether it stands in a fire.
fn spot(k: &crate::kart::Kart) -> Vec3 {
    Vec3 {
        x: k.x,
        y: k.y,
        z: k.z,
    }
}

impl Game {
    /// The ground below `at` catches fire: `ignite`. `size` is how big the fire is next
    /// to a real one and `ms` how long it burns, both as a Molotov's when left out. `ice`
    /// makes it a pool of ice instead.
    pub(super) fn ignite(
        &mut self,
        [x, y, z]: [f64; 3],
        by: By,
        size: Option<f64>,
        ms: Option<f64>,
        ice: bool,
        now: f64,
    ) {
        let ground = self.arena.surfaces.ground_at(x, z, y + 0.5);
        if ground == f64::NEG_INFINITY {
            return;
        }
        let id = self.take_id();
        self.fires.push(Blaze {
            id,
            owner: by.owner,
            team: by.team,
            at: [x, ground, z],
            until: now + ms.unwrap_or(rules().weapons.fire.ms),
            caught: None,
            size: size.filter(|size| *size != 1.0),
            ice,
        });
        self.events.push(Event::Ignite {
            team: by.team,
            at: [x, ground, z],
            ice,
        });
    }

    /// One tick for every fire and everyone who burns: `updateFires`.
    pub(super) fn update_fires(&mut self, dt: f64, now: f64) {
        let fire = &rules().weapons.fire;
        let arena = self.arena;
        self.fires.retain(|f| now < f.until);
        for f in &mut self.fires {
            if f.caught.is_none() {
                let pool = f.pool();
                let inside =
                    |p: &&super::player::Player| p.alive && in_fire(arena, &pool, spot(&p.kart));
                f.caught = Some(self.players.iter().filter(inside).map(|p| p.id).collect());
            }
        }
        self.update_ice(dt, now);
        for slot in 0..self.players.len() {
            let p = &mut self.players[slot];
            let (id, team, alive) = (p.id, p.team, p.alive);
            let mut b = p.burn.unwrap_or_default();
            if !alive {
                for f in &mut self.fires {
                    if let Some(caught) = &mut f.caught {
                        caught.retain(|c| *c != id);
                    }
                }
            }
            if !alive || p.shield_until > now {
                b = Burn {
                    after: b.after,
                    next: b.next,
                    owner: b.owner,
                    ..Burn::default()
                };
                p.burn = Some(b);
                continue;
            }
            // Molotov fires add up. The Randomizer's small ones, which come in bunches,
            // burn as one.
            let k = &p.kart;
            let mut by = None;
            let mut mixed = None;
            let (mut rate, mut top, mut small) = (0.0, 0.0, 0.0);
            for f in &mut self.fires {
                if f.team == team || f.ice {
                    continue;
                }
                let pool = f.pool();
                if !in_fire(arena, &pool, spot(k)) {
                    // Out, so coming back is its own choice.
                    if let Some(caught) = &mut f.caught {
                        caught.retain(|c| *c != id);
                    }
                    continue;
                }
                if js::hypot(k.x - pool.x, k.z - pool.z) < fire_radius(&pool) * fire.outer.from {
                    b.deep = true;
                }
                let caught = f.caught.as_ref().is_some_and(|caught| caught.contains(&id));
                let r = burn_rate(&pool, k, caught);
                if f.size.is_some_and(|size| size != 0.0) {
                    small = js::max(small, r);
                    mixed = Some(By {
                        owner: f.owner,
                        team: f.team,
                    });
                } else {
                    rate += r;
                }
                if r > top {
                    top = r;
                    by = Some(f.owner);
                }
            }
            rate += small;
            let Some(by) = by else {
                // Cools down in about the time it took to heat up.
                b.due = 0.0;
                b.inside = 0.0;
                b.ticks = js::max(0.0, b.ticks - 2.0 * dt);
                if b.ticks == 0.0 {
                    b.hits = 0;
                    b.taken = 0.0;
                    b.deep = false;
                }
                let mut hurt = None;
                if b.left > 0.0 && now >= b.next {
                    // Still alight.
                    b.left -= 1.0;
                    b.next += fire.after.gap * 1000.0;
                    let dmg = fire.after.dmg;
                    hurt = Some(js::round(dmg * (b.after + 1.0)) - js::round(dmg * b.after));
                    b.after += 1.0;
                }
                p.burn = Some(b);
                if let Some(hurt) = hurt {
                    self.damage(slot, hurt, b.owner, Cause::Molotov, now);
                }
                continue;
            };
            // The Randomizer's fires jump over to teammates.
            if let Some(from) = mixed {
                let ms = fire.after.hits * fire.after.gap * 1000.0;
                self.catch(slot, Catching::Burn, from, now + ms);
            }
            b.inside += dt;
            b.after = 0.0;
            let more = js::min(fire.after.hits, 1.0 + (b.inside / fire.after.per).floor());
            b.left = js::max(b.left, more);
            b.next = now + fire.after.gap * 1000.0;
            b.owner = by;
            b.due += rate * dt;
            loop {
                let gap = js::max(fire.min, fire.gap * js::pow(fire.quicken, b.ticks));
                // `p.alive && b.due >= gap`, which what is not a number fails.
                #[allow(clippy::neg_cmp_op_on_partial_ord)]
                if !self.players[slot].alive || !(b.due >= gap) {
                    break;
                }
                b.due -= gap;
                // At the edge the first burns cost what the table says, further in each
                // costs the same.
                let outer = (fire.outer.taken.get(b.hits).copied())
                    .filter(|taken| !b.deep && *taken != 0.0 && !taken.is_nan());
                let total = outer.unwrap_or_else(|| js::round(fire.dmg * (b.hits as f64 + 1.0)));
                let hurt = total - b.taken;
                b.hits += 1;
                b.taken = total;
                self.players[slot].burn = Some(b);
                self.damage(slot, hurt, by, Cause::Molotov, now);
                b.ticks += 1.0;
            }
            self.players[slot].burn = Some(b);
        }
    }

    /// Frostbite for everyone in a pool of ice, and whoever stays is frozen for as long
    /// as it is there: `updateIce`.
    fn update_ice(&mut self, dt: f64, now: f64) {
        if !self.fires.iter().any(|f| f.ice) {
            return;
        }
        let pool = &mixes().ice_pool;
        let arena = self.arena;
        for slot in 0..self.players.len() {
            let p = &mut self.players[slot];
            let open = p.alive && p.shield_until <= now && p.away_until <= now;
            let k = spot(&p.kart);
            let team = p.team;
            let around = (self.fires.iter())
                .find(|f| open && f.ice && f.team != team && in_fire(arena, &f.pool(), k));
            let Some(ice) = around else {
                p.chill = 0.0;
                continue;
            };
            // Written as the JavaScript's `!(p.kart.coldT > 0)`.
            #[allow(clippy::neg_cmp_op_on_partial_ord)]
            if !(p.kart.cold_t > 0.0) {
                self.events.push(Event::Cold {
                    victim: p.id,
                    ray: false,
                });
            }
            p.kart.cold_t = pool.bite_s;
            p.last_attacker = ice.owner;
            p.last_attack_t = now;
            p.chill += dt;
            let left = ice.until - now;
            let by = By {
                owner: ice.owner,
                team: ice.team,
            };
            let solid = p.chill >= pool.solid_s && left > MELTING_MS;
            self.catch(slot, Catching::Cold, by, now + pool.bite_s * 1000.0);
            if solid {
                self.freeze_on(slot, by, left, now);
            }
        }
    }
}
