//! What a test may ask of the server besides playing. Only the manual clock listens.
//!
//! The Node tests in `tests/` drive the browser's own prediction, shots and clocks against
//! this binary. For that they need three things a browser never gets: to decide when time
//! moves, to decide in which order the server hears its sockets, and now and then to set a
//! match up, or to read what the server really holds. All three arrive as WebSocket
//! messages, and the engine looks for them only when it runs on
//! [`Clock::Manual`](crate::clock::Clock::Manual). On the real clock nothing in this file
//! is reached, and `step` and `lab` are two more words a match does not know.
//!
//! # The protocol
//!
//! `{"t":"step","n":2,"first":[[3,"{…}"],[4,"{…}"]],"all":true}`
//!
//! 1. Every pair in `first` is handed to its match as if the connection with that number
//!    had just sent that text, in the order given. This is how a test orders the messages
//!    of several browsers: sent on their own sockets they would reach the engine in
//!    whatever order the operating system delivers them. A text in `first` is never a
//!    control message itself.
//! 2. Time moves by `n` ticks. Without `n` that is one tick, and `"n":0` moves nothing.
//! 3. The socket that asked is sent `{"t":"stepped","now":…,"conn":…}`: the time, and
//!    its own number for use in `first`. With `"all":true` every socket is sent its own.
//!    The answer is queued behind everything the server sent before it, so a socket that
//!    has read its `stepped` has read all there was. `{"t":"step","n":0}` is therefore
//!    also the way to ask "who am I", and to wait for an answer without moving time.
//!
//! `{"t":"lab","ops":[{"op":"give","id":1,"weapon":"rocket"},{"op":"driver","id":1}]}`
//!
//! runs each [`LabOp`] on the match of the socket that asked, through the game's own
//! [`Lab`], and answers `{"t":"lab","r":[null,{…}]}` with one result per operation.
//!
//! A `step` or `lab` that cannot be read, or that names a driver who is not there, is
//! answered `{"t":"error","why":"…"}`, so that a test with a typo fails at once and does
//! not wait for an answer that never comes.

use innerkarts_sim::game::lab::Lab;
use innerkarts_sim::kart::Kart;
use innerkarts_sim::rules::{ProjKind, Weapon};
use innerkarts_sim::weapons::Flight;
use serde::Deserialize;
use serde_json::{Value, json};

/// The most ticks one `step` runs: a minute and a bit of match.
const MAX_STEP: u64 = 10_000;

/// A message for the engine itself.
#[derive(Debug, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum Control {
    /// Deliver, move time, answer.
    Step(Step),
    /// Reach into the asker's match.
    Lab {
        /// What to do there, in this order.
        ops: Vec<LabOp>,
    },
}

/// See the [protocol](self#the-protocol).
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Step {
    /// Ticks to run.
    #[serde(default = "one")]
    n: u64,
    /// Messages to hand over before the first tick: a connection's number, and the text.
    #[serde(default)]
    pub first: Vec<(u64, String)>,
    /// Whether every socket is told, or only the one that asked.
    #[serde(default)]
    pub all: bool,
}

const fn one() -> u64 {
    1
}

impl Step {
    /// How many ticks to run, however many were asked for.
    pub fn ticks(&self) -> u64 {
        self.n.min(MAX_STEP)
    }
}

/// One thing done to a match, or read from it. Drivers are named by their id, the one a
/// browser reads in its `welcome`.
#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum LabOp {
    /// What the server holds of a driver:
    /// `{alive, hp, weapon, pickupId, gives, spawnSeq, lastSeq, kart}`.
    Driver {
        /// Whose.
        id: u32,
    },
    /// Replaces a driver's kart.
    Put {
        /// Whose.
        id: u32,
        /// The new one, as `newKart` of `shared/physics.js` makes it.
        kart: Kart,
    },
    /// Ends a driver's spawn protection.
    Unshield {
        /// Whose.
        id: u32,
    },
    /// Hands a driver a weapon, as a loot box would.
    Give {
        /// To whom.
        id: u32,
        /// Which.
        weapon: Weapon,
        /// How many milliseconds ago it was picked up. Some weapons need a moment.
        #[serde(default)]
        ago: f64,
    },
    /// Puts a driver back on a spawn point, as after a wreck.
    Spawn {
        /// Whom.
        id: u32,
    },
    /// Forgets where a driver's kart has been, which is what shots are judged against.
    ClearTrail {
        /// Whose.
        id: u32,
    },
    /// Takes a driver out of the match while the socket stays. Shots they fired fly on.
    Remove {
        /// Whom.
        id: u32,
    },
    /// Takes every loot box off the map.
    ClearBoxes,
    /// Puts a shot into the air.
    Shoot {
        /// Whose shot it is.
        id: u32,
        /// What flies.
        kind: ProjKind,
        /// From where.
        at: [f64; 3],
        /// How fast.
        v: [f64; 3],
    },
    /// Everything in flight: `[{id, kind, owner, x, y, z, vx, vy, vz, stuck}]`.
    Shots,
}

/// Reads a control message. `None` for everything else a socket sends, which is then the
/// match's to read. `Some(Err(why))` for a `step` or `lab` that is not well formed.
pub fn parse(text: &str) -> Option<Result<Control, String>> {
    let message: Value = serde_json::from_str(text).ok()?;
    let kind = message.get("t")?.as_str()?;
    if kind != "step" && kind != "lab" {
        return None;
    }
    Some(Control::deserialize(&message).map_err(|error| format!("{kind}: {error}")))
}

