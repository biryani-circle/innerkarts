import * as THREE from 'three';
import { parts } from './kart.js';

const ink = 0x21233c,
  steel = 0x636d87,
  white = 0xf1fbff,
  red = 0xff4231;
const gold = 0xffbf14,
  lime = 0x8cca32;
const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42 });
const models = new Map();

// One shared, batched geometry per pickup. Local +Z points down the barrel.
export function equipment(kind) {
  if (!models.has(kind)) models.set(kind, build(kind));
  const mesh = new THREE.Mesh(models.get(kind), material);
  mesh.castShadow = true;
  return mesh;
}

// One low, octagonal casing for the real trap and the three loaded mines.
export function addMine(tube, x, y, z, scale, color, warning = false) {
  const tier = (tint, a, b, r, R = r) =>
    tube(tint, [x, y + a * scale, z], [x, y + b * scale, z], r * scale, R * scale, 8);
  tier(ink, 0, 0.09, 0.8, 0.95);
  tier(color, 0.09, 0.37, 0.95, 0.74);
  tier(steel, 0.37, 0.44, 0.59);
  tier(0xd6d9d5, 0.44, 0.52, 0.59, 0.47);
  tier(red, 0.52, 0.69, 0.21, 0.18);
  if (warning) {
    tier(red, 0.87, 1.07, 0.105);
    tier(red, 1.18, 1.83, 0.09, 0.17);
  }
}

// The deployed drone. The rotor is a separate mesh so it can spin. +Z is the gun.
export function sentryModel(friendly) {
  const body = parts(), blades = parts();
  const tint = friendly ? 0x45b82e : 0xf0402c;
  body.oval(tint, [0, 0, -0.1], [0.72, 0.68, 0.9]);
  body.oval(0xe4e7ee, [0, -0.02, -0.62], [0.52, 0.5, 0.5]);
  body.tube(ink, [0, 0.55, -0.05], [0, 1.0, -0.05], 0.13);
  body.tube(steel, [0, -0.08, 0.6], [0, -0.08, 0.95], 0.5);
  for (let i = 0; i < 6; i++) {
    const x = Math.cos((i * Math.PI) / 3) * 0.29, y = Math.sin((i * Math.PI) / 3) * 0.29 - 0.08;
    body.tube(0xb9bfca, [x, y, 0.9], [x, y, 1.95], 0.13);
    body.tube(ink, [x, y, 1.95], [x, y, 1.98], 0.09);
  }
  body.tube(steel, [0, -0.08, 1.6], [0, -0.08, 1.78], 0.47);
  // Ammunition belt hanging from the side
  for (let i = 0; i < 6; i++) body.block(i % 2 ? gold : 0xffe04d, [0.72 + Math.sin(i * 0.5) * 0.1, 0.12 - i * 0.2, 0.35], [0.2, 0.17, 0.52], 0.03);
  for (const [w, d] of [[4.4, 0.36], [0.36, 4.4]]) {
    blades.block(0xd5d8df, [0, 0, 0], [w, 0.06, d]);
    for (const s of [-1, 1]) blades.block(steel, [w > d ? s * 2.3 : 0, 0, w > d ? 0 : s * 2.3], [w > d ? 0.5 : 0.37, 0.07, w > d ? 0.37 : 0.5]);
  }
  blades.tube(ink, [0, -0.08, 0], [0, 0.12, 0], 0.22);
  const drone = new THREE.Group();
  for (const [name, part] of [['gun', body], ['rotor', blades]]) {
    const mesh = new THREE.Mesh(part.finish(), material);
    mesh.name = name;
    mesh.castShadow = true;
    drone.add(mesh);
  }
  drone.children[1].position.set(0, 1.05, -0.05);
  return drone;
}

