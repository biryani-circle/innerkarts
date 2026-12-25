import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanLook, DECAL_SIZE, PARTS, PRESETS, presetLook } from '../shared/garage.js';
import { createRacer } from '../public/js/kart.js';
import * as parts from '../public/js/kart-parts.js';

const image = Buffer.alloc(DECAL_SIZE * DECAL_SIZE * 4, 255).toString('base64');
const look = { ...presetLook('Pizza Night'), mode: 'wrap', image };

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

