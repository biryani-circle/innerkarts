# Recorders of the retired Node server

The game's server was first written in JavaScript (`server/*.js`) and then ported to Rust
(`sim/`, `server/src/`). Before the JavaScript was deleted, whole matches were played on it
and written down, and the Rust tests play them again and compare:

| Suite | Read by | What it is |
| --- | --- | --- |
| `bots` | `sim/tests/bots.rs` | what the parts of `server/bots.js` that need no match answer |
| `brains` | `sim/tests/bots_brain.rs` | a match of bots, think by think |
| `transcript-*` | `sim/tests/transcript.rs`, `tests/server-game.test.js` | games written down message for message |

Their files are `sim/tests/golden/<suite>-<arena>.json`. The list of them is
[`../frozen.mjs`](../frozen.mjs).

## Recorded from

**Commit `5d753f9`**, the last one that has the Node server.

This is the one place that names it. If the commit that deletes `server/*.js` does not
follow `5d753f9` directly, put the commit before the deletion here instead: that one has
both the Node server and this directory, so the commands below work in it as they stand.
(`5d753f9` itself is older than this directory. There the same recorders are in
`tools/export/golden/` and `node tools/export-golden.mjs --check` checks them.)

## What is frozen

The files cannot be recorded again, because what they were recorded from is gone. So:

- `node tools/export-golden.mjs` neither writes nor checks them, and `tests/export.test.js`
  only checks that each is there, for each arena, and that no other file has strayed into
  `sim/tests/golden`.
- They are not to be edited. A Rust test that stops agreeing with one has found a change
  in the game. If the change is meant (a rule in `shared/` moved on, and the port with
  it), the recording is out of date for good: drop the suite from `../frozen.mjs` with its
  files and its test, or replace it with a recording of the Rust server.

The recorders are kept, though nothing here can run them, because they are the only
description of what is in the files: the header of each says what a row means, and the
Rust tests refer to them. `bots-match.mjs` is kept for the same reason. It recorded longer
matches of bots for `sim/tests/bots_brain.rs` to play (`BOTS_MATCH`).

Nothing outside this directory imports `server/*.js`. The one thing the recorders shared
with code that is still alive, the checksum of a snapshot, is in
[`../digest.mjs`](../digest.mjs).

## Running them

In a checkout of the commit named above, beside this one:

```sh
git worktree add ../innerkarts-node <commit>
cd ../innerkarts-node
npm ci
node tools/export/retired/record.mjs --check   # the files are what that server says
node tools/export/retired/record.mjs           # or write them again
ARENA=stormspire node tools/export/retired/bots-match.mjs out.json 60 1 hard normal 4
```

A recording made there belongs to the `shared/` of that commit as much as to its server.
It is only worth copying back here while `shared/` has not changed the game since.

## A suite that arrives late

While the Node server is still in the tree, a new suite recorded from it goes straight
in here:

1. Put its recorder at `tools/export/retired/<suite>.mjs`. Like the others, its default
   export takes the arena's name and returns `{ file, summary }`.
2. Add `'<suite>'` to `FROZEN` in `tools/export/frozen.mjs`. That is the one line.
3. Run `node tools/export/retired/record.mjs`, which writes
   `sim/tests/golden/<suite>-showdown.json` and `-stormspire.json`.
