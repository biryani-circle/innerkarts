// Weapon models. The HUD badges in public/icons are rendered from these same
// shapes, so run npm run icons after changing one.
import * as THREE from 'three';

const ink = 0x23263a, steel = 0x7a859c, silver = 0xdfe5ee, dark = 0x3b4152;
const white = 0xf6fbff, red = 0xf23a2c, ember = 0xff5a26, gold = 0xffb91c, sun = 0xffe03a;
const green = 0x4fae35, leaf = 0x7ccf45, moss = 0x347c2b;
const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.34, metalness: 0.08 });
const TAU = Math.PI * 2;

// Collects shapes into one indexed, vertex-colored geometry, so each weapon is a
// single draw. Shapes point down +Z unless placed with a matrix.
class Sculpt {
  constructor() { this.position = []; this.normal = []; this.color = []; this.index = []; this.frame = new THREE.Matrix4(); }

  // color is a hex value, or a function of the vertex position that returns a THREE.Color
  add(geo, color, matrix) {
    if (matrix) geo.applyMatrix4(matrix);
    geo.applyMatrix4(this.frame);
    const base = this.position.length / 3, flat = typeof color === 'function' ? null : new THREE.Color(color);
    const { position, normal } = geo.attributes, v = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) {
      v.fromBufferAttribute(position, i);
      const c = flat || color(v);
      this.position.push(v.x, v.y, v.z);
      this.normal.push(normal.getX(i), normal.getY(i), normal.getZ(i));
      this.color.push(c.r, c.g, c.b);
    }
    if (geo.index) for (const i of geo.index.array) this.index.push(base + i);
    else for (let i = 0; i < position.count; i++) this.index.push(base + i);
    geo.dispose();
    return this;
  }

  // Everything added inside draw is moved, turned and scaled together
  at([x, y, z], [rx, ry, rz] = [0, 0, 0], scale = 1, draw) {
    const old = this.frame;
    this.frame = old.clone().multiply(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(scale, scale, scale)));
    draw();
    this.frame = old;
  }

  // Turned part along Z from [radius, z] points. Repeated points give a hard edge.
  turn(color, points, sides = 24) {
    for (let i = 0; i + 1 < points.length; i++) {
      // Smooth runs share one lathe; a repeated point starts a new one
      let j = i + 1;
      while (j + 1 < points.length && !(points[j][0] === points[j + 1][0] && points[j][1] === points[j + 1][1])) j++;
      const run = points.slice(i, j + 1).map(([r, z]) => new THREE.Vector2(Math.max(r, 0.0001), z));
      if (run.length > 1) this.add(new THREE.LatheGeometry(run, sides).rotateX(Math.PI / 2), color);
      i = j;
    }
    return this;
  }

  // Cylinder along Z with small beveled ends
  rod(color, z0, z1, r, bevel = 0.04, sides = 24) {
    const b = Math.min(bevel, r / 2, (z1 - z0) / 2), a = [r - b, z0], c = [r, z0 + b], d = [r, z1 - b], e = [r - b, z1];
    return this.turn(color, [[0, z0], a, a, c, c, d, d, e, e, [0, z1]], sides);
  }

  ring(color, z, r, thick, sides = 28) { return this.add(new THREE.TorusGeometry(r, thick, 10, sides), color, new THREE.Matrix4().makeTranslation(0, 0, z)); }

  ball(color, [x, y, z], r, [sx, sy, sz] = [1, 1, 1]) {
    return this.add(new THREE.SphereGeometry(r, 28, 18), color, new THREE.Matrix4().makeScale(sx, sy, sz).setPosition(x, y, z));
  }

  box(color, [x, y, z], [w, h, d], bevel = 0.04) {
    const b = Math.min(bevel, w / 3, h / 3, d / 3);
    return this.plate(color, [[-w / 2 + b, -h / 2 + b], [w / 2 - b, -h / 2 + b], [w / 2 - b, h / 2 - b], [-w / 2 + b, h / 2 - b]], d, b, [x, y, z]);
  }

  // Beveled slab cut from an outline in XY, centered on Z
  plate(color, outline, depth, bevel, [x, y, z] = [0, 0, 0]) {
    const shape = new THREE.Shape(outline.map(([a, b]) => new THREE.Vector2(a, b)));
    const geo = new THREE.ExtrudeGeometry(shape, { depth: Math.max(0.001, depth - bevel * 2), bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3 });
    return this.add(geo, color, new THREE.Matrix4().makeTranslation(x, y, z - depth / 2 + bevel));
  }

  wire(color, points, r) {
    const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
    return this.add(new THREE.TubeGeometry(curve, points.length * 6, r, 8), color);
  }

  finish() {
    const g = new THREE.BufferGeometry();
    for (const key of ['position', 'normal', 'color']) g.setAttribute(key, new THREE.Float32BufferAttribute(this[key], 3));
    g.setIndex(this.index);
    return g;
  }
}

const around = (n, draw) => { for (let i = 0; i < n; i++) draw((i * TAU) / n, i); };

