import { WEAPONS, WEAPON_LIST, LOB_LIST, MELEE_LIST } from './weapons.js';

// Choices offered when creating a game. The server clamps whatever a client sends.
// Hard is the trained teams, and the only level in the menu. The others still work when a request names them.
export const LEVELS = ['easy', 'normal', 'hard'];
export const PICKUPS = ['all', 'lobs', 'melee', 'random', 'custom'];
export const BOT_TYPES = {
  runner: { label: 'Runner', about: 'Goes for the flag and avoids fights' },
  guard: { label: 'Guard', about: 'Protects its own flag and sets traps' },
  hunter: { label: 'Hunter', about: 'Picks one enemy and keeps after them' },
  camper: { label: 'Camper', about: 'Hides where you are likely to pass' },
  allround: { label: 'All-rounder', about: 'Mixes attacking, fighting and defending' },
};
export const LIMITS = {
  bots: { min: 0, max: 1000, start: 7 },
  captures: { min: 1, max: 20, start: 10 },
  minutes: { min: 0, max: 30, start: 0 }, // 0 is no time limit,
};

export function cleanSetup(raw) {
  const setup = { level: LEVELS.includes(raw?.level) ? raw.level : 'hard', pickups: PICKUPS.includes(raw?.pickups) ? raw.pickups : 'all' };
  if (setup.pickups === 'custom') {
    const items = WEAPON_LIST.filter((w) => Array.isArray(raw.items) && raw.items.includes(w));
    if (items.length && items.length < WEAPON_LIST.length) setup.items = items;
    else setup.pickups = 'all'; // boxes always hold something
  }
  for (const [key, { min, max, start }] of Object.entries(LIMITS)) {
    const v = raw?.[key];
    setup[key] = Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : start;
  }
  // Which kinds of bots join. No kind at all means no bots.
  if (Array.isArray(raw?.styles)) {
    const all = Object.keys(BOT_TYPES), styles = all.filter((s) => raw.styles.includes(s));
    if (!styles.length) setup.bots = 0;
    else if (setup.bots && styles.length < all.length) setup.styles = styles;
  }
  return setup;
}

// What the boxes of a game hold. null leaves it to the server.
export const pickupList = ({ pickups, items }) => ({ lobs: LOB_LIST, melee: MELEE_LIST, custom: items })[pickups] ?? null;

export function describeSetup({ level, pickups, items, styles, bots, captures, minutes }) {
  const crew = bots ? `${bots} ${level === 'hard' ? '' : `${level} `}bot${bots === 1 ? '' : 's'}${styles ? ` (${styles.map((s) => BOT_TYPES[s].label).join(', ')})` : ''}` : 'No bots';
  const boxes = { lobs: 'Lobs only · ', melee: 'Melee only · ', random: 'Randomizer · ', custom: items?.length === 1 ? `${WEAPONS[items[0]].label} only · ` : `${items?.length} weapons · ` }[pickups] ?? '';
  return `${boxes}${crew} · First to ${captures} · ${minutes ? `${minutes} min` : 'No time limit'}`;
}

// Entering this name asks for a password and a nickname, and unlocks the weapon menu
export const isSuperName = (name) => /^super ?user$/i.test(String(name).trim());
