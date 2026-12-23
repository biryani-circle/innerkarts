// Rewards for playing well, or for having a hard time. The server hands them out, the page only shows them.
// Everything that tunes them is in this table.
export const PERKS = {
  // Wrecks in one life. Each milestone pays once per life, so a long streak cannot loop.
  streaks: [
    { at: 3, title: 'Hat-trick', items: { frost: 3, cannon: 3, orbit: 2, sticky: 2 } },
    { at: 5, title: 'Rampage', items: { portal: 3, orbit: 1, airstrike: 1 } },
    { at: 8, title: 'Unstoppable', items: { shield: 2, airstrike: 2 } },
    { at: 12, title: 'Legendary', items: { portal: 1, shield: 1, airstrike: 1 } },
  ],
  capture: { title: 'Flag captured', items: { portal: 3, shield: 1, airstrike: 1 } },
  // Paid at the respawn after this many deaths in a row without a wreck or a capture in between.
  // Only a death by an enemy's hand counts, and only after surviving for a while.
  comeback: { deaths: 3, minLifeMs: 5000, title: 'Comeback', items: { rocket: 3, sentry: 3, frost: 2, orbit: 2 } },
  storeMs: 60000, // a perk waits this long for free hands
  holdMs: 40000, // and has to be used within this time once it is in them
};
// Which of two waiting perks is worth keeping
export const perkRank = (w) => ['rocket', 'sentry', 'frost', 'cannon', 'sticky', 'orbit', 'airstrike', 'shield', 'portal'].indexOf(w);
export const nextStreak = (n) => PERKS.streaks.find((s) => s.at > n)?.at ?? 0;

export function drawPerk(items, roll) {
  const list = Object.entries(items);
  let r = roll * list.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [w, weight] of list) { r -= weight; if (r < 0) return w; }
  return list.at(-1)[0];
}