function fins(s, n, color, outline, thick = 0.07) {
  // Outline is [distance from axis, z]
  around(n, (a) => s.at([0, 0, 0], [0, 0, a + Math.PI / n], 1, () =>
    s.at([0, 0, 0], [Math.PI / 2, 0, 0], 1, () => s.plate(color, outline.map(([r, z]) => [r, z]), thick, 0.025))));
}

function missile(s, ember = 0xff5a26, red = 0xf23a2c) {
  s.turn(ember, [[0, -0.95], [0.2, -0.95], [0.2, -0.95], [0.24, -0.8], [0.24, -0.8], [0.27, -0.55]]);
  s.turn(red, [[0.27, -0.55], [0.28, -0.2]]).turn(white, [[0.28, -0.2], [0.28, 0.2]]);
  s.turn(red, [[0.28, 0.2], [0.275, 0.42], [0.25, 0.6]]).turn(ink, [[0.25, 0.6], [0.2, 0.78], [0.11, 0.95], [0, 1.02]]);
  s.ring(silver, -0.55, 0.272, 0.025);
  s.turn(dark, [[0.16, -0.96], [0.2, -1.06]]);
  fins(s, 4, ember, [[0.2, -0.92], [0.6, -1.02], [0.6, -0.78], [0.26, -0.42]]);
  fins(s, 4, ember, [[0.25, -0.08], [0.48, -0.16], [0.48, -0.02], [0.27, 0.18]], 0.06);
}

function nuke(s, body = green, base = moss, red = 0xf23a2c) {
  s.turn(body, [[0.3, -0.98], [0.46, -0.72], [0.6, -0.38], [0.66, 0], [0.655, 0.25], [0.6, 0.55], [0.48, 0.82], [0.33, 1.02]], 36);
  s.turn(base, [[0, -0.98], [0.3, -0.98]]);
  s.turn(red, [[0.35, 1.0], [0.35, 1.0], [0.3, 1.13], [0.18, 1.26], [0, 1.32]], 32).ring(silver, 1.0, 0.345, 0.035);
  for (const [a, b, r, R] of [[-0.5, -0.32, 0.565, 0.63], [0.5, 0.66, 0.625, 0.575]]) s.turn(sun, [[r - 0.03, a], [r, a], [r, a], [R, b], [R, b], [R - 0.03, b]], 36);
  fins(s, 4, red, [[0.34, -0.98], [0.84, -1.24], [0.88, -0.92], [0.56, -0.46]], 0.1);
  s.ring(red, -1.1, 0.84, 0.055, 36);
  // Warning signs on top and both sides
  for (const a of [0, TAU / 4, -TAU / 4]) s.at([0, 0, 0], [0, 0, a], 1, () => s.at([0, 0.645, 0.08], [-Math.PI / 2, 0, 0], 1, () => {
    s.rod(ink, -0.03, 0.03, 0.32, 0.02, 32).rod(sun, 0, 0.045, 0.285, 0.015, 32);
    around(3, (b) => s.add(new THREE.RingGeometry(0.085, 0.235, 12, 1, b + TAU / 12, TAU / 6), ink, new THREE.Matrix4().makeTranslation(0, 0, 0.052)));
    s.rod(ink, 0.04, 0.056, 0.05, 0.005, 16);
  }));
}

function round(s, tip = 0xff8a1c) {
  s.turn(gold, [[0, -0.62], [0.24, -0.62], [0.24, -0.62], [0.27, -0.58], [0.27, -0.52], [0.27, -0.52], [0.21, -0.47], [0.21, -0.47], [0.255, -0.42], [0.255, 0.18], [0.23, 0.26]]);
  s.ring(ink, 0.24, 0.225, 0.028);
  s.turn(tip, [[0.225, 0.26], [0.215, 0.42], [0.16, 0.64], [0.07, 0.8], [0, 0.83]]);
}

// Lumpy ball of packed snow, blue in the hollows
function snowball(s, center, r, seed) {
  const geo = new THREE.IcosahedronGeometry(1, 5), { position, normal } = geo.attributes, v = new THREE.Vector3();
  const lump = (p) => 1 + 0.1 * Math.sin(p.x * 3.1 + seed) * Math.sin(p.y * 3.7 + seed * 2) + 0.07 * Math.sin(p.z * 4.6 + p.x * 2.2 + seed * 3) + 0.03 * Math.sin(p.y * 9 + p.z * 7 + seed);
  const step = 0.02, a = new THREE.Vector3(), b = new THREE.Vector3(), t = new THREE.Vector3(), u = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    v.fromBufferAttribute(position, i).normalize();
    t.set(...(Math.abs(v.y) < 0.8 ? [0, 1, 0] : [1, 0, 0])).cross(v).normalize(); u.crossVectors(v, t);
    const at = (p) => p.normalize().multiplyScalar(lump(p));
    const o = v.clone().multiplyScalar(lump(v));
    a.copy(v).addScaledVector(t, step); b.copy(v).addScaledVector(u, step);
    at(a).sub(o); at(b).sub(o);
    a.cross(b).normalize();
    position.setXYZ(i, o.x, o.y, o.z);
    normal.setXYZ(i, a.x, a.y, a.z);
  }
  const low = new THREE.Color(0x9fdcf5), high = new THREE.Color(white), c = new THREE.Vector3(...center);
  const m = new THREE.Matrix4().makeScale(r, r, r).setPosition(c);
  const world = c.clone().applyMatrix4(s.frame), size = r * s.frame.getMaxScaleOnAxis();
  s.add(geo, (p) => low.clone().lerp(high, THREE.MathUtils.smoothstep(p.distanceTo(world) / size, 0.88, 1.04)), m);
}

