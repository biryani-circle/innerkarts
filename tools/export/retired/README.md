# Recorders of the retired Node server

The game's server was first written in JavaScript (`server/*.js`) and then ported to Rust
(`sim/`, `server/src/`). The Node server is no longer in this tree, but its bots are still
the reference for the Rust ones: its last version is in git, and the recorders here take
it out of git and write down what its bots answer, for the Rust tests to compare.

| Suite | Read by | What it is |
| --- | --- | --- |
| `bots` | `sim/tests/bots.rs`, `tests/bots.test.js` | what the parts of `server/bots.js` that need no match answer |
| `brains` | `sim/tests/bots_brain.rs` | a match of bots, think by think |

Their files are `sim/tests/golden/<suite>-<arena>.json`. The list of them is `REFERENCE`
in [`../recordings.mjs`](../recordings.mjs).

```sh
npm run reference                                   # write the files again
node tools/export/retired/record.mjs --check        # or only compare
ARENA=stormspire node tools/export/retired/bots-match.mjs out.json 60 1 hard normal 4
```

`bots-match.mjs` records a longer match of bots than the two checked in, for
`BOTS_MATCH=out.json cargo test -j 3 -p innerkarts-sim --test bots_brain`.

## Recorded from

**Commit `c9640e8`** of <https://github.com/biryani-circle/innerkarts> (`NODE_SERVER` in
`../recordings.mjs`): the last `server/*.js`, and the one the Rust game was ported from.
It is an ancestor of this tree, so a full clone has it. [`server.mjs`](server.mjs) writes
its `server/` to a temporary directory beside a link to the `shared/` of **this** tree.
So the old server plays by the rules as they are here now: its bots read the map, the
weapons and the physics from `shared/` like everything else.

That server ticks 30 times a second and has its own messages, where the Rust one ticks
128 times. For the bots that does not matter: a brain is told the time and how much of it
has passed, and `brains` is replayed at the rate it was recorded at. Whole games cannot be
compared across that difference, which is why the match transcripts are no longer recorded
here (see below).

## When shared/ changes

A change to the map, the weapons or the physics in `shared/` reaches that server's bots
through `shared/`, like it reaches the Rust ones through `sim/data`. So after
`npm run golden`, run `npm run reference` as well and the Rust tests again: they still
hold the Rust bots to the JavaScript ones, now on the new rules.

`npm run reference` is not part of `npm run golden` or of the tests, which only check
that the files are there (`tests/export.test.js`): it needs the commit above in the clone,
and a shallow clone does not have it.

## When the bots themselves change

`server/bots.js` of that commit is not ours to edit. Once the Rust bots are meant to
decide differently, or `shared/` has moved so far that the old server no longer runs on
it, these recordings have done their work:

- `brains` cannot be right again. Delete it with `brains.mjs`, `bots-match.mjs` and
  `sim/tests/bots_brain.rs`, and take it off `REFERENCE`.
- Of `bots`, delete the cases that no longer hold (and their tests in
  `sim/tests/bots.rs`), or all of it.
- If upstream changed its `server/bots.js` the same way, name its new commit in
  `NODE_SERVER` and record again.

The Rust game is then still guarded by its own recordings: the transcripts with bots in
them (`transcript-skirmish`, `-room`, `-mixed`) stop agreeing when a bot decides
otherwise, and `lines-<arena>.json`, which `npm run golden` writes from
`tests/support/line-clear.js`, keeps holding `line_clear`.

## What is no longer here

Until the rules moved on, three kinds of recording came from commit `c9b4bcb`, the last
of this fork that had a Node server (one that already ran at 128 ticks):

- **`bots` and `brains`** are recorded again, from the commit above. Nothing else in them
  changed but three things the new rules brought: `a` and `h` rows in `stage.mjs` (an
  Airstrike's reach, burning ground), the time passed in a `think` row, and the tick's
  length in the `start` row.
- **`transcript-*`**, whole games message for message, cannot come from a server with
  other messages and another tick. They are now written by the Rust game itself and
  replayed by `sim/tests/transcript.rs`, and by `tests/server-game.test.js` against the
  server binary (`BLESSED` in `../recordings.mjs`, `npm run bless`). Their recorders
  (`transcript.mjs`, `transcript-bots.mjs`) are deleted: the scenarios they played are in
  `sim/tests/transcript/scenarios.rs` and the rows they wrote are described in
  `sim/tests/transcript/record.rs`.

## A new reference suite

1. Put its recorder at `tools/export/retired/<suite>.mjs`. Like the others, its default
   export takes the arena's name and returns `{ file, summary }`, and it reaches the old
   server through `serverFile` of `server.mjs`, never by a path.
2. Add `'<suite>'` to `REFERENCE` in `tools/export/recordings.mjs`.
3. Run `npm run reference`, which writes `sim/tests/golden/<suite>-showdown.json` and
   `-stormspire.json`.
