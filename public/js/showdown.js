import * as THREE from 'three';
import { W, FLAG_HEIGHT, DECK_HEIGHT, APRON_JOIN } from '../../shared/showdown.js';
import { topAt } from '../../shared/surfaces.js';
import { arenaMaterial } from './arena-lighting.js';

const gold = 0xffe75e,
  violet = 0x7a27c2,
  plum = 0x4d1a80,
  purple = 0xa04be2,
  lilac = 0xd9a8ff;
const teams = [
  { main: 0xf0483c, light: 0xffa587, dark: 0xb9242f, trim: 0xfff0d8, deck: 0xf76a52 },
  { main: 0x0aa5f0, light: 0x80dfff, dark: 0x0a6cc4, trim: 0xe2fdff, deck: 0x34c6fa },
];
const signs = [-1, 1];
const UP = [0, 1, 0],
  DOWN = [0, -1, 0];
const lerp = (a, b, f) => a.map((v, i) => v + (b[i] - v) * f);
const circle = (x, z, r, t, y) => [x + r * Math.cos(t), y, z + r * Math.sin(t)];
const unit = (v) => {
  const d = Math.hypot(...v) || 1;
  return v.map((n) => n / d);
};

// Triangles with explicit normals. Winding follows the normal, so every solid
// can use single-sided rendering and cast clean shadows.
function builder() {
  const xyz = [],
    nrm = [],
    rgb = [],
    color = new THREE.Color();
  function face(points, tint, normal) {
    const at = (i) => (Array.isArray(normal[0]) ? normal[i] : normal);
    color.setHex(tint);
    for (let j = 2; j < points.length; j++) {
      const [a, b, c] = [points[0], points[j - 1], points[j]];
      const u = b.map((v, i) => v - a[i]),
        v = c.map((n, i) => n - a[i]);
      const g = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      if (Math.hypot(...g) < 1e-7) continue;
      const n = at(0),
        order = g[0] * n[0] + g[1] * n[1] + g[2] * n[2] < 0 ? [0, j, j - 1] : [0, j - 1, j];
      for (const i of order) {
        xyz.push(...points[i]);
        nrm.push(...at(i));
        rgb.push(color.r, color.g, color.b);
      }
    }
  }
  function geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(rgb, 3));
    return g;
  }
  return { face, geometry };
}

const joinVertex = ([x]) => Math.abs(Math.abs(x) - APRON_JOIN * W) < 1e-5;

// Offset an outline inward. The flag apron is cut in two at the start of its
// incline, and offsets there slide along the cut so both halves still meet.
function inset(p, r) {
  const path = p.points.map(([x, z], i) => {
    const a = p.edges.at(i - 1),
      b = p.edges[i];
    const d = r / (1 + a.nx * b.nx + a.nz * b.nz);
    return [x + (a.nx + b.nx) * d, z + (a.nz + b.nz) * d];
  });
  if (p.kind !== 'apron' || !r) return path;
  return path.map(([x, z], i) => {
    if (!joinVertex(p.points[i])) return [x, z];
    const [X, Z] = path.at(joinVertex(p.points.at(i - 1)) ? (i + 1) % path.length : i - 1);
    const seam = p.points[i][0];
    return [seam, z + ((Z - z) * (seam - x)) / (X - x)];
  });
}

// Outward normals at both ends of edge i. Rounded corners shade smoothly, long
// panels stay flat because neighbors are weighted by length.
function edgeNormals(p) {
  const n = p.points.length;
  const len = p.points.map(([x, z], i) => {
    const [a, b] = p.points[(i + 1) % n];
    return Math.hypot(a - x, b - z);
  });
  const corner = (i, own) => {
    const a = p.edges.at(i - 1),
      b = p.edges[i],
      e = p.edges[own];
    if (a.nx * b.nx + a.nz * b.nz < 0.7) return [-e.nx, 0, -e.nz];
    const u = len.at(i - 1) ** 2,
      v = len[i] ** 2;
    return unit([-(a.nx * u + b.nx * v), 0, -(a.nz * u + b.nz * v)]);
  };
  return p.points.map((_, i) => [corner(i, i), corner((i + 1) % n, i)]);
}