function cannon(s) {
  const black = 0x343a4c;
  s.turn(black, [[0, -0.66], [0.2, -0.64], [0.44, -0.52], [0.56, -0.3], [0.57, 0], [0.5, 0.5], [0.45, 0.95], [0.45, 0.95], [0.56, 1.02], [0.6, 1.12], [0.6, 1.24], [0.55, 1.32], [0.4, 1.33]], 36);
  s.turn(0x0c0e18, [[0.4, 1.33], [0.37, 1.28], [0.35, 0.8], [0, 0.8]], 32);
  for (const [z, r] of [[-0.22, 0.565], [0.42, 0.51]]) s.ring(steel, z, r, 0.05, 36);
  s.ball(black, [0, 0, -0.74], 0.16);
  s.wire(white, [[0, 0.5, -0.38], [0.02, 0.72, -0.44], [0.1, 0.86, -0.6], [0.06, 1.02, -0.7]], 0.045);
  s.ball(0xff9a1f, [0.06, 1.04, -0.71], 0.085);
}

function gatling(s, z0, z1, r, tube) {
  around(6, (a) => s.at([Math.cos(a) * r, Math.sin(a) * r, 0], undefined, 1, () => {
    s.turn(silver, [[0, z0], [tube, z0], [tube, z0], [tube, z1 - 0.08], [tube, z1 - 0.08], [tube * 1.18, z1 - 0.06], [tube * 1.18, z1], [tube * 1.18, z1], [tube * 0.7, z1]], 14);
    s.turn(0x11131d, [[tube * 0.7, z1], [tube * 0.6, z1 - 0.05], [0, z1 - 0.06]], 12);
  }));
  s.rod(steel, z0, z1 - 0.12, r * 0.5);
}

function belt(s, points) {
  points.forEach(([x, y, z, turn], i) => s.at([x, y, z], [0, 0, turn], 1, () => {
    s.rod(i % 2 ? gold : 0xffcf3f, -0.22, 0.12, 0.075, 0.02, 12).turn(0xff8a1c, [[0.065, 0.12], [0.045, 0.22], [0, 0.27]], 12);
  }));
}

function barrels(s) {
  gatling(s, 0.2, 1.62, 0.29, 0.115);
  for (const z of [0.62, 1.24]) s.rod(dark, z, z + 0.15, 0.45, 0.03, 28);
}

function gunbody(s) {
  s.turn(leaf, [[0, -0.86], [0.34, -0.84], [0.5, -0.74], [0.57, -0.55], [0.57, -0.12], [0.53, 0.04], [0.42, 0.1]], 32).turn(dark, [[0.44, 0.08], [0.44, 0.08], [0.44, 0.26], [0.44, 0.26], [0, 0.26]], 28);
  s.turn(sun, [[0.55, -0.5], [0.59, -0.5], [0.59, -0.5], [0.59, -0.3], [0.59, -0.3], [0.55, -0.3]], 32);
  s.wire(dark, [[0, 0.5, -0.62], [0, 0.82, -0.56], [0, 0.86, -0.2], [0, 0.54, -0.08]], 0.075);
  s.box(moss, [0.7, -0.14, -0.3], [0.36, 0.56, 0.62], 0.06);
  belt(s, [[0.68, 0.2, -0.3, 0.2], [0.55, 0.36, -0.3, 0.7], [0.4, 0.47, -0.3, 1]]);
}

