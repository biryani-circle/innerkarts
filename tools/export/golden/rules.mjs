// What the small rules of shared/ctf.js, garage.js, setup.js and mixes.js answer, for sim/src/ctf.rs,
// garage.rs, setup.rs and mixes.rs to match. No arena changes these, so this runs in the main thread.
//
// Most of them judge what a browser sent, and a browser can send anything. The inputs here
// are what arrives off the wire: whatever JSON.parse can return. A look and a setup are
// recorded as the text JSON.stringify makes of them, so the order of their keys counts too.
import { PHASES, isLive, isScoring } from '../../../shared/ctf.js';
import { PARTS, PRESETS, DECAL_SIZE, cleanLook, presetLook } from '../../../shared/garage.js';
import { LIMITS, PICKUPS, BOT_TYPES, cleanSetup, describeSetup, pickupList, isSuperName } from '../../../shared/setup.js';
import { WEAPON_LIST } from '../../../shared/weapons.js';
import { MIXES, mixOf, rollMix } from '../../../shared/mixes.js';
import { Recorder } from './recorder.mjs';

// What is not what it should be, whatever it should have been.
const JUNK = [null, true, false, 0, -0, 1, -1, 2.5, 1e21, -1e-7, '', ' ', 'None', 'none', '0', '__proto__', 'constructor', 'toString',
  [], [null], ['Crown'], [[]], {}, { length: 3 }, { 0: 'Crown' }];

// A picture is DECAL_SIZE squared RGBA pixels in base64, and nothing else passes.
const DECAL = (DECAL_SIZE * DECAL_SIZE * 4 * 4) / 3;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const decal = Array.from({ length: DECAL }, (_, i) => ALPHABET[(i * 7 + (i >> 6)) % 64]).join('');
const swap = (text, at, c) => text.slice(0, at) + c + text.slice(at + 1);
const PICTURES = [decal, decal.slice(1), decal + 'A', swap(decal, DECAL - 1, '='), swap(decal, 5000, '-'), swap(decal, 0, ' '), swap(decal, DECAL - 1, '\n'),
  swap(decal, 77, 'é'), decal.slice(2) + '😀', 'A'.repeat(DECAL), 'data:image/png;base64,AAAA', 'https://example.com/a.png', decal.split('')];

const LOOKS = [
  ...JUNK,
  { hat: 'Crown', face: 'Shades', front: 'Shark', rear: 'Jets', sides: 'Rockets', hood: 'Flames', trim: 'Gold', wheels: 'Pizza', flag: 'Skull', mode: 'wrap', image: decal },
  // The last part of every list, and a part that belongs in another slot.
  Object.fromEntries(Object.entries(PARTS).map(([slot, list]) => [slot, list.at(-1)])),
  { hat: 'Shades', face: 'Crown', wheels: 'Cheese', hood: 'Cheese', flag: 'None' },
  { hat: 'crown', face: ' Shades', front: 'Shark ', rear: 'JETS', trim: 'Gold\u0000' },
  ...JUNK.map((junk) => ({ hat: junk, wheels: junk, mode: junk, image: junk })),
  { hat: ['Crown'], face: { toString: 'Shades' }, front: [['Shark']], mode: ['wrap'], image: [decal] },
  { mode: 'wrap' }, { mode: 'Wrap' }, { mode: 'sticker' }, { mode: 'wrap ' }, { mode: 1 },
  { Hat: 'Crown', HAT: 'Crown', spoiler: 'Wing', colour: 'red', id: 7, look: { hat: 'Crown' } },
  { hat: 'Crown', hat2: 'Viking', nested: { deep: { deeper: [{ hat: 'Crown' }] } } },
  [{ hat: 'Crown' }], 'Crown', 'wrap',
  ...PICTURES.map((image) => ({ hat: 'Halo', mode: 'wrap', image })),
];

