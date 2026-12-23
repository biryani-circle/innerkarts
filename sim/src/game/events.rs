//! What happened between two snapshots: the entries of a snapshot's `e`.
//!
//! The browser plays a sound, draws an effect or writes a line for each. Their names and
//! fields are the JavaScript's, in its order, so an event written here reads to the browser
//! exactly as one from `server/game.js`.

use super::wire::{Object, Wire};
use crate::rules::{ProjKind, Weapon};
use crate::team::Team;

/// What wrecked a kart or caused a blast: the `how` of a kill and the `w` of an explosion.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Cause {
    /// The driver asked to be put back on the track.
    Reset,
    /// Off the arena.
    Fell,
    /// A Sonic Slash.
    Slash,
    /// The spikes of a Spiky-Go-Round.
    Orbit,
    /// A kart with a star.
    Shield,
    /// Run over while frozen.
    Ram,
    /// A Machine Gun.
    Minigun,
    /// A Lob Sentry's gun.
    Sentry,
    /// A rocket of an Airstrike.
    Airstrike,
    /// A Fake Loot Box.
    Decoy,
    /// A mine.
    Mine,
    /// Bullets.
    Burst,
    /// A cannonball.
    Cannon,
    /// A rocket.
    Rocket,
    /// A Nuke.
    Heavy,
    /// A snowball.
    Frost,
    /// A Lob-Grenuke.
    Sticky,
}

impl Cause {
    /// The name the browser knows it by.
    pub const fn name(self) -> &'static str {
        match self {
            Cause::Reset => "reset",
            Cause::Fell => "fell",
            Cause::Slash => "slash",
            Cause::Orbit => "orbit",
            Cause::Shield => "shield",
            Cause::Ram => "ram",
            Cause::Minigun => "minigun",
            Cause::Sentry => "sentry",
            Cause::Airstrike => "airstrike",
            Cause::Decoy => "decoy",
            Cause::Mine => "mine",
            Cause::Burst => "burst",
            Cause::Cannon => "cannon",
            Cause::Rocket => "rocket",
            Cause::Heavy => "heavy",
            Cause::Frost => "frost",
            Cause::Sticky => "sticky",
        }
    }

    /// What a projectile of this kind does its damage as: bullets as the burst gun and
    /// shells as the cannon, every other kind under its own name.
    pub const fn of_shot(kind: ProjKind) -> Cause {
        match kind {
            ProjKind::Bullet => Cause::Burst,
            ProjKind::Shell => Cause::Cannon,
            ProjKind::Rocket => Cause::Rocket,
            ProjKind::Heavy => Cause::Heavy,
            ProjKind::Frost => Cause::Frost,
            ProjKind::Sticky => Cause::Sticky,
            ProjKind::Sentry => Cause::Sentry,
            ProjKind::Airstrike => Cause::Airstrike,
        }
    }
}

/// The name of a weapon in a message.
pub const fn weapon_name(weapon: Weapon) -> &'static str {
    match weapon {
        Weapon::Heavy => "heavy",
        Weapon::Rocket => "rocket",
        Weapon::Frost => "frost",
        Weapon::Burst => "burst",
        Weapon::Minigun => "minigun",
        Weapon::Mine => "mine",
        Weapon::Orbit => "orbit",
        Weapon::Sticky => "sticky",
        Weapon::Cannon => "cannon",
        Weapon::Shield => "shield",
        Weapon::Decoy => "decoy",
        Weapon::Sentry => "sentry",
        Weapon::Airstrike => "airstrike",
        Weapon::Slash => "slash",
    }
}

/// How a match ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Winner {
    /// One side had more captures.
    Team(Team),
    /// Level when the time, and the overtime, ran out.
    Draw,
}

impl Winner {
    /// The name the browser knows it by.
    pub const fn name(self) -> &'static str {
        match self {
            Winner::Team(team) => team.name(),
            Winner::Draw => "draw",
        }
    }
}

/// What became of a flag.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum FlagNews {
    /// An enemy picked it up.
    Taken,
    /// Its carrier let go of it, or was wrecked.
    Dropped,
    /// It is on its way home.
    Returned,
    /// It was brought to the enemy's base.
    Captured,
    /// Its carrier stands at their base, but their own flag is away.
    Blocked,
}