function dynamite(s, paper = 0xe2342a, band = 0xb3221e, digits = 0xff4a35) {
  for (const [x, y] of [[-0.4, 0], [0, 0], [0.4, 0], [-0.2, 0.34], [0.2, 0.34]]) s.at([x, y, 0], undefined, 1, () => {
    s.rod(paper, -0.68, 0.68, 0.2, 0.035, 22).turn(0xf3d9a4, [[0, 0.685], [0.13, 0.685]], 18).turn(0xf3d9a4, [[0.13, -0.685], [0, -0.685]], 18);
    for (const z of [-0.56, 0.52]) s.turn(band, [[0.19, z], [0.206, z], [0.206, z], [0.206, z + 0.05], [0.206, z + 0.05], [0.19, z + 0.05]], 22);
  });
  const strap = [[-0.64, -0.12], [-0.52, -0.23], [0.52, -0.23], [0.64, -0.12], [0.64, 0.12], [0.36, 0.5], [0.24, 0.56], [-0.24, 0.56], [-0.36, 0.5], [-0.64, 0.12]];
  for (const z of [-0.33, 0.33]) s.plate(ink, strap, 0.13, 0.02, [0, 0, z]);
  // Clock face, looking up and a little back at the driver
  s.at([0, 0.6, 0], [-1.25, 0, 0], 1, () => {
    s.box(gold, [0, 0, 0.02], [0.82, 0.54, 0.2], 0.05).box(0x181a26, [0, 0.03, 0.115], [0.64, 0.3, 0.04], 0.015);
    const seg = (x, y, w, h) => s.box(digits, [x, y, 0.14], [w, h, 0.02], 0.005);
    seg(-0.2, 0.03, 0.035, 0.2);
    for (const y of [-0.07, 0.03, 0.13]) { seg(0, y, 0.12, 0.03); seg(0.2, y, 0.12, 0.03); }
    for (const [x, y] of [[0.055, 0.08], [0.055, -0.02], [0.255, 0.08], [0.255, -0.02]]) seg(x, y, 0.03, 0.09);
  });
  s.wire(0x2f6fe0, [[-0.34, 0.62, 0.1], [-0.46, 0.72, 0.36], [-0.28, 0.5, 0.62], [-0.2, 0.34, 0.7]], 0.032);
  s.wire(sun, [[0.34, 0.62, 0.1], [0.5, 0.74, 0.32], [0.32, 0.52, 0.62], [0.2, 0.34, 0.7]], 0.032);
}

export const MINE_SCALE = 0.53;
function mine(s, tint, scale = MINE_SCALE) {
  s.at([0, 0, 0], [-Math.PI / 2, 0, 0], scale, () => {
    const lit = new THREE.Color(tint).lerp(new THREE.Color(white), 0.25).getHex();
    s.turn(dark, [[0, 0], [0.9, 0], [0.9, 0], [0.97, 0.05], [0.97, 0.13], [0.93, 0.16]], 32);
    s.turn(tint, [[0.93, 0.16], [0.9, 0.3], [0.8, 0.39], [0.66, 0.42]], 32);
    s.turn(silver, [[0.66, 0.42], [0.64, 0.47], [0.56, 0.5], [0.3, 0.52]], 32).turn(dark, [[0.3, 0.52], [0.3, 0.52], [0.27, 0.58], [0.2, 0.58]], 24);
    s.turn(red, [[0.21, 0.56], [0.21, 0.64], [0.16, 0.74], [0.08, 0.79], [0, 0.8]], 24);
    around(8, (a) => s.at([Math.cos(a) * 0.88, Math.sin(a) * 0.88, 0.2], [0, 0, a], 1, () => s.box(lit, [0, 0, 0], [0.2, 0.24, 0.2], 0.04)));
    around(4, (a) => s.ball(steel, [Math.cos(a + 0.4) * 0.48, Math.sin(a + 0.4) * 0.48, 0.505], 0.055));
  });
}

function spikes(s) {
  s.ball(0x23253a, [0, 0, 0], 0.52);
  const { position } = new THREE.IcosahedronGeometry(1, 0).attributes, seen = new Set(), z = new THREE.Vector3(0, 0, 1);
  for (let i = 0; i < position.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(position, i), key = v.toArray().map((n) => n.toFixed(2)).join();
    if (seen.has(key)) continue;
    seen.add(key);
    const old = s.frame;
    s.frame = old.clone().multiply(new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(z, v)));
    s.turn(dark, [[0.22, 0.44], [0.22, 0.44], [0.2, 0.55], [0.17, 0.56]], 16).turn(silver, [[0.17, 0.54], [0.1, 0.74], [0, 0.98]], 14);
    s.frame = old;
  }
}

function pod(s, tint) {
  s.ball(tint, [0, 0.1, 0], 0.7).ball(silver, [0, 0.1, 0.2], 0.58, [1, 1, 1]);
  s.at([0, 0.1, 0], undefined, 1, () => {
    s.ring(dark, 0.37, 0.6, 0.05);
    s.at([0, 0, 0.56], undefined, 0.55, () => gatling(s, 0.1, 0.5, 0.26, 0.11));
  });
  // Folded rotor
  s.at([0, 0.78, 0], [-Math.PI / 2, 0, 0], 1, () => s.rod(dark, 0, 0.16, 0.13));
  for (const x of [-1, 1]) s.box(silver, [x * 0.17, 0.86, -0.32], [0.2, 0.05, 0.9], 0.02);
}

