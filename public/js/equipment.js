import * as THREE from 'three';
import { parts } from './kart.js';

const ink = 0x21233c,
  steel = 0x636d87,
  white = 0xf1fbff,
  red = 0xff4231;
const gold = 0xffbf14,
  lime = 0x8cca32,
  ice = 0x70dfff;
const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42 });
const models = new Map();

// One shared, batched geometry per pickup. Local +Z points down the barrel.
export function equipment(kind) {
  if (!models.has(kind)) models.set(kind, build(kind));
  const mesh = new THREE.Mesh(models.get(kind), material);
  mesh.castShadow = true;
  return mesh;
}

function build(kind) {
  const { block, tube, oval, finish } = parts();
  const barrel = (x, y, z, length, radius, color) => tube(color, [x, y, z], [x, y, z + length], radius);
  const ball = (x, y, z, r, color) => oval(color, [x, y, z], [r, r, r]);
  switch (kind) {
    case 'cannon':
      tube(steel, [0, 0, 0], [0, 0.95, 1.03], 0.57, 0.46);
      tube(ink, [0, 0.86, 0.93], [0, 1.16, 1.26], 0.54);
      tube(0x070b1c, [0, 1.16, 1.26], [0, 1.18, 1.28], 0.39);
      tube(gold, [0, 0.23, 0.25], [0, 0.34, 0.37], 0.58);
      tube(ink, [-0.74, 0, 0], [0.74, 0, 0], 0.26);
      for (const x of [-0.68, 0.68]) ball(x, 0, 0, 0.18, gold);
      break;
    case 'rocket':
    case 'frost':
    case 'burst':
      for (const i of [-1, 0, 1]) {
        const x = i * 1.03,
          y = i ? 0 : 0.42;
        const color = kind === 'rocket' ? red : kind === 'burst' ? gold : ice;
        barrel(x, y, -0.65, 1.45, 0.29, kind === 'rocket' ? white : color);
        barrel(x, y, -0.68, 0.28, 0.34, steel);
        barrel(x, y, 0.55, 0.17, 0.305, color);
        if (kind === 'rocket') {
          tube(red, [x, y, 0.8], [x, y, 1.48], 0.3, 0.02);
          block(red, [x, y, -0.3], [0.13, 0.93, 0.46], 0.06);
        } else if (kind === 'frost') {
          ball(x, y, 0.88, 0.42, white);
          barrel(x, y, 0.42, 0.21, 0.36, 0x388ae4);
        } else {
          oval(gold, [x, y, 0.76], [0.29, 0.29, 0.58]);
          barrel(x, y, 0.78, 0.08, 0.3, ink);
        }
      }
      break;
    case 'heavy':
      barrel(0, 0, -0.8, 1.23, 0.59, lime);
      oval(lime, [0, 0, 0.43], [0.59, 0.59, 0.87]);
      barrel(0, 0, 0.69, 0.18, 0.57, gold);
      barrel(0, 0, -0.75, 0.25, 0.61, ink);
      for (const angle of [0, Math.PI / 2]) {
        const x = Math.cos(angle),
          y = Math.sin(angle);
        tube(red, [-x * 0.91, -y * 0.91, -0.72], [x * 0.91, y * 0.91, -0.72], 0.16);
      }
      ball(0, 0.46, 0, 0.29, ink);
      ball(0, 0.62, 0, 0.18, gold);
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
    case 'mine':
      for (const x of [-0.76, 0, 0.76]) {
        const z = x ? 0 : -0.48;
        tube(0x39895b, [x, -0.18, z], [x, 0.12, z], 0.44, 0.34, 8);
        tube(lime, [x, 0.12, z], [x, 0.22, z], 0.31);
        tube(red, [x, 0.22, z], [x, 0.42, z], 0.115);
        ball(x, 0.43, z, 0.14, red);
      }
      break;
    case 'sticky':
      for (const x of [-0.38, 0, 0.38]) barrel(x, x ? 0 : 0.21, -0.57, 1.14, 0.27, red);
      for (const z of [-0.4, 0.4]) block(ink, [0, 0.05, z], [1.32, 0.79, 0.2], 0.1);
      block(gold, [0, 0.51, 0], [0.77, 0.18, 0.59], 0.085);
      block(ink, [0, 0.6, 0], [0.57, 0.05, 0.35]);
      for (const x of [-0.15, 0, 0.15]) block(red, [x, 0.64, 0], [0.09, 0.03, 0.23]);
      break;
    case 'orbit':
      for (const x of [-0.68, 0.68]) {
        ball(x, 0, 0, 0.49, ink);
        for (let i = 0; i < 6; i++) {
          const a = (i * Math.PI) / 3;
          tube(white, [x, 0, 0], [x + 0.78 * Math.cos(a), 0.78 * Math.sin(a), 0], 0.27, 0.01, 6);
        }
        tube(white, [x, 0, 0], [x, 0, 0.77], 0.27, 0.01, 6);
      }
      break;
    case 'shield':
      ball(0, 0, 0, 0.56, 0x21cfff);
      for (let i = 0; i < 5; i++) {
        const a = i * Math.PI * 0.4;
        tube(gold, [0, 0, 0.43], [Math.sin(a), Math.cos(a), 0.43], 0.46, 0.045, 6);
      }
      break;
    default:
      throw new Error('Missing equipment model ' + kind);
  }
  return finish();
}

// Render the same loadout from a three-quarter view once per item for the HUD.
export function equipmentIcons(renderer, kinds) {
  const scene = new THREE.Scene(),
    camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 30);
  const key = new THREE.DirectionalLight(0xfff6df, 2.4);
  key.position.set(4, 8, 2);
  scene.add(key, new THREE.HemisphereLight(0xffffff, 0xa3b4eb, 2.15));
  const icons = {};
  const size = renderer.getSize(new THREE.Vector2());
  renderer.setSize(128, 128, false);
  for (const kind of kinds) {
    const mesh = equipment(kind);
    scene.add(mesh);
    const box = new THREE.Box3().setFromObject(mesh);
    mesh.position.copy(box.getCenter(new THREE.Vector3())).negate();
    if (['rocket', 'burst', 'frost'].includes(kind)) camera.position.set(5, 10, 3);
    else if (kind === 'shield') camera.position.set(2, 2, 5);
    else camera.position.set(8, 5, 5);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const bounds = box.translate(mesh.position).applyMatrix4(camera.matrixWorldInverse);
    camera.zoom = 1.97 / Math.max(bounds.max.x - bounds.min.x, bounds.max.y - bounds.min.y);
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    const icon = document.createElement('canvas');
    icon.width = icon.height = 128;
    icon.getContext('2d').drawImage(renderer.domElement, 0, 0, 128, 128);
    icons[kind] = icon;
    scene.remove(mesh);
  }
  renderer.setSize(size.x, size.y, false);
  return icons;
}
