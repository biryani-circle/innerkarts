import * as THREE from 'three';
import { W, FLAG_HEIGHT, DECK_HEIGHT, APRON_JOIN } from '../../shared/showdown.js';
import { topAt } from '../../shared/surfaces.js';

const gold = 0xfff578,
  violet = 0x781cc1,
  plum = 0x591490,
  purple = 0x9332df;
const teams = [
  { main: 0xf75c4b, light: 0xffa685, dark: 0xd63430, trim: 0xffefd4, deck: 0xf78062 },
  { main: 0x0fbafa, light: 0x85e6ff, dark: 0x008ddd, trim: 0xcaffff, deck: 0x44d7fc },
];
const signs = [-1, 1];
const lerp = (a, b, f) => a.map((v, i) => v + (b[i] - v) * f);
const at = ([x, z], y) => [x, y, z];
const circle = (x, z, r, t, y) => [x + r * Math.cos(t), y, z + r * Math.sin(t)];

// Intersect adjacent offset lines. The same edge normals define kart clearance.
function inset(p, r) {
  return p.points.map(([x, z], i) => {
    const a = p.edges.at(i - 1),
      b = p.edges[i];
    const d = r / (1 + a.nx * b.nx + a.nz * b.nz);
    return [x + (a.nx + b.nx) * d, z + (a.nz + b.nz) * d];
  });
}

