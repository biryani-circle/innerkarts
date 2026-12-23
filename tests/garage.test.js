import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../server/game.js';
import { cleanLook, DECAL_SIZE, EMOTE_MS, PARTS, PRESETS, PRESET_GROUPS, PART_GROUPS, SLOTS, searchGarage, presetLook } from '../shared/garage.js';
import { createRacer } from '../public/js/kart.js';
import * as parts from '../public/js/kart-parts.js';

const image = Buffer.alloc(DECAL_SIZE * DECAL_SIZE * 4, 255).toString('base64');
const look = { ...presetLook('Pizza Night'), mode: 'wrap', image };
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
    assert.deepEqual(cleanLook({ hat: '__proto__', wheels: 'bogus', paint: 'Mint', image: value }), cleanLook());
  }
});

test('every part has a model, and every preset uses parts that exist', () => {
  const builders = { hat: 'hats', face: 'faces', front: 'fronts', rear: 'rears', sides: 'pods', hood: 'hoods', wheels: 'rims', flag: 'flags' };
  for (const [slot, table] of Object.entries(builders))
    for (const name of PARTS[slot]) assert.ok(name === 'None' || parts[table][name], slot + ' ' + name);
  for (const [name, preset] of Object.entries(PRESETS))
    for (const [slot, part] of Object.entries(preset)) assert.ok(PARTS[slot]?.includes(part), name + ' ' + slot + ' ' + part);
});

test('identical karts share a model, and it is freed with the last of them', () => {
  for (const name of Object.keys(PRESETS))
    for (const mode of ['wrap', 'sticker']) {
      const kart = () => createRacer('red', { ...presetLook(name), mode, image });
      const a = kart(), b = kart(), shell = a.body.children[0].geometry;
      let freed = 0;
      shell.addEventListener('dispose', () => freed++);
      assert.equal(shell, b.body.children[0].geometry);
      if (mode === 'wrap') {
        assert.equal(shell.attributes.uv.count, shell.attributes.position.count);
        assert.notEqual(a.body.children[0].material[1].map, b.body.children[0].material[1].map);
      }
      a.dispose();
      assert.equal(freed, 0);
      b.dispose();
      assert.equal(freed, 1);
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

test('sections hold every option exactly once, so none can go missing from the garage', () => {
  assert.deepEqual(Object.keys(SLOTS), Object.keys(PARTS));
  for (const [slot, groups] of Object.entries(PART_GROUPS)) assert.deepEqual(Object.values(groups).flat().sort(), [...PARTS[slot]].sort(), slot);
  assert.deepEqual(Object.values(PRESET_GROUPS).flatMap((g) => Object.keys(g)).sort(), Object.keys(PRESETS).sort());
});

test('garage search finds options by name, kind and section', () => {
  const names = (q) => searchGarage(q).map((f) => f.slot + ':' + f.name);
  for (const [slot, list] of Object.entries(PARTS)) for (const name of list) assert.ok(names(name).includes(slot + ':' + name), name);
  for (const name of Object.keys(PRESETS)) assert.ok(names(name).includes('preset:' + name), name);
  assert.deepEqual(names('hats').sort(), PARTS.hat.map((n) => 'hat:' + n).sort());
  assert.ok(names('COUNTRIES').every((n) => n.startsWith('flag:')) && names('countries').length === 9);
  assert.deepEqual(names('gold wheels'), ['wheels:Gold']);
  assert.equal(names('off-road')[0], 'wheels:Off-road');
  assert.deepEqual([names(''), names('  '), names('.*'), names('zzz')], [[], [], [], []]);
});
