// The Randomizer: every loot box hands out a weapon that does something else. Each weapon has a few of
// these mixes, and every pickup draws one of them.
//   hit    what happens where its projectile lands, instead of its own blast (see HITS)
//   touch  what the balls around a Spiky do to whoever they touch. Each ball works once.
//   cut    what happens to everyone a Sonic Slash goes through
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
    { key: 'fire', label: 'Fireball Blaster', unit: 'Set the ground on fire', hit: 'fire' },
    { key: 'swap', label: 'Swap Blaster', unit: 'Trade places with whoever you hit', hit: 'swap' },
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
    { key: 'strike', label: 'Airstrike Grenuke', unit: 'Calls an airstrike when it goes off', hit: 'strike' },
    { key: 'sentries', label: 'Lob Sentry Grenuke', unit: 'Goes off into three Lob Sentries', hit: 'sentries' },
  ],
  cannon: [
    { key: 'strike', label: 'Airstrike Cannon', unit: 'Every ball calls an airstrike', hit: 'strike' },
    { key: 'lay', label: 'Grenuke Cannon', unit: 'Every ball leaves a Lob-Grenuke', hit: 'lay' },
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
    { key: 'rockets', label: 'Rocket Sentry', unit: 'Fires rockets', shoot: 'rocket', gap: 1500 },
    { key: 'snow', label: 'Snow Sentry', unit: 'Fires snowballs', shoot: 'frost', gap: 900 },
  ],
  airstrike: [
    { key: 'nukes', label: 'Nuke Strike', unit: 'Ten nukes fall from the sky', hit: 'nuke', rockets: 10 },
    { key: 'fire', label: 'Firestorm', unit: 'Fire falls from the sky', hit: 'fire', rockets: 8 },
  ],
  slash: [
    { key: 'fire', label: 'Fire Slash', unit: 'Leaves a line of fire behind you', cut: 'fire' },
    { key: 'freeze', label: 'Frost Slash', unit: 'Freezes everyone in a line', cut: 'freeze' },
  ],
  molotov: [
    { key: 'ice', label: 'Frost Molotov', unit: 'Frostbite · then frozen solid', hit: 'ice' },
    { key: 'mines', label: 'Bottle of Mines', unit: 'Scatters seven mines', hit: 'mines' },
  ],
  powerpunch: [
    { key: 'freeze', label: 'Freeze Punch', unit: 'Freezes them in mid-air', punch: 'freeze' },
    { key: 'mines', label: 'Mine Punch', unit: 'They drop your mines as they fly', punch: 'mines' },
    { key: 'strike', label: 'Airstrike Punch', unit: 'Rockets fall where they come to rest', punch: 'strike' },
  ],
};
export const rollMix = (w) => MIXES[w][Math.floor(Math.random() * MIXES[w].length)];
export const mixOf = (w, key) => MIXES[w]?.find((m) => m.key === key) ?? null;

// What a mixed shot or ball does. Snapshots carry the place in this list, so other browsers know that a
// shot will not go off the way it looks.
export const HITS = ['nuke', 'lob', 'shell', 'strike', 'fire', 'ice', 'freeze', 'lay', 'scatter', 'punch', 'sentry', 'strikes', 'swap', 'sentries', 'mines'];
// Smaller than the real thing, since several come at once
export const SMALL_STRIKE = { radius: 6.5, rockets: 9, ms: 900 };
export const SMALL_FIRE = { size: 0.5, ms: 4000 };
export const FREEZE_BURST = { radius: 4.5, dmg: 7 };
export const PUNCH_BURST = { radius: 7, bullet: 2.5 };
export const OPENS = 8; // how close an enemy has to come for a mixed box to crack open

// A Frost Molotov's pool. Touching it gives frostbite, which slows a kart until biteS after it is out. Whoever
// stays in it for solidS is frozen until the pool is gone.
export const ICE_POOL = { ms: 4500, solidS: 0.6, biteS: 3 };

// The Freeze Ray gives frostbite with the first round and freezes whoever it hits for solidS.
export const FREEZE_RAY = { solidS: 0.8, biteS: 1.5 };
// Mines that a mix scatters. every: how far apart a punched kart drops them.
export const LOOSE_MINES = { ms: 15000, count: 7, radius: 6.5, every: 3.4, most: 8 };