function drawSolid(solid, paint, p) {
  const team = teams[Number(p.x0 > 0)],
    kind = p.kind;
  const trim = ['apron', 'wing', 'fin'].includes(kind);
  const top = trim
    ? team.light
    : ({
        court: 0xffb653,
        deck: team.deck,
        bank: team.main,
        pillar: team.dark,
        post: lilac,
        tower: 0xb96cf2,
        block: 0xb873f7,
        baffle: 0xb873f7,
        hub: 0xb76af3,
      }[kind] ?? 0x9f4de0);
  const side = trim
    ? team.main
    : ({ court: 0xee6a2c, deck: team.main, bank: team.dark, tower: purple, block: violet, baffle: violet }[kind] ??
      violet);
  const bands = {
    pillar: [
      [0.04, plum],
      [0.2, team.dark],
      [0.5, team.main],
      [0.8, team.deck],
      [0.815, team.trim],
      [0.865, violet],
      [0.88, team.trim],
      [1, team.dark],
    ],
    tower: [
      [0.07, plum],
      [0.35, purple],
      [0.39, lilac],
      [0.67, violet],
      [0.71, lilac],
      [1, purple],
    ],
    post: [
      [0.7, plum],
      [0.8, 0xfff2d6],
      [1, violet],
    ],
    court: [
      [0.12, 0x8f2f33],
      [0.62, 0xd9542b],
      [1, side],
    ],
  }[kind] ?? [
    [0.1, trim ? team.dark : plum],
    [1, side],
  ];
  // Layers climb the side, round over the lip, then step in across the top.
  const bevel = { pillar: 0.5, tower: 0.55, baffle: 0.45, block: 0.4, post: 0.3, wing: 0.26, fin: 0.26, apron: 0.26 }[
    kind
  ];
  const h = p.top - p.bottom,
    layers = [{ r: 0, f: 0, d: 0, up: 0 }];
  const limit = 1 - (bevel ?? 0) / h;
  for (const [f, c] of bands) layers.push({ r: 0, f: Math.min(f, limit), d: 0, up: 0, c });
  if (bevel) {
    layers.at(-1).f = 1;
    layers.at(-1).d = bevel;
    const lip = trim ? team.light : kind === 'pillar' ? team.main : lilac;
    for (let i = 1; i <= 4; i++) {
      const a = (i * Math.PI) / 8;
      layers.push({ r: bevel * (1 - Math.cos(a)), f: 1, d: bevel * (1 - Math.sin(a)), up: a, c: lip });
    }
  }
  if (trim)
    for (const [r, c] of [
      [0.5, team.light],
      [1.05, team.trim],
    ])
      layers.push({ r, f: 1, d: 0, up: Math.PI / 2, c });
  const normals = edgeNormals(p);
  const rings = layers.map(({ r, f, d }) =>
    inset(p, r).map(([x, z]) => [x, p.bottom + (topAt(p, x, z) - p.bottom) * f - d, z]),
  );
  const count = p.points.length;
  const slope = topNormal(p);
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    if (kind === 'apron' && joinVertex(p.points[i]) && joinVertex(p.points[j])) continue;
    const tilt = (n, a) => (a > 1.57 ? slope : [n[0] * Math.cos(a), Math.sin(a), n[2] * Math.cos(a)]);
    for (let k = 1; k < layers.length; k++) {
      const [A, B] = normals[i],
        lo = layers[k - 1].up,
        hi = layers[k].up;
      face4(solid, [rings[k - 1][i], rings[k - 1][j], rings[k][j], rings[k][i]], layers[k].c, [
        tilt(A, lo),
        tilt(B, lo),
        tilt(B, hi),
        tilt(A, hi),
      ]);
    }
    wallPaint(paint, p, i, team, bevel ?? 0);
  }
  solid.face(rings.at(-1), top, slope);
  solid.face(
    rings[0],
    kind === 'court' ? 0x7d2a3a : plum,
    DOWN,
  );
  if (trim) band(paint, p, -1.02, -0.5, gold, p.bottom + 0.03);
  if (kind === 'pillar') {
    // Protective collar at kart height
    const ring = [
      [-0.58, 0],
      [-0.58, 1.5],
      [-0.3, 1.8],
      [0, 1.8],
    ].map(([r, y]) => inset(p, r).map(([x, z]) => [x, p.bottom + y, z]));
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % count,
        [A, B] = normals[i];
      [0, 0.75, 1.5].forEach((a, k) => {
        const n = ([x, , z]) => [x * Math.cos(a), Math.sin(a), z * Math.cos(a)];
        solid.face([ring[k][i], ring[k][j], ring[k + 1][j], ring[k + 1][i]], k ? lilac : violet, [
          n(A),
          n(B),
          n(B),
          n(A),
        ]);
      });
    }
  }
}
const face4 = (b, points, tint, normal) => b.face(points, tint, normal);

