import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Box3, Vector3 } from 'three';
import { createRacer } from '../public/js/kart.js';

test('each racer has four grounded wheels with independent steering and finite geometry', () => {
  for (const team of ['red', 'blue']) {
    const { body, wheels, fronts } = createRacer(team);
    assert.equal(wheels.length, 4);
    assert.equal(fronts.length, 2);
    assert.equal(new Set(fronts).size, 2);
    assert.equal(wheels.filter((w) => fronts.includes(w.parent)).length, 2);
    const box = new Box3().setFromObject(body);
    assert.ok(Math.abs(box.min.y) < 0.001);
    assert.ok(Math.abs(box.max.y - 2.33) < 0.05);
    for (const wheel of wheels) {
      const size = new Box3().setFromObject(wheel).getSize(new Vector3());
      assert.ok(Math.abs(size.y - 0.92) < 0.001);
    }
    body.traverse((obj) => {
      if (!obj.isMesh) return;
      for (const attr of Object.values(obj.geometry.attributes)) assert.ok(attr.array.every(Number.isFinite));
    });
  }
});
