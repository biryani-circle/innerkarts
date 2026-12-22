// Dimensions are in world units. The outside tire span is the map's scale reference.
import * as THREE from 'three';

const ink = 0x18192f,
  rubber = 0x303043,
  steel = 0x9aaac4,
  silver = 0xe5efff;
const pearl = 0xfffaf2,
  gold = 0xffbc20;
const teams = {
  red: { paint: 0xf21a44, dark: 0x960d3e, light: 0xff6051 },
  blue: { paint: 0x1679fa, dark: 0x242193, light: 0x27e6ff },
};
const sides = [-1, 1];
const up = new THREE.Vector3(0, 1, 0);
const vec = (a) => new THREE.Vector3(...a);

// Batch rigid components by pivot. This keeps the engine, trim and driver at
// one draw each even though they contain many small mechanical details.
export function parts() {
  const points = [],
    normals = [],
    colors = [],
    indices = [];
  function add(geo, tint, center) {
    const base = points.length / 3;
    const color = new THREE.Color(tint);
    const { position, normal } = geo.attributes;
    for (let i = 0; i < position.count; i++) {
      points.push(position.getX(i) + center[0], position.getY(i) + center[1], position.getZ(i) + center[2]);
      normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
      colors.push(color.r, color.g, color.b);
    }
    for (const i of geo.index.array) indices.push(base + i);
    geo.dispose();
  }
  function block(color, center, size, r = 0, tilt = 0) {
    const segments = r ? 4 : 1;
    const geo = new THREE.BoxGeometry(...size, segments, segments, segments);
    if (r) {
      const { position, normal } = geo.attributes;
      const v = new THREE.Vector3();
      const limit = vec(size).multiplyScalar(0.5).addScalar(-r).max(new THREE.Vector3());
      const min = limit.clone().negate();
      for (let i = 0; i < position.count; i++) {
        v.fromBufferAttribute(position, i);
        const core = v.clone().clamp(min, limit);
        v.sub(core).normalize();
        normal.setXYZ(i, v.x, v.y, v.z);
        v.multiplyScalar(r).add(core);
        position.setXYZ(i, v.x, v.y, v.z);
      }
    }
    if (tilt) geo.rotateX(tilt);
    add(geo, color, center);
  }
  function tube(color, start, end, r, R = r, n = 12) {
    const a = vec(start),
      b = vec(end),
      delta = b.clone().sub(a);
    const geo = new THREE.CylinderGeometry(R, r, delta.length(), n);
    geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, delta.normalize()));
    add(geo, color, a.lerp(b, 0.5).toArray());
  }
  function oval(color, center, radii) {
    add(new THREE.SphereGeometry(1, 20, 14).scale(...radii), color, center);
  }
  function finish() {
    const g = new THREE.BufferGeometry();
    for (const [key, values] of [
      ['position', points],
      ['normal', normals],
      ['color', colors],
    ]) {
      g.setAttribute(key, new THREE.Float32BufferAttribute(values, 3));
    }
    g.setIndex(indices);
    return g;
  }
  return { add, block, tube, oval, finish };
}