function drone(s, tint) {
  s.ball(tint, [0, 0, -0.1], 0.72, [1, 0.95, 1.22]).ball(silver, [0, -0.02, -0.66], 0.5);
  s.at([0, -0.04, 0], undefined, 1, () => {
    s.turn(dark, [[0.55, 0.5], [0.57, 0.62], [0.55, 0.74], [0.4, 0.78], [0, 0.78]], 28);
    gatling(s, 0.7, 1.9, 0.28, 0.12);
    s.rod(dark, 1.2, 1.36, 0.45, 0.03, 28);
  });
  s.at([0, 0.6, -0.05], [-Math.PI / 2, 0, 0], 1, () => s.turn(dark, [[0.3, 0], [0.18, 0.12], [0.13, 0.42], [0, 0.42]], 20));
  s.box(dark, [0.7, 0.08, 0.2], [0.26, 0.34, 0.5], 0.05);
  belt(s, Array.from({ length: 7 }, (_, i) => [0.84 + Math.sin(i * 0.55) * 0.12, 0.1 - i * 0.17, 0.2, Math.cos(i * 0.55) * 0.4]));
}

function rotor(s) {
  around(4, (a) => s.at([0, 0, 0], [0, a, 0], 1, () => s.at([0, 0, 0], [Math.PI / 2, 0, 0], 1, () => {
    s.plate(silver, [[0.12, -0.09], [0.6, -0.2], [2.1, -0.2], [2.1, 0.2], [0.6, 0.2], [0.12, 0.09]], 0.07, 0.02);
    s.plate(steel, [[2.1, -0.2], [2.4, -0.15], [2.4, 0.15], [2.1, 0.2]], 0.072, 0.02);
  })));
  s.at([0, 0, 0], [-Math.PI / 2, 0, 0], 1, () => s.turn(dark, [[0, -0.1], [0.24, -0.1], [0.24, -0.1], [0.24, 0.08], [0.12, 0.17], [0, 0.18]], 20));
}

// The skull crate as a solid object, used by its badge
function crate(s) {
  const face = () => {
    for (const [x, y, w, h] of [[0, 0.8, 2, 0.4], [0, -0.8, 2, 0.4], [0.8, 0, 0.4, 1.3], [-0.8, 0, 0.4, 1.3]]) s.box(0xff6a55, [x, y, 0.92], [w, h, 0.22], 0.05);
    s.box(0xffe81f, [0, 0, 0.88], [1.3, 1.3, 0.1], 0.01);
    s.plate(0x1c6fe6, [[-0.3, 0.46], [0.24, 0.5], [0.47, 0.26], [0.4, -0.02], [0.2, -0.14], [0.17, -0.44], [-0.12, -0.5], [-0.17, -0.18], [-0.42, -0.04], [-0.48, 0.22]], 0.08, 0.015, [0, 0.02, 0.96]);
    for (const eye of [[[-0.3, 0.19], [-0.07, 0.13], [-0.13, -0.03], [-0.31, 0]], [[0.08, 0.13], [0.31, 0.2], [0.3, 0], [0.13, -0.03]], [[-0.04, -0.1], [0.07, -0.1], [0.01, -0.19]], [[-0.1, -0.31], [0.13, -0.29], [0.13, -0.34], [-0.1, -0.36]]])
      s.plate(0xffe81f, eye, 0.03, 0, [0, 0.02, 1.01]);
  };
  s.box(0xd8412f, [0, 0, 0], [1.8, 1.8, 1.8], 0.1);
  for (const r of [[0, 0, 0], [0, TAU / 4, 0], [0, TAU / 2, 0], [0, -TAU / 4, 0], [TAU / 4, 0, 0], [-TAU / 4, 0, 0]]) s.at([0, 0, 0], r, 1, face);
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) s.ball(0xffd75a, [x * 0.97, y * 0.97, z * 0.97], 0.13);
}

const three = (s, draw) => { for (const i of [-1, 0, 1]) draw(i, i ? 0 : 0.36); };
// The hand closes around the origin. The blade runs up +Z and curves away from its edge.
function katana(s) {
  s.rod(ink, -0.52, 0.36, 0.085, 0.02, 16).rod(gold, -0.57, -0.5, 0.1, 0.02, 16);
  for (let i = 0; i < 5; i++) for (const a of [0, Math.PI]) // the wrapped grip shows a row of diamonds
    s.at([0, 0, -0.4 + i * 0.165], [Math.PI / 2, a, 0], 1, () => s.plate(white, [[0, -0.065], [0.05, 0], [0, 0.065], [-0.05, 0]], 0.03, 0.004, [0, 0, 0.082]));
  s.rod(ink, 0.35, 0.42, 0.33, 0.02, 40).ring(gold, 0.385, 0.33, 0.035, 40).rod(gold, 0.42, 0.56, 0.11, 0.02, 16); // round tsuba
  // 0.2 wide, and centered on the guard where it starts
  const n = 14, bend = (t) => 0.26 * t * t, z = (t) => 0.5 + 2.15 * t;
  const strip = (from, to, tip) => { // between two distances from the back of the blade
    const run = Array.from({ length: n + 1 }, (_, i) => i / n), side = (d, end) => run.map((t) => [bend(t * end) + 0.1 - d, z(t * end)]);
    return [...side(to, tip[1]), ...side(from, tip[0]).reverse()];
  };
  s.at([0, 0, 0], [Math.PI / 2, 0, 0], 1, () => {
    s.plate(silver, strip(0, 0.13, [1.04, 0.96]), 0.075, 0.018);
    s.plate(0xffffff, strip(0.12, 0.2, [0.965, 0.915]), 0.04, 0.012);
  });
}