function topNormal(p) {
  if (!p.ramp) return UP;
  const { axis, y0, y1 } = p.ramp;
  const g = (y1 - y0) / (axis === 'x' ? p.x1 - p.x0 : p.z1 - p.z0);
  return unit(axis === 'x' ? [-g, 1, 0] : [0, 1, -g]);
}

function band(paint, p, r, R, tint, y) {
  const inner = inset(p, r),
    outer = inset(p, R);
  inner.forEach(([x, z], i) => {
    if (p.kind === 'apron' && joinVertex(p.points[i]) && joinVertex(p.points.at(i - 1))) return;
    const [X, Z] = inner.at(i - 1),
      [a, b] = outer[i],
      [c, d] = outer.at(i - 1);
    paint.face(
      [
        [X, y, Z],
        [x, y, z],
        [a, y, b],
        [c, y, d],
      ],
      tint,
      UP,
    );
  });
}

// Checkers and hazard stripes sit inside a panel and never cross its trim.
function wallPaint(paint, p, i, team, bevel) {
  const a = p.points[i],
    b = p.points[(i + 1) % p.points.length],
    edge = p.edges[i];
  const h = p.top - p.bottom,
    length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const normal = [-edge.nx, 0, -edge.nz];
  const point = (u, v) => {
    const [x, z] = lerp(a, b, u / length);
    return [x - edge.nx * 0.03, p.bottom + (v * (topAt(p, x, z) - p.bottom)) / h, z - edge.nz * 0.03];
  };
  if (p.kind === 'apron' && length > 8) {
    const lo = h * 0.14,
      size = (h - bevel - 0.25 - lo) / 2,
      n = Math.round(length / size),
      w = length / n;
    for (let j = 0; j < 2; j++)
      for (let k = j; k < n; k += 2) {
        const x = k * w,
          y = lo + j * size;
        paint.face([point(x, y), point(x + w, y), point(x + w, y + size), point(x, y + size)], team.light, normal);
      }
  }
  if ((p.kind === 'baffle' || p.kind === 'block') && length > 5) {
    const l = 0.7,
      r = length - 0.7,
      lo = h * 0.1 + 0.45,
      hi = h - bevel - 0.55;
    for (let u = l - (hi - lo); u < r; u += 4) {
      let poly = [
        [l, lo],
        [r, lo],
        [r, hi],
        [l, hi],
      ];
      for (const [limit, s] of [
        [u, 1],
        [u + 1.9, -1],
      ]) {
        const dist = ([x, y]) => (x - y + lo - limit) * s,
          next = [];
        poly.forEach((q, k) => {
          const o = poly.at(k - 1),
            da = dist(o),
            db = dist(q);
          if (da < 0 !== db < 0) next.push(lerp(o, q, da / (da - db)));
          if (db >= 0) next.push(q);
        });
        poly = next;
      }
      if (poly.length > 2)
        paint.face(
          poly.map(([x, y]) => point(x, y)),
          lilac,
          normal,
        );
    }
  }
}

// Join rails that share an endpoint, so corners are mitred once.
export function railChains(walls) {
  const key = (v) => v.map((n) => n.toFixed(2)).join();
  const pending = walls.filter((w) => w.line).map((w) => w.line),
    chains = [];
  while (pending.length) {
    const chain = [...pending.pop()];
    for (let grew = true; grew; ) {
      grew = false;
      for (let i = 0; i < pending.length; i++) {
        const [a, b] = pending[i];
        if (key(a) === key(chain.at(-1))) chain.push(b);
        else if (key(b) === key(chain.at(-1))) chain.push(a);
        else if (key(b) === key(chain[0])) chain.unshift(a);
        else if (key(a) === key(chain[0])) chain.unshift(b);
        else continue;
        pending.splice(i--, 1);
        grew = true;
      }
    }
    chains.push(chain);
  }
  return chains;
}

