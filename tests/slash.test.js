// A Sonic Slash as its driver sees it: the browser's prediction against the real server on
// its manual clock (tests/support/table.js). What the slash does to others is tested in
// sim/tests/game_multiplayer/slash.rs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARENA } from '../shared/map.js';
import { newKart } from '../shared/physics.js';
import { SNAPSHOT_EVERY, SNAPSHOT_MS } from '../shared/net.js';
import { Prediction } from '../public/js/prediction.js';
import { openTable } from './support/table.js';

test('the driver sees a slash at once, and it survives late, early and refused answers', async (t) => {
  // An empty straight on each map
  const table = await openTable(t, { BOTS: '0', COUNTDOWN_SECONDS: '0' });
  const red = await table.join(t, 'red', 'red'), blue = await table.join(t, 'blue', 'blue');
  const [x, z] = ARENA === 'showdown' ? [80, 28] : [66, 0];
  await table.lab({ op: 'clear_boxes' }, { op: 'unshield', id: blue.id }, { op: 'put', id: blue.id, kart: newKart(x + 18, 0, z, -Math.PI / 2) });
  // One round of the loop is one update. Commands take 160 ms to arrive, the press a little longer.
  const rounds = (ms) => Math.round(ms / SNAPSHOT_MS), TRIP = rounds(160);
  const go = async (refuse) => {
    const kart = newKart(x, 0, z, Math.PI / 2);
    const server = (await table.lab(
      { op: 'spawn', id: red.id }, { op: 'put', id: red.id, kart }, { op: 'unshield', id: red.id },
      { op: 'give', id: red.id, weapon: refuse ? 'mine' : 'slash', ago: 300 }, { op: 'driver', id: red.id },
    )).at(-1);
    const k = { ...kart }, mail = [], client = new Prediction(server.spawnSeq, (cmd) => mail.push(cmd)), xs = [];
    for (let i = 0; i < rounds(1330); i++) {
      for (let j = 0; j < SNAPSHOT_EVERY; j++) client.advance(k, { throttle: 1, steer: 0 }, []);
      client.flush();
      if (i === rounds(270)) {
        const from = k.x;
        client.slash(k);
        assert.ok(k.x - from > 17);
        assert.ok(client.pose(k, 0.01, 0).x - from > 17, 'drawn there at once');
        mail.push({ t: 'fire', d: 1, s: server.lastSeq + 1, i: client.sequence, w: server.pickupId });
      }
      for (const m of mail) m.at ??= i + (m.t === 'fire' ? TRIP + 2 : TRIP);
      for (const m of mail.filter((m) => m.at === i)) red.send(m);
      mail.splice(0, mail.length, ...mail.filter((m) => m.at > i));
      // A whole update: afterwards the newest snapshot shows the game as it is
      await table.step(SNAPSHOT_EVERY);
      client.reconcile(k, red.take('s').at(-1).self, [], true);
      xs.push(k.x);
    }
    assert.equal(client.hop, null);
    return xs.slice(1).map((x, i) => x - xs[i]);
  };
  const good = await go(false);
  assert.equal(good.filter((d) => d > 10).length, 1, 'one jump');
  assert.ok(good.every((d) => d > -0.7), `never thrown back: ${Math.min(...good)}`);
  const refused = await go(true);
  assert.equal(refused.filter((d) => d < -10).length, 1, 'put back once');
});