function chassis({ paint, dark, light }) {
  const { add, block, tube, oval, finish } = parts();
  block(ink, [0, 0.37, 0.04], [1.8, 0.28, 3.48], 0.13);
  block(paint, [0, 0.58, 0.12], [1.84, 0.47, 3.22], 0.2);
  block(dark, [0, 0.67, -0.12], [1.44, 0.38, 1.61], 0.18);
  block(ink, [0, 0.93, -0.62], [1.15, 0.88, 0.32], 0.15, -0.14);
  // Low, tapered nose and split front bumper.
  block(paint, [0, 0.74, 1.32], [1.36, 0.48, 1.55], 0.21, 0.22);
  block(pearl, [0, 0.973, 1.32], [0.29, 0.035, 1.19], 0.015, 0.22);
  block(light, [0, 0.983, 1.32], [0.09, 0.04, 1.18], 0.01, 0.22);
  block(ink, [0, 0.37, 2.13], [2.12, 0.29, 0.6], 0.13);
  block(paint, [0, 0.53, 2.11], [2.04, 0.24, 0.5], 0.11);
  block(ink, [0, 0.53, 2.345], [0.74, 0.17, 0.08], 0.04);
  // Rear transaxle, finned motor and paired polished stacks.
  block(ink, [0, 0.53, -1.63], [1.82, 0.26, 0.32], 0.11);
  block(dark, [0, 0.61, -1.7], [1.64, 0.18, 0.28], 0.08);
  block(steel, [0, 0.85, -1.19], [1.02, 0.65, 0.97], 0.11);
  block(ink, [0, 0.89, -1.672], [0.8, 0.39, 0.08], 0.035);
  for (let i = 0; i < 4; i++) block(steel, [0, 0.76 + i * 0.087, -1.723], [0.68, 0.036, 0.04]);
  for (let i = 0; i < 5; i++) block(silver, [0, 1.18, -0.86 - 0.16 * i], [0.69, 0.09, 0.069]);
  for (const s of sides) {
    block(pearl, [s * 0.73, 0.56, 2.34], [0.43, 0.103, 0.057], 0.026);
    block(0xff3827, [s * 0.68, 0.63, -1.846], [0.29, 0.095, 0.05], 0.023);
    block(ink, [s * 1.07, 0.43, 0], [0.4, 0.26, 1.33], 0.1);
    block(paint, [s * 1.065, 0.65, 0], [0.47, 0.45, 1.36], 0.21);
    block(pearl, [s * 1.29, 0.636, 0.04], [0.036, 0.097, 0.88], 0.017);
    for (const z of [-1.1, 1.15]) {
      // Wrap the upper tread with a short curved mudguard.
      const guard = new THREE.CylinderGeometry(0.53, 0.53, 0.49, 16, 1, true, -1.02, 2.04);
      guard.rotateZ(-Math.PI / 2).rotateX(-Math.PI / 2);
      add(guard, paint, [s * 1.12, 0.46, z]);
      const lip = new THREE.RingGeometry(0.475, 0.53, 16, 1, -1.02 + Math.PI / 2, 2.04);
      lip.rotateY((s * Math.PI) / 2);
      add(lip, dark, [s * 1.365, 0.46, z]);
      tube(ink, [0, 0.46, z], [s * 1.16, 0.46, z], 0.12);
    }
    for (const row of [0, 1]) {
      const from = [s * 0.34, 0.84, -1.08 - row * 0.29],
        end = [s * (0.94 - 0.31 * row), 1.26 - row * 0.25, -1.67 - row * 0.17];
      const cut = vec(from).lerp(vec(end), 0.72).toArray();
      tube(rubber, from, end, 0.14, 0.19);
      tube(paint, cut, end, 0.2, 0.2);
      const axis = vec(end).sub(vec(from)).normalize();
      const tip = vec(end).addScaledVector(axis, 0.048).toArray();
      tube(silver, end, tip, 0.2, 0.19);
      tube(ink, tip, vec(tip).addScaledVector(axis, 0.007).toArray(), 0.139);
    }
    for (let i = 0; i < 3; i++) {
      const x = s * 0.28,
        z = -0.96 - i * 0.24;
      tube(steel, [x, 1.13, z], [x, 1.31, z], 0.085, 0.11);
      tube(ink, [x, 1.31, z], [x, 1.32, z], 0.078);
    }
  }
  // Suit, sleeves and gloves on the steering rim.
  oval(dark, [0, 1.07, -0.16], [0.425, 0.5, 0.38]);
  tube(ink, [0, 0.72, 0.85], [0, 1.16, 0.43], 0.065);
  add(new THREE.TorusGeometry(0.34, 0.055, 7, 20).rotateX(0.73), ink, [0, 1.16, 0.43]);
  for (const s of sides) {
    tube(paint, [s * 0.25, 1.26, -0.21], [s * 0.49, 1.03, 0.13], 0.166, 0.14);
    tube(pearl, [s * 0.49, 1.03, 0.13], [s * 0.32, 1.17, 0.41], 0.146, 0.115);
    oval(ink, [s * 0.317, 1.18, 0.41], [0.133, 0.145, 0.135]);
  }
  return finish();
}