export function buildShowdown(scene, platforms, walls) {
  const xyz = [],
    rgb = [],
    color = new THREE.Color();
  function face(points, tint, shade = 1) {
    color.setHex(tint).multiplyScalar(shade);
    for (let j = 2; j < points.length; j++) {
      for (const point of [points[0], points[j - 1], points[j]]) {
        xyz.push(...point);
        rgb.push(color.r, color.g, color.b);
      }
    }
  }
  function strip(a, b, w, tint, y) {
    const d = (w * 0.5) / Math.hypot(b[0] - a[0], b[1] - a[1]);
    const dx = (b[1] - a[1]) * d,
      dz = (a[0] - b[0]) * d;
    const corner = ([x, z], s) => [x + s * dx, y, z + s * dz];
    face([corner(a, 1), corner(b, 1), corner(b, -1), corner(a, -1)], tint);
  }
  const joinVertex = ([x]) => Math.abs(Math.abs(x) - APRON_JOIN * W) < 1e-5;
  function band(p, r, R, tint, y, followSlope = false) {
    const inner = inset(p, r),
      outer = inset(p, R);
    const point = (path, i) => {
      let [x, z] = path.at(i);
      if (p.kind === 'apron' && joinVertex(p.points.at(i))) {
        const neighbor = joinVertex(p.points.at(i - 1)) ? (i + 1) % path.length : i - 1;
        const [X, Z] = path.at(neighbor);
        const seam = p.points.at(i)[0];
        z += ((Z - z) * (seam - x)) / (X - x);
        x = seam;
      }
      return [x, y + (followSlope ? topAt(p, x, z) : 0), z];
    };
    inner.forEach((v, i) => {
      if (p.kind === 'apron' && joinVertex(p.points[i]) && joinVertex(p.points.at(i - 1))) return;
      face([point(inner, i - 1), point(inner, i), point(outer, i), point(outer, i - 1)], tint);
    });
  }
  function ring(x, z, y, r, R, n, paint) {
    const pt = (i, r) => circle(x, z, r, (i * 2 * Math.PI) / n, y);
    for (let i = 0; i < n; i++) face([pt(i, r), pt(i, R), pt(i + 1, R), pt(i + 1, r)], paint(i));
  }
  function wallDetail(p, a, b, team, shade, edge) {
    const h = p.top - p.bottom,
      length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const point = (u, v) => {
      const [x, z] = lerp(a, b, u / length);
      return [x - edge.nx * 0.05, p.bottom + (v * (topAt(p, x, z) - p.bottom)) / h, z - edge.nz * 0.05];
    };
    if (p.kind === 'apron' && length > 8) {
      const w = length / Math.round(length / (h / 2));
      for (let j = 0; j < 2; j++)
        for (let i = j; i * w < length - 0.01; i += 2) {
          const x = i * w,
            y = (j * h) / 2;
          face([point(x, y), point(x + w, y), point(x + w, y + h / 2), point(x, y + h / 2)], team.light, shade * 0.92);
        }
    }
    if ((p.kind === 'baffle' || p.kind === 'block') && length > 5) {
      // Clip each painted diagonal to the inside of the panel.
      const l = 0.6,
        r = length - 0.6,
        lo = 0.6,
        hi = h - 0.6;
      for (let u = l - (hi - lo); u < r; u += 4) {
        const poly = [
          [l, lo],
          [r, lo],
          [r, hi],
          [l, hi],
        ];
        let clipped = poly;
        for (const [limit, s] of [
          [u, 1],
          [u + 1.85, -1],
        ]) {
          const side = ([x, y]) => (x - y + lo - limit) * s;
          const next = [];
          clipped.forEach((b, i) => {
            const a = clipped.at(i - 1),
              da = side(a),
              db = side(b);
            if (da < 0 !== db < 0) next.push(lerp(a, b, da / (da - db)));
            if (db >= 0) next.push(b);
          });
          clipped = next;
        }
        face(
          clipped.map(([x, y]) => point(x, y)),
          0xe7b7fa,
          shade,
        );
      }
    }
  }
  for (const p of [...platforms, ...walls]) {
    const team = teams[Number(p.x0 > 0)],
      kind = p.kind;
    const trim = ['apron', 'wing', 'fin'].includes(kind);
    const top = trim
      ? team.light
      : ({
          court: 0xffb153,
          deck: team.deck,
          bank: team.main,
          pillar: team.dark,
          rail: 0xa23dea,
          post: 0xb358f3,
          tower: 0xaf48ea,
          block: 0xbd6df5,
          baffle: 0xbd6df5,
          hub: 0xad5af0,
        }[kind] ?? 0x9e43ec);
    const side = trim
      ? team.main
      : ({
          court: 0xff8541,
          deck: team.main,
          bank: team.dark,
          pillar: team.main,
          rail: violet,
          post: plum,
          tower: purple,
          block: 0x8127b6,
          baffle: 0x8022b1,
        }[kind] ?? violet);
    const surface = ([x, z], h = 0) => [x, topAt(p, x, z) + h, z];
    face(
      p.points.map((v) => surface(v)),
      top,
    );
    const bands =
      kind === 'pillar'
        ? [
            [0.07, violet],
            [0.19, team.dark],
            [0.5, team.main],
            [0.82, team.deck],
            [0.87, violet],
            [1, team.dark],
          ]
        : kind === 'tower'
          ? [
              [0.22, purple],
              [0.47, 0xac47e6],
              [0.7, purple],
              [0.94, 0xa642e6],
              [1, purple],
            ]
          : kind === 'post'
            ? [
                [0.72, plum],
                [0.82, 0xf8deff],
                [1, violet],
              ]
            : [[1, side]];
    p.points.forEach((b, i) => {
      const a = p.points.at(i - 1),
        edge = p.edges[(i + p.edges.length - 1) % p.edges.length];
      if (kind === 'apron' && joinVertex(a) && joinVertex(b)) return;
      const shade = 0.83 + 0.13 * edge.nx + 0.08 * edge.nz;
      const pos = (v, f) => at(v, p.bottom + (topAt(p, ...v) - p.bottom) * f);
      let prev = 0;
      for (const [f, c] of bands) {
        face([pos(a, prev), pos(b, prev), pos(b, f), pos(a, f)], c, shade);
        prev = f;
      }
      // Painted top lips and darker footings give the barriers a rounded profile.
      if (trim || ['tower', 'rail', 'block', 'baffle', 'pillar'].includes(kind)) {
        const layer = (v, f) => {
          const q = pos(v, f);
          q[0] -= edge.nx * 0.025;
          q[2] -= edge.nz * 0.025;
          return q;
        };
        const rim = trim ? team.light : kind === 'pillar' ? team.main : 0xc275ff;
        face([layer(a, 0.957), layer(b, 0.957), layer(b, 1), layer(a, 1)], rim, shade);
        face([layer(a, 0), layer(b, 0), layer(b, 0.065), layer(a, 0.065)], trim ? team.dark : plum, shade);
      }
      wallDetail(p, a, b, team, shade, edge);
    });
    if (trim) {
      band(p, 0.19, 0.78, team.trim, 0.045, true);
      band(p, -1.05, -0.48, gold, 0.035);
    }
    if (kind === 'pillar') {
      band(p, -0.74, 0, violet, p.bottom + 1.96);
      const foot = inset(p, -0.74);
      foot.forEach((a, i) => {
        const b = foot.at(i - 1);
        face([at(a, p.bottom), at(b, p.bottom), at(b, p.bottom + 1.96), at(a, p.bottom + 1.96)], plum);
      });
    }
    if (kind === 'ramp' || kind === 'bank' || kind === 'access' || kind === 'bridge') {
      const alongX = kind === 'ramp' || kind === 'bridge',
        bridge = kind === 'bridge';
      const [x, z, dx, dz] = alongX ? [p.x0, p.z0, p.x1 - p.x0, p.z1 - p.z0] : [p.z0, p.x0, p.z1 - p.z0, p.x1 - p.x0];
      const count = bridge ? 22 : 6,
        pitch = dx / count;
      const dir = x > 0 || x === 0 ? -1 : 1;
      const pt = (u, v) => surface(alongX ? [u, v] : [v, u], 0.055);
      for (let j = 0; j < count; j += 2)
        for (const s of signs) {
          const mid = z + dz * 0.5,
            outer = mid + s * dz * 0.5;
          const off = bridge ? 0 : pitch * dir;
          const u = x + pitch * j + Math.max(0, -off);
          face(
            [pt(u, outer), pt(u + pitch, outer), pt(u + pitch + off, mid), pt(u + off, mid)],
            kind === 'bank' ? team.deck : 0xb55df7,
          );
        }
    }
  }

  // Track paint and gantries. Dimensions here use the same tire spans as the layout.
  for (const s of signs) {
    const team = teams[Number(s > 0)];
    const check = (i) => (i % 2 ? violet : 0xfffcff);
    ring(s * 55 * W, 0, FLAG_HEIGHT * W + 0.04, 3.25, 8.8, 48, () => team.deck);
    ring(s * 55 * W, 0, FLAG_HEIGHT * W + 0.08, 7, 8.65, 24, check);
    const padY = FLAG_HEIGHT * W + 0.1;
    ring(s * 55 * W, 0, padY, 8.65, 8.95, 72, () => team.trim);
    ring(s * 55 * W, 0, padY, 6.65, 7, 72, () => team.trim);
    for (let j = 0; j < 6; j++) {
      const a = (j * Math.PI) / 3;
      const loc = (r) => [s * 55 * W + r * Math.cos(a), r * Math.sin(a)];
      strip(loc(3.6), loc(5.6), 1.1, team.trim, padY);
    }
    for (const d of signs) {
      const pt = (x, z) => [x * s * W, z * d * W];
      const paint = (points, y, c) =>
        face(
          points.map(([x, z]) => at(pt(x, z), y)),
          c,
        );
      const line = (a, b, w, c = gold, y = 0.06) => strip(pt(...a), pt(...b), w * W, c, y);
      // Gold lane edge, bridge borders and alternating corner dashes.
      for (const [a, b] of [
        [
          [14, 22.1],
          [25, 22.1],
        ],
        [
          [25, 22.1],
          [48, 33.05],
        ],
        [
          [48, 33.05],
          [49.2, 33.05],
        ],
        [
          [62.8, 33.05],
          [65, 33.05],
        ],
        [
          [65, 33.05],
          [79.2, 29.25],
        ],
      ])
        line(a, b, 0.28);
      for (const side of [44.85, 50.15]) {
        const end = side < 47 ? 49.2 : 61;
        line([12.6, side], [end, side], 0.18, 0xe39fff, 3 * W + 0.085);
        for (let x = 14; x < end - 1.6; x += 3) line([x, side], [x + 1.6, side], 0.27, 0xffeafa, 3 * W + 0.105);
      }
      for (const x of [5.8, 8.2]) {
        paint(
          [
            [x - 2.2, 36],
            [x, 34.6],
            [x, 35.5],
            [x - 2.2, 36.9],
          ],
          3 * W + 0.055,
          0xc477ff,
        );
      }
      // Racing stripe across both approaches to the deck
      for (let i = 0; i < 18; i++)
        for (let j = 0; j < 2; j++) {
          const x = 65.2 + j * 0.92;
          paint(
            [
              [x, i],
              [x + 0.92, i],
              [x + 0.92, i + 1],
              [x, i + 1],
            ],
            DECK_HEIGHT * W + 0.05,
            check(i + j),
          );
        }
      const y = 12 * W;
      const beam = (a, b) => {
        const start = pt(...a),
          end = pt(...b);
        strip(start, end, 0.5 * W, violet, y);
        face([at(start, y), at(end, y), at(end, y - 1.1), at(start, y - 1.1)], plum);
      };
      beam([68, 0], [68, 15]);
      beam([82, 0], [82, 15]);
      for (const z of [5, 15]) beam([68, z], [82, 15]);
      line([76, 0], [76, 8], 1.75, team.light, DECK_HEIGHT * W + 0.04);
      line([72, 7], [80, 3], 1.75, team.light, DECK_HEIGHT * W + 0.04);
      line([72, 3], [80, 7], 1.75, team.light, DECK_HEIGHT * W + 0.04);
      // Ladder cut between the triangular barriers
      for (const o of [-1.48, 1.48]) line([46 + o, 3.6 - o], [62 + o, 19.6 - o], 0.32);
      for (let i = 0; i <= 17; i++) {
        const t = (16 * i) / 17;
        line([44.52 + t, 5.08 + t], [47.48 + t, 2.12 + t], 0.48);
      }
      for (const x of [28.5, 32.5, 36.5]) {
        paint(
          [
            [x, 8],
            [x + 2, 3.8],
            [x + 3.8, 3.8],
            [x + 1.8, 8],
            [x + 3.8, 12.2],
            [x + 2, 12.2],
          ],
          0.07,
          gold,
        );
      }
      // Circular speed crest, segmented checks, lightning bolt and trailing marks
      const [cx, cz] = pt(56, 27.75);
      ring(cx, cz, 0.045, 6.3 * W, 6.55 * W, 96, () => gold);
      ring(cx, cz, 0.048, 5.35 * W, 5.6 * W, 96, () => gold);
      for (let i = 0; i < 64; i++) {
        const r = (i % 2 ? 5.65 : 5.94) * W,
          a = (Math.PI * i) / 32,
          b = a + Math.PI / 32;
        face(
          [
            circle(cx, cz, r, a, 0.06),
            circle(cx, cz, r, b, 0.06),
            circle(cx, cz, r + 0.29 * W, b, 0.06),
            circle(cx, cz, r + 0.29 * W, a, 0.06),
          ],
          gold,
        );
      }
      paint(
        [
          [52, 28.55],
          [56.7, 25.55],
          [56.2, 27.85],
          [54.6, 28.85],
        ],
        0.065,
        gold,
      );
      paint(
        [
          [55.8, 27.65],
          [60, 26.95],
          [55.2, 29.95],
        ],
        0.065,
        gold,
      );
      for (let i = 0; i < 3; i++)
        for (const h of signs) line([54 + i * 1.4, 27.75 + h * 3.9], [55 + i * 1.4, 27.75 + h * 3.1], 0.42);
    }
  }
  // Striped mesas beyond the playable perimeter
  for (let i = 0; i < 14; i++) {
    const angle = (2 * Math.PI * i) / 14,
      x = 348 * Math.cos(angle),
      z = 302 * Math.sin(angle);
    const r = 32 + 10 * Math.cos(i * 3),
      peak = 30 + 30 * Math.sin(i * 2);
    for (let j = 0; j < 24; j++) {
      const start = (j * Math.PI) / 12,
        end = ((j + 1) * Math.PI) / 12;
      let y = peak - 138,
        rad = r;
      for (let n = 0; n < 10; n++) {
        const next = n === 9 ? 0 : n === 8 ? 0.88 * r : r;
        const h = n === 9 ? y + 4 : y + 15;
        face(
          [
            circle(x, z, rad, start, y),
            circle(x, z, rad, end, y),
            circle(x, z, next, end, h),
            circle(x, z, next, start, h),
          ],
          n >= 8 ? 0xffffff : n % 2 ? 0xff9157 : 0xff664f,
          0.92 + 0.08 * Math.cos(start),
        );
        y = h;
        rad = next;
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(rgb, 3));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, toneMapped: false }),
  );
  mesh.name = 'Showdown';
  mesh.castShadow = true;
  scene.add(mesh);
  const shadow = new THREE.Mesh(
    geo,
    new THREE.ShadowMaterial({
      opacity: 0.21,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );
  shadow.receiveShadow = true;
  scene.add(shadow);
  return mesh;
}
