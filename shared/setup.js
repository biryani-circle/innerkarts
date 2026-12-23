// Choices offered when creating a game. The server clamps whatever a client sends.
export const LEVELS = ['easy', 'normal', 'hard', 'extreme'];
export const LIMITS = {
  bots: { min: 0, max: 11, start: 7 },
  captures: { min: 1, max: 20, start: 10 },
  minutes: { min: 2, max: 30, start: 0 }, // 0 is no time limit
};
export const DEFAULT_LEVEL = 'hard';

export function cleanSetup(raw) {
  const setup = { level: LEVELS.includes(raw?.level) ? raw.level : DEFAULT_LEVEL };
  for (const [key, { min, max, start }] of Object.entries(LIMITS)) {
    const v = raw?.[key];
    setup[key] = key === 'minutes' && v === 0 ? 0 : Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : start;
  }
  return setup;
}

export function describeSetup({ level, bots, captures, minutes }) {
  const crew = bots ? `${bots} ${level} bot${bots === 1 ? '' : 's'}` : 'No bots';
  return `${crew} · First to ${captures} · ${minutes ? minutes + ' min' : 'No time limit'}`;
}

// Entering this name asks for a password and a nickname, and unlocks the weapon menu
export const isSuperName = (name) => /^super ?user$/i.test(String(name).trim());