impl FlagNews {
    /// The name the browser knows it by.
    pub const fn name(self) -> &'static str {
        match self {
            FlagNews::Taken => "taken",
            FlagNews::Dropped => "dropped",
            FlagNews::Returned => "returned",
            FlagNews::Captured => "captured",
            FlagNews::Blocked => "blocked",
        }
    }
}

/// Which shot an impact belongs to: `shotInfo`. If it hit before anyone was told about the
/// shot, also where it came from, so other players still see it fly.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ShotInfo {
    /// The projectile's id.
    pub id: u32,
    /// The driver who fired it.
    pub owner: u32,
    /// The tag the shooter's browser knows it by.
    pub tag: f64,
    /// The muzzle it left from, already rounded, while no snapshot has shown the shot.
    pub from: Option<[f64; 3]>,
    /// What it is.
    pub kind: ProjKind,
    /// Whose it is.
    pub team: Team,
}

impl ShotInfo {
    fn write(&self, o: &mut Object<'_>) {
        o.key("i").int(self.id);
        o.key("o").int(self.owner);
        o.key("n").num(self.tag);
        if let Some([x, y, z]) = self.from {
            o.key("a").array(|a| {
                a.item().num(x);
                a.item().num(y);
                a.item().num(z);
            });
            o.key("ki").int(self.kind as u8);
            o.key("tm").int(self.team.index() as u8);
        }
    }
}

/// One entry of a snapshot's `e`. Positions are kept as they were when it happened and
/// rounded when written.
#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    /// A driver arrived.
    Join {
        /// Their name.
        name: String,
        /// Their side.
        team: Team,
    },
    /// A driver left.
    Leave {
        /// Their name.
        name: String,
        /// Their side.
        team: Team,
    },
    /// A driver held up a sign.
    Emote {
        /// Who.
        player: u32,
        /// Which sign, by its place in `EMOTES`.
        index: usize,
    },
    /// The match began.
    Start,
    /// The match is over.
    End {
        /// Who won.
        winner: Winner,
    },
    /// The time ran out level, and the next capture wins.
    Overtime,
    /// A weapon went off at a kart.
    Shoot {
        /// The weapon.
        weapon: Weapon,
        /// Whose kart.
        player: u32,
        /// Where the kart was.
        x: f64,
        /// See [`Event::Shoot::x`].
        z: f64,
    },
    /// A driver started aiming a throw.
    Charge {
        /// Who.
        player: u32,
    },
    /// A Sonic Slash.
    Slash {
        /// Who.
        player: u32,
        /// Every fifth point of the way it took, and the last.
        path: Vec<[f64; 3]>,
    },
    /// A gun fired at someone.
    Tracer {
        /// The kart or sentry that fired.
        gun: u32,
        /// Who it fired at.
        victim: u32,
        /// The muzzle.
        from: [f64; 3],
        /// The target.
        to: [f64; 3],
    },
    /// A Lob Sentry unfolded.
    Deploy {
        /// Where, on the ground.
        at: [f64; 3],
    },
    /// Something ended without a blast: a bullet, a snowball, a sentry.
    Spark {
        /// Where.
        at: [f64; 3],
        /// 1 for snow, 0 for sparks.
        snow: bool,
        /// The shot it was, if it was one.
        shot: Option<ShotInfo>,
    },
    /// An Airstrike was called.
    Strike {
        /// Where the flare landed.
        at: [f64; 3],
        /// When the last rocket has landed.
        until: f64,
        /// Every landing spot and its time, as `[x, y, z, ms]`, already rounded.
        drops: Vec<[f64; 4]>,
    },
    /// A kart froze.
    Freeze {
        /// Whose.
        victim: u32,
    },
    /// A frozen kart was run over.
    Shatter {
        /// Whose.
        victim: u32,
        /// Where.
        at: [f64; 3],
    },
    /// A kart took damage.
    Hit {
        /// Whose.
        victim: u32,
        /// Who did it, or 0.
        attacker: u32,
    },
    /// A blast.
    Explode {
        /// Where.
        at: [f64; 3],
        /// How far it reaches.
        radius: f64,
        /// What blew up. A mine that merely expired says nothing.
        cause: Option<Cause>,
        /// The shot it was, if it was one.
        shot: Option<ShotInfo>,
    },
    /// A kart was wrecked.
    Kill {
        /// Who gets the credit, or 0.
        attacker: u32,
        /// Whose kart.
        victim: u32,
        /// What did it.
        cause: Cause,
        /// Where.
        at: [f64; 3],
        /// The flag the victim was carrying.
        flag: Option<Team>,
    },
    /// A loot box was collected.
    Box {
        /// By whom.
        player: u32,
        /// What was in it.
        weapon: Weapon,
    },
    /// A Lob-Grenuke stuck to something.
    Stick {
        /// Where.
        at: [f64; 3],
    },
    /// Something happened to a flag.
    Flag {
        /// What.
        news: FlagNews,
        /// Whose flag.
        team: Team,
        /// The driver involved, or 0.
        player: u32,
        /// With [`FlagNews::Dropped`]: its carrier was wrecked.
        killed: bool,
    },
}