function drawRail(solid, chain) {
  const w = 0.43 * W,
    depth = 1.6 * W,
    r = 0.42;
  // Half profile from the footing to the crown: offset, height, angle, color
  const half = [
    [w, -depth, 0],
    [w, -depth * 0.72, 0, plum],
    [w, -1.62, 0, violet],
    [w, -1.3, 0, lilac],
    [w, -r, 0, violet],
  ];
  for (let i = 1; i <= 4; i++) {
    const a = (i * Math.PI) / 8;
    half.push([w - r + r * Math.cos(a), -r + r * Math.sin(a), a, purple]);
  }
  const dirs = chain.slice(1).map(([x, , z], i) => unit([x - chain[i][0], z - chain[i][2]]));
  const across = chain.map((_, i) => {
    const [a, b] = [dirs[Math.max(0, i - 1)], dirs[Math.min(i, dirs.length - 1)]];
    const d = 1 / (1 + a[0] * b[0] + a[1] * b[1]);
    return [-(a[1] + b[1]) * d, (a[0] + b[0]) * d];
  });
  const at = (i, u, v) => [chain[i][0] + across[i][0] * u, chain[i][1] + v, chain[i][2] + across[i][1] * u];
  dirs.forEach(([dx, dz], i) => {
    for (const s of signs)
      for (let k = 1; k < half.length; k++) {
        const [u, v, a] = half[k - 1],
          [U, V, A, tint] = half[k];
        const n = (t) => [-dz * s * Math.cos(t), Math.sin(t), dx * s * Math.cos(t)];
        solid.face([at(i, u * s, v), at(i + 1, u * s, v), at(i + 1, U * s, V), at(i, U * s, V)], tint, [
          n(a),
          n(a),
          n(A),
          n(A),
        ]);
      }
    const crown = w - r;
    solid.face([at(i, crown, 0), at(i + 1, crown, 0), at(i + 1, -crown, 0), at(i, -crown, 0)], 0xb874f2, UP);
    solid.face([at(i, w, -depth), at(i + 1, w, -depth), at(i + 1, -w, -depth), at(i, -w, -depth)], plum, DOWN);
  });
  for (const [i, s] of [
    [0, -1],
    [chain.length - 1, 1],
  ]) {
    const [dx, dz] = dirs.at(i ? -1 : 0);
    const outline = [...half.map(([u, v]) => at(i, u, v)), ...half.map(([u, v]) => at(i, -u, v)).reverse()];
    solid.face(outline, violet, [dx * s, 0, dz * s]);
  }
}

// Square tube between two pillar faces, with pennants below it.
function drawGantry(solid, paint, a, b, y, team) {
  const [dx, dz] = unit([b[0] - a[0], b[1] - a[1]]),
    cut = 2.26 * W;
  const start = [a[0] + dx * cut, a[1] + dz * cut],
    length = Math.hypot(b[0] - a[0], b[1] - a[1]) - 2 * cut;
  const pt = (u, v, h) => [start[0] + dx * u - dz * v, y + h, start[1] + dz * u + dx * v];
  const r = 0.42;
  const box = [
    [-r, -r],
    [r, -r],
    [r, r],
    [-r, r],
  ];
  box.forEach(([v, h], i) => {
    const [V, H] = box[(i + 1) % 4],
      m = [(v + V) / (2 * r), (h + H) / (2 * r)];
    solid.face([pt(0, v, h), pt(length, v, h), pt(length, V, H), pt(0, V, H)], i === 2 ? purple : violet, [
      -dz * m[0],
      m[1],
      dx * m[0],
    ]);
  });
  const n = Math.max(1, Math.floor(length / 1.9)),
    pitch = length / n;
  for (let i = 0; i < n; i++)
    for (const s of signs)
      paint.face(
        [pt(pitch * (i + 0.14), s * 0.02, -r), pt(pitch * (i + 0.86), s * 0.02, -r), pt(pitch * (i + 0.5), s * 0.02, -r - 1.7)],
        i % 2 ? team.trim : team.main,
        [-dz * s, 0, dx * s],
      );
}

