// The whole way through the Rust server: a driver joins over a real WebSocket, drives out
// to the other flag, shoots on the way, brings the flag home and wins the match.
//
// What it sends is a recording (sim/tests/golden/transcript-solo-*.json, see
// tools/export/golden/transcript.mjs) of that same session played on the JavaScript
// server. So this also checks that the binary answers as server/game.js did: every message,
// every event, and the whole numbers of every snapshot.
//
// It runs on the manual clock, with one socket that both drives and steps the time, so the
// order of everything is certain. See tests/support/rust-server.js for how the binary is
// found (it is not built implicitly).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ARENA } from '../shared/map.js';
import { digest } from '../tools/export/golden/transcript.mjs';
import { needsRustServer, startRustServer, connect, ROOT } from './support/rust-server.js';

const EPOCH = 1_700_000_000_000; // MANUAL_EPOCH_MS in server/src/clock.rs
const RECORDED_AT = 1e9; // where a recording's clock starts

// Are two messages the same? Numbers may differ in their last digits: a sine is not the
// same to the last bit in V8 and in Rust. A JavaScript kart also keeps a `drift` that
// nothing reads.
function same(got, want, where = '') {
  if (typeof want === 'number' && typeof got === 'number') return assert.ok(Math.abs(got - want) <= 1e-6, `${where}: ${got}, recorded ${want}`);
  if (want === null || typeof want !== 'object') return assert.equal(got, want, where);
  assert.equal(Array.isArray(got), Array.isArray(want), where);
  const keys = Object.keys(want).filter((k) => k !== 'drift' || k in got);
  assert.deepEqual(Object.keys(got), keys, where);
  for (const k of keys) same(got[k], want[k], `${where}.${k}`);
}

test('rust server: a driver joins, drives, shoots, captures the flag and wins, as on the JavaScript server', async (t) => {
  if (needsRustServer(t)) return;
  const file = path.join(ROOT, `sim/tests/golden/transcript-solo-${ARENA}.json`);
  const { script } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const [, options, seed] = script[0];
  const server = await startRustServer(t, {
    MANUAL_CLOCK: '1', SEED: String(seed), ARENA, BOTS: '0', TEAM_SIZE: String(options.teamSize),
    CAPTURE_LIMIT: String(options.capLimit), MATCH_SECONDS: String(options.matchSeconds),
    COUNTDOWN_SECONDS: String(options.countdownSeconds), OVERTIME_SECONDS: String(options.overtimeSeconds),
    FLAG_RETURN_SECONDS: String(options.flagReturnSeconds),
  });
  const client = await connect(t, server.ws);
  const seen = { messages: 0, snapshots: 0, whole: 0, events: {} };
  let sent = [], last = null;
  // Everything the server has sent so far. A step answers "stepped" after all of it, and
  // a join answers with a roster last.
  const until = async (type) => {
    const closing = await client.next(type);
    sent.push(...client.inbox.splice(0));
    if (type !== 'stepped') sent.push(closing);
  };

  for (const [i, row] of script.entries()) {
    const [kind, ...rest] = row, where = `row ${i} ${JSON.stringify(row).slice(0, 120)}`;
    if (kind === 'game' || kind === 'connect') continue;
    if (kind === 'send') {
      client.ws.send(rest[1]);
      if (JSON.parse(rest[1]).t === 'join') await until('roster');
    } else if (kind === 'drive') {
      const [, q, s, n, throttle, steer] = rest;
      client.send({ t: 'input', q, s, n, throttle, steer });
    } else if (kind === 'tick') {
      assert.deepEqual(sent, [], `${where}: the server sent more than was recorded`);
      client.send({ t: 'step', n: rest[0] });
      await until('stepped');
    } else if (kind === 'got') {
      // Once for each socket listed: the same message can be recorded for several in one row
      for (const _ of [rest[0]].flat()) {
        const got = sent.shift();
        assert.ok(got, `${where}: the server sent nothing`);
        if (got.t === 'welcome') got.build = 'golden';
        same(got, rest[1], where);
        seen.messages++;
      }
    } else if (kind === 'snaps') {
      last = sent.shift();
      assert.equal(last?.t, 's', where);
      let hash = 2166136261;
      for (const ch of `1:${digest(last)};`) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0;
      same(last.e, rest[1] ?? [], `${where} events`);
      assert.equal(hash, rest[0], `${where}: the whole numbers of the snapshot differ`);
      for (const e of last.e) seen.events[e.k === 'flag' ? e.a : e.k] = true;
      seen.snapshots++;
    } else if (kind === 'whole') {
      // The server's clock starts elsewhere, and nothing else in here is a time of day
      same({ ...last, st: last.st - EPOCH }, { ...rest[1], st: rest[1].st - RECORDED_AT }, where);
      seen.whole++;
    } else assert.fail(`${where}: a row this test cannot play`);
  }
  assert.ok(seen.messages > 20 && seen.snapshots > 2000 && seen.whole > 3, JSON.stringify(seen));
  for (const k of ['join', 'start', 'shoot', 'taken', 'captured', 'end']) assert.ok(seen.events[k], `the match had a "${k}"`);
  assert.equal(last.ph, 4, 'and it is over');
  assert.equal(last.w, 'red');
});
