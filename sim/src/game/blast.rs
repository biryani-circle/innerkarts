//! Explosions: who a blast reaches, how hard it throws them and what it costs them.

use super::Game;
use super::events::{Cause, Event};
use super::shots::Shot;
use super::sight::{around_edge, los};
use crate::js;
use crate::rules::{Blast, rules};
use crate::solid::KART_RADIUS;
use crate::surfaces::{Pose, body_dist2};
use crate::team::Team;
use crate::weapons::blast_damage;

/// Inside this distance a blast throws a kart with its full kick, which then fades to
/// half at the edge.
const FULL_KICK: f64 = 2.5;

/// `v || 1`: a length to divide by, never zero.
fn or_one(v: f64) -> f64 {
    if v == 0.0 || v.is_nan() { 1.0 } else { v }
}

impl Game {
    /// A blast of `spec` at `at`, by the driver with id `owner` of `team`: `explode`.
    ///
    /// `target` is the slot of a kart that was hit directly, and takes the full damage
    /// whatever is in the way. `shot` is the projectile that went off, so browsers that
    /// already drew the blast skip it. A blast that wrecks (`spec.wreck`) sets off the
    /// wrecks it leaves, and those can set off more.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn explode(
        &mut self,
        at: [f64; 3],
        owner: u32,
        team: Team,
        spec: &'static Blast,
        how: Cause,
        target: Option<usize>,
        shot: Option<&Shot>,
        now: f64,
    ) {
        let [x, y, z] = at;
        let radius = spec.blast;
        if !spec.silent {
            self.events.push(Event::Explode {
                at,
                radius,
                cause: Some(how),
                shot: shot.map(Shot::info),
            });
        }
        for e in 0..self.players.len() {
            let victim = &self.players[e];
            if !victim.alive || victim.team == team {
                continue;
            }
            let (id, k) = (victim.id, &victim.kart);
            let (ex, ey, ez) = (k.x, k.y + 0.6, k.z);
            let (dx, dy, dz) = (ex - x, ey - y, ez - z);
            let gap = if spec.from_body {
                js::max(0.0, body_dist2(Pose::from(k), x, z).sqrt() - KART_RADIUS)
            } else {
                js::hypot(dx, dz)
            };
            let rise = dy.abs() / spec.tall.map_or(1.0, or_one);
            let mut d = js::hypot(gap, rise);
            let direct = target == Some(e);
            if !direct && d <= radius && !los(self.arena, at, [ex, ey, ez]) {
                // A tall blast climbs the wall it hit and spills over the edge, or down
                // it. The bend costs reach.
                if spec.tall.is_none_or(|tall| tall == 0.0)
                    || !around_edge(self.arena, at, [ex, ey, ez])
                {
                    continue;
                }
                d = gap + rise;
            }
            if !direct && d > radius {
                continue;
            }
            let f = js::min(1.0, js::max(0.0, (d - FULL_KICK) / (radius - FULL_KICK)));
            let mut damage = if direct {
                spec.dmg
            } else {
                blast_damage(spec, d)
            };
            // Splash from one volley does not add up: each kart takes the strongest of it.
            let volley = shot.and_then(|shot| shot.volley).filter(|_| !direct);
            if let Some(volley) = volley {
                let had = self.volley_dealt(volley, id, damage);
                damage = js::max(0.0, damage - had);
            }
            let hd = or_one(js::hypot(dx, dz));
            let base = spec
                .kick
                .unwrap_or(if how == Cause::Cannon { 2.0 } else { 12.0 });
            let kick = base * (1.0 - f * 0.5);
            self.knock(e, [dx / hd * kick, kick * 0.6, dz / hd * kick], now);
            if damage != 0.0 && !damage.is_nan() {
                self.damage(e, damage, owner, how, now);
            }
            let wreck = &self.players[e];
            if spec.wreck && !wreck.alive {
                let k = &wreck.kart;
                let at = [k.x, k.y + 0.6, k.z];
                let chain = &rules().weapons.wreck;
                self.explode(at, owner, team, chain, how, None, None, now);
            }
        }
    }

    /// Notes that a volley now deals `damage` to a driver, and returns the most it had
    /// dealt them before: the `dealt` map that the cannonballs of one volley share.
    fn volley_dealt(&mut self, volley: u32, driver: u32, damage: f64) -> f64 {
        let at = match self.volleys.iter().position(|v| v.id == volley) {
            Some(at) => at,
            None => {
                self.volleys.push(super::shots::Volley {
                    id: volley,
                    dealt: Vec::new(),
                });
                self.volleys.len() - 1
            }
        };
        let dealt = &mut self.volleys[at].dealt;
        match dealt.iter_mut().find(|(id, _)| *id == driver) {
            Some((_, had)) => std::mem::replace(had, js::max(*had, damage)),
            None => {
                dealt.push((driver, js::max(0.0, damage)));
                0.0
            }
        }
    }
}