// Thin cloth, seen from both sides. at(u, v) gives the point for u and v from 0 to 1.
function cloth(s, at, nu, nv, color) {
  const pos = [], index = [], side = (nu + 1) * (nv + 1);
  for (let k = 0; k < 2; k++) for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) pos.push(...at(i / nu, j / nv));
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1;
    index.push(a, c, b, b, c, d);
    index.push(...[a, b, c, b, d, c].map((n) => n + side));
  }
  const geo = new THREE.BufferGeometry().setIndex(index);
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  s.add(geo, color);
}

// A bottle of fuel with a burning rag: a cloth stuffed into the neck, its folds opening a little
// above it. The top is charred, with a glowing edge.
// Held on a kart its flames are drawn apart, so they can move.
const CHAR = [0xf4ead2, 0xe8d3a6, 0x8a5426, 0x2a1810, 0x1a100c].map((c) => new THREE.Color(c)), GLOW = new THREE.Color(0xff6a1c);
function rag(s, tip = GLOW) {
  const wave = (a) => Math.cos(a * 3 + 0.5), pleat = (a) => Math.cos(a * 8);
  const height = (a) => 0.56 + 0.05 * wave(a) + 0.02 * Math.cos(a * 5 + 2);
  cloth(s, (u, v) => {
    const a = u * TAU, r = (0.12 + 0.15 * v) * (1 + v * (0.1 * wave(a) + 0.12 * pleat(a)));
    return [Math.cos(a) * r, 0.68 + v * height(a), Math.sin(a) * r];
  }, 64, 12, (p) => {
    const a = Math.atan2(p.z, p.x), v = (p.y - 0.68) / height(a), burnt = Math.max(0, Math.min(3.99, (v - 0.36) / 0.09)), i = Math.floor(burnt);
    if (v > 0.97) return tip;
    return CHAR[i].clone().lerp(CHAR[i + 1], burnt - i).multiplyScalar(0.9 + 0.1 * pleat(a)); // darker down in the folds
  });
}
const COLD = [0xd8f6ff, 0x2f9dff];
function molotov(s, glass = 0x2f8f4e, label = ember, lit = true, flame = [sun, ember]) {
  s.at([0, -0.25, 0], [-Math.PI / 2, 0, 0], 1.25, () => { // +Z is up
    s.turn(glass, [[0, -0.62], [0.34, -0.62], [0.38, -0.55], [0.38, 0.12], [0.32, 0.3], [0.15, 0.48], [0.13, 0.78]]).ring(glass, 0.76, 0.135, 0.035, 20);
    s.rod(sun, -0.42, 0.02, 0.39, 0.01).rod(label, -0.32, -0.08, 0.395, 0.01);
  });
  rag(s, new THREE.Color(flame === COLD ? COLD[1] : 0xff6a1c));
  if (!lit) return;
  // Flames around the top of the rag, yellow at the foot and orange toward the tip
  const low = new THREE.Color(flame[0]), high = new THREE.Color(flame[1]);
  for (const [x, y, wide, tall] of [[0, 0.92, 1.55, 1.35], [0.15, 0.95, 0.85, 0.75], [-0.15, 0.96, 0.8, 0.8]]) {
    const drop = [[0, 0], [0.17, 0.1], [0.24, 0.28], [0.22, 0.42], [0.17, 0.58], [0.1, 0.8], [0, 1.1]].map(([r, h]) => new THREE.Vector2(r * wide, h * tall));
    s.add(new THREE.LatheGeometry(drop, 14).translate(x, y, 0), (v) => low.clone().lerp(high, Math.min(1, Math.max(0, (v.y - y) / tall / 0.75 - 0.15))));
  }
}
// Fingers toward +Z, thumb on top
function glove(s) {
  s.ball(red, [0, -0.06, 0.42], 0.52, [1, 0.96, 0.92]).ball(red, [0, 0.02, 0.05], 0.44, [1, 1, 1.15]);
  s.ball(0xb81d18, [0, 0.4, 0.28], 0.27, [1.05, 0.7, 1.35]).ball(red, [0, 0.5, 0.3], 0.25, [0.95, 0.8, 1.45]); // thumb, with a dark fold under it
  for (const z of [-0.2, -0.08, 0.04]) s.box(white, [0, -0.44, z], [0.34, 0.06, 0.05], 0.02); // laces
  s.rod(white, -0.62, -0.28, 0.4, 0.06).rod(gold, -0.5, -0.4, 0.415, 0.01);
}
function coil(s) { // one unit long, stretched to the length needed
  s.wire(silver, Array.from({ length: 49 }, (_, i) => [Math.cos(i * TAU / 8) * 0.2, Math.sin(i * TAU / 8) * 0.2, i / 48]), 0.045);
}

