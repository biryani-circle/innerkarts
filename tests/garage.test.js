import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../server/game.js';
import { cleanLook, DECAL_SIZE, DESIGNS, EMOTE_MS } from '../shared/garage.js';
import { createRacer } from '../public/js/kart.js';

const image = Buffer.alloc(DECAL_SIZE * DECAL_SIZE * 4, 255).toString('base64');
const look = { paint: 'Mint', design: 'Turbo', mode: 'wrap', image };
function socket() {
  return {
    readyState: 1,
    inbox: [],
    send(data) {
      this.inbox.push(JSON.parse(data));
    },
  };
}

test('garage accepts only fixed-size pixel data and known options', () => {
  assert.deepEqual(cleanLook(look), look);
  assert.ok(JSON.stringify({ t: 'join', name: 'Racer', team: 'auto', look }).length < 16 * 1024);
  for (const value of [null, {}, 'http://example.com', image + 'x', image.slice(1), '=' + image.slice(1)]) {
    assert.deepEqual(cleanLook({ paint: '__proto__', design: 'bogus', image: value }), cleanLook());
  }
});

test('chassis models use shared geometry and per-driver textures for both upload modes', () => {
  for (const design of DESIGNS)
    for (const mode of ['wrap', 'sticker']) {
      const a = createRacer('red', { ...look, design, mode });
      const b = createRacer('red', { ...look, design, mode });
      const shell = a.body.children[0];
      assert.equal(shell.geometry, b.body.children[0].geometry);
      if (mode === 'wrap') {
        assert.equal(shell.geometry.groups.length, 2);
        assert.equal(shell.geometry.attributes.uv.count, shell.geometry.attributes.position.count);
        assert.notEqual(shell.material[1].map, b.body.children[0].material[1].map);
      } else {
        assert.equal(a.head.children[0].material.map.image.width, DECAL_SIZE);
        assert.equal(a.head.children[0].material.map.image.height, DECAL_SIZE);
      }
      a.dispose();
      b.dispose();
    }
});

test('new and existing drivers and spectators get liveries once, outside snapshots', () => {
  const game = new Game({ bots: false });
  const a = socket(),
    b = socket(),
    watcher = socket();
  const first = game.addHuman(a, 'A', 'red', look);
  game.addWatcher(watcher);
  const second = game.addHuman(b, 'B', 'blue');
  game.sendRoster();
  game.tick();
  for (const ws of [a, b, watcher]) {
    const messages = ws.inbox.filter((m) => m.t === 'look');
    assert.deepEqual(
      messages.map((m) => m.id),
      [first.id, second.id],
    );
    assert.deepEqual(messages[0].look, look);
    assert.equal(
      ws.inbox.some((m) => m.t !== 'look' && JSON.stringify(m).includes(image)),
      false,
    );
  }
});

test('emotes use the sender identity, respect cooldown, and never activate pickups', (t) => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const game = new Game({ bots: false });
  const p = game.addHuman(socket(), 'A', 'red');
  game.giveWeapon(p, 'cannon');
  const react = (index) => game.onMessage(p, { t: 'emote', index, p: 1234 });
  for (const index of [null, -1, 3.5, '0', 100]) react(index);
  react(0);
  react(1);
  now += EMOTE_MS;
  react(2);
  game.kill(p, null, 'reset');
  now += EMOTE_MS;
  react(3);
  assert.deepEqual(
    game.events.filter((e) => e.k === 'emote'),
    [
      { k: 'emote', p: p.id, index: 0 },
      { k: 'emote', p: p.id, index: 2 },
    ],
  );
  assert.equal(
    game.events.some((e) => e.k === 'charge' || e.k === 'shoot'),
    false,
  );
});
