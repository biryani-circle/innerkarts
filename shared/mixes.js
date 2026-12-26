import { PROJ, MAX_HP } from './weapons.js';

// The Randomizer: every loot box hands out a weapon that does something else. Each weapon has a few of
// these mixes, and every pickup draws one of them.
//   hit    what happens where its projectile lands, instead of its own blast (see HITS)
//   touch  what the balls around a Spiky do to whoever they touch. Each ball works once.
//   times  how often it can be used
//   fires  what a cannon throws instead of its balls
//   carpet how many airstrikes come down along the aimed line, without anything being thrown
//   punch  what happens to everyone the glove hits
//   shoot  what a sentry fires instead of its own rounds, one every gap ms
//   gun    what the rounds of the Machine Gun do, which still aims by itself. power: its damage next to the usual
//   single only the middle shot of each volley
//   drop   what is dropped behind the kart
//   trail  what the kart leaves behind while it lasts, every gap ms
//   open   what is inside a fake loot box
export const MIXES = {
  heavy: [
    { key: 'strike', label: 'Airstrike Nuke', unit: 'Calls five airstrikes where it hits', hit: 'strikes' },
    { key: 'scatter', label: 'Grenuke Burst', unit: 'Throws out five Lob-Grenukes', hit: 'scatter' },
  ],
  rocket: [
    { key: 'freeze', label: 'Freeze Rockets', unit: 'Freeze everyone near the hit', hit: 'freeze' },
    { key: 'fire', label: 'Fire Rockets', unit: 'Set the ground on fire', hit: 'fire' },
  ],
  frost: [
    { key: 'fire', label: 'Fireball Blaster', unit: 'Burn karts and the ground ahead of them', hit: 'fire' },
  ],
  burst: [
    { key: 'punch', label: 'Flying Punches', unit: 'Nine boxing gloves · steer the burst', hit: 'punch', single: true },
    { key: 'freeze', label: 'Freeze Bullets', unit: 'Freeze everyone near the hit', hit: 'freeze' },
  ],
  minigun: [
    { key: 'burn', label: 'Flamethrower', unit: 'Auto-targets · sets karts on fire', gun: 'burn', power: 0.6 },
    { key: 'freeze', label: 'Freeze Ray', unit: 'Auto-targets · frostbite, then ice', gun: 'freeze', power: 0.4 },
  ],
  mine: [
    { key: 'lobs', label: 'Lob-Grenuke Mines', unit: 'Drop behind you', drop: 'lay' },
    { key: 'boxes', label: 'Loot Box Mines', unit: 'Drop fake loot boxes behind you', drop: 'box' },
  ],
  orbit: [
    { key: 'nukes', label: 'Nuke-Go-Round', unit: 'Five nukes · ram opponents', touch: 'nuke' },
    { key: 'strikes', label: 'Airstrike-Go-Round', unit: 'Five airstrikes · ram opponents', touch: 'strike' },
  ],
  sticky: [
    { key: 'punch', label: 'Boxing Grenuke', unit: 'Punches everyone near it away', hit: 'punch' },
    { key: 'sentries', label: 'Lob Sentry Grenuke', unit: 'Goes off into three Lob Sentries', hit: 'sentries' },
  ],
  cannon: [
    { key: 'strike', label: 'Airstrike Cannon', unit: 'Carpet bombs the line you aim along', carpet: 4 },
    { key: 'lay', label: 'Grenuke Cannon', unit: 'Fires four Lob-Grenukes', fires: 'sticky' },
  ],
  shield: [
    { key: 'fire', label: 'Burning Star', unit: 'Leaves a trail of fire', trail: 'fire', gap: 400 },
    { key: 'lobs', label: 'Grenuke Star', unit: 'Leaves Lob-Grenukes behind', trail: 'lay', gap: 1000 },
  ],
  decoy: [
    { key: 'sentry', label: 'Lob Sentry Box', unit: 'Cracks open when someone is near', open: 'sentry' },
    { key: 'ice', label: 'Ice Box', unit: 'Cracks open when someone is near', open: 'ice' },
  ],
  sentry: [
    { key: 'punch', label: 'Boxing Sentry', unit: 'Keeps punching karts back', shoot: 'bullet', hit: 'punch', gap: 1400 },
    { key: 'snow', label: 'Snow Sentry', unit: 'Fires snowballs', shoot: 'frost', gap: 900 },
  ],
  airstrike: [
    { key: 'nukes', label: 'Nuke Strike', unit: 'Ten nukes fall from the sky', hit: 'nuke', rockets: 10 },
    { key: 'fire', label: 'Firestorm', unit: 'Fire falls from the sky', hit: 'fire', rockets: 8 },
  ],
  slash: [
    { key: 'triple', label: 'Triple Slash', unit: 'Three slashes, one after another', times: 3 },
  ],
  molotov: [
    { key: 'ice', label: 'Frost Molotov', unit: 'Frostbite · then frozen solid', hit: 'ice' },
    { key: 'mines', label: 'Bottle of Mines', unit: 'Scatters seven mines', hit: 'mines' },
  ],
  powerpunch: [
    { key: 'mines', label: 'Mine Punch', unit: 'Everyone they knock into drops your mines too', punch: 'mines' },
    { key: 'strike', label: 'Airstrike Punch', unit: 'Rockets fall on everyone it sends flying', punch: 'strike' },
  ],
};
export const rollMix = (w) => MIXES[w][Math.floor(Math.random() * MIXES[w].length)];
export const mixOf = (w, key) => MIXES[w]?.find((m) => m.key === key) ?? null;

