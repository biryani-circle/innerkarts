// Poses each weapon model for its HUD badge. Runs in the page opened by render-icons.mjs.
import * as THREE from 'three';
import { RoomEnvironment } from '/addons/environments/RoomEnvironment.js';
import { equipment, sentryModel, MINE_SCALE } from '/js/equipment.js';

const SIZE = 256, SCALE = 4; // drawn large, then averaged down for clean edges
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setSize(SIZE * SCALE, SIZE * SCALE);
renderer.toneMapping = THREE.NoToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const camera = new THREE.PerspectiveCamera(18, 1, 0.1, 50);
camera.position.z = 20; // about 6.3 units tall at the origin
const env = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(renderer), 0.04).texture;

// Model with +Z pointing along (dx, dy, dz) and its top turned toward the viewer
function put(kind, [x, y, z = 0], dir, scale, up = [0, 0.35, 1]) {
  const model = kind.isObject3D ? kind : equipment(kind);
  model.up.set(...up).normalize();
  model.position.set(x, y, z);
  model.lookAt(x + dir[0], y + dir[1], z + (dir[2] || 0));
  model.scale.setScalar(scale);
  return model;
}
// Unlit ribbon along points; paint(t, side) gives [hex, alpha]
function ribbon(points, width, paint, z = -1) {
  const curve = new THREE.CatmullRomCurve3(points.map(([x, y]) => new THREE.Vector3(x, y, z))), n = 40, m = 8;
  const pos = [], col = [], idx = [], c = new THREE.Color();
  for (let i = 0; i <= n; i++) {
    const p = curve.getPoint(i / n), d = curve.getTangent(i / n), w = width(i / n);
    for (let j = 0; j <= m; j++) {
      const s = (j / m) * 2 - 1, [hex, a] = paint(i / n, s);
      pos.push(p.x - d.y * w * s, p.y + d.x * w * s, z);
      c.setHex(hex); col.push(c.r, c.g, c.b, a);
      if (i < n && j < m) { const k = i * (m + 1) + j; idx.push(k, k + 1, k + m + 1, k + 1, k + m + 2, k + m + 1); }
    }
  }
  const g = new THREE.BufferGeometry().setIndex(idx);
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
  return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
}
function slab(outline, color, depth = 0.25, bevel = 0.07) {
  const g = new THREE.ExtrudeGeometry(new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y))), { depth, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 4 });
  return new THREE.Mesh(g.translate(0, 0, -depth / 2), new THREE.MeshStandardMaterial({ color, roughness: 0.35, emissive: color, emissiveIntensity: 0.12 }));
}
const place = (o, x, y, z, turn = 0, s = 1) => { o.position.set(x, y, z); o.rotation.z = turn; o.scale.setScalar(s); return o; };
const starShape = (r, inner = 0.5, n = 5) => Array.from({ length: n * 2 }, (_, i) => {
  const a = Math.PI / 2 + (i * Math.PI) / n, d = i % 2 ? r * inner : r;
  return [Math.cos(a) * d, Math.sin(a) * d];
});
// Spray of pointed flashes, brightest in the middle
const flash = (x, y, z, dir, spread, sizes, scale = 1) => sizes.map((len, i) => {
  const a = dir + (sizes.length > 1 ? (i / (sizes.length - 1) - 0.5) * spread : 0);
  return place(slab([[0, -0.2], [len, 0], [0, 0.2]], i % 2 ? 0xffe05a : 0xffb02e, 0.08, 0.03), x, y, z, a, scale);
});
const flame = (x, y, a, len, w, z = -0.6) => [[1, 0xff6a1c, 1], [0.66, 0xffc02e, 0.62], [0.36, 0xfff3a8, 0.36]].map(([l, hex, k], i) =>
  ribbon([[x, y], [x + Math.cos(a) * len * l * 0.5, y + Math.sin(a) * len * l * 0.5], [x + Math.cos(a) * len * l, y + Math.sin(a) * len * l]],
    (t) => w * k * Math.sqrt(Math.max(0, 1 - t)) * (0.8 + 0.5 * Math.sin(t * 3)), () => [hex, 1], z + i * 0.05));
