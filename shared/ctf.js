// Capture the Flag rules that the server, bots and browser must agree on.
import { ARENA } from './map.js';

// A flag's place in this list is also its number in a snapshot.
export const FLAG_STATES = ['home', 'carried', 'dropped', 'returning', 'resetting'];
export const FLAG = Object.fromEntries(FLAG_STATES.map((name, i) => [name.toUpperCase(), i]));
// Anything not listed is refused, so a late or repeated event cannot corrupt a flag.
export const FLAG_MOVES = {
  home: ['carried'],
  carried: ['dropped', 'resetting'],
  dropped: ['carried', 'returning', 'resetting'],
  returning: ['home'], // a teammate touched it
  resetting: ['home'], // it timed out, fell off the map or was captured
};

export const PHASES = ['waiting', 'countdown', 'playing', 'overtime', 'ended'];
export const PHASE_MOVES = {
  waiting: ['countdown', 'playing'],
  countdown: ['playing', 'waiting'],
  playing: ['overtime', 'ended', 'waiting'],
  overtime: ['ended', 'waiting'],
  ended: ['countdown', 'playing', 'waiting'],
};
// Karts can drive and fight. Before the match starts this is a warm-up.
export const isLive = (phase) => phase === 'waiting' || phase === 'playing' || phase === 'overtime';
// Flags can be taken and captured.
export const isScoring = (phase) => phase === 'playing' || phase === 'overtime';

export const TAKE_RADIUS = ARENA === 'showdown' ? 6.6 : 3.4; // from its base
export const CAPTURE_RADIUS = Math.max(4.2, TAKE_RADIUS);
export const TOUCH_RADIUS = 3.4; // a flag lying on the ground
export const TOUCH_HEIGHT = 2.5;
export const RETURN_MS = 800; // how long the flag takes to fly home
