// Swappable kart parts. Each builder adds shapes to the shared kart geometry, so an
// outlandish kart still costs the same number of draw calls as a plain one.
// Shell parts use kart space (+Z ahead, ground at 0). Hats and faces use helmet space.
import * as THREE from 'three';

const ink = 0x18192f, steel = 0x9aaac4, silver = 0xe5efff, white = 0xfffaf2, gold = 0xffbc20;
const pink = 0xff7fb8, orange = 0xff8a1e, green = 0x35b34a, wood = 0xb9793f, yellow = 0xffd83a, brown = 0x7a4524, scarlet = 0xf0343c;
const rainbow = [0xe40303, 0xff8c00, 0xffed00, 0x008026, 0x24408e, 0x732982];
const sides = [-1, 1];
const none = () => {};
const around = (n, fn) => { for (let i = 0; i < n; i++) fn((i / n) * Math.PI * 2, i); };

// Flat ring around the up axis
const ring = ({ add }, color, y, radius, r, z = 0, tilt = 0) =>
  add(new THREE.TorusGeometry(radius, r, 8, 24).rotateX(Math.PI / 2 + tilt), color, [0, y, z]);
// Curved horn, tusk or stalk through three or more points
function bend({ tube, oval }, color, points, r, tip = 0.02) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p))), n = 6;
  for (let i = 0; i < n; i++) {
    const a = r + ((tip - r) * i) / n, b = r + ((tip - r) * (i + 1)) / n;
    tube(color, curve.getPoint(i / n).toArray(), curve.getPoint((i + 1) / n).toArray(), a, b, 10);
    if (i) oval(color, curve.getPoint(i / n).toArray(), [a, a, a]);
  }
}
// Flat outline with a little depth, facing +Z before it is turned
function plate({ add }, color, outline, depth, center, turn = [0, 0, 0]) {
  const shape = new THREE.Shape(outline.map((p) => new THREE.Vector2(...p)));
  const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false }).translate(0, 0, -depth / 2);
  add(geo.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...turn))), color, center);
}
const star = (R, r, n = 5) => Array.from({ length: n * 2 }, (_, i) => {
  const a = Math.PI / 2 + (i * Math.PI) / n, d = i % 2 ? r : R;
  return [Math.cos(a) * d, Math.sin(a) * d];
});
const circle = (r, n = 24, x = 0, y = 0) => Array.from({ length: n }, (_, i) => [x + Math.cos((i / n) * 6.2832) * r, y + Math.sin((i / n) * 6.2832) * r]);
const heart = (s) => Array.from({ length: 28 }, (_, i) => {
  const t = (i / 28) * Math.PI * 2;
  return [s * 16 * Math.sin(t) ** 3, s * (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t))];
});

// ---------- front ----------

function bumper({ block }, { paint, trim }) {
  block(ink, [0, 0.37, 2.13], [2.12, 0.29, 0.6], 0.13);
  block(paint, [0, 0.53, 2.11], [2.04, 0.24, 0.5], 0.11);
  block(ink, [0, 0.53, 2.345], [0.74, 0.17, 0.08], 0.04);
  for (const s of sides) block(trim, [s * 0.73, 0.56, 2.34], [0.43, 0.103, 0.057], 0.026);
}
export const fronts = {
  Classic: bumper,
  'Bull Bar'(k, c) {
    bumper(k, c);
    k.tube(steel, [-1.14, 0.72, 2.33], [1.14, 0.72, 2.33], 0.115);
    for (const x of [-0.86, -0.31, 0.31, 0.86]) {
      k.tube(ink, [x, 0.89, 2.15], [x, 0.89, 2.4], 0.222);
      k.tube(gold, [x, 0.89, 2.4], [x, 0.89, 2.43], 0.16);
    }
  },
  Splitter(k, c) {
    bumper(k, c);
    k.block(c.light, [0, 0.27, 2.3], [2.6, 0.09, 0.56], 0.04);
    for (const s of sides) {
      k.block(c.trim, [s * 1.22, 0.45, 2.24], [0.08, 0.4, 0.62], 0.03);
      k.block(c.light, [s * 0.85, 0.83, 2.02], [0.5, 0.06, 0.36], 0.025, -0.35);
    }
  },
  Shark(k, { paint, dark }) {
    // Open jaw with two rows of teeth under a pair of cross eyes
    k.block(paint, [0, 0.75, 2.12], [1.9, 0.3, 0.74], 0.14);
    k.block(0x7c1230, [0, 0.5, 2.12], [1.66, 0.3, 0.56], 0.08);
    k.block(dark, [0, 0.29, 2.13], [1.86, 0.17, 0.72], 0.08);
    for (let i = 0; i < 7; i++) {
      const x = -0.72 + i * 0.24;
      k.tube(white, [x, 0.63, 2.43], [x, 0.43, 2.45], 0.095, 0.01, 4);
      if (i < 6) k.tube(white, [x + 0.12, 0.37, 2.43], [x + 0.12, 0.53, 2.45], 0.08, 0.01, 4);
    }
    for (const s of sides) {
      k.oval(white, [s * 0.66, 0.99, 2.0], [0.2, 0.2, 0.2]);
      k.oval(ink, [s * 0.61, 1.0, 2.16], [0.09, 0.11, 0.07]);
      k.block(dark, [s * 0.66, 1.15, 2.05], [0.42, 0.1, 0.3], 0.04, 0.35);
    }
  },
  Plow(k, c) {
    k.block(ink, [0, 0.4, 2.05], [1.7, 0.24, 0.5], 0.1);
    const blade = new THREE.CylinderGeometry(0.62, 0.62, 2.7, 14, 1, true, -0.9, 1.75).rotateZ(Math.PI / 2);
    for (const [geo, flip] of [[blade, 1], [blade.clone().scale(1, 1, 1), -1]]) {
      if (flip < 0) { // both faces of the thin sheet
        const a = geo.index.array;
        for (let i = 0; i < a.length; i += 3) [a[i], a[i + 1]] = [a[i + 1], a[i]];
        const n = geo.attributes.normal;
        for (let i = 0; i < n.count; i++) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
      }
      k.add(geo.rotateX(-0.2), flip > 0 ? steel : gold, [0, 0.66, 2.95 - flip * 0.008]);
    }
    k.block(ink, [0, 0.13, 2.5], [2.7, 0.1, 0.1], 0.03);
    for (const s of sides) {
      k.tube(ink, [s * 0.5, 0.5, 2.0], [s * 0.6, 0.55, 2.38], 0.08);
      k.tube(orange, [s * 0.95, 0.95, 1.98], [s * 0.95, 1.12, 1.98], 0.1, 0.07);
    }
  },
  Horns(k, c) {
    bumper(k, c);
    for (const s of sides) {
      bend(k, 0xf3e4c2, [[s * 0.55, 0.72, 2.2], [s * 1.1, 0.78, 2.35], [s * 1.28, 1.15, 2.5], [s * 1.05, 1.5, 2.62]], 0.15);
      k.tube(gold, [s * 0.52, 0.72, 2.19], [s * 0.66, 0.73, 2.23], 0.18);
    }
    ring3(k, gold, [0, 0.55, 2.45], 0.15, 0.035); // nose ring
  },
  'Hot Rod'(k, c) {
    k.block(ink, [0, 0.38, 2.05], [1.5, 0.24, 0.42], 0.09);
    k.block(gold, [0, 0.78, 2.1], [1.02, 0.86, 0.2], 0.1);
    for (let i = 0; i < 7; i++) k.block(i % 2 ? silver : ink, [-0.36 + i * 0.12, 0.78, 2.215], [0.075, 0.66, 0.04], 0.015);
    for (const s of sides) {
      k.tube(silver, [s * 0.86, 0.82, 1.95], [s * 0.86, 0.82, 2.25], 0.12, 0.23, 18);
      k.tube(0xfff2b0, [s * 0.86, 0.82, 2.25], [s * 0.86, 0.82, 2.28], 0.19, 0.17, 18);
      k.tube(steel, [s * 0.45, 0.6, 2.0], [s * 0.86, 0.72, 2.0], 0.05);
    }
  },
  Drill(k, { trim }) {
    k.block(ink, [0, 0.4, 2.0], [1.9, 0.3, 0.42], 0.13);
    k.tube(trim, [0, 0.6, 1.98], [0, 0.6, 2.2], 0.52, 0.5, 24);
    k.tube(steel, [0, 0.6, 2.2], [0, 0.6, 3.05], 0.44, 0.02, 24);
    const turns = [];
    for (let i = 0; i <= 26; i++) {
      const t = i / 27, a = t * Math.PI * 6, r = 0.45 * (1 - t);
      turns.push([Math.cos(a) * r, 0.6 + Math.sin(a) * r, 2.2 + t * 0.85]);
    }
    for (let i = 0; i < 26; i++) k.tube(gold, turns[i], turns[i + 1], 0.055 * (1 - i / 34), 0.055 * (1 - (i + 1) / 34), 6);
  },
};
function ring3({ add }, color, center, radius, r) {
  add(new THREE.TorusGeometry(radius, r, 8, 20), color, center);
}