function build(kind) {
  const { block, tube, oval, finish } = parts();
  const barrel = (x, y, z, length, radius, color) => tube(color, [x, y, z], [x, y, z + length], radius);
  const ball = (x, y, z, r, color) => oval(color, [x, y, z], [r, r, r]);
  switch (kind) {
    case 'cannon':
      tube(0x3a3f52, [0, 0, 0], [0, 0.95, 1.03], 0.57, 0.46);
      tube(ink, [0, 0.86, 0.93], [0, 1.16, 1.26], 0.54);
      tube(0x070b1c, [0, 1.16, 1.26], [0, 1.18, 1.28], 0.39);
      tube(gold, [0, 0.23, 0.25], [0, 0.34, 0.37], 0.58);
      tube(ink, [-0.74, 0, 0], [0.74, 0, 0], 0.26);
      for (const x of [-0.68, 0.68]) ball(x, 0, 0, 0.18, gold);
      break;
    case 'rocket':
    case 'burst':
      for (const i of [-1, 0, 1]) {
        const x = i * 1.03,
          y = i ? 0 : 0.42;
        const color = kind === 'rocket' ? red : gold;
        barrel(x, y, -0.65, 1.45, 0.29, kind === 'rocket' ? white : color);
        barrel(x, y, -0.68, 0.28, 0.34, steel);
        barrel(x, y, 0.55, 0.17, 0.305, color);
        if (kind === 'rocket') {
          tube(red, [x, y, 0.8], [x, y, 1.48], 0.3, 0.02);
          block(red, [x, y, -0.3], [0.13, 0.93, 0.46], 0.06);
        } else {
          oval(0xff8a1f, [x, y, 0.76], [0.29, 0.29, 0.58]);
          barrel(x, y, 0.78, 0.08, 0.3, ink);
        }
      }
      break;
    case 'frost':
      // Three packed, slightly lumpy snowballs
      for (const [x, y, z] of [[-0.62, 0, 0], [0.62, 0, 0], [0, 0.62, 0.12]]) {
        ball(x, y, z, 0.52, white);
        for (let i = 0; i < 6; i++) {
          const a = i * 2.4, h = (i - 2.5) / 3.2, r = Math.sqrt(1 - h * h) * 0.34;
          ball(x + Math.cos(a) * r, y + h * 0.34, z + Math.sin(a) * r, 0.25, i % 3 ? white : 0xc9f1ff);
        }
      }
      break;
    case 'heavy':
      barrel(0, 0, -0.8, 1.23, 0.59, lime);
      oval(lime, [0, 0, 0.43], [0.59, 0.59, 0.87]);
      for (const z of [-0.38, 0.3]) barrel(0, 0, z, 0.24, 0.605, 0xe6ee3a);
      oval(red, [0, 0, 1.12], [0.3, 0.3, 0.3]);
      barrel(0, 0, -0.92, 0.2, 0.4, ink);
      for (const angle of [Math.PI / 4, -Math.PI / 4]) {
        const x = Math.cos(angle), y = Math.sin(angle);
        tube(red, [-x * 0.95, -y * 0.95, -0.76], [x * 0.95, y * 0.95, -0.76], 0.17);
      }
      ball(0, 0.44, -0.04, 0.3, ink);
      ball(0, 0.62, -0.04, 0.17, 0xe6ee3a);
      break;
    case 'sentry':
      // Folded up, the drone is a ball with a grey face
      ball(0, 0.1, 0, 0.72, 0x45b82e);
      oval(0xb9bfca, [0, 0.1, 0.36], [0.56, 0.56, 0.42]);
      tube(ink, [0, 0.75, 0], [0, 0.88, 0], 0.14);
      break;
    case 'minigun':
      barrel(0, 0, -0.76, 0.94, 0.56, lime);
      barrel(0, 0, -0.7, 0.22, 0.59, gold);
      for (let i = 0; i < 6; i++) {
        const x = Math.cos((i * Math.PI) / 3) * 0.285,
          y = Math.sin((i * Math.PI) / 3) * 0.285;
        barrel(x, y, 0.16, 1.5, 0.135, steel);
        barrel(x, y, 1.66, 0.03, 0.09, ink);
      }
      for (const z of [0.24, 1.19]) barrel(0, 0, z, 0.22, 0.46, ink);
      break;
    case 'sticky':
      for (const x of [-0.38, 0, 0.38]) barrel(x, x ? 0 : 0.21, -0.57, 1.14, 0.27, red);
      for (const z of [-0.4, 0.4]) block(ink, [0, 0.05, z], [1.32, 0.79, 0.2], 0.1);
      block(gold, [0, 0.51, 0], [0.77, 0.18, 0.59], 0.085);
      block(ink, [0, 0.6, 0], [0.57, 0.05, 0.35]);
      for (const x of [-0.15, 0, 0.15]) block(red, [x, 0.64, 0], [0.09, 0.03, 0.23]);
      break;
    default:
      throw new Error('Missing equipment model ' + kind);
  }
  return finish();
}
