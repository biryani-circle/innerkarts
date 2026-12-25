// The recordings in sim/tests/golden that `node tools/export-golden.mjs` does not write,
// because shared/*.js alone cannot answer what they hold. Each has one file per arena,
// <suite>-<arena>.json, and tests/export.test.js checks that they are all there.

// What the Node server's bots answer. The Node server is gone from this tree, but its last
// version is in git: retired/record.mjs takes server/*.js out of the commit below, runs it
// on the shared/ of this tree and records it (`npm run reference`). See retired/README.md.
export const REFERENCE = ['bots', 'brains'];

// The commit of https://github.com/biryani-circle/innerkarts that the Rust game was ported
// from: the last server/*.js that plays by the rules in shared/.
export const NODE_SERVER = 'c9640e81951cee866dcf8d3a6a099ace561f2ed3';

// Whole games, written down by the Rust game itself and played again by
// sim/tests/transcript.rs, which also writes them: `npm run bless`. Each is a scenario in
// sim/tests/transcript/scenarios.rs. tests/server-game.test.js plays transcript-solo to
// the server binary.
export const BLESSED = [
  'transcript-match',
  'transcript-arsenal',
  'transcript-solo',
  'transcript-lobby',
  'transcript-skirmish',
  'transcript-room',
  'transcript-mixed',
];