// ---------- hood art: drawn on the sloping nose ----------

const HOOD = [0, 0.998, 1.34], SLOPE = [-Math.PI / 2 + 0.22, 0, Math.PI]; // art points toward the bumper
export const hoods = {
  Plain: none,
  Stripe({ block }, { trim, light }) {
    block(trim, [0, 0.973, 1.32], [0.29, 0.035, 1.19], 0.015, 0.22);
    block(light, [0, 0.983, 1.32], [0.09, 0.04, 1.18], 0.01, 0.22);
  },
  Twin({ block }, { trim }) {
    for (const s of sides) block(trim, [s * 0.2, 0.973, 1.32], [0.17, 0.04, 1.19], 0.015, 0.22);
  },
  Checkers({ block }, { trim }) {
    for (let i = 0; i < 4; i++) for (let j = 0; j < 5; j++) {
      const z = -0.44 + j * 0.22;
      block((i + j) % 2 ? ink : trim, [-0.33 + i * 0.22, 0.985 - z * Math.tan(0.22), 1.33 + z], [0.22, 0.03, 0.22], 0, 0.22);
    }
  },
  Star: (k, { trim }) => {
    plate(k, ink, star(0.5, 0.21), 0.03, HOOD, SLOPE);
    plate(k, trim, star(0.42, 0.17), 0.05, HOOD, SLOPE);
  },
  Bolt: (k, { trim }) => {
    const bolt = [[0.1, 0.56], [-0.32, -0.06], [-0.04, -0.06], [-0.14, -0.56], [0.32, 0.12], [0.04, 0.12], [0.3, 0.56]];
    plate(k, ink, bolt.map(([x, y]) => [x * 1.22, y * 1.08]), 0.03, HOOD, SLOPE);
    plate(k, trim === ink ? white : trim, bolt, 0.05, HOOD, SLOPE);
  },
  Rainbow({ block }) {
    rainbow.forEach((c, i) => block(c, [-0.35 + i * 0.14, 0.979, 1.32], [0.142, 0.04, 1.18], 0.004, 0.22));
  },
  Spots(k) {
    k.block(0xffa928, [0, 0.973, 1.32], [0.86, 0.035, 1.19], 0.015, 0.22);
    for (const [x, y, r] of [[-0.27, 0.42, 0.1], [0.08, 0.45, 0.08], [0.3, 0.27, 0.1], [-0.07, 0.17, 0.11], [-0.31, 0.02, 0.09], [0.21, -0.06, 0.1], [-0.08, -0.2, 0.09], [0.31, -0.35, 0.08], [-0.28, -0.35, 0.1], [0.05, -0.45, 0.08]])
      plate(k, ink, circle(r, 9, x, y), 0.03, HOOD, SLOPE);
  },
  Flames: (k) => {
    const licks = [[-0.56, 0.56], [-0.56, -0.1], [-0.46, -0.5], [-0.34, -0.02], [-0.2, -0.32], [-0.1, 0.02], [0, -0.58],
      [0.1, 0.02], [0.2, -0.32], [0.34, -0.02], [0.46, -0.5], [0.56, -0.1], [0.56, 0.56]];
    plate(k, orange, licks, 0.03, HOOD, SLOPE);
    plate(k, yellow, licks.map(([x, y]) => [x * 0.8, y > 0 ? y : y * 0.6 + 0.16]), 0.05, HOOD, SLOPE);
  },
};

// ---------- rear ----------

export const rears = {
  None: none,
  Wing({ block }, { paint, dark, light }) {
    block(paint, [0, 1.51, -1.78], [2.68, 0.14, 0.52], 0.06, -0.12);
    block(light, [0, 1.59, -1.78], [2.58, 0.025, 0.12], 0, -0.12);
    for (const s of sides) {
      block(ink, [s * 0.53, 1.17, -1.72], [0.12, 0.64, 0.15], 0.03);
      block(dark, [s * 1.28, 1.53, -1.78], [0.14, 0.41, 0.67], 0.06, -0.12);
    }
  },
  'Roll Cage'({ tube, block }, { trim }) {
    for (const s of sides) {
      tube(trim, [s * 0.74, 0.76, -0.73], [s * 0.74, 2.5, -0.73], 0.085);
      tube(trim, [s * 0.74, 2.5, -0.73], [s * 0.86, 0.8, -1.75], 0.07);
    }
    tube(trim, [-0.79, 2.5, -0.73], [0.79, 2.5, -0.73], 0.085);
    for (const x of [-0.5, 0, 0.5]) {
      block(ink, [x, 2.68, -0.72], [0.36, 0.24, 0.2], 0.06);
      block(0xfff2b0, [x, 2.68, -0.61], [0.26, 0.15, 0.03], 0.012);
    }
  },
  Jets({ tube, block }, { paint, trim }) {
    for (const s of sides) {
      tube(paint, [s * 0.72, 1.36, -0.95], [s * 0.72, 1.36, -1.95], 0.3, 0.3, 20);
      tube(trim, [s * 0.72, 1.36, -0.95], [s * 0.72, 1.36, -0.72], 0.3, 0.06, 20);
      tube(steel, [s * 0.72, 1.36, -1.95], [s * 0.72, 1.36, -2.25], 0.22, 0.34, 20);
      tube(orange, [s * 0.72, 1.36, -2.24], [s * 0.72, 1.36, -2.262], 0.27, 0.27, 20);
      tube(yellow, [s * 0.72, 1.36, -2.26], [s * 0.72, 1.36, -2.275], 0.15, 0.15, 16);
      block(ink, [s * 0.6, 1.02, -1.4], [0.14, 0.4, 0.5], 0.04);
    }
  },
  'Shark Tail'(k, { paint, dark }) {
    k.tube(paint, [0, 1.0, -1.55], [0, 1.22, -2.1], 0.3, 0.14, 14);
    const tail = [[0, 0], [0.3, 0.95], [0.72, 1.12], [0.5, 0.35], [0.62, -0.42], [0.3, -0.24]];
    plate(k, dark, tail, 0.12, [0, 1.2, -2.0], [0, Math.PI / 2, 0]);
  },
  Surfboard(k, { trim, light }) {
    const place = (color, w, h, d, z) =>
      k.add(new THREE.SphereGeometry(1, 20, 14).scale(w, h, d).rotateX(-0.28), color, [0, 1.75, -1.62 + z]);
    place(trim, 0.4, 1.25, 0.07, 0);
    place(light, 0.13, 1.18, 0.082, 0);
    k.block(ink, [0, 1.1, -1.5], [1.0, 0.09, 0.12], 0.03);
  },
  Luggage({ block, tube }, { trim }) {
    block(brown, [-0.18, 1.42, -1.35], [1.2, 0.5, 0.66], 0.08);
    block(wood, [0.1, 1.84, -1.35], [0.92, 0.36, 0.56], 0.07);
    for (const x of [-0.5, 0.14]) block(gold, [x, 1.42, -1.35], [0.09, 0.52, 0.69], 0.02);
    block(trim, [0.1, 1.84, -1.35], [0.09, 0.38, 0.59], 0.02);
    tube(0x3c8f77, [-0.62, 1.8, -1.35], [-0.38, 1.8, -1.35], 0.2, 0.2, 16);
    tube(ink, [-0.8, 1.14, -1.35], [0.8, 1.14, -1.35], 0.05);
  },
  'Wind-up Key'(k) {
    k.tube(gold, [0, 1.15, -1.5], [0, 1.4, -2.05], 0.08);
    for (const s of sides) k.add(new THREE.TorusGeometry(0.27, 0.085, 10, 22).rotateX(-0.42), gold, [s * 0.34, 1.46, -2.1]);
    k.oval(gold, [0, 1.42, -2.08], [0.14, 0.14, 0.12]);
  },
};