impl Event {
    /// The `k` of the event.
    pub const fn kind(&self) -> &'static str {
        match self {
            Event::Join { .. } => "join",
            Event::Leave { .. } => "leave",
            Event::Emote { .. } => "emote",
            Event::Start => "start",
            Event::End { .. } => "end",
            Event::Overtime => "overtime",
            Event::Shoot { .. } => "shoot",
            Event::Charge { .. } => "charge",
            Event::Slash { .. } => "slash",
            Event::Tracer { .. } => "tracer",
            Event::Deploy { .. } => "deploy",
            Event::Spark { .. } => "spark",
            Event::Strike { .. } => "strike",
            Event::Freeze { .. } => "freeze",
            Event::Shatter { .. } => "shatter",
            Event::Hit { .. } => "hit",
            Event::Explode { .. } => "explode",
            Event::Kill { .. } => "kill",
            Event::Box { .. } => "box",
            Event::Stick { .. } => "stick",
            Event::Flag { .. } => "flag",
        }
    }

    /// Appends the event as the object the JavaScript would have pushed.
    pub(crate) fn write(&self, wire: &mut Wire) {
        wire.object(|o| {
            o.key("k").string(self.kind());
            self.fields(o);
        });
    }

    fn fields(&self, o: &mut Object<'_>) {
        fn place(o: &mut Object<'_>, [x, y, z]: [f64; 3]) {
            o.key("x").r2(x);
            o.key("y").r2(y);
            o.key("z").r2(z);
        }
        match self {
            Event::Join { name, team } | Event::Leave { name, team } => {
                o.key("n").string(name);
                o.key("tm").string(team.name());
            }
            Event::Emote { player, index } => {
                o.key("p").int(*player);
                o.key("index").int(*index as u32);
            }
            Event::Start | Event::Overtime => {}
            Event::End { winner } => {
                o.key("w").string(winner.name());
            }
            Event::Shoot {
                weapon,
                player,
                x,
                z,
            } => {
                o.key("w").string(weapon_name(*weapon));
                o.key("p").int(*player);
                o.key("x").r2(*x);
                o.key("z").r2(*z);
            }
            Event::Charge { player } => {
                o.key("p").int(*player);
            }
            Event::Slash { player, path } => {
                o.key("p").int(*player);
                o.key("d").array(|a| {
                    for at in path {
                        a.item().point(*at);
                    }
                });
            }
            Event::Tracer {
                gun,
                victim,
                from,
                to,
            } => {
                o.key("p").int(*gun);
                o.key("v").int(*victim);
                o.key("a").point(*from);
                o.key("b").point(*to);
            }
            Event::Deploy { at } | Event::Stick { at } => place(o, *at),
            Event::Spark { at, snow, shot } => {
                place(o, *at);
                o.key("c").bit(*snow);
                if let Some(shot) = shot {
                    shot.write(o);
                }
            }
            Event::Strike { at, until, drops } => {
                place(o, *at);
                o.key("until").num(*until);
                o.key("d").array(|a| {
                    for drop in drops {
                        a.item().array(|d| {
                            for v in drop {
                                d.item().num(*v);
                            }
                        });
                    }
                });
            }
            Event::Freeze { victim } => {
                o.key("v").int(*victim);
            }
            Event::Shatter { victim, at } => {
                o.key("v").int(*victim);
                place(o, *at);
            }
            Event::Hit { victim, attacker } => {
                o.key("v").int(*victim);
                o.key("a").int(*attacker);
            }
            Event::Explode {
                at,
                radius,
                cause,
                shot,
            } => {
                place(o, *at);
                o.key("r").num(*radius);
                if let Some(cause) = cause {
                    o.key("w").string(cause.name());
                }
                if let Some(shot) = shot {
                    shot.write(o);
                }
            }
            Event::Kill {
                attacker,
                victim,
                cause,
                at,
                flag,
            } => {
                o.key("a").int(*attacker);
                o.key("v").int(*victim);
                o.key("how").string(cause.name());
                place(o, *at);
                if let Some(flag) = flag {
                    o.key("f").string(flag.name());
                }
            }
            Event::Box { player, weapon } => {
                o.key("p").int(*player);
                o.key("w").string(weapon_name(*weapon));
            }
            Event::Flag {
                news,
                team,
                player,
                killed,
            } => {
                o.key("a").string(news.name());
                o.key("tm").string(team.name());
                o.key("p").int(*player);
                if *killed {
                    o.key("c").int(1);
                }
            }
        }
    }
}