function helmet({ paint, dark, light }) {
  const { add, oval, block, tube, finish } = parts();
  oval(pearl, [0, 0, 0], [0.593, 0.553, 0.62]);
  // Longitudinal racing stripe and dark wraparound shield.
  for (const [width, tint, lift] of [
    [0.345, paint, 0.008],
    [0.083, light, 0.016],
  ]) {
    const stripe = new THREE.SphereGeometry(1, 36, 6, 0, 2 * Math.PI, Math.PI / 2 - width, width * 2);
    stripe.rotateZ(Math.PI / 2).scale(0.593 + lift, 0.553 + lift, 0.62 + lift);
    add(stripe, tint, [0, 0, 0]);
  }
  oval(ink, [0, 0.015, 0.218], [0.608, 0.32, 0.497]);
  oval(0x183469, [0, 0.045, 0.256], [0.593, 0.237, 0.475]);
  oval(0x4cc9ff, [-0.162, 0.156, 0.632], [0.21, 0.044, 0.066]);
  block(dark, [0, -0.237, -0.543], [0.39, 0.084, 0.093], 0.036);
  for (const s of sides) {
    tube(dark, [s * 0.548, 0, 0.015], [s * 0.616, 0, 0.015], 0.159);
    tube(light, [s * 0.619, 0, 0.015], [s * 0.638, 0, 0.015], 0.098);
    tube(ink, [s * 0.13, -0.05, -0.597], [s * 0.13, -0.05, -0.633], 0.044);
  }
  return finish();
}

function wheel({ paint }) {
  const { add, tube, finish } = parts();
  const profile = [
    [0.2, -0.21],
    [0.373, -0.21],
    [0.435, -0.18],
    [0.46, -0.13],
    [0.46, 0.13],
    [0.435, 0.18],
    [0.373, 0.21],
    [0.2, 0.21],
  ];
  const tyre = new THREE.LatheGeometry(
    profile.map((p) => new THREE.Vector2(...p)),
    24,
  ).rotateZ(-Math.PI / 2);
  add(tyre, rubber, [0, 0, 0]);
  for (const x of [-0.065, 0.065])
    add(new THREE.TorusGeometry(0.452, 0.008, 5, 24).rotateY(Math.PI / 2), ink, [x, 0, 0]);
  tube(steel, [-0.21, 0, 0], [0.21, 0, 0], 0.248, 0.248, 20);
  add(new THREE.TorusGeometry(0.282, 0.021, 6, 24).rotateY(Math.PI / 2), paint, [0.208, 0, 0]);
  tube(ink, [0.208, 0, 0], [0.218, 0, 0], 0.204);
  for (let i = 0; i < 5; i++) {
    const a = (i * Math.PI * 2) / 5;
    tube(silver, [0.22, 0, 0], [0.22, 0.18 * Math.sin(a), 0.18 * Math.cos(a)], 0.045, 0.032, 6);
  }
  tube(gold, [0.218, 0, 0], [0.248, 0, 0], 0.089, 0.073, 6);
  return finish();
}

const models = new Map();
export function createRacer(team) {
  if (!models.has(team)) {
    const palette = teams[team];
    models.set(team, { shell: chassis(palette), head: helmet(palette), wheel: wheel(palette) });
  }
  const geo = models.get(team);
  const paint = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: 0.42,
    clearcoat: 0.8,
    clearcoatRoughness: 0.16,
  });
  const body = new THREE.Group();
  const mesh = (geometry, parent) => {
    const m = new THREE.Mesh(geometry, paint);
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  mesh(geo.shell, body);
  const head = mesh(geo.head, body);
  head.position.set(0, 1.785, -0.145);
  const wheels = [],
    fronts = [];
  for (const z of [-1.1, 1.15])
    for (const s of sides) {
      const pivot = new THREE.Group();
      pivot.position.set(s * 1.15, 0.46, z);
      const tire = mesh(geo.wheel, pivot);
      if (s < 0) tire.rotation.y = Math.PI;
      body.add(pivot);
      wheels.push(tire);
      if (z > 0) fronts.push(pivot);
    }
  return { body, paint, wheels, fronts, head };
}