// ---------- sides, between the wheels ----------

function pod({ block }, { paint, trim }, s) {
  block(ink, [s * 1.07, 0.43, 0], [0.4, 0.26, 1.33], 0.1);
  block(paint, [s * 1.065, 0.65, 0], [0.47, 0.45, 1.36], 0.21);
  block(trim, [s * 1.29, 0.636, 0.04], [0.036, 0.097, 0.88], 0.017);
}
export const pods = {
  Pods: (k, c) => sides.forEach((s) => pod(k, c, s)),
  Bars: (k, c) => sides.forEach((s) => {
    pod(k, c, s);
    k.tube(steel, [s * 1.4, 0.44, -0.58], [s * 1.4, 0.44, 0.66], 0.1);
    for (const z of [-0.5, 0.58]) k.tube(steel, [s * 1.1, 0.44, z], [s * 1.4, 0.44, z], 0.07);
  }),
  Skirts: (k, c) => sides.forEach((s) => {
    pod(k, c, s);
    k.block(c.light, [s * 1.3, 0.26, 0.02], [0.2, 0.09, 1.3], 0.035);
    for (const z of [-0.36, 0, 0.36]) k.block(c.dark, [s * 1.28, 0.86, z], [0.06, 0.24, 0.22], 0.02);
  }),
  Rockets: (k, c) => sides.forEach((s) => {
    pod(k, c, s);
    k.tube(white, [s * 1.2, 1.02, -0.5], [s * 1.2, 1.02, 0.38], 0.17, 0.17, 18);
    k.tube(c.paint, [s * 1.2, 1.02, 0.38], [s * 1.2, 1.02, 0.74], 0.17, 0.01, 18);
    k.tube(steel, [s * 1.2, 1.02, -0.5], [s * 1.2, 1.02, -0.62], 0.1, 0.15, 16);
    around(3, (a) => k.block(c.dark, [s * 1.2 + Math.sin(a) * 0.2, 1.02 + Math.cos(a) * 0.2, -0.4], [0.05 + Math.abs(Math.sin(a)) * 0.16, 0.05 + Math.abs(Math.cos(a)) * 0.16, 0.24], 0.015));
  }),
  'Angel Wings': (k, c) => sides.forEach((s) => {
    pod(k, c, s);
    for (let i = 0; i < 5; i++) {
      const a = 0.35 + i * 0.27, l = 0.92 - i * 0.1;
      const feather = new THREE.SphereGeometry(1, 14, 10).scale(0.05, l / 2, 0.17).translate(0, l / 2, 0).rotateX(-a);
      k.add(feather.rotateZ(-s * 0.28), i % 2 ? 0xe4ecff : white, [s * 1.1, 0.8, -0.1]);
    }
    k.oval(white, [s * 1.12, 0.86, -0.08], [0.12, 0.17, 0.24]);
  }),
};

// ---------- wheels: art on the outer face, which looks along +X ----------

const FACE = 0.213;
function plateRim({ tube, add }, color, edge) {
  tube(color, [FACE, 0, 0], [FACE + 0.02, 0, 0], 0.37, 0.36, 28);
  if (edge !== undefined) add(new THREE.TorusGeometry(0.36, 0.035, 8, 28).rotateY(Math.PI / 2), edge, [FACE, 0, 0]);
}
const dot = ({ tube }, color, y, z, r, lift = 0.02) => tube(color, [FACE + lift, y, z], [FACE + lift + 0.014, y, z], r, r * 0.9, 14);
function spokes({ add, tube }, ringColor, spoke, hub) {
  add(new THREE.TorusGeometry(0.282, 0.021, 6, 24).rotateY(Math.PI / 2), ringColor, [0.208, 0, 0]);
  tube(ink, [0.208, 0, 0], [0.218, 0, 0], 0.204);
  around(5, (a) => tube(spoke, [0.22, 0, 0], [0.22, 0.18 * Math.sin(a), 0.18 * Math.cos(a)], 0.045, 0.032, 6));
  tube(hub, [0.218, 0, 0], [0.248, 0, 0], 0.089, 0.073, 6);
}
export const rims = {
  Racer: (k, { paint }) => spokes(k, paint, silver, gold),
  'Off-road'(k) {
    spokes(k, steel, orange, ink);
    around(12, (a, i) => {
      const knob = new THREE.BoxGeometry(0.17, 0.09, 0.12).translate(0, 0.475, 0).rotateX(a);
      for (const s of sides) k.add(knob.clone().rotateX(s * 0.13), 0x3b3b50, [s * 0.11, 0, 0]);
      knob.dispose();
    });
  },
  Gold(k) {
    plateRim(k, gold, 0xffe48a);
    around(8, (a) => dot(k, ink, Math.sin(a) * 0.22, Math.cos(a) * 0.22, 0.06));
    dot(k, 0xffe48a, 0, 0, 0.09);
  },
  Whitewall(k, { paint }) {
    k.add(new THREE.RingGeometry(0.27, 0.4, 28).rotateY(Math.PI / 2), white, [FACE + 0.004, 0, 0]);
    k.tube(silver, [FACE, 0, 0], [FACE + 0.05, 0, 0], 0.25, 0.17, 24);
    dot(k, paint, 0, 0, 0.09, 0.05);
  },
  Donut(k) {
    k.add(new THREE.TorusGeometry(0.265, 0.13, 10, 26).scale(1, 1, 0.55).rotateY(Math.PI / 2), 0xe0a45c, [0.2, 0, 0]);
    k.add(new THREE.TorusGeometry(0.265, 0.115, 10, 26).scale(1, 1, 0.55).rotateY(Math.PI / 2), pink, [0.222, 0, 0]);
    const sprinkles = [white, yellow, 0x5ad1ff, green, scarlet];
    around(12, (a, i) => {
      const r = 0.265 + (i % 3 - 1) * 0.05, y = Math.sin(a) * r, z = Math.cos(a) * r;
      k.tube(sprinkles[i % 5], [0.285, y - 0.02 * Math.cos(i), z - 0.02 * Math.sin(i)], [0.285, y + 0.02 * Math.cos(i), z + 0.02 * Math.sin(i)], 0.014, 0.014, 5);
    });
  },
  Pizza(k) {
    plateRim(k, 0xffd257, 0xc98436);
    around(6, (a) => dot(k, 0xd93a2b, Math.sin(a) * 0.23, Math.cos(a) * 0.23, 0.065));
    dot(k, 0xd93a2b, 0, 0, 0.07);
    around(6, (a) => dot(k, green, Math.sin(a + 0.5) * 0.14, Math.cos(a + 0.5) * 0.14, 0.026));
  },
  Smiley(k) {
    plateRim(k, yellow, 0xe8a818);
    for (const s of sides) k.oval(ink, [FACE + 0.025, 0.11, s * 0.12], [0.012, 0.065, 0.042]);
    for (let i = 0; i < 9; i++) { const a = Math.PI * (1.12 + (0.76 * i) / 8); dot(k, ink, Math.sin(a) * 0.2, Math.cos(a) * 0.2, 0.028); }
  },
  Eyeball(k) {
    k.oval(white, [0.15, 0, 0], [0.13, 0.36, 0.36]);
    k.tube(0x36b6ff, [0.268, 0, 0], [0.284, 0, 0], 0.17, 0.16, 20);
    k.tube(ink, [0.284, 0, 0], [0.292, 0, 0], 0.09, 0.09, 16);
    k.tube(white, [0.292, 0.06, 0.05], [0.297, 0.06, 0.05], 0.035, 0.035, 10);
    around(6, (a) => k.tube(scarlet, [0.25, Math.sin(a) * 0.23, Math.cos(a) * 0.23], [0.2, Math.sin(a + 0.2) * 0.33, Math.cos(a + 0.2) * 0.33], 0.011, 0.006, 5));
  },
  Melon(k) {
    plateRim(k, 0xff4c5b, green);
    k.add(new THREE.RingGeometry(0.29, 0.33, 28).rotateY(Math.PI / 2), 0xe8ffd0, [FACE + 0.022, 0, 0]);
    around(8, (a) => k.oval(ink, [FACE + 0.022, Math.sin(a) * 0.18, Math.cos(a) * 0.18], [0.01, 0.034, 0.02]));
  },
  Rainbow(k) {
    rainbow.forEach((c, i) => k.tube(c, [FACE, 0, 0], [FACE + 0.012 + i * 0.01, 0, 0], 0.39 - i * 0.055, 0.385 - i * 0.055, 28));
    dot(k, white, 0, 0, 0.05, 0.06);
  },
  Cheese(k) {
    plateRim(k, 0xffc933, 0xf09a1a);
    for (const [y, z, r] of [[0.17, 0.1, 0.085], [-0.05, 0.22, 0.055], [-0.18, -0.02, 0.09], [0.03, -0.2, 0.075], [0.22, -0.12, 0.04], [0, 0.03, 0.05]]) dot(k, 0xd98512, y, z, r);
  },
  Spiked(k) {
    plateRim(k, ink, steel);
    k.tube(silver, [FACE, 0, 0], [FACE + 0.17, 0, 0], 0.12, 0.01, 12);
    around(6, (a) => k.tube(silver, [FACE, Math.sin(a) * 0.25, Math.cos(a) * 0.25], [FACE + 0.1, Math.sin(a) * 0.25, Math.cos(a) * 0.25], 0.05, 0.005, 8));
  },
};