function drawGroundPaint(paint, platforms) {
  // Mitred line on the floor, in tire spans
  function line(points, width, tint, y) {
    const dirs = points.slice(1).map(([x, z], i) => unit([x - points[i][0], z - points[i][1]]));
    const edge = (i, s) => {
      const a = dirs[Math.max(0, i - 1)],
        b = dirs[Math.min(i, dirs.length - 1)];
      const d = (s * width) / 2 / (1 + a[0] * b[0] + a[1] * b[1]);
      return [(points[i][0] - (a[1] + b[1]) * d) * W, y, (points[i][1] + (a[0] + b[0]) * d) * W];
    };
    dirs.forEach((_, i) => paint.face([edge(i, 1), edge(i + 1, 1), edge(i + 1, -1), edge(i, -1)], tint, UP));
  }
  function ring(x, z, y, r, R, n, tint) {
    for (let i = 0; i < n; i++) {
      const c = tint(i);
      if (c === null) continue;
      const a = (i * 2 * Math.PI) / n,
        b = ((i + 1) * 2 * Math.PI) / n;
      paint.face([circle(x, z, r, a, y), circle(x, z, R, a, y), circle(x, z, R, b, y), circle(x, z, r, b, y)], c, UP);
    }
  }
  const lift = 0.035,
    flagY = FLAG_HEIGHT * W + lift,
    deckY = DECK_HEIGHT * W + lift,
    bridgeY = 3 * W + lift;

  // Chevrons on the slopes, inset from both edges
  for (const p of platforms) {
    if (!['ramp', 'bank', 'access', 'bridge'].includes(p.kind)) continue;
    const alongX = p.kind === 'ramp' || p.kind === 'bridge',
      bridge = p.kind === 'bridge';
    let [x, X, z, Z] = alongX ? [p.x0, p.x1, p.z0, p.z1] : [p.z0, p.z1, p.x0, p.x1];
    const margin = (bridge ? 1.35 : p.kind === 'access' ? 0.9 : 0.7) * W;
    z += margin;
    Z -= margin;
    x += 0.5 * W;
    X -= 0.5 * W;
    const count = bridge ? 18 : 5,
      pitch = (X - x) / count,
      mid = (z + Z) / 2;
    // Point toward the middle of the arena on ramps and bridges alike
    const lean = bridge ? 0 : pitch * (x + X > 0 ? -1 : 1);
    const pt = (u, v) => {
      const [a, b] = alongX ? [u, v] : [v, u];
      return [a, topAt(p, a, b) + lift, b];
    };
    for (let j = 0; j < count; j += 2)
      for (const outer of [z, Z]) {
        const u = x + pitch * j + (lean < 0 ? pitch : 0),
          clampU = (n) => Math.min(X, Math.max(x, n));
        paint.face(
          [
            pt(clampU(u), outer),
            pt(clampU(u + pitch), outer),
            pt(clampU(u + pitch + lean), mid),
            pt(clampU(u + lean), mid),
          ],
          p.kind === 'bank' ? teams[Number(p.x0 > 0)].deck : 0xc57af7,
          topNormal(p),
        );
      }
  }

  ring(0, 0, bridgeY, 2.35 * W, 2.6 * W, 64, () => lilac);
  ring(0, 0, bridgeY, 1.5 * W, 2.1 * W, 24, (i) => (i % 2 ? lilac : null));
  for (const s of signs) {
    const team = teams[Number(s > 0)],
      fx = s * 55 * W;
    ring(fx, 0, flagY, 6.6, 6.95, 72, () => team.trim);
    ring(fx, 0, flagY, 6.95, 8.65, 72, (i) => (Math.floor(i / 3) % 2 ? violet : 0xffffff));
    ring(fx, 0, flagY, 8.65, 9, 72, () => team.trim);
    // A cross marks the scoring zone even when the flag is away.
    line([[55 * s - 1.25, 0], [55 * s + 1.25, 0]], 0.58, team.trim, flagY);
    line([[55 * s, -1.25], [55 * s, 1.25]], 0.58, team.trim, flagY);
    for (const d of signs) {
      const poly = (points, y, tint) =>
        paint.face(
          points.map(([x, z]) => [x * s * W, y, z * d * W]),
          tint,
          UP,
        );
      const track = (points, width, tint = gold, y = lift) =>
        line(
          points.map(([x, z]) => [x * s, z * d]),
          width,
          tint,
          y,
        );
      // Half a chevron. Its mirror image completes the shape.
      const chevron = (x, z, y, tint, half = 4.2, side = 1) =>
        poly(
          [
            [x, z],
            [x + 1.9, z],
            [x + 1.9 + half * 0.5, z + side * half],
            [x + half * 0.5, z + side * half],
          ],
          y,
          tint,
        );
      track(
        [
          [14.2, 22.1],
          [24.8, 22.1],
          [47.8, 33.05],
          [49.2, 33.05],
        ],
        0.28,
      );
      track(
        [
          [62.8, 33.05],
          [64.9, 33.05],
          [79.2, 29.25],
        ],
        0.28,
      );
      for (let x = 13; x < 48; x += 3) track([[x, 44.85], [x + 1.7, 44.85]], 0.24, 0xffeafa, bridgeY);
      for (let x = 13; x < 60; x += 3) track([[x, 50.15], [x + 1.7, 50.15]], 0.24, 0xffeafa, bridgeY);
      // Neck arrows lead out to the bridge
      for (const z of [27, 29.4, 31.8])
        poly(
          [
            [0, z + 1.5],
            [2.8, z],
            [2.8, z + 1],
            [0, z + 2.5],
          ],
          bridgeY,
          0xc689f6,
        );
      // Checker strip along the full top of each home bank.
      for (let i = 0; i < 15; i++) for (let j = 0; j < 2; j++) {
        const u = 65 + i, v = 16 + j;
        poly([[u,v],[u+1,v],[u+1,v+1],[u,v+1]], deckY, (i+j)%2 ? violet : 0xffffff);
      }
      track([[14.5, 14.65], [25, 14.65]], 0.3);
      // Checkered thresholds fill only the openings between columns
      for (const [z, n] of [
        [0, 3],
        [7.6, 6],
      ])
        for (let i = 0; i < n; i++)
          for (let j = 0; j < 2; j++) {
            const x = 65.4 + j * 0.8,
              v = z + i * 0.8;
            poly(
              [
                [x, v],
                [x + 0.8, v],
                [x + 0.8, v + 0.8],
                [x, v + 0.8],
              ],
              deckY,
              (i + j) % 2 ? violet : 0xffffff,
            );
          }
      for (const x of [71, 74.4, 77.8]) chevron(x, 0, deckY, team.light, 3.6);
      // Ladder cut between the triangular barriers
      const o = 1.15;
      for (const q of [-o, o])
        track(
          [
            [46.6 + q, 4.2 - q],
            [61.6 + q, 19.2 - q],
          ],
          0.26,
        );
      for (let i = 1; i < 16; i++) {
        const t = (15 * i) / 16,
          e = o - 0.2;
        track(
          [
            [46.6 - e + t, 4.2 + e + t],
            [46.6 + e + t, 4.2 - e + t],
          ],
          0.42,
        );
      }
      for (const x of [28.4, 32.2, 36]) for (const side of signs) chevron(x, 8, lift, gold, 3.8, side);

      // Lightning crest, scaled to clear the wing trim and the outer rail
      const k = 0.85,
        cx = 56 * s * W,
        cz = 27.7 * d * W;
      const crest = (x, z) => [56 + x * k, 27.7 + z * k];
      ring(cx, cz, lift, 6.3 * k * W, 6.55 * k * W, 96, () => gold);
      ring(cx, cz, lift, 5.35 * k * W, 5.6 * k * W, 96, () => gold);
      for (let row = 0; row < 2; row++)
        ring(cx, cz, lift, (5.65 + row * 0.3) * k * W, (5.95 + row * 0.3) * k * W, 64, (i) => ((i + row) % 2 ? gold : null));
      // One outline, split into convex pieces that share edges
      for (const part of [
        [
          [-4, 0.8],
          [0.9, -2.3],
          [0.2, 0.1],
          [-1, 0.9],
        ],
        [
          [0.2, 0.1],
          [4, -0.8],
          [-0.9, 2.3],
          [-1, 0.9],
        ],
      ])
        poly(
          part.map(([x, z]) => crest(x, z)),
          lift,
          gold,
        );
      for (let i = 0; i < 3; i++)
        for (const h of signs)
          track([crest(-2 + i * 1.4, h * 3.9), crest(-1 + i * 1.4, h * 3.1)], 0.36);
    }
  }
}