// What a mixed shot or ball does. Snapshots carry the place in this list, so other browsers know that a
// shot will not go off the way it looks.
export const HITS = ['nuke', 'lob', 'shell', 'strike', 'fire', 'ice', 'freeze', 'lay', 'scatter', 'punch', 'sentry', 'strikes', 'sentries', 'mines'];
// Smaller than the real thing, since several come at once
export const SMALL_STRIKE = { radius: 8, rockets: 14, ms: 900 };
// The Airstrike Cannon's line of them. gap: how far apart they fall, so the circles just touch.
// The first comes after delayMs and each further one everyMs later.
export const CARPET = { gap: 16, delayMs: 400, everyMs: 250 };
export const SMALL_FIRE = { size: 0.5, ms: 4000 };
// Fire that hits a kart directly costs it dmg and sets it alight. The ground burns in front of it: the edge
// starts ahead units from the kart, and lead seconds of driving further, so there is a moment to brake.
export const FIREBALL = { dmg: 45, size: 0.75, ms: 4500, ahead: 4, lead: 0.3 };
// What a mix does to a kart it hits also goes to every teammate that kart touches, and on from them:
// burning, freezing and frostbite while they last, and airstrikes for strikeMs. Punches do the same in flight.
export const CHAIN = { strikeMs: 2000 };
export const FREEZE_BURST = { radius: 4.5, dmg: 7 };
// keep: how much of the punch is left at the edge of the burst
export const PUNCH_BURST = { radius: 7, bullet: 2.5, keep: 0.3 };
// Nukes that come out of a mix kill within a kart length
export const MIX_NUKE = { ...PROJ.heavy, falloff: [[5, MAX_HP], ...PROJ.heavy.falloff.slice(1)] };
export const NUKE_CORE = { ...PROJ.heavy, blast: 5, falloff: [[5, MAX_HP]], silent: true }; // for a nuke that does something else besides
export const BURST_SENTRY_MS = 5000; // three at once, so they last half as long
export const OPENS = 8; // how close an enemy has to come for a mixed box to crack open

// A Frost Molotov's pool. Touching it gives frostbite, which slows a kart until biteS after it is out. Whoever
// stays in it for solidS is frozen until the pool is gone.
export const ICE_POOL = { ms: 4500, solidS: 0.6, biteS: 3 };

// The Freeze Ray gives frostbite with the first round and freezes whoever it hits for solidS.
export const FREEZE_RAY = { solidS: 0.8, biteS: 1.5 };
// Mines that a mix scatters. every: how far apart a punched kart drops them.
export const LOOSE_MINES = { ms: 15000, count: 7, radius: 9, every: 3.4, most: 8 };