// ---------- hats: helmet space, crown of the helmet is at y 0.55 ----------

export const hats = {
  None: none,
  Crown(k) {
    k.tube(gold, [0, 0.42, 0], [0, 0.66, 0], 0.43, 0.46, 24);
    around(8, (a, i) => {
      const x = Math.cos(a) * 0.42, z = Math.sin(a) * 0.42;
      k.tube(gold, [x, 0.62, z], [x * 1.08, 0.92, z * 1.08], 0.13, 0.015, 8);
      k.oval(i % 2 ? scarlet : 0x5ad1ff, [x * 1.1, 0.95, z * 1.1], [0.055, 0.055, 0.055]);
    });
    k.oval(0x8e1f4d, [0, 0.62, 0], [0.4, 0.16, 0.4]);
  },
  'Top Hat'(k, { paint }) {
    k.tube(ink, [0, 0.45, 0], [0, 0.5, 0], 0.66, 0.66, 28);
    k.tube(ink, [0, 0.5, 0], [0, 1.2, 0], 0.4, 0.45, 28);
    k.tube(paint, [0, 0.5, 0], [0, 0.64, 0], 0.42, 0.425, 28);
  },
  Party(k, { light }) {
    for (let i = 0; i < 5; i++) k.tube([pink, yellow, 0x5ad1ff, pink, yellow][i], [0, 0.42 + i * 0.17, 0], [0, 0.59 + i * 0.17, 0], 0.4 - i * 0.078, 0.322 - i * 0.078, 20);
    k.oval(light, [0, 1.3, 0], [0.13, 0.13, 0.13]);
  },
  Propeller(k, { paint }) {
    k.oval(yellow, [0, 0.24, 0], [0.58, 0.42, 0.6]);
    k.block(paint, [0, 0.33, 0.68], [0.62, 0.06, 0.4], 0.03, 0.2);
    k.tube(ink, [0, 0.6, 0], [0, 0.88, 0], 0.035);
    for (const s of sides) k.block(s > 0 ? scarlet : 0x36b6ff, [s * 0.34, 0.88, 0], [0.62, 0.035, 0.19], 0.015, s * 0.3);
    k.oval(white, [0, 0.9, 0], [0.07, 0.07, 0.07]);
  },
  Chef(k) {
    k.tube(white, [0, 0.4, 0], [0, 0.78, 0], 0.42, 0.42, 24);
    around(6, (a) => k.oval(white, [Math.cos(a) * 0.28, 0.93, Math.sin(a) * 0.28], [0.26, 0.24, 0.26]));
    k.oval(white, [0, 1.08, 0], [0.32, 0.22, 0.32]);
  },
  Viking(k) {
    k.oval(steel, [0, 0.16, -0.02], [0.62, 0.48, 0.63]);
    k.tube(gold, [0, 0.2, -0.02], [0, 0.32, -0.02], 0.62, 0.6, 28);
    k.block(gold, [0, 0.45, 0.1], [0.1, 0.42, 1.02], 0.04);
    for (const s of sides) {
      bend(k, 0xf3e4c2, [[s * 0.5, 0.36, 0], [s * 0.92, 0.46, 0], [s * 1.06, 0.8, 0], [s * 0.94, 1.14, 0]], 0.15);
      k.tube(gold, [s * 0.5, 0.36, 0], [s * 0.62, 0.38, 0], 0.18);
    }
  },
  Cowboy(k, { paint }) {
    for (const s of sides) k.add(new THREE.SphereGeometry(1, 18, 10).scale(0.5, 0.05, 0.8).rotateZ(s * 0.32), wood, [s * 0.44, 0.52, 0]);
    k.oval(wood, [0, 0.47, 0], [0.5, 0.07, 0.86]);
    k.tube(wood, [0, 0.45, 0], [0, 0.88, 0], 0.44, 0.35, 22);
    for (const s of sides) k.oval(wood, [s * 0.15, 0.88, 0], [0.21, 0.13, 0.33]);
    k.tube(paint, [0, 0.52, 0], [0, 0.63, 0], 0.45, 0.43, 22);
  },
  Pirate(k) {
    k.oval(ink, [0, 0.42, 0], [0.52, 0.4, 0.52]);
    const brim = [[-0.95, 0], [-0.7, 0.36], [-0.3, 0.42], [0, 0.6], [0.3, 0.42], [0.7, 0.36], [0.95, 0], [0.4, -0.1], [-0.4, -0.1]];
    for (const s of sides) {
      plate(k, gold, brim.map(([x, y]) => [x * 1.05, y * 1.1]), 0.04, [0, 0.45, s * 0.42], [-s * 0.3, 0, 0]);
      plate(k, ink, brim, 0.09, [0, 0.45, s * 0.42], [-s * 0.3, 0, 0]);
      k.oval(white, [0, 0.72, s * 0.42], [0.14, 0.13, 0.07]);
      k.block(white, [0, 0.6, s * 0.44], [0.14, 0.09, 0.08], 0.03);
      for (const e of sides) k.oval(ink, [e * 0.055, 0.72, s * 0.485], [0.035, 0.04, 0.02]);
    }
  },
  Santa(k) {
    ring(k, white, 0.4, 0.5, 0.12);
    k.tube(0xe02338, [0, 0.4, 0], [0, 0.82, -0.05], 0.5, 0.33, 22);
    bend(k, 0xe02338, [[0, 0.8, -0.05], [0.08, 1.12, -0.12], [0.34, 1.16, -0.26], [0.56, 0.9, -0.34]], 0.33, 0.07);
    k.oval(white, [0.58, 0.82, -0.35], [0.15, 0.15, 0.15]);
  },
  Bunny(k) {
    for (const s of sides) {
      const ear = (color, w, h, d, z) => k.add(new THREE.SphereGeometry(1, 14, 12).scale(w, h, d).rotateZ(-s * 0.18), color, [s * 0.3, 0.92, z]);
      ear(white, 0.16, 0.48, 0.09, 0);
      ear(pink, 0.09, 0.36, 0.05, 0.06);
      ear(pink, 0.09, 0.36, 0.05, -0.06);
    }
  },
  Cat(k) {
    for (const s of sides) {
      k.tube(ink, [s * 0.34, 0.36, 0], [s * 0.46, 0.92, 0], 0.24, 0.015, 4);
      k.tube(pink, [s * 0.345, 0.42, 0.06], [s * 0.44, 0.82, 0.05], 0.15, 0.01, 4);
    }
  },
  Unicorn(k) {
    for (let i = 0; i < 6; i++) k.tube(i % 2 ? pink : white, [0, 0.48 + i * 0.11, 0.2 + i * 0.05], [0, 0.59 + i * 0.11, 0.25 + i * 0.05], 0.15 - i * 0.023, 0.127 - i * 0.023, 14);
    [pink, 0x5ad1ff, yellow, 0xb98cff, pink].forEach((c, i) => k.oval(c, [0, 0.55 - i * i * 0.045, -0.1 - i * 0.15], [0.13, 0.2, 0.15]));
    for (const s of sides) k.tube(white, [s * 0.36, 0.38, 0], [s * 0.44, 0.75, 0], 0.13, 0.01, 8);
  },
  'Shark Fin'(k, { paint }) {
    plate(k, paint, [[-0.52, 0], [-0.62, 0.72], [-0.3, 0.6], [0.05, 0.3], [0.42, -0.06]], 0.13, [0, 0.45, 0], [0, -Math.PI / 2, 0]);
  },
  Mohawk(k, { light }) {
    for (let i = 0; i < 8; i++) {
      const a = -0.65 + i * 0.29, y = Math.cos(a), z = -Math.sin(a);
      k.tube(i % 2 ? light : pink, [0, y * 0.5, z * 0.56], [0, y * 1.02, z * 1.08], 0.14, 0.015, 8);
    }
  },
  Halo(k) {
    ring(k, 0xffe066, 0.95, 0.42, 0.065, 0, 0.12);
    k.tube(silver, [0, 0.5, -0.38], [0, 0.93, -0.42], 0.018);
  },
  Cone(k) {
    k.block(orange, [0, 0.52, 0], [0.98, 0.08, 0.98], 0.03);
    for (let i = 0; i < 5; i++) k.tube(i % 2 ? white : orange, [0, 0.55 + i * 0.15, 0], [0, 0.7 + i * 0.15, 0], 0.36 - i * 0.06, 0.3 - i * 0.06, 22);
  },
  Duck(k) {
    k.oval(yellow, [0, 0.74, -0.03], [0.36, 0.25, 0.45]);
    k.tube(yellow, [0, 0.78, -0.35], [0, 0.98, -0.56], 0.17, 0.02, 10);
    k.oval(yellow, [0, 1.06, 0.22], [0.24, 0.23, 0.24]);
    k.oval(orange, [0, 1.02, 0.47], [0.13, 0.045, 0.13]);
    for (const s of sides) { k.oval(ink, [s * 0.13, 1.12, 0.4], [0.035, 0.045, 0.03]); k.oval(0xf5c21d, [s * 0.34, 0.78, -0.06], [0.07, 0.15, 0.26]); }
  },
  Cactus(k) {
    k.tube(0xc4633a, [0, 0.5, 0], [0, 0.76, 0], 0.24, 0.32, 18);
    ring(k, 0xd97a4c, 0.77, 0.31, 0.045);
    k.tube(green, [0, 0.74, 0], [0, 1.2, 0], 0.16, 0.16, 14);
    k.oval(green, [0, 1.2, 0], [0.16, 0.13, 0.16]);
    for (const s of sides) {
      const y = s > 0 ? 0.98 : 0.9;
      k.tube(green, [0, y, 0], [s * 0.32, y, 0], 0.085, 0.085, 10);
      k.tube(green, [s * 0.32, y - 0.03, 0], [s * 0.32, y + 0.2, 0], 0.085, 0.07, 10);
      k.oval(green, [s * 0.32, y + 0.2, 0], [0.07, 0.07, 0.07]);
    }
    k.oval(pink, [0.05, 1.34, 0], [0.09, 0.07, 0.09]);
  },
  Donut(k) {
    ring(k, 0xe0a45c, 0.62, 0.38, 0.2);
    ring(k, pink, 0.68, 0.38, 0.18);
    const colors = [white, yellow, 0x5ad1ff, green, scarlet];
    around(16, (a, i) => {
      const r = 0.38 + (i % 3 - 1) * 0.08, x = Math.cos(a) * r, z = Math.sin(a) * r, y = 0.862 - (i % 3 ? 0.016 : 0);
      k.tube(colors[i % 5], [x - 0.04 * Math.cos(i * 2), y, z - 0.04 * Math.sin(i * 2)], [x + 0.04 * Math.cos(i * 2), y, z + 0.04 * Math.sin(i * 2)], 0.022, 0.022, 6);
    });
  },
  Plunger(k) {
    k.tube(0xc5302f, [0, 0.44, 0], [0, 0.66, 0], 0.36, 0.28, 22);
    k.oval(0xc5302f, [0, 0.66, 0], [0.28, 0.13, 0.28]);
    k.tube(wood, [0, 0.72, 0], [0, 1.32, 0], 0.055, 0.05, 12);
  },
  Alien(k) {
    for (const s of sides) {
      bend(k, 0x7be04a, [[s * 0.2, 0.46, 0], [s * 0.3, 0.78, 0.05], [s * 0.46, 1.0, 0.14]], 0.045, 0.03);
      k.oval(0xb6ff5a, [s * 0.48, 1.06, 0.15], [0.13, 0.13, 0.13]);
    }
  },
  Mushroom(k) {
    k.tube(0xffeccb, [0, 0.45, 0], [0, 0.66, 0], 0.34, 0.3, 18);
    k.oval(scarlet, [0, 0.72, 0], [0.7, 0.42, 0.7]);
    k.oval(white, [0, 1.12, 0], [0.18, 0.05, 0.18]);
    around(5, (a) => k.oval(white, [Math.cos(a) * 0.53, 0.94, Math.sin(a) * 0.53], [0.13, 0.12, 0.13]));
    k.tube(0xffeccb, [0, 0.62, 0], [0, 0.67, 0], 0.5, 0.69, 24);
  },
  Burger(k) {
    k.tube(0xe0a045, [0, 0.45, 0], [0, 0.58, 0], 0.5, 0.53, 24);
    k.tube(brown, [0, 0.58, 0], [0, 0.7, 0], 0.56, 0.56, 24);
    k.block(yellow, [0, 0.715, 0], [0.92, 0.035, 0.92], 0.012);
    around(12, (a) => k.oval(green, [Math.cos(a) * 0.5, 0.75, Math.sin(a) * 0.5], [0.13, 0.04, 0.13]));
    k.oval(0xe0a045, [0, 0.78, 0], [0.56, 0.34, 0.56]);
    around(9, (a, i) => { const r = i % 2 ? 0.2 : 0.36; k.oval(white, [Math.cos(a) * r, i % 2 ? 1.1 : 1.045, Math.sin(a) * r], [0.035, 0.018, 0.024]); });
  },
  'Ice Cream'(k) {
    // Dropped upside down on the helmet
    k.oval(pink, [0, 0.6, 0], [0.46, 0.27, 0.46]);
    around(7, (a) => k.oval(pink, [Math.cos(a) * 0.38, 0.47 - (Math.round(a * 3) % 2) * 0.09, Math.sin(a) * 0.38], [0.13, 0.17, 0.13]));
    k.tube(0xe0a45c, [0, 0.74, 0], [0, 1.32, 0], 0.32, 0.02, 14);
    for (const y of [0.86, 1.0, 1.14]) ring(k, 0xb97a38, y, 0.33 * (1.33 - y) / 0.59, 0.014);
  },
  Toilet(k, { paint }) {
    k.tube(white, [0, 0.44, 0.08], [0, 0.72, 0.08], 0.24, 0.44, 24);
    ring(k, white, 0.74, 0.37, 0.085, 0.08);
    k.tube(0x5ad1ff, [0, 0.7, 0.08], [0, 0.735, 0.08], 0.36, 0.36, 24);
    k.block(white, [0, 0.98, -0.44], [0.8, 0.6, 0.26], 0.07);
    k.block(paint, [0, 1.3, -0.44], [0.86, 0.08, 0.32], 0.03);
    k.tube(gold, [0.28, 1.12, -0.31], [0.28, 1.12, -0.24], 0.045);
  },
  Poop(k) {
    [[0.55, 0.36, 0.16], [0.79, 0.23, 0.14], [1.0, 0.1, 0.11]].forEach(([y, r, t]) => { ring(k, brown, y, r, t); k.oval(brown, [0, y, 0], [r, t, r]); });
    k.tube(brown, [0, 1.0, 0], [0.06, 1.28, 0], 0.15, 0.015, 12);
    for (const s of sides) { k.oval(white, [s * 0.15, 0.78, 0.33], [0.11, 0.13, 0.07]); k.oval(ink, [s * 0.14, 0.77, 0.395], [0.05, 0.065, 0.025]); }
    bend(k, white, [[-0.17, 0.56, 0.5], [0, 0.49, 0.535], [0.17, 0.56, 0.5]], 0.03, 0.03);
  },
  Banana(k) {
    const at = (t) => [-0.62 + t * 1.24, 1.12 - Math.sin(t * Math.PI) * 0.5, 0];
    for (let i = 0; i < 12; i++) {
      const r = (t) => 0.05 + 0.15 * Math.sin(Math.min(1, Math.max(0, t)) * Math.PI) ** 0.6;
      k.tube(yellow, at(i / 12), at((i + 1) / 12), r(i / 12), r((i + 1) / 12), 8);
    }
    k.tube(brown, at(0), [-0.68, 1.26, 0], 0.06, 0.045, 8);
    k.oval(brown, at(1), [0.06, 0.06, 0.06]);
  },
  Chai(k) {
    k.tube(0xb9713a, [0, 0.5, 0], [0, 1.0, 0], 0.26, 0.36, 20);
    k.oval(0xe0a66c, [0, 1.0, 0], [0.345, 0.05, 0.345]);
    k.tube(silver, [0, 0.45, 0], [0, 0.53, 0], 0.29, 0.29, 20);
    ring(k, silver, 1.03, 0.37, 0.035);
    ring(k, silver, 0.72, 0.315, 0.02);
    for (const s of sides) bend(k, white, [[s * 0.12, 1.12, 0], [s * 0.2, 1.26, 0], [s * 0.08, 1.4, 0], [s * 0.16, 1.56, 0]], 0.04, 0.012);
  },
  Chappal(k) {
    // Standing on its heel, ready to fly
    const sole = [[-0.2, -0.5], [0.2, -0.5], [0.25, -0.3], [0.2, 0], [0.31, 0.36], [0.24, 0.58], [0, 0.66], [-0.24, 0.58], [-0.31, 0.36], [-0.2, 0], [-0.25, -0.3]];
    plate(k, 0x2456c8, sole.map(([x, y]) => [x * 0.84, y * 0.78]), 0.1, [0, 0.86, -0.04], [-0.12, 0, 0]);
    plate(k, white, sole.map(([x, y]) => [x * 0.77, y * 0.74]), 0.14, [0, 0.86, -0.02], [-0.12, 0, 0]);
    for (const s of sides) bend(k, 0x2456c8, [[0, 1.15, 0], [s * 0.12, 1.01, 0.13], [s * 0.19, 0.79, 0.06]], 0.042, 0.042);
  },
  Tinfoil(k) {
    k.tube(steel, [0, 0.34, 0], [0, 0.42, 0], 0.66, 0.6, 9);
    k.tube(silver, [0, 0.42, 0], [0, 0.8, 0], 0.55, 0.3, 7);
    k.tube(steel, [0, 0.78, 0], [0.05, 1.22, 0], 0.31, 0.02, 6);
  },
  Cheese(k) {
    // A wedge pointing forward, with holes in both cut sides
    const wedge = new THREE.ExtrudeGeometry(new THREE.Shape([[-0.6, -0.42], [0.6, -0.42], [0, 0.78]].map((p) => new THREE.Vector2(...p))), { depth: 0.5, bevelEnabled: false });
    k.add(wedge.rotateX(Math.PI / 2), 0xffc933, [0, 0.98, 0]);
    for (const s of sides) for (const [t, y, r] of [[0.22, 0.8, 0.1], [0.45, 0.63, 0.08], [0.66, 0.83, 0.07]])
      k.oval(0xd98512, [s * 0.6 * (1 - t), y, -0.42 + 1.2 * t], [r * 0.6, r, r]);
    for (const [x, z, r] of [[-0.24, -0.2, 0.1], [0.2, -0.08, 0.075], [0, 0.32, 0.07]]) k.oval(0xd98512, [x, 0.98, z], [r, 0.012, r]);
    for (const [x, y, r] of [[-0.3, 0.7, 0.1], [0.12, 0.82, 0.08], [0.34, 0.62, 0.07]]) k.oval(0xd98512, [x, y, -0.42], [r, r, 0.02]);
  },
  Cheetah(k) {
    const fur = 0xffa928;
    k.oval(fur, [0, 0.17, -0.04], [0.63, 0.47, 0.64]);
    for (const s of sides) {
      k.oval(fur, [s * 0.4, 0.58, 0], [0.2, 0.2, 0.1]);
      k.oval(ink, [s * 0.41, 0.62, -0.05], [0.15, 0.14, 0.07]);
      k.oval(0xffe9c4, [s * 0.39, 0.57, 0.07], [0.11, 0.11, 0.05]);
    }
    for (const [lift, n, turn] of [[1.2, 5, 0.3], [0.72, 8, 0], [0.32, 9, 0.35]]) around(n, (a) => {
      const c = Math.cos(lift), x = Math.cos(a + turn) * c, z = Math.sin(a + turn) * c;
      k.oval(ink, [x * 0.62, 0.17 + Math.sin(lift) * 0.46, -0.04 + z * 0.63], [0.065, 0.055, 0.065]);
    });
  },
  Headphones(k, { paint }) {
    k.add(new THREE.TorusGeometry(0.66, 0.06, 8, 24, Math.PI), ink, [0, 0.02, 0]);
    for (const s of sides) {
      k.tube(ink, [s * 0.58, 0, 0], [s * 0.76, 0, 0], 0.29, 0.27, 20);
      k.tube(paint, [s * 0.76, 0, 0], [s * 0.8, 0, 0], 0.2, 0.18, 20);
    }
  },
};