// The Molotov's fire: it grips the burning end of the cloth, as wide as the cloth and leaning with it,
// then rises straight up. It is placed from the model, so it always sits on the cloth.
const ragFire = (bottle, tall, w) => {
  bottle.updateMatrixWorld(true);
  const on = (y) => bottle.localToWorld(new THREE.Vector3(0, y, 0)), foot = on(0.98), rim = on(1.22), z = rim.z;
  const path = new THREE.CatmullRomCurve3([foot, rim, new THREE.Vector3(rim.x + 0.06, rim.y + tall * 0.42, z), new THREE.Vector3(rim.x + 0.04, rim.y + tall, z)]);
  return [[0, 1, 0xff6a1c, 1], [0.1, 0.72, 0xffc02e, 0.66], [0.17, 0.48, 0xfff3a8, 0.36]].map(([from, to, hex, k], i) => {
    const points = [0, 0.25, 0.5, 0.75, 1].map((t) => path.getPointAt(from + (to - from) * t)).map((p) => [p.x, p.y]);
    const mesh = ribbon(points, (t) => w * k * Math.sin(Math.PI * t ** 0.5) ** 0.8, () => [hex, 1], z);
    mesh.material.depthTest = false; // around the cloth, so also in front of it
    mesh.renderOrder = 1 + i;
    return mesh;
  });
};

