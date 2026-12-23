// The golden suites that were recorded from the Node server (server/*.js), which the Rust
// one has replaced. Nothing can record them again, so `node tools/export-golden.mjs` does
// not write them and tests/export.test.js does not ask whether they are up to date. Their
// files stay in sim/tests/golden, one per arena, and the Rust tests keep reading them.
//
// Where they come from, and how to play them again on the old server, is in
// retired/README.md. A suite that is added here needs its recorder there, under its name.
export const FROZEN = [
  'bots',
  'brains',
  'transcript-match',
  'transcript-arsenal',
  'transcript-lobby',
  'transcript-solo',
  'transcript-skirmish',
  'transcript-room',
];