export const MESAS = Array.from({ length: 14 }, (_, i) => {
  const a = (2 * Math.PI * i) / 14;
  return { x: 348 * Math.cos(a), z: 302 * Math.sin(a), r: 32 + 10 * Math.cos(i * 3), peak: 30 + 30 * Math.sin(i * 2) };
});

// Eroded striped towers beyond the perimeter, with rounded snow caps
function buildMesas() {
  const b = builder(),
    n = 40;
  MESAS.forEach(({ x, z, r, peak }, id) => {
    const rows = [];
    for (let i = 0; i <= 9; i++) {
      const y = peak - 118 + i * 13,
        tint = i % 2 ? 0xff9a5c : 0xf0644c;
      const flare = 1.16 - 0.018 * i;
      rows.push([flare * 0.97, y, tint], [flare, y + 2, tint], [flare * 0.985, y + 11, tint], [flare * 0.95, y + 13, tint]);
    }
    const edge = rows.at(-1)[0];
    for (let i = 0; i <= 8; i++) {
      const a = (i * Math.PI) / 16;
      rows.push([edge * 1.04 * Math.cos(a), peak + 12 + 11 * Math.sin(a), 0xfff6f0]);
    }
    const point = ([k, y], j) => {
      const a = (j * 2 * Math.PI) / n;
      const wobble = 1 + 0.035 * Math.sin(a * 3 + id) + 0.02 * Math.sin(a * 7 + id * 2);
      return circle(x, z, r * k * wobble, a, y);
    };
    for (let i = 1; i < rows.length; i++) {
      const [k, y] = rows[i - 1],
        [K, Y, tint] = rows[i];
      const run = Y - y,
        rise = (k - K) * r;
      if (Math.hypot(run, rise) < 0.01) continue;
      const normal = (j) => {
        const a = (j * 2 * Math.PI) / n;
        return unit([Math.cos(a) * run, rise, Math.sin(a) * run]);
      };
      for (let j = 0; j < n; j++)
        b.face([point(rows[i - 1], j), point(rows[i - 1], j + 1), point(rows[i], j + 1), point(rows[i], j)], tint, [
          normal(j),
          normal(j + 1),
          normal(j + 1),
          normal(j),
        ]);
    }
  });
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, envMapIntensity: 0.5, transparent: true });
  // Dissolve the bases into the cloud sea instead of ending on a hard line
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vHeight;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHeight = position.y;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vHeight;')
      .replace(
        '#include <opaque_fragment>',
        'diffuseColor.a = smoothstep( -46.0, -16.0, vHeight );\n#include <opaque_fragment>',
      );
  };
  const mesh = new THREE.Mesh(b.geometry(), mat);
  mesh.name = 'Mesas';
  mesh.renderOrder = -0.5; // behind smoke, shields and flag beams
  return mesh;
}

