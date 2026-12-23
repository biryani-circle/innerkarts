// How fast the game runs and talks. The server and the browser take every rate and every
// limit that is counted in ticks from here, so the two can never disagree about them.

// The server moves the karts this many times per second. A browser sends one command for
// each of these steps and runs the same step itself to predict its own kart.
export const TICK_HZ = 128;
export const STEP = 1 / TICK_HZ; // seconds one step moves a kart
export const TICK_MS = 1000 / TICK_HZ;

// Browsers get the state of the match after every second tick.
export const SNAPSHOT_EVERY = 2;
export const SNAPSHOT_MS = TICK_MS * SNAPSHOT_EVERY;

// Limits are chosen as times. This is how many ticks, or commands, fit into one.
export const ticksIn = (ms) => Math.round(ms / TICK_MS);

// Commands the server keeps for a driver. More than this is a backlog it will not replay.
export const INPUT_QUEUE_MS = 200;
export const INPUT_QUEUE = ticksIn(INPUT_QUEUE_MS);
// Steps the server makes up by repeating the last command while the next ones are late.
export const OWED_MS = 265;
export const OWED_MAX = ticksIn(OWED_MS);
// A command older than this is not repeated any more: the driver is gone or stalled.
export const INPUT_HOLD_MS = 250;

// One frame's commands travel as one message. This is the longest frame a browser still
// drives in full, and so the most commands a message can hold.
export const LONGEST_FRAME_MS = 250;
export const BATCH_MAX = ticksIn(LONGEST_FRAME_MS);
// Commands a browser keeps until the server confirms them.
export const PENDING_MS = 1500;
export const PENDING_MAX = ticksIn(PENDING_MS);
// Commands after a Sonic Slash by which the server has clearly refused it.
export const SLASH_GIVE_UP_MS = 330;
export const SLASH_GIVE_UP = ticksIn(SLASH_GIVE_UP_MS);

// How much of the attacker's recent path counts when a driver claims to have run someone over.
export const RAM_TRAIL_MS = 120;
export const RAM_TRAIL = ticksIn(RAM_TRAIL_MS);

// Bots decide on every fourth tick and hold the wheel in between.
export const BOT_THINK_EVERY = 4;
export const BOT_THINK_HZ = TICK_HZ / BOT_THINK_EVERY;
export const BOT_STEP = STEP * BOT_THINK_EVERY; // seconds between two decisions

// After a stall the server runs the ticks it missed, up to this much time at once.
export const CATCH_UP_MS = 100;
export const CATCH_UP_TICKS = ticksIn(CATCH_UP_MS);