// Field radio in a camouflage pouch, standing up +Y with its keys toward -Z. The hand closes around the origin.
// held: in a driver's hand, with the full antenna
function radio(s, held = true) {
  const olive = held ? 0x6f7a35 : 0x9db548, shade = 0x4d5626, black = 0x1b1d1a, W = 0.56, D = 0.34, z = -0.02, tip = held ? 1.4 : 0.46;
  const patches = (held ? [0x7f8c4a, 0x3f5a2c, 0x5a4a30, 0x23281c] : [0xb4c763, 0x5f8f3e, 0x8f7443, 0x3c4a2a]).map((c) => new THREE.Color(c));
  const camo = ({ x, y, z: d }) => {
    const n = Math.sin(x * 11 + d * 7 + 1) + Math.sin(y * 9 - x * 5 + 2) + Math.sin(d * 12 + y * 6);
    return patches[n > 0.9 ? 0 : n > 0 ? 1 : n > -0.9 ? 2 : 3];
  };
  s.add(new THREE.BoxGeometry(W, 0.72, D, 22, 28, 12), camo, new THREE.Matrix4().makeTranslation(0, 0.02, z));
  s.box(olive, [0, 0.55, z], [W - 0.03, 0.4, D - 0.02], 0.04); // the radio sticking out of its pouch
  s.box(olive, [0, 0.74, z], [W + 0.06, 0.1, D + 0.02], 0.04);
  for (let i = 0; i < 7; i++) s.at([-0.18 + i * 0.06, 0.67, z - D / 2 + 0.01], [0, 0, -0.5], 1, () => s.box(shade, [0, 0, 0], [0.022, 0.09, 0.03], 0.006)); // speaker slots
  s.box(black, [0, 0.38, z], [W + 0.04, 0.05, D + 0.04], 0.015).box(black, [0, 0.06, z], [W + 0.04, 0.05, D + 0.04], 0.015); // straps
  s.box(black, [0, 0.53, z - D / 2], [0.36, 0.17, 0.05], 0.015).box(0x9db08a, [0, 0.53, z - D / 2 - 0.02], [0.3, 0.115, 0.03], 0.008); // display
  s.box(black, [0, 0.22, z - D / 2], [0.38, 0.27, 0.06], 0.02);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) s.box(0xd9d6bd, [(i - 1) * 0.105, 0.315 - j * 0.063, z - D / 2 - 0.035], [0.08, 0.042, 0.03], 0.008);
  s.at([0, 0.78, z], [-Math.PI / 2, 0, 0], 1, () => {
    s.at([-0.17, 0, 0], undefined, 1, () => { // whip antenna on the right, ribbed up to its tip
      s.rod(steel, 0, 0.1, 0.055, 0.01, 14).rod(black, 0.08, 0.42, 0.036, 0.01, 12).rod(0x3a3d3a, 0.4, tip, 0.02, 0.005, 10);
      for (let z = 0.46; z < tip - 0.05; z += 0.056) s.ring(steel, z, 0.021, 0.008, 10);
      s.rod(black, tip - 0.02, tip + 0.1, 0.034, 0.012, 12);
    });
    s.rod(black, 0, 0.17, 0.04, 0.01, 14);
    s.at([0.17, 0, 0], undefined, 1, () => s.rod(silver, 0, 0.08, 0.05, 0.01, 14));
  });
  // Fingers of the glove around both sides
  if (held) for (const x of [-1, 1]) for (let i = 0; i < 3; i++) s.ball(ink, [x * (W / 2 + 0.01), -0.02 - i * 0.095, z - 0.02], 0.06, [0.75, 0.8, 1.7]);
}

const dynamites = (s, ...colors) => s.at([0, 0, 0], undefined, 1.05, () => dynamite(s, ...colors));