export function buildShowdown(scene, platforms, walls) {
  const solid = builder(),
    overhead = builder(),
    paint = builder();
  for (const p of [...platforms, ...walls]) if (!p.line) drawSolid(solid, paint, p);
  for (const chain of railChains(walls)) drawRail(solid, chain);
  for (const s of signs) {
    const at = (x, z) => [x * s * W, z * W],
      team = teams[Number(s > 0)],
      y = 11.6 * W;
    for (const [a, b] of [
      [at(68, -15), at(68, -5)],
      [at(68, -5), at(68, 5)],
      [at(68, 5), at(68, 15)],
      [at(82, -15), at(82, 15)],
      [at(68, -15), at(82, -15)],
      [at(68, 15), at(82, 15)],
    ])
      drawGantry(overhead, paint, a, b, y, team);
  }
  drawGroundPaint(paint, platforms);

  const mesh = new THREE.Mesh(solid.geometry(), arenaMaterial());
  mesh.name = 'Showdown';
  mesh.castShadow = mesh.receiveShadow = true;
  const markings = new THREE.Mesh(
    paint.geometry(),
    arenaMaterial({ polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }),
  );
  markings.name = 'Markings';
  markings.receiveShadow = true;
  // Kept out of the returned mesh: the light bake sees the arena from above, and
  // these beams would read as floor.
  const beams = new THREE.Mesh(overhead.geometry(), mesh.material);
  beams.name = 'Gantries';
  beams.castShadow = beams.receiveShadow = true;
  scene.add(mesh, beams, markings, buildMesas());
  return mesh;
}