// ---------- faces: the visor is at z 0.7 ----------

export const faces = {
  None: none,
  Moustache(k) {
    for (const s of sides) bend(k, 0x5a3017, [[0, -0.17, 0.68], [s * 0.2, -0.22, 0.7], [s * 0.42, -0.14, 0.62], [s * 0.54, 0.02, 0.52]], 0.105, 0.02);
  },
  Shades(k) {
    k.block(ink, [0, 0.13, 0.73], [1.0, 0.07, 0.06], 0.02);
    for (const s of sides) {
      k.block(ink, [s * 0.25, 0.02, 0.73], [0.42, 0.27, 0.07], 0.05);
      k.block(0xff5fa2, [s * 0.25, 0.02, 0.768], [0.34, 0.19, 0.01], 0.004);
      k.block(white, [s * 0.25 - 0.09, 0.06, 0.776], [0.05, 0.1, 0.006]);
    }
  },
  Clown(k) {
    k.oval(scarlet, [0, -0.03, 0.8], [0.17, 0.17, 0.17]);
    for (const s of sides) {
      k.oval(orange, [s * 0.62, 0.16, -0.05], [0.2, 0.27, 0.27]);
      k.oval(orange, [s * 0.6, -0.12, -0.12], [0.17, 0.2, 0.22]);
    }
  },
  Googly(k) {
    for (const s of sides) {
      k.oval(white, [s * 0.24, 0.08, 0.68], [0.23, 0.23, 0.15]);
      k.oval(ink, [s * 0.24 + 0.06, 0.03 + s * 0.06, 0.81], [0.1, 0.1, 0.04]);
    }
  },
  Beard(k) {
    [[0, -0.42, 0.5, 0.26], [0.26, -0.34, 0.47, 0.2], [-0.26, -0.34, 0.47, 0.2], [0.46, -0.2, 0.32, 0.17], [-0.46, -0.2, 0.32, 0.17], [0, -0.64, 0.46, 0.18]]
      .forEach(([x, y, z, r]) => k.oval(0xf1ede4, [x, y, z], [r, r * 1.05, r * 0.8]));
    for (const s of sides) bend(k, white, [[0, -0.2, 0.7], [s * 0.18, -0.24, 0.72], [s * 0.38, -0.2, 0.62]], 0.075, 0.02);
  },
  Grin(k) {
    k.block(ink, [0, -0.08, 0.71], [0.86, 0.34, 0.08], 0.1);
    for (const row of [0, 1]) for (let i = 0; i < 6; i++) k.block(white, [-0.33 + i * 0.132, -0.005 - row * 0.15, 0.755], [0.118, 0.135, 0.03], 0.02);
  },
  Monocle(k) {
    k.add(new THREE.TorusGeometry(0.19, 0.035, 8, 24), gold, [0.24, 0.07, 0.75]);
    bend(k, gold, [[0.42, 0.02, 0.73], [0.56, -0.2, 0.5], [0.5, -0.42, 0.34]], 0.016, 0.014);
    for (const s of sides) bend(k, ink, [[0, -0.2, 0.68], [s * 0.16, -0.24, 0.7], [s * 0.3, -0.16, 0.66]], 0.06, 0.012);
  },
  'Deal With It'(k) {
    // Pixel sunglasses
    const px = 0.085, dot = (c, x, y, w = 1) => k.block(c, [x * px, 0.12 - y * px, 0.75], [w * px, px, 0.06]);
    dot(ink, 0, 0, 13);
    for (const s of sides) { dot(ink, s * 3, 1, 5); dot(ink, s * 3, 2, 3); }
    for (const s of sides) for (const [x, y] of [[-1, 1], [0, 2], [0, 1]]) k.block(white, [(s * 3 + x) * px, 0.12 - y * px, 0.784], [px * 0.8, px * 0.8, 0.012]);
  },
  Crying(k) {
    for (const s of sides) {
      bend(k, ink, [[s * 0.1, 0.13, 0.7], [s * 0.22, 0.05, 0.71], [s * 0.36, 0.13, 0.64]], 0.035, 0.03);
      k.block(0x5ad1ff, [s * 0.24, -0.2, 0.7], [0.15, 0.46, 0.06], 0.03);
      k.oval(0x5ad1ff, [s * 0.25, -0.44, 0.66], [0.13, 0.09, 0.11]);
    }
    k.oval(ink, [0, -0.2, 0.7], [0.12, 0.13, 0.05]);
    k.oval(0xff5f86, [0, -0.26, 0.735], [0.07, 0.05, 0.03]);
  },
  'Side Eye'(k) {
    for (const s of sides) {
      k.oval(white, [s * 0.25, 0.02, 0.69], [0.2, 0.13, 0.08]);
      k.oval(ink, [s * 0.25 + 0.1, 0.02, 0.75], [0.08, 0.09, 0.03]);
    }
    k.block(ink, [-0.25, 0.14, 0.74], [0.4, 0.06, 0.07], 0.02);
    bend(k, ink, [[0.08, 0.2, 0.74], [0.26, 0.28, 0.72], [0.44, 0.2, 0.62]], 0.035, 0.03);
    k.block(ink, [0.05, -0.24, 0.7], [0.24, 0.045, 0.05], 0.015);
  },
  Chad(k) {
    const skin = 0xe3ab7d;
    k.block(skin, [0, -0.4, 0.52], [0.92, 0.32, 0.46], 0.1);
    for (const s of sides) k.block(skin, [s * 0.13, -0.5, 0.72], [0.24, 0.2, 0.16], 0.07);
    k.block(0x8a4a35, [0.03, -0.31, 0.76], [0.34, 0.04, 0.03], 0.012);
    for (const s of sides) k.block(ink, [s * 0.25, 0.12, 0.72], [0.36, 0.085, 0.08], 0.02);
    for (const s of sides) k.block(white, [s * 0.25, 0.04, 0.71], [0.22, 0.05, 0.05], 0.015);
  },
  Cheetah(k) {
    for (const s of sides) {
      k.oval(0xffe9c4, [s * 0.13, -0.2, 0.7], [0.17, 0.13, 0.12]);
      k.oval(0xb6ff5a, [s * 0.25, 0.09, 0.7], [0.12, 0.1, 0.05]);
      k.oval(ink, [s * 0.25, 0.09, 0.745], [0.035, 0.085, 0.02]);
      bend(k, 0xffa928, [[s * 0.12, 0.02, 0.73], [s * 0.2, -0.12, 0.76], [s * 0.34, -0.26, 0.66]], 0.035, 0.03); // tear marks
      for (const y of [-0.17, -0.24]) k.tube(white, [s * 0.24, y, 0.78], [s * 0.6, y * 1.25 + 0.04, 0.68], 0.012, 0.006, 5);
    }
    k.oval(ink, [0, -0.09, 0.8], [0.085, 0.06, 0.05]);
  },
  Pig(k) {
    k.tube(0xff9dbd, [0, -0.03, 0.62], [0, -0.03, 0.86], 0.24, 0.22, 20);
    for (const s of sides) k.oval(0xb84a70, [s * 0.08, -0.03, 0.862], [0.045, 0.07, 0.02]);
  },
  Tongue(k) {
    k.block(ink, [0, -0.13, 0.7], [0.56, 0.16, 0.08], 0.06);
    k.block(0xff5f86, [0, -0.32, 0.77], [0.26, 0.42, 0.07], 0.035, -0.2);
    k.block(0xd43d66, [0, -0.3, 0.806], [0.025, 0.3, 0.02], 0, -0.2);
    for (const s of sides) k.oval(white, [s * 0.2, 0.12, 0.7], [0.13, 0.15 - s * 0.04, 0.05]);
    for (const s of sides) k.oval(ink, [s * 0.2, 0.12, 0.745], [0.05, 0.06, 0.02]);
  },
};

