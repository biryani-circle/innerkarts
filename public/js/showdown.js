import * as THREE from 'three';
import { W, FLAG_HEIGHT, DECK_HEIGHT, FLAG_X, DECK, BANK, PILLAR, PILLARS, CREST, STRIPES, NEAR_EDGE, FAR_EDGE, CLOSED_EDGE, turned } from '../../shared/showdown.js';
import { topAt } from '../../shared/surfaces.js';
import { arenaMaterial } from './arena-lighting.js';

// Measured in screenshots of the original, on surfaces in full sun. arena-lighting.js has the shadow tones.
const gold = 0xfcfd60,
  violet = 0x9327ea,
  plum = 0x6a22a4,
  purple = 0xa848f7,
  bright = 0xb965fb,
  crown = 0x9c34f2,
  lilac = 0xf9ccfd,
  magenta = 0xa812f8;
// A wall runs from main under its rounded edge to foot at the floor.
const teams = [
  { main: 0xfd6c44, foot: 0xf65f40, light: 0xfda680, top: 0xfda680, cell: 0xff9274, dark: 0xd84c30, trim: 0xfff3d8, deck: 0xfd8257, shaft: 0xfb7149, patch: 0xfda681 },
  { main: 0x24b5fb, foot: 0x2499f6, light: 0x6ddafd, top: 0x50ccfc, cell: 0x68c8fc, dark: 0x2967fa, trim: 0xcdfefe, deck: 0x24b8fb, shaft: 0x24b5fb, patch: 0x6ed9fc },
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
    const tones = [tint].flat().map((c) => color.setHex(c).toArray());
    for (let j = 2; j < points.length; j++) {
      const [a, b, c] = [points[0], points[j - 1], points[j]];
      const u = b.map((v, i) => v - a[i]),
        v = c.map((n, i) => n - a[i]);
      const g = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      if (Math.hypot(...g) < 1e-7) continue;
      // All three normals decide which way it faces. One alone can lie flat in a thin, twisted face.
      const n = [0, 1, 2].map((k) => at(0)[k] + at(j - 1)[k] + at(j)[k]),
        order = g[0] * n[0] + g[1] * n[1] + g[2] * n[2] < 0 ? [0, j, j - 1] : [0, j - 1, j];
      for (const i of order) {
        xyz.push(...points[i]);
        nrm.push(...at(i));
        rgb.push(...(tones[i] ?? tones[0]));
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

function inset(p, r) {
  return p.points.map(([x, z], i) => {
    const a = p.edges.at(i - 1),
      b = p.edges[i];
    const d = r / (1 + a.nx * b.nx + a.nz * b.nz);
    return [x + (a.nx + b.nx) * d, z + (a.nz + b.nz) * d];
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
    ? (kind === 'apron' ? team.top : team.light)
    : ({
        court: 0xfdaf55,
        deck: team.deck,
        bank: team.deck,
        pillar: team.shaft,
        post: purple,
        bollard: purple,
      }[kind] ?? (['tower', 'block', 'baffle'].includes(kind) ? bright : purple));
  const side = trim
    ? team.main
    : ({ court: 0xee7a35, deck: team.main, bank: team.main, tower: purple, baffle: purple }[kind] ?? violet);
  const foot = trim || kind === 'deck' || kind === 'bank' ? team.foot : kind === 'baffle' ? 0x9c3cee : side;
  const bands = {
    pillar: [
      [0.26, team.dark],
      [0.62, team.shaft],
      [1, team.deck],
    ],
    tower: [
      [0.3, violet],
      [0.65, 0x9e38f1],
      [1, purple],
    ],
    post: [
      [0.7, violet],
      [0.8, 0xfff2d6],
      [1, purple],
    ],
    court: [
      [0.12, 0xd2532c],
      [0.62, 0xe2662f],
      [1, side],
    ],
  }[kind] ?? [[1, side]];
  // Layers climb the side, round over the lip, then step in across the top.
  const bevel = { pillar: 1, tower: 1.3, baffle: 1.1, block: 0.8, post: 1.1, bollard: 0.4, wing: 0.85, fin: 0.8, apron: 1.1, hub: 1.2, ramp: 0.9, bridge: 0.55, access: 0.55, deck: 0.9, bank: 0.95 }[
    kind
  ];
  const h = p.top - p.bottom,
    layers = [{ r: 0, f: 0, d: 0, up: 0 }];
  // Blocks are rounded at the foot too.
  if (['tower', 'baffle', 'block', 'apron', 'wing', 'fin'].includes(kind)) {
    Object.assign(layers[0], { r: 0.3, up: -1.2 });
    layers.push({ r: 0.09, f: 0.17 / h, d: 0, up: -0.6, c: foot }, { r: 0, f: 0.4 / h, d: 0, up: 0, c: foot });
  }
  if (kind === 'tower') for (const l of layers.slice(1)) l.c = violet;
  const limit = 1 - (bevel ?? 0) / h;
  for (const [f, c] of bands) layers.push({ r: 0, f: Math.min(f, limit), d: 0, up: 0, c, from: c === side ? foot : c });
  if (bevel) {
    layers.at(-1).f = 1;
    layers.at(-1).d = bevel;
    const lip = trim ? side : { pillar: team.deck, bank: team.deck, deck: team.trim, ramp: purple, access: purple }[kind] ?? bright;
    for (let i = 1; i <= 4; i++) {
      const a = (i * Math.PI) / 8;
      layers.push({ r: bevel * (1 - Math.cos(a)), f: 1, d: bevel * (1 - Math.sin(a)), up: a, c: lip });
    }
  }
  const pale = { fin: 0.75, wing: 1.1, block: 0.55 }[kind];
  if (pale) layers.push({ r: bevel + pale, f: 1, d: 0, up: Math.PI / 2, c: trim ? team.trim : lilac });
  const normals = edgeNormals(p);
  // Where a slope runs out on the court its rounded edge runs out with it.
  const taper = (y) => (p.ramp ? Math.min(1, Math.max(0, y - Math.max(0, p.bottom)) / (4 * bevel)) : 1);
  const rings = layers.map(({ r, f, d }) =>
    inset(p, r).map(([x, z]) => {
      const y = topAt(p, x, z);
      return [x, p.bottom + (y - p.bottom) * f - d * taper(y), z];
    }),
  );
  const count = p.points.length;
  const slope = topNormal(p);
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    const tilt = (n, a) => (a > 1.57 ? slope : [n[0] * Math.cos(a), Math.sin(a), n[2] * Math.cos(a)]);
    for (let k = 1; k < layers.length; k++) {
      const [A, B] = normals[i],
        lo = layers[k - 1].up,
        hi = layers[k].up;
      const { c, from = c } = layers[k];
      face4(solid, [rings[k - 1][i], rings[k - 1][j], rings[k][j], rings[k][i]], [from, from, c, c], [
        tilt(A, lo),
        tilt(B, lo),
        tilt(B, hi),
        tilt(A, hi),
      ]);
    }
    wallPaint(paint, p, i, team, bevel ?? 0);
  }
  if (kind === 'apron') flagPlatformPaint(paint, p, team, bevel);
  // The rounded edges of the bank and the deck would leave a groove where the two meet.
  if (kind === 'bank') {
    const s = Math.sign(p.x0), edge = s * DECK.z0 * W, reach = 1.1;
    const across = (z, y) => [s * (BANK.x0 * W + 0.3), s * BANK.x1 * W].map((x) => [x, y ?? topAt(p, x, z), z]);
    const [a, b] = across(edge - s * reach), [c, d] = across(edge, p.top), [e, f] = across(edge + s * reach, p.top);
    solid.face([a, b, d, c], team.deck, slope);
    solid.face([c, d, f, e], team.trim, UP);
  }
  // The same where a ramp meets the crossing, with a slight dip left in between.
  if (kind === 'ramp') {
    const s = Math.sign(p.x0), z = 11.8 * W - 0.8;
    const line = (u, dip = 0) => signs.map((d) => [s * (13 * W + u), topAt(p, s * Math.max(13 * W, 13 * W + u), 0) - dip, d * z]);
    const [a, b, c] = [line(-1.25), line(0, 0.14), line(1)];
    solid.face([a[0], a[1], b[1], b[0]], 0x9a3cf0, UP);
    solid.face([b[0], b[1], c[1], c[0]], purple, slope);
  }
  solid.face(rings.at(-1), top, slope);
  solid.face(
    rings[0],
    kind === 'court' ? 0xb8472c : plum,
    DOWN,
  );
  const line = { apron: [-2.4, -1.05], wing: [-1.9, -0.75], fin: [-1.6, -0.6] }[kind];
  // On the bank's side the line leaves the platform where it runs straight on along the deck.
  const past = ([x, z]) => kind === 'apron' && Math.abs(x) > 57.3 * W && x * z < 0;
  if (line) band(paint, p, ...line, gold, p.bottom + 0.03, (a, b) => past(a) && past(b));
  // Bollards stand on the edge line of the wall behind them, so theirs sits a little higher.
  if (kind === 'under') band(paint, p, -1.6, -0.75, gold, 0.03, (a, b) => [a, b].every(([x]) => Math.abs(x) > 12.9 * W) || [a, b].every(([, z]) => Math.abs(z) > 20.6 * W));
  if (kind === 'bollard') band(paint, p, -0.95, -0.35, gold, 0.055);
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
        solid.face([ring[k][i], ring[k][j], ring[k + 1][j], ring[k + 1][i]], k ? crown : violet, [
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

// The direction a slope runs in, or a bridge
function along({ ramp }) {
  if (!ramp) return [Math.SQRT1_2, -Math.SQRT1_2];
  return ramp.axis === 'line' ? [ramp.nx, ramp.nz] : ramp.axis === 'x' ? [1, 0] : [0, 1];
}

function topNormal(p) {
  if (!p.ramp) return UP;
  const { axis, y0, y1, run } = p.ramp,
    [x, z] = along(p);
  const g = (y1 - y0) / (run ?? (axis === 'x' ? p.x1 - p.x0 : p.z1 - p.z0));
  return unit([-g * x, 1, -g * z]);
}

function band(paint, p, r, R, tint, y, skip = () => false) {
  const inner = inset(p, r),
    outer = inset(p, R);
  inner.forEach(([x, z], i) => {
    const [X, Z] = inner.at(i - 1),
      [a, b] = outer[i],
      [c, d] = outer.at(i - 1);
    if (skip(p.points.at(i - 1), p.points[i])) return;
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

// The flag platform as far as it can be seen: a wide pale edge all the way around the top, also along the
// foot of the deck, and checkers that run around its nose from one round corner to the other.
function flagPlatformPaint(paint, p, team, bevel) {
  const end = DECK.x0 * W, points = [];
  p.points.forEach((a, i) => {
    const b = p.points[(i + 1) % p.points.length], [u, v] = [Math.abs(a[0]), Math.abs(b[0])];
    if (u <= end) points.push(a);
    if (u > end !== v > end) points.push(lerp(a, b, (end - u) / (v - u)));
  });
  const edges = points.map(([x, z], i) => {
    const [a, b] = points[(i + 1) % points.length], d = Math.hypot(a - x, b - z);
    const nx = (z - b) / d, nz = (a - x) / d;
    return { nx, nz, c: x * nx + z * nz };
  });
  const seen = { points, edges }, y = p.top + 0.03;
  band(paint, seen, bevel * 0.9, bevel + 2, team.trim, y);
  // Fill the two inner corners at the deck, so the pale edge turns there in a curve.
  const inner = inset(seen, bevel + 2), foot = points.findIndex(([x], i) => Math.abs(x) > end - 0.01 && Math.abs(points[(i + 1) % points.length][0]) > end - 0.01);
  for (const [i, step] of [[foot, -1], [(foot + 1) % points.length, 1]]) {
    const at = inner[i], far = inner.at((i + step + points.length) % points.length), other = inner[i === foot ? (foot + 1) % points.length : foot];
    const [u, v] = [far, other].map((q) => unit([q[0] - at[0], q[1] - at[1]]).map((n) => n * 2.4));
    const arc = Array.from({ length: 7 }, (_, k) => { const t = k / 6; return [at[0] + u[0] * (1 - t) ** 2 + v[0] * t * t, y, at[1] + u[1] * (1 - t) ** 2 + v[1] * t * t]; });
    for (let k = 1; k < arc.length; k++) paint.face([[at[0], y, at[1]], arc[k - 1], arc[k]], team.trim, UP);
  }

  const normals = edgeNormals(p), h = p.top - p.bottom, lo = 0.4, size = (h - bevel - lo) / 2;
  const limit = 54.9 * W, side = p.points.map((a, i) => ({ i, a, b: p.points[(i + 1) % p.points.length] }));
  const first = side.findIndex(({ a, b }, i) => Math.max(Math.abs(a[0]), Math.abs(b[0])) <= limit && Math.abs(side.at(i - 1).a[0]) > limit);
  const run = [];
  let total = 0;
  for (let k = 0; k < side.length; k++) {
    const { i, a, b } = side[(first + k) % side.length];
    if (Math.max(Math.abs(a[0]), Math.abs(b[0])) > limit) break;
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    run.push({ a, b, n: normals[i], from: total, long });
    total += long;
  }
  const count = Math.round(total / (1.74 * W)), wide = total / count;
  for (const { a, b, n, from, long } of run)
    for (let k = Math.floor(from / wide); k * wide < from + long - 0.01; k++) {
      const [u, v] = [Math.max(0, k * wide - from), Math.min(long, (k + 1) * wide - from)].map((t) => t / long);
      if (v - u < 1e-4) continue;
      const y0 = p.bottom + lo + (k % 2) * size;
      const at = (t, y) => {
        const [x, z] = lerp(a, b, t), m = lerp(n[0], n[1], t);
        return [x + m[0] * 0.03, y, z + m[2] * 0.03];
      };
      paint.face([at(u, y0), at(v, y0), at(v, y0 + size), at(u, y0 + size)], team.cell, [lerp(n[0], n[1], u), lerp(n[0], n[1], v), lerp(n[0], n[1], v), lerp(n[0], n[1], u)]);
    }
}

// Hazard stripes sit inside a panel and never cross its trim.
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
  if (p.kind === 'bollard' && i % 2) paint.face([point(0, 0), point(length, 0), point(length, h - bevel), point(0, h - bevel)], 0xf6e8fd, normal);
  // White arrows point to the nearest way out of the tunnel.
  if (p.kind === 'under' && length > 8) {
    const lo = h * 0.32, hi = h * 0.9, mid = (lo + hi) / 2, lean = (hi - lo) * 0.42, wide = 1.25;
    const n = Math.floor((length - 2) / 2.9), start = (length - (n - 1) * 2.9) / 2;
    const along = Math.abs(edge.nx) > 0.7 ? 1 : 0;
    for (let k = 0; k < n; k++) {
      const u = start + k * 2.9, at = lerp(a, b, u / length)[along];
      if (Math.abs(at) < 2) continue;
      const s = Math.sign(at) * Math.sign(b[along] - a[along]), v = u - (s * (wide + lean)) / 2;
      for (const y of [lo, hi])
        paint.face([point(v, y), point(v + s * wide, y), point(v + s * (wide + lean), mid), point(v + s * lean, mid)], 0xf6e8fd, normal);
    }
  }
  // The side of a tall wedge that faces the middle of the arena stays plain.
  const inward = p.kind === 'baffle' && edge.nx * (a[0] + b[0]) + edge.nz * (a[1] + b[1]) > 0;
  if ((p.kind === 'baffle' || p.kind === 'block') && length > 5 && !inward) {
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
    r = 0.95;
  // Half profile from the footing to the crown: offset, height, angle, color
  const half = [
    [w, -depth, 0],
    [w, -r, 0, violet],
  ];
  for (let i = 1; i <= 4; i++) {
    const a = (i * Math.PI) / 8;
    half.push([w - r + r * Math.cos(a), -r + r * Math.sin(a), a, crown]);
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
    solid.face([at(i, crown, 0), at(i + 1, crown, 0), at(i + 1, -crown, 0), at(i, -crown, 0)], 0x9c34f2, UP);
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
    cut = (PILLAR - 0.04) * W;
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
    const bridge = p.kind === 'bridge',
      [ux, uz] = along(p);
    const us = p.points.map(([a, b]) => a * ux + b * uz),
      vs = p.points.map(([a, b]) => b * ux - a * uz);
    const lip = { bank: 1, access: 0.55 }[p.kind] ?? 0.95, // the rounded edge stays clear of paint
      x = Math.min(...us) + (bridge ? 0 : lip),
      X = Math.max(...us) - (bridge ? 0 : lip),
      margin = bridge || p.kind === 'access' ? 0.43 * W : lip,
      z = Math.min(...vs) + margin,
      Z = Math.max(...vs) - margin;
    const count = bridge ? STRIPES : 5,
      pitch = (X - x) / count,
      mid = (z + Z) / 2;
    // Point toward the middle of the arena, and up to the bridge. The bridge has plain stripes.
    const lean = bridge ? 0 : pitch * (p.kind === 'access' || x + X > 0 ? -1 : 1);
    const pt = (u, v) => {
      const [a, b] = [u * ux - v * uz, u * uz + v * ux];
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
          p.kind === 'bank' ? teams[Number(p.x0 > 0)].patch : bright,
          topNormal(p),
        );
      }
  }

  for (const s of signs) {
    const team = teams[Number(s > 0)],
      place = turned(s);
    const poly = (points, y, tint) =>
      paint.face(
        points.map((p) => {
          const [x, z] = place(p);
          return [x * W, y, z * W];
        }),
        tint,
        UP,
      );
    const track = (points, width, tint = gold, y = lift) => line(points.map(place), width, tint, y);
    // The same shape moved sideways by d, to the left of its direction for d > 0
    const beside = (points, d) => {
      const dirs = points.slice(1).map(([x, z], i) => unit([x - points[i][0], z - points[i][1]]));
      return points.map(([x, z], i) => {
        const a = dirs[Math.max(0, i - 1)],
          b = dirs[Math.min(i, dirs.length - 1)];
        const f = d / (1 + a[0] * b[0] + a[1] * b[1]);
        return [x - (a[1] + b[1]) * f, z + (a[0] + b[0]) * f];
      });
    };

    // Broad lanes run the length of the crossing.
    for (const [z, Z] of [[0, 3.8], [8, 12.5]]) poly([[-12.5, -z], [12.5, -z], [12.5, -Z], [-12.5, -Z]], bridgeY, bright);
    poly([[-12.5, -17], [11.9, -17], [8.3, -20.6], [-12.5, -20.6]], bridgeY, bright);

    // The checkered ring is the zone where a flag is taken and scored.
    const fx = s * FLAG_X * W;
    ring(fx, 0, flagY, 0, 5, 72, () => 0x89a2fb);
    ring(fx, 0, flagY, 5, 6.05, 72, (i) => (Math.floor(i / 3) % 2 ? magenta : 0xffffff));
    ring(fx, 0, flagY, 6.05, 6.6, 72, () => 0x6977fa);
    // A cross marks it even when the flag is away.
    track([[FLAG_X - 1, 0], [FLAG_X + 1, 0]], 0.46, 0xffffff, flagY + 0.03);
    track([[FLAG_X, -1], [FLAG_X, 1]], 0.46, 0xffffff, flagY + 0.03);

    // Lines along the outer edges of the court
    track(beside([[10.4, NEAR_EDGE[0][1]], ...NEAR_EDGE.slice(1)], 0.95).slice(0, -1), 0.32);
    track(beside(FAR_EDGE, 0.95).slice(1), 0.32);
    track(beside([[10.4, CLOSED_EDGE[0][1]], ...CLOSED_EDGE.slice(1)], -0.95).slice(0, -1), 0.32);

    // Checker strip along the full top of the home bank
    for (let i = BANK.x0; i < BANK.x1; i++) for (let j = 0; j < 2; j++) {
      const v = DECK.z0 + 0.97 + j;
      poly([[i, v], [i + 1, v], [i + 1, v + 1], [i, v + 1]], deckY, (i + j) % 2 ? violet : 0xffffff);
    }
    // Pale edge along the front and the bank's side, with a painted X behind the pillars
    const [lx, lz] = [DECK.x0, DECK.z0];
    track([[lx + 0.61, DECK.z1 - 0.6], [lx + 0.61, lz + 1.1], [lx + 0.65, lz + 0.91], [lx + 0.75, lz + 0.75], [lx + 0.91, lz + 0.65], [lx + 1.1, lz + 0.61], [DECK.x1 - 0.5, lz + 0.61]], 0.62, team.trim, deckY);
    const p0 = 0.03;
    // The line around the flag platform goes on along the deck as far as the bank
    track([[57.19, -12.835], [BANK.x0 - 0.1, -12.835]], 0.496, gold, p0);
    // and a thin one follows the foot of the deck on the other side
    track([[DECK.x0 - 0.42, 12], [DECK.x0 - 0.42, DECK.z1 - 0.3]], 0.2, gold, p0);
    for (const x of signs) for (const z of signs) track([[72, 3], [72 + x * 4.2, 3 + z * 4.4]], 3, team.patch, deckY);

    for (const d of signs) {
      const mirror = (points) => points.map(([x, z]) => [x, z * d]);
      // The tunnel's edge line runs on a little way beside the ramp
      track(mirror([[13, 12.235], [15.4, 12.235]]), 0.31);
      // Broad rungs across the alley join the yellow lines around the platform and the triangle. Bars and gaps
      // are the same size.
      const [ux, uz] = unit([8.31, 9.05]),
        rung = (t, e) => [46.39 + ux * t - uz * e, 2.06 + uz * t + ux * e];
      for (let i = 0; i < 8; i++) track(mirror([rung(0.75 + 1.55 * i, 0.6), rung(0.75 + 1.55 * i, 4.1)]), 0.77);
      // Half a chevron. Its mirror image completes the shape. They lead in to the flag on the closed side and
      // back out on the other.
      for (const x of [27.3, 30.8, 34.3])
        for (const side of signs) {
          const half = 3.4,
            u = (v) => (d > 0 ? 65.1 - v : v);
          poly(mirror([[u(x), 7.5], [u(x + 1.8), 7.5], [u(x + 1.8 + half / 2), 7.5 + side * half], [u(x + half / 2), 7.5 + side * half]]), lift, gold);
        }
    }

    // Lightning crest
    const k = 0.98,
      [cx, cz] = place(CREST).map((v) => v * W);
    const crest = (x, z) => [CREST[0] + x * k, CREST[1] - z * k];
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
        track([crest(-2 + i * 1.4, h * 3.9), crest(-1 + i * 1.4, h * 3.1)], 0.5);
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
    const team = teams[Number(s > 0)],
      y = 11.6 * W,
      posts = PILLARS.map((p) => turned(s)(p).map((v) => v * W));
    // Along the front row, and back from its corner
    for (const [a, b] of [[0, 1], [1, 2], [0, 3]])
      drawGantry(overhead, paint, posts[a], posts[b], y, team);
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