const SETUPS = [
  ...JUNK,
  { level: 'hard', bots: 11, captures: 20, minutes: 30 }, { level: 'easy', bots: 0, captures: 1, minutes: 2 },
  { level: 'normal', bots: 12, captures: 21, minutes: 31 }, { bots: -1, captures: 0, minutes: 1 },
  { bots: 2.5, captures: 3.5, minutes: 2.4999 }, { bots: -0.5, captures: 0.5, minutes: 1.5 }, { bots: -0, captures: -0.4, minutes: 29.5 },
  { bots: 1e21, captures: -1e21, minutes: 5e-324 }, { bots: 1.7976931348623157e308, captures: 9007199254740993, minutes: -9007199254740993 },
  { bots: '5', captures: '3', minutes: '8' }, { bots: [5], captures: { valueOf: 5 }, minutes: true },
  { bots: null, captures: false, minutes: '' }, { level: 'Hard' }, { level: 'hard ' }, { level: ['hard'] }, { level: 2 }, { level: null },
  { level: 'easy', Bots: 3, BOTS: 3, extra: { level: 'hard' } }, [{ level: 'hard' }], ['hard', 5, 3, 8], 'hard',
  ...JUNK.map((junk) => ({ level: junk, bots: junk, captures: junk, minutes: junk })),
  ...Object.keys(LIMITS).map((key) => ({ [key]: 7.5 })),
  { bots: 30, captures: 10, minutes: 0 }, { bots: 31, minutes: -1 }, { bots: 1 }, { bots: 1, level: 'easy', minutes: 1 }, { bots: 0.4, styles: ['guard'] },
  // What the boxes hold: every choice, and a list of its own in any state.
  ...PICKUPS.map((pickups) => ({ pickups })), ...PICKUPS.map((pickups) => ({ pickups, items: ['slash', 'heavy'], bots: 2 })),
  ...JUNK.map((junk) => ({ pickups: junk, items: junk })), ...JUNK.map((junk) => ({ pickups: 'custom', items: junk })),
  { pickups: 'Custom', items: ['heavy'] }, { pickups: ['custom'], items: ['heavy'] }, { pickups: 'custom' }, { pickups: 'custom', items: [] },
  { pickups: 'custom', items: ['molotov'] }, { pickups: 'custom', items: ['powerpunch', 'molotov', 'molotov', 'heavy'] }, { pickups: 'custom', items: WEAPON_LIST },
  { pickups: 'custom', items: WEAPON_LIST.slice(1) }, { pickups: 'custom', items: [...WEAPON_LIST].reverse().slice(3) }, { pickups: 'custom', items: [...WEAPON_LIST, 'heavy'] },
  { pickups: 'custom', items: ['Heavy', ' heavy', 'nuke', 0, null, ['heavy'], { 0: 'heavy' }] }, { pickups: 'custom', items: ['Heavy', ['rocket'], 'frost'] },
  { pickups: 'custom', items: 'heavy' }, { pickups: 'custom', items: { 0: 'heavy', length: 1 } }, { pickups: 'lobs', items: ['heavy'] }, { pickups: 'random', items: ['heavy'], level: 'hard' },
  { pickups: 'custom', items: ['__proto__', 'constructor', 'toString'] }, ['custom', ['heavy']],
  // Which kinds of bots join.
  ...Object.keys(BOT_TYPES).map((style) => ({ styles: [style] })), { styles: Object.keys(BOT_TYPES) }, { styles: Object.keys(BOT_TYPES).reverse().slice(1) },
  { styles: [] }, { styles: ['Runner'] }, { styles: ['runner', 'runner'] }, { styles: [['runner']] }, { styles: 'runner' }, { styles: { 0: 'runner', length: 1 } },
  { styles: ['hunter', 'guard'], bots: 0 }, { styles: ['hunter', 'guard'], bots: 1, level: 'hard' }, { styles: [], bots: 5 }, { styles: ['nobody'], bots: 5 }, { styles: [null, 0, 'camper'], bots: 30 },
  ...JUNK.map((junk) => ({ styles: junk, bots: 3 })), { styles: ['allround', 'camper'], pickups: 'custom', items: ['sentry'], bots: 4, captures: 2, minutes: 12, level: 'easy' },
  { styles: ['guard'], pickups: 'melee', minutes: 1 }, { styles: ['guard', 'runner', 'hunter'], pickups: 'random', bots: 1 },
];