/// Runs the operations in order and returns the answer for the socket. Nothing is done
/// when any of them names a driver who is not in the match.
pub fn run(lab: &mut Lab<'_>, ops: &[LabOp], now_ms: f64) -> Value {
    let drivers = lab.drivers();
    if let Some(missing) = ops
        .iter()
        .filter_map(LabOp::driver)
        .find(|id| !drivers.contains(id))
    {
        return error(&format!("lab: no driver {missing} in this match"));
    }
    let results: Vec<Value> = ops.iter().map(|op| op.run(lab, now_ms)).collect();
    json!({ "t": "lab", "r": results })
}

/// The answer to a request that could not be carried out.
pub fn error(why: &str) -> Value {
    json!({ "t": "error", "why": why })
}

impl LabOp {
    /// The driver this is about, if it is about one.
    const fn driver(&self) -> Option<u32> {
        match *self {
            LabOp::Driver { id }
            | LabOp::Put { id, .. }
            | LabOp::Unshield { id }
            | LabOp::Give { id, .. }
            | LabOp::Spawn { id }
            | LabOp::ClearTrail { id }
            | LabOp::Remove { id }
            | LabOp::Shoot { id, .. } => Some(id),
            LabOp::ClearBoxes | LabOp::Shots => None,
        }
    }

    fn run(&self, lab: &mut Lab<'_>, now_ms: f64) -> Value {
        match self {
            LabOp::Driver { id } => {
                let driver = lab.driver(*id);
                return json!({
                    "alive": driver.alive,
                    "hp": driver.hp,
                    "weapon": driver.weapon.map(name),
                    "pickupId": driver.pickup_id,
                    "gives": driver.gives,
                    "spawnSeq": driver.spawn_seq,
                    "lastSeq": driver.last_seq,
                    "kart": lab.kart(*id),
                });
            }
            LabOp::Put { id, kart } => lab.put(*id, kart.clone()),
            LabOp::Unshield { id } => lab.set_shield_until(*id, 0.0),
            LabOp::Give { id, weapon, ago } => lab.give_weapon(*id, *weapon, now_ms - ago),
            LabOp::Spawn { id } => lab.spawn(*id, now_ms),
            LabOp::ClearTrail { id } => lab.clear_trail(*id),
            LabOp::Remove { id } => lab.remove_player(*id, now_ms),
            LabOp::ClearBoxes => lab.clear_boxes(),
            LabOp::Shoot { id, kind, at, v } => {
                let flight = Flight {
                    x: at[0],
                    y: at[1],
                    z: at[2],
                    vx: v[0],
                    vy: v[1],
                    vz: v[2],
                };
                lab.spawn_shot(*id, *kind, flight, 0.0, None, now_ms);
            }
            LabOp::Shots => {
                let shots = lab.shots();
                let rows = shots.iter().map(|shot| {
                    let Flight {
                        x,
                        y,
                        z,
                        vx,
                        vy,
                        vz,
                    } = shot.flight;
                    json!({
                        "id": shot.id, "kind": name(shot.kind), "owner": shot.owner,
                        "x": x, "y": y, "z": z, "vx": vx, "vy": vy, "vz": vz,
                        "stuck": shot.stuck,
                    })
                });
                return rows.collect();
            }
        }
        Value::Null
    }
}

/// A weapon or a kind of shot as the JavaScript spells it: `Weapon::Rocket` is "rocket".
fn name(thing: impl std::fmt::Debug) -> String {
    format!("{thing:?}").to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_step_and_lab_are_control_messages() {
        for text in [
            r#"{"t":"join"}"#,
            r#"{"t":"stepped"}"#,
            r#"{"n":1}"#,
            "step",
            "[]",
        ] {
            assert!(parse(text).is_none(), "{text}");
        }
        assert!(matches!(
            parse(r#"{"t":"step"}"#),
            Some(Ok(Control::Step(_)))
        ));
        assert!(matches!(
            parse(r#"{"t":"lab","ops":[]}"#),
            Some(Ok(Control::Lab { .. }))
        ));
    }

    #[test]
    fn a_step_is_one_tick_unless_it_says_otherwise_and_never_more_than_the_limit() {
        let step = |text| match parse(text) {
            Some(Ok(Control::Step(step))) => step,
            other => panic!("{text}: {other:?}"),
        };
        assert_eq!(step(r#"{"t":"step"}"#).ticks(), 1);
        assert_eq!(step(r#"{"t":"step","n":0}"#).ticks(), 0);
        assert_eq!(step(r#"{"t":"step","n":64}"#).ticks(), 64);
        assert_eq!(step(r#"{"t":"step","n":99999999}"#).ticks(), MAX_STEP);
        let ordered = step(r#"{"t":"step","n":0,"first":[[2,"a"],[1,"b"]],"all":true}"#);
        assert_eq!(ordered.first, [(2, "a".to_owned()), (1, "b".to_owned())]);
        assert!(ordered.all && !step(r#"{"t":"step"}"#).all);
    }

    #[test]
    fn a_control_message_that_cannot_be_read_is_an_error_not_a_message_for_the_match() {
        for text in [
            r#"{"t":"step","n":-1}"#,
            r#"{"t":"step","n":"many"}"#,
            r#"{"t":"step","frist":[]}"#,
            r#"{"t":"lab"}"#,
            r#"{"t":"lab","ops":[{"op":"conjure"}]}"#,
            r#"{"t":"lab","ops":[{"op":"give","id":1,"weapon":"spoon"}]}"#,
            r#"{"t":"lab","ops":[{"op":"put","id":1,"kart":{"x":0}}]}"#,
        ] {
            assert!(matches!(parse(text), Some(Err(_))), "{text}");
        }
    }
}
