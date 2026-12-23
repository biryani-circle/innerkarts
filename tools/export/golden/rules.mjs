// What the small rules of shared/ctf.js, garage.js and setup.js answer, for sim/src/ctf.rs,
// garage.rs and setup.rs to match. No arena changes these, so this runs in the main thread.
//
// Most of them judge what a browser sent, and a browser can send anything. The inputs here
// are what arrives off the wire: whatever JSON.parse can return. A look and a setup are
// recorded as the text JSON.stringify makes of them, so the order of their keys counts too.
import { PHASES, isLive, isScoring } from '../../../shared/ctf.js';
import { PARTS, PRESETS, DECAL_SIZE, cleanLook, presetLook } from '../../../shared/garage.js';
import { LIMITS, cleanSetup, isSuperName } from '../../../shared/setup.js';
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
];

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
  each('isSuperName', NAMES, isSuperName);
  return rec;
}