const scenes = {
  // Leaning to the right, while the flame around the top of the cloth burns straight up as fire does
  molotov: () => {
    const bottle = put('molotov:held', [-0.32, -1.1], [0.12, 0, 1], 1.78, [0.36, 1, 0]);
    return [bottle, ...ragFire(bottle, 1.75, 0.62)];
  },
  powerpunch: () => [place(slab(starShape(1.75, 0.62, 9), 0xffd23f, 0.1, 0.05), 1.15, 0.45, -2.5), put('powerpunch', [-0.25, -0.1], [1, 0.3, 0.42], 2.15, [0, 1, 0.25])],
  heavy: () => [put('heavy', [0.25, 0.2], [1, 0.8, 0.35], 1.75), ...flame(-1.35, -1.15, -2.45, 1.8, 0.62, -1.5)],
  rocket: () => [[-1.05, 0.95, 1.25], [0.85, 0.65, 1.5], [0.35, -1.25, 1.25]].flatMap(([x, y, s], i) => {
    const a = 0.8;
    return [put('missile', [x + 0.2, y + 0.1, i], [Math.cos(a), Math.sin(a), 0.25], s), ...flame(x + 0.2 - Math.cos(a) * s * 0.98, y + 0.1 - Math.sin(a) * s * 0.98, a + Math.PI, 1.05 * s, 0.24 * s, i - 0.7)];
  }),
  frost: () => [[[-2.6, -2.1], [-1.9, 0.2], [-0.75, 1.75], 0.62], [[-2.5, -2.2], [-0.9, -0.1], [1.35, 0.75], 0.85], [[-2.3, -2.4], [-0.9, -1.15], [1.1, -1.5], 0.68]].flatMap(([a, b, c, r], i) => {
    const ball = equipment('snowball');
    ball.position.set(...c, 0.5); ball.scale.setScalar(r / 0.6); ball.rotation.set(i, i * 2, i * 0.7);
    return [ribbon([a, b, c], (t) => 0.08 + t * r * 0.82, (t, s) => [Math.abs(s) > 0.6 ? 0xffffff : 0x9fe6ff, 0.25 + 0.7 * t], -0.8 - i * 0.1), ball];
  }),
  burst: () => [[-1.6, 0, 2.15], [0, 0.6, 2.4], [1.6, 0, 2.15]].flatMap(([x, y, s], i) => [
    put('bullet', [x, y, i === 1 ? 0.8 : 0], [0.12, 1, 0.18], s),
    ribbon([[x - 0.24, y - s * 1.25], [x - 0.12, y - s * 0.6]], (t) => 0.3 * t * s * 0.6, (t) => [0xffd75a, 0.75 * t], -1),
  ]),
  minigun: () => [put('minigun', [-0.45, -0.35], [1, 0.72, 0.5], 1.75, [-0.35, 1, 0.7]), ...flash(1.55, 1.12, 0.2, 0.62, 2.1, [0.7, 1, 1.15, 1, 0.7])],
  mine: () => {
    const m = put('mine:friend', [0, -0.6], [0, -0.45, 1], 2.45 / MINE_SCALE, [0, 1, 0]);
    const glow = [1.5, 1.05, 0.65].map((r, i) => { const o = new THREE.Mesh(new THREE.CircleGeometry(r, 48), new THREE.MeshBasicMaterial({ color: 0xff5140, transparent: true, opacity: 0.16 + i * 0.1, depthWrite: false })); o.position.set(0, 1.15, -2.5); return o; });
    return [m, ...glow];
  },
  orbit: () => [[0, 0.05, 1, 1.75], [-1.95, 1.35, -1, 0.72], [1.95, 1.4, -1, 0.72], [-1.6, -1.75, 1.5, 0.8], [1.65, -1.7, 1.5, 0.8]].map(([x, y, z, s], i) => {
    const o = equipment('spikes'); o.position.set(x, y, z); o.scale.setScalar(s); o.rotation.set(0.3 + i, 0.5 + i * 0.8, 0.2); return o;
  }),
  sticky: () => [put('sticky', [0, -0.45], [0.75, -0.42, 0.6], 2.45, [0.05, 0.8, 0.75])],
  cannon: () => {
    const shell = (x, y, s) => place(equipment('shell'), x, y, 1.6, 0, s);
    const barrel = put('cannon', [-1.45, -1.5], [0.1, 0.55, 1], 1.65, [-0.3, 1, -0.2]);
    barrel.rotateOnWorldAxis(new THREE.Vector3(0, 0, 1), -0.5);
    return [barrel,
      ...flash(-0.45, 0.05, 0.6, 1.0, 3.0, [1.1, 1.35, 1.6, 1.35, 1.1], 0.95),
      ribbon([[-0.6, 0.1], [-0.1, 1.5], [0.9, 2.25], [1.8, 1.5], [2.15, -0.7]], () => 0.12, (t) => [0xffffff, Math.min(1, t * 6)], 0.9),
      shell(-0.15, 1.35, 1.32), shell(1.42, 1.95, 0.82), shell(2.12, -0.55, 0.55),
      ...flash(2.12, -0.95, 1, Math.PI / 2, 2.8, [0.55, 0.7, 0.8, 0.7, 0.55], 0.95)];
  },
  shield: () => {
    // Soft bands of color across a glossy ball, covered in stars
    const orb = new THREE.Mesh(new THREE.SphereGeometry(2.15, 64, 48), new THREE.MeshStandardMaterial({ roughness: 0.3, envMapIntensity: 0.55, vertexColors: true }));
    const { position } = orb.geometry.attributes, col = [], c = new THREE.Color();
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i) / 2.15, y = position.getY(i) / 2.15;
      c.setHSL((((0.36 - x * 0.24 + y * 0.24 + 0.05 * Math.sin(x * 5 - y * 3)) % 1) + 1) % 1, 1, 0.56); col.push(c.r, c.g, c.b);
    }
    orb.geometry.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    return [orb, ...[[0, -0.05, 2.2, 0.1, 1.3], [-1.9, 1.15, 1.5, 0.25, 0.68], [-0.35, 2.2, 1.2, -0.15, 0.55], [1.55, 1.65, 1.5, -0.25, 0.72], [2.2, 0.1, 1.2, 0.2, 0.5], [1.5, -1.6, 1.6, 0.1, 0.66], [-0.2, -2.2, 1.2, -0.2, 0.52], [-1.75, -1.2, 1.6, -0.1, 0.7]]
      .map(([x, y, z, a, s]) => place(slab(starShape(0.92), 0xffc41f, 0.2, 0.1), x * 0.95, y * 0.95, z, a, s))];
  },
  decoy: () => { const o = equipment('crate'); o.scale.setScalar(1.72); o.rotation.set(0.32, 0.5, -0.12, 'ZXY'); return [o]; },
  airstrike: () => [put('airstrike', [-0.3, -1.45], [-0.3, 0.12, 1], 5, [0.28, 1, 0])], // large, with the end of its antenna cut off
  slash: () => [put('slash', [-1.15, -1.15, 1], [1, 0.95, 0.2], 1.6, [0, 0.15, 1]),
    ribbon([[-2.5, 0.6], [-1.3, 2.1], [0.6, 2.5], [2.3, 1.5]], (t) => 0.42 * Math.sin(Math.PI * t), (t) => [t > 0.5 ? 0xffffff : 0x39c6ff, 0.35 + 0.65 * t], -1),
    ribbon([[-1.5, -2.3], [0.5, -2.35], [2, -1.2], [2.5, 0.4]], (t) => 0.3 * Math.sin(Math.PI * t), (t) => [t > 0.5 ? 0xffffff : 0x39c6ff, 0.35 + 0.65 * t], -1),
    ...[[-1.9, -0.6, 0.55], [1.2, -0.9, 0.4], [-0.6, 1.35, 0.45]].map(([x, y, s]) => place(slab(starShape(1, 0.22, 4), 0xfff2a0, 0.1, 0.03), x, y, 1.5, 0, s))],
  sentry: () => { const o = sentryModel(true); o.scale.setScalar(1.28); o.rotation.set(0.42, -0.72, 0.06); o.position.set(0.15, -0.2, 0); return [o]; },
};