const builders = {
  heavy: (s) => nuke(s), cannon: (s) => s.at([0, 0.12, 0.05], [-0.72, 0, 0], 1, () => {
    cannon(s);
    s.at([0, 0, 0], [0, TAU / 4, 0], 1, () => s.rod(steel, -0.72, 0.72, 0.16, 0.04));
  }),
  // Three loaded tubes on a cradle
  rocket: (s) => {
    s.box(dark, [0, -0.1, -0.3], [2.1, 0.34, 0.5], 0.08);
    three(s, (i, y) => s.at([i * 0.78, y, 0], undefined, 1, () => {
      s.turn(steel, [[0.3, -0.9], [0.36, -0.9], [0.36, -0.9], [0.36, 0.5], [0.36, 0.5], [0.4, 0.52], [0.4, 0.68], [0.4, 0.68], [0.32, 0.68], [0.32, 0.68], [0.31, 0.2]]);
      s.turn(ember, [[0.355, -0.2], [0.375, -0.2], [0.375, -0.2], [0.375, 0.02], [0.375, 0.02], [0.355, 0.02]]);
      s.at([0, 0, 0.4], undefined, 0.98, () => s.turn(white, [[0.28, -0.1], [0.28, 0.2]]).turn(red, [[0.28, 0.2], [0.275, 0.42], [0.25, 0.6]]).turn(ink, [[0.25, 0.6], [0.2, 0.78], [0.11, 0.95], [0, 1.02]]));
      s.turn(0x11131d, [[0.31, -0.88], [0, -0.8]]);
    }));
  },
  // Tri-barrel gun with golden rounds lying on top
  burst: (s) => {
    s.box(0x3f66b8, [0, 0.02, -0.36], [1.7, 0.62, 1], 0.14).box(dark, [0, 0.02, 0.2], [1.5, 0.48, 0.24], 0.06);
    for (const x of [-0.52, 0, 0.52]) {
      s.at([x, 0.02, 0], undefined, 1, () => s.turn(steel, [[0.2, 0.26], [0.2, 0.92], [0.2, 0.92], [0.255, 0.95], [0.255, 1.2], [0.255, 1.2], [0.16, 1.2]]).turn(0x11131d, [[0.16, 1.2], [0.14, 1.1], [0, 1.08]]));
      s.at([x, 0.5, -0.34], undefined, 0.85, () => round(s));
    }
  },
  frost: (s) => [[-0.58, 0, 0], [0.58, 0, 0.02], [0, 0.6, 0.08]].forEach((c, i) => snowball(s, c, 0.52, i * 2.3 + 1)),
  minigun: (s) => { gunbody(s); barrels(s); }, sticky: (s) => dynamites(s),
  // On the badge: the radio alone, brighter and with a short antenna, so it reads at a small size
  airstrike: (s) => s.at([0, 0, 0], [0, Math.PI, 0], 1, () => radio(s, false)),
  slash: katana,
  sentry: (s) => pod(s, green),
  molotov: (s) => molotov(s),
  powerpunch: (s) => {
    s.box(0x2456c8, [0, 0, -0.62], [1.25, 1.05, 0.9], 0.12).box(gold, [0, 0, -0.2], [1.05, 0.85, 0.1], 0.03);
    s.at([0, 0, -0.18], undefined, 1, () => { for (const z of [0.05, 0.16]) s.ring(silver, z, 0.26, 0.05, 20); });
    s.at([0, 0, 0.62], undefined, 1.05, () => glove(s));
  },
  'molotov:held': (s) => molotov(s, undefined, undefined, false),
  // Parts below are not held on a kart
  glove, coil, radio, missile: (s) => missile(s), gunbody, barrels, bullet: (s) => round(s), spikes, crate, rotor,
  snowball: (s) => snowball(s, [0, 0, 0], 0.6, 1.7),
  shell: (s) => s.ball(0x2f7466, [0, 0, 0], 0.57),
  // Weapons in the air or on the ground, green for my team and red for the enemy. Cannonballs and bullets have one look.
  'heavy:ally': (s) => nuke(s, green, moss, leaf), 'heavy:enemy': (s) => nuke(s, 0xe5392d, 0x9c1a14, 0x9c1a14),
  'missile:ally': (s) => missile(s, leaf, green), 'missile:enemy': (s) => missile(s),
  'sticky:ally': (s) => dynamites(s, 0x3fae35, 0x2a7a25, 0x6dff4a), 'sticky:enemy': (s) => dynamites(s),
  'sentry:ally': (s) => pod(s, green), 'sentry:enemy': (s) => pod(s, red),
  'molotov:ally': (s) => molotov(s, 0x2f8f4e, leaf), 'molotov:enemy': (s) => molotov(s, 0xc4281f, 0x8a1410),
  'molotov:ice:ally': (s) => molotov(s, 0x2f8f4e, leaf, true, COLD), 'molotov:ice:enemy': (s) => molotov(s, 0xc4281f, 0x8a1410, true, COLD), 'molotov:ice': (s) => molotov(s, undefined, undefined, true, COLD), 'molotov:ice:held': (s) => molotov(s, undefined, undefined, false, COLD),
  'mine:friend': (s) => mine(s, green), 'mine:enemy': (s) => mine(s, 0xe5392d),
  'drone:friend': (s) => drone(s, green), 'drone:enemy': (s) => drone(s, red),
};

// One shared geometry per model. Local +Z points down the barrel.
const models = new Map();
export function equipment(kind) {
  if (!builders[kind]) throw new Error('Missing equipment model ' + kind);
  if (!models.has(kind)) {
    const s = new Sculpt();
    builders[kind](s);
    models.set(kind, s.finish());
  }
  const mesh = new THREE.Mesh(models.get(kind), material);
  mesh.castShadow = true;
  return mesh;
}

// The deployed drone. The rotor is a separate mesh so it can spin.
export function sentryModel(friendly) {
  const top = equipment('rotor');
  top.name = 'rotor';
  top.position.set(0, 1.05, -0.05);
  return new THREE.Group().add(equipment(friendly ? 'drone:friend' : 'drone:enemy'), top);
}