// ---------- a little flag on a pole at the back, much smaller than a team flag ----------

const W = 0.9, H = 0.6, AT = [1.16, 2.35, -1.62];
const POLE = AT[0] - W / 2;
// Layers get thicker toward the front so both sides show the same picture
const panel = ({ block }, color, x, y, w, h, layer = 0) => block(color, [AT[0] + x, AT[1] + y, AT[2]], [w, h, 0.03 + layer * 0.012]);
const stamp = (k, color, outline, layer, x = 0, y = 0) => plate(k, color, outline, 0.03 + layer * 0.012, [AT[0] + x, AT[1] + y, AT[2]]);
const flown = (draw) => (k, c) => {
  k.tube(steel, [POLE, 0.7, AT[2]], [POLE, AT[1] + H / 2 + 0.08, AT[2]], 0.032);
  k.oval(gold, [POLE, AT[1] + H / 2 + 0.11, AT[2]], [0.06, 0.06, 0.06]);
  draw(k, c);
};
const rows = (...colors) => (k) => colors.forEach((c, i) => panel(k, c, 0, H / 2 - (H / colors.length) * (i + 0.5), W, H / colors.length));
const columns = (...colors) => (k) => colors.forEach((c, i) => panel(k, c, -W / 2 + (W / colors.length) * (i + 0.5), 0, W / colors.length, H));
const smile = (k, from = 1.15, to = 1.85, r = 0.15) => {
  for (let i = 0; i < 9; i++) { const a = Math.PI * (from + ((to - from) * i) / 8); stamp(k, ink, circle(0.022, 7), 3, Math.cos(a) * r, Math.sin(a) * r); }
};
const emoji = (draw) => flown((k, c) => {
  panel(k, white, 0, 0, W, H);
  stamp(k, yellow, circle(0.25), 2);
  draw(k, c);
});
export const flags = {
  None: none,
  Smiley: emoji((k) => { for (const s of sides) stamp(k, ink, circle(0.035, 12), 3, s * 0.09, 0.07); smile(k); }),
  Cool: emoji((k) => { panel(k, ink, 0, 0.1, 0.44, 0.03, 3); for (const s of sides) panel(k, ink, s * 0.105, 0.055, 0.17, 0.1, 3); smile(k, 1.25, 1.9, 0.13); }),
  Silly: emoji((k) => {
    stamp(k, white, circle(0.075, 14), 3, -0.09, 0.08); stamp(k, ink, circle(0.035, 10), 4, -0.08, 0.07);
    panel(k, ink, 0.1, 0.07, 0.11, 0.025, 3);
    panel(k, ink, 0, -0.07, 0.24, 0.035, 3); panel(k, 0xff5f86, 0.05, -0.13, 0.1, 0.12, 4);
  }),
  Skull: flown((k) => {
    panel(k, ink, 0, 0, W, H);
    for (const s of sides) plate(k, white, [[-0.3, -0.03], [0.3, -0.03], [0.3, 0.03], [-0.3, 0.03]], 0.054, [AT[0], AT[1] - 0.12, AT[2]], [0, 0, s * 0.42]);
    stamp(k, white, circle(0.16), 3, 0, 0.06); panel(k, white, 0, -0.08, 0.17, 0.13, 3);
    for (const s of sides) stamp(k, ink, circle(0.042, 12), 4, s * 0.063, 0.05);
  }),
  Heart: flown((k) => { panel(k, white, 0, 0, W, H); stamp(k, pink, heart(0.0145), 2); }),
  Checkered: flown((k) => { for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) panel(k, (i + j) % 2 ? ink : white, -W / 2 + 0.15 * (i + 0.5), -H / 2 + 0.15 * (j + 0.5), 0.15, 0.15); }),
  India: flown((k) => {
    rows(0xff9933, 0xffffff, 0x138808)(k);
    stamp(k, 0x0a2a88, circle(0.085), 1); stamp(k, 0xffffff, circle(0.066), 2);
    for (let i = 0; i < 6; i++) plate(k, 0x0a2a88, [[-0.075, -0.005], [0.075, -0.005], [0.075, 0.005], [-0.075, 0.005]], 0.066, AT, [0, 0, (i * Math.PI) / 6]);
  }),
  USA: flown((k) => {
    rows(0xb22234, 0xffffff, 0xb22234, 0xffffff, 0xb22234, 0xffffff, 0xb22234)(k);
    panel(k, 0x3c3b6e, -0.25, 0.128, 0.4, 0.343, 1);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) stamp(k, 0xffffff, star(0.045, 0.018), 2, -0.37 + i * 0.12, 0.23 - j * 0.1);
  }),
  Brazil: flown((k) => {
    panel(k, 0x009c3b, 0, 0, W, H);
    stamp(k, 0xffdf00, [[-0.38, 0], [0, -0.24], [0.38, 0], [0, 0.24]], 1);
    stamp(k, 0x002776, circle(0.12), 2); panel(k, 0xffffff, 0, 0.01, 0.23, 0.028, 3);
  }),
  Pride: flown(rows(...rainbow)),
  Progress: flown((k) => {
    rows(...rainbow)(k);
    [0x111111, 0x613915, 0x74d7ee, 0xffafc8, 0xffffff].forEach((c, i) => {
      const r = 1 - i * 0.19;
      stamp(k, c, [[-W / 2, (H / 2) * r], [-W / 2, (-H / 2) * r], [-W / 2 + 0.44 * r, 0]], i + 1);
    });
  }),
  Trans: flown(rows(0x5bcefa, 0xf5a9b8, 0xffffff, 0xf5a9b8, 0x5bcefa)),
  Lesbian: flown(rows(0xd52d00, 0xff9a56, 0xffffff, 0xd362a4, 0xa30262)),
  'Gay Men': flown(rows(0x078d70, 0x98e8c1, 0xffffff, 0x7bade2, 0x3d1a78)),
  Bi: flown(rows(0xd60270, 0xd60270, 0x9b4f96, 0x0038a8, 0x0038a8)),
  Pan: flown(rows(0xff218c, 0xffd800, 0x21b1ff)),
  Ace: flown(rows(0x111111, 0xa3a3a3, 0xffffff, 0x800080)),
  'Non-binary': flown(rows(0xfcf434, 0xffffff, 0x9c59d1, 0x2c2c2c)),
  Stonks: flown((k) => {
    panel(k, 0x123a7a, 0, 0, W, H);
    for (const [i, h] of [0.1, 0.17, 0.13, 0.26].entries()) panel(k, 0x4c86d8, -0.3 + i * 0.17, -H / 2 + h / 2 + 0.03, 0.1, h, 1);
    const line = [[-0.38, -0.12], [-0.2, 0.02], [-0.06, -0.06], [0.24, 0.17]], t = 0.028;
    for (let i = 0; i < 3; i++) {
      const [x, y] = line[i], [u, v] = line[i + 1];
      stamp(k, orange, [[x, y - t], [u, v - t], [u, v + t], [x, y + t]], 3);
    }
    stamp(k, orange, [[0.38, 0.26], [0.14, 0.23], [0.29, 0.05]], 3);
  }),
  'Red Flag': flown((k) => panel(k, 0xe01020, 0, 0, W, H)),
  Bruh: emoji((k) => { for (const s of sides) { panel(k, ink, s * 0.1, 0.09, 0.12, 0.028, 3); stamp(k, ink, circle(0.03, 12), 3, s * 0.1, 0.05); } panel(k, ink, 0, -0.09, 0.2, 0.03, 3); }),
  Japan: flown((k) => { panel(k, 0xffffff, 0, 0, W, H); stamp(k, 0xbc002d, circle(0.18), 1); }),
  France: flown(columns(0x0055a4, 0xffffff, 0xef4135)),
  Germany: flown(rows(0x111111, 0xdd0000, 0xffce00)),
  Italy: flown(columns(0x009246, 0xffffff, 0xce2b37)),
  Nigeria: flown(columns(0x008751, 0xffffff, 0x008751)),
  Sweden: flown((k) => { panel(k, 0x006aa7, 0, 0, W, H); panel(k, 0xfecc00, -0.13, 0, 0.12, H, 1); panel(k, 0xfecc00, 0, 0, W, 0.12, 1); }),
};
