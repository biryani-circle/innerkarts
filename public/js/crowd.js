// Huge games: a full kart is a dozen meshes, so only the nearest ones are drawn that way.
// The rest of the crowd is simple karts, one draw call for each team.
import * as THREE from 'three';

export const CROWD = 160; // no crowd up to this many karts: every kart is drawn in full
export const NEAR = 120;  // full karts in a crowd
const SORT_MS = 250;

// karts: [{ d, must }], how far away each is and whether it has to be drawn in full, like a flag carrier.
// Says for each one whether it goes into the crowd.
export function farOnes(karts, crowd = CROWD, near = NEAR) {
  if (karts.length <= crowd) return karts.map(() => false);
  const order = karts.map((k, i) => i).sort((a, b) => (karts[b].must - karts[a].must) || karts[a].d - karts[b].d);
  const far = karts.map(() => true);
  for (const [place, i] of order.entries()) if (place < near || karts[i].must) far[i] = false;
  return far;
}

function simpleKart(paint) {
  const parts = [];
  const add = (geometry, color, x, y, z) => {
    const g = geometry.toNonIndexed(), c = new THREE.Color(color), n = g.attributes.position.count;
    g.translate(x, y, z);
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).map((_, i) => [c.r, c.g, c.b][i % 3]), 3));
    parts.push(g);
  };
  add(new THREE.BoxGeometry(1.5, 0.45, 3.5), paint, 0, 0.65, 0.1);
  add(new THREE.BoxGeometry(2.1, 0.22, 0.6), paint, 0, 0.5, 1.75);
  add(new THREE.BoxGeometry(1.1, 0.6, 0.9), 0x8a8aa4, 0, 1, -1.3);
  add(new THREE.SphereGeometry(0.6, 8, 6), 0xffffff, 0, 1.75, -0.15);
  for (const x of [-1.15, 1.15]) for (const z of [-1.1, 1.15]) add(new THREE.CylinderGeometry(0.46, 0.46, 0.45, 8).rotateZ(Math.PI / 2), 0x22222e, x, 0.46, z);
  const all = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'color']) {
    const arrays = parts.map((g) => g.attributes[name].array), out = new Float32Array(arrays.reduce((n, a) => n + a.length, 0));
    let at = 0;
    for (const a of arrays) { out.set(a, at); at += a.length; }
    all.setAttribute(name, new THREE.BufferAttribute(out, 3));
  }
  for (const g of parts) g.dispose();
  return all;
}

export class Crowd {
  constructor(scene, colors) {
    this.scene = scene; this.colors = colors;
    this.meshes = null; // made for the first crowd
    this.sortedAt = 0;
  }

  // Who is near enough to be drawn in full
  sort(karts, from, now) {
    if (now - this.sortedAt < SORT_MS) return;
    this.sortedAt = now;
    const list = [...karts.values()];
    const far = farOnes(list.map((k) => ({ d: k.root.position.distanceToSquared(from), must: k.carry.visible || !k.label })));
    list.forEach((k, i) => {
      if (!!k.far === far[i]) return;
      k.far = far[i];
      if (k.far) this.scene.remove(k.root); else this.scene.add(k.root);
    });
  }

  draw(karts) {
    if (!this.meshes) {
      if (karts.size <= CROWD) return;
      const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45 });
      this.meshes = Object.fromEntries(Object.entries(this.colors).map(([team, color]) => {
        const m = new THREE.InstancedMesh(simpleKart(color), material, 1100);
        m.frustumCulled = false; // the crowd is everywhere
        m.count = 0;
        this.scene.add(m);
        return [team, m];
      }));
    }
    for (const m of Object.values(this.meshes)) m.count = 0;
    for (const k of karts.values()) {
      const m = k.far && k.root.visible && this.meshes[k.team];
      if (!m || m.count >= m.instanceMatrix.count) continue;
      k.root.updateMatrix();
      m.setMatrixAt(m.count++, k.root.matrix);
    }
    for (const m of Object.values(this.meshes)) { m.visible = m.count > 0; m.instanceMatrix.needsUpdate = true; }
  }
}