/// Appends events as the items of a list, with commas between them and none around them.
pub(crate) fn write_all(events: &[Event], wire: &mut Wire) {
    for (i, event) in events.iter().enumerate() {
        if i > 0 {
            wire.raw(",");
        }
        event.write(wire);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rules::rules;

    fn text(event: &Event) -> String {
        let mut wire = Wire::default();
        event.write(&mut wire);
        wire.as_str().to_owned()
    }

    #[test]
    fn weapons_are_named_as_the_rules_name_them() {
        for weapon in &rules().weapons.weapon_list {
            let named: Weapon =
                serde_json::from_value(weapon_name(*weapon).into()).expect("a weapon's name");
            assert_eq!(named, *weapon);
        }
    }

    #[test]
    fn a_shot_does_damage_under_its_weapons_name() {
        for kind in &rules().weapons.proj_kinds {
            let cause = Cause::of_shot(*kind);
            let own: Result<ProjKind, _> = serde_json::from_value(cause.name().into());
            match kind {
                ProjKind::Bullet => assert_eq!(cause, Cause::Burst),
                ProjKind::Shell => assert_eq!(cause, Cause::Cannon),
                _ => assert_eq!(own.ok(), Some(*kind)),
            }
        }
    }

    #[test]
    fn events_read_as_the_javascript_wrote_them() {
        let kill = Event::Kill {
            attacker: 2,
            victim: 1,
            cause: Cause::Rocket,
            at: [1.234, -30.0, 5.0],
            flag: Some(Team::Blue),
        };
        assert_eq!(
            text(&kill),
            r#"{"k":"kill","a":2,"v":1,"how":"rocket","x":1.23,"y":-30,"z":5,"f":"blue"}"#
        );
        let blast = Event::Explode {
            at: [0.0, 0.5, 0.0],
            radius: 4.5,
            cause: Some(Cause::Rocket),
            shot: Some(ShotInfo {
                id: 9,
                owner: 1,
                tag: 65.0,
                from: Some([1.0, 0.9, 2.25]),
                kind: ProjKind::Rocket,
                team: Team::Blue,
            }),
        };
        assert_eq!(
            text(&blast),
            r#"{"k":"explode","x":0,"y":0.5,"z":0,"r":4.5,"w":"rocket","i":9,"o":1,"n":65,"a":[1,0.9,2.25],"ki":1,"tm":1}"#
        );
        let dropped = Event::Flag {
            news: FlagNews::Dropped,
            team: Team::Red,
            player: 3,
            killed: true,
        };
        assert_eq!(
            text(&dropped),
            r#"{"k":"flag","a":"dropped","tm":"red","p":3,"c":1}"#
        );
        assert_eq!(text(&Event::Start), r#"{"k":"start"}"#);
    }
}