function render(objects) {
  const scene = new THREE.Scene();
  scene.environment = env;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x6474b0, 0.5));
  // The key light hangs at the top left, so everything darkens toward the bottom right
  for (const [color, power, x, y, z] of [[0xfff4e0, 2.5, -7, 8, 6], [0x9fc8ff, 0.35, 7, -1, -4]]) {
    const light = new THREE.DirectionalLight(color, power);
    light.position.set(x, y, z);
    scene.add(light);
    if (x > 0) continue;
    light.castShadow = true;
    light.shadow.mapSize.set(2048, 2048);
    light.shadow.radius = 6;
    light.shadow.normalBias = 0.04;
    Object.assign(light.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 1, far: 30 });
  }
  for (const o of objects) o.traverse((m) => {
    if (!m.isMesh || m.material.isMeshBasicMaterial || m.material.transparent) return;
    m.castShadow = m.receiveShadow = true;
    for (const mat of [m.material].flat()) if (mat.envMapIntensity !== undefined) mat.envMapIntensity *= 0.95;
  });
  scene.add(...objects);
  renderer.setClearColor(0, 0);
  renderer.render(scene, camera);
  let source = renderer.domElement, size = SIZE * SCALE;
  while (size > SIZE) {
    size /= 2;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(source, 0, 0, size, size);
    source = c;
  }
  // A last wash over the whole picture also shades the parts drawn without light
  const g = source.getContext('2d'), wash = g.createLinearGradient(SIZE * 0.2, SIZE * 0.1, SIZE * 0.8, SIZE * 0.9);
  for (const [at, color] of [[0, 'rgba(255,255,255,.14)'], [0.4, 'rgba(255,255,255,0)'], [0.5, 'rgba(12,20,60,0)'], [1, 'rgba(12,20,60,.16)']]) wash.addColorStop(at, color);
  g.globalCompositeOperation = 'source-atop';
  g.fillStyle = wash;
  g.fillRect(0, 0, SIZE, SIZE);
  return source.toDataURL('image/png');
}

const out = {};
for (const [kind, make] of Object.entries(scenes)) out[kind] = render(make());
await fetch('/save', { method: 'POST', body: JSON.stringify(out) });