// A weapon's own mixes by their keys, and keys it does not have.
const MIX_KEYS = [...new Set(Object.values(MIXES).flat().map((m) => m.key)), '', 'Strike', 'strike ', 'key', 'label', '0', '__proto__', 'constructor', 'length'];
// Math.random as server/simtest.js replaces it, for as long as fn runs.
function seededRandom(start, fn) {
  const random = Math.random;
  let seed = start >>> 0;
  Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  try { return fn(); } finally { Math.random = random; }
}

// A name is asked for with any white space around it that String.prototype.trim removes,
// which is not quite what other languages call white space.
const NAMES = [
  ...JUNK,
  'superuser', 'super user', 'SuperUser', 'SUPER USER', 'sUpEr uSeR', '  superuser  ', '\tsuper user\n', '\u00a0superuser\u3000', '\ufeffsuperuser', 'superuser\u2028\u2029',
  '\u1680\u2000\u200asuper user\u202f\u205f', '\u0085superuser', 'superuser\u200b', '\u180esuperuser', 'super  user', 'super\tuser', 'super\u00a0user', 'super-user', 'super_user',
  'superusers', 'a superuser', 'superuser\0', 'ſuperuser', 'ſuper user', 'superuſer', 'ＳＵＰＥＲＵＳＥＲ', 'süperuser', 'super user ', 'super\nuser', 'superuser\nx', 'Racer', 'null', 'undefined',
  ['superuser'], [' Super User '], [['superuser']], [[['SUPERUSER']]], ['super', 'user'], ['superuser', null], [null, 'superuser'], ['superuser', []], [[], 'superuser'], [null], [[]],
  { name: 'superuser' }, { valueOf: 'superuser' }, 5, true,
];
// Not in the list: an object with a toString of its own, { "toString": 1 }. String() throws
// on it, so isSuperName has no answer to record. The Rust says it is not the name.

export default function rules() {
  const rec = new Recorder('rules');
  const each = (name, list, fn) => rec.record(name, 'exact', list.length, (_, i) => [list[i]], fn);
  each('isLive', PHASES, isLive);
  each('isScoring', PHASES, isScoring);
  each('cleanLook', LOOKS, (input) => JSON.stringify(cleanLook(input)));
  each('presetLook', [...Object.keys(PRESETS), '', 'classic', 'Classic ', 'No Such Kart', '__proto__', 'constructor', 'hasOwnProperty'], (name) => JSON.stringify(presetLook(name)));
  each('cleanSetup', SETUPS, (raw) => JSON.stringify(cleanSetup(raw)));
  // These two are asked about a game that has been cleaned, as the server and the lobby do.
  each('describeSetup', SETUPS, (raw) => describeSetup(cleanSetup(raw)));
  each('pickupList', SETUPS, (raw) => JSON.stringify(pickupList(cleanSetup(raw))));
  // A mix is recorded as its place among the mixes of its weapon.
  const place = (w, mix) => (mix ? MIXES[w].indexOf(mix) : null);
  rec.record('mixOf', 'exact', WEAPON_LIST.length * MIX_KEYS.length, (_, i) => [WEAPON_LIST[i % WEAPON_LIST.length], MIX_KEYS[Math.floor(i / WEAPON_LIST.length)]], (w, key) => place(w, mixOf(w, key)));
  // Three pickups in a row from each seed: every roll takes one number.
  rec.record('rollMix', 'exact', 240, (rng, i) => [WEAPON_LIST[i % WEAPON_LIST.length], i < 32 ? Math.floor(i / 16) * 4294967295 : Math.floor(rng.random() * 4294967296)],
    (w, seed) => seededRandom(seed, () => [rollMix(w), rollMix(w), rollMix(w)].map((mix) => place(w, mix))));
  each('isSuperName', NAMES, isSuperName);
  return rec;
}
