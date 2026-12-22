// Camera-derived dimensions, in outside tire spans. See docs/showdown.
import { surfaceQueries } from './surfaces.js';
export const W = 2.72;
export const FLAG_HEIGHT = 1.75;
export const DECK_HEIGHT = 2.35;
export const APRON_JOIN = 61;
const signs = [-1, 1];
const rect = (x, X, z, Z) => [
  [x, z],
  [X, z],
  [X, Z],
  [x, Z],
];

// Quadratic corners shared by the visible outline and the collider.
function round(points, r) {
  if (!r) return points;
  const out = [];
  points.forEach(([x, z], i) => {
    const toward = ([a, b]) => {
      const f = Math.min(0.45, r / Math.hypot(a - x, b - z));
      return [(a - x) * f, (b - z) * f];
    };
    const [a, b] = toward(points.at(i - 1)),
      [c, d] = toward(points[(i + 1) % points.length]);
    for (let j = 0; j <= 4; j++) {
      const t = j / 4,
        u = 1 - t;
      out.push([x + a * u * u + c * t * t, z + b * u * u + d * t * t]);
    }
  });
  return out;
}

export function showdown() {
  const platforms = [],
    walls = [],
    pads = [];
  function add(kind, outline, bottom, top, radius = 0, slope = null) {
    const points = round(outline, radius).map(([x, z]) => [x * W, z * W]);
    if (points.reduce((s, [x, z], i) => s + x * points.at(i - 1)[1] - z * points.at(i - 1)[0], 0) > 0) points.reverse();
    const xs = points.map((p) => p[0]),
      zs = points.map((p) => p[1]);
    const edges = points.map(([x, z], i) => {
      const [a, b] = points[(i + 1) % points.length],
        d = Math.hypot(a - x, b - z);
      const nx = (z - b) / d,
        nz = (a - x) / d;
      return { nx, nz, c: x * nx + z * nz };
    });
    const ramp = slope && { axis: slope[0], y0: slope[1] * W, y1: slope[2] * W };
    const p = {
      kind,
      points,
      edges,
      x0: Math.min(...xs),
      x1: Math.max(...xs),
      z0: Math.min(...zs),
      z1: Math.max(...zs),
      bottom: bottom * W,
      top: top * W,
      ramp,
    };
    (['post', 'rail', 'pillar', 'baffle', 'block', 'tower'].includes(kind) ? walls : platforms).push(p);
  }
  function rail(x, z, X, Z, y = 0, h = 1.25) {
    const f = 0.43 / Math.hypot(X - x, Z - z),
      a = (Z - z) * f,
      b = (x - X) * f;
    add(
      'rail',
      [
        [x + a, z + b],
        [X + a, Z + b],
        [X - a, Z - b],
        [x - a, z - b],
      ],
      y - 0.35,
      y + h,
      0.18,
    );
    crest(x, y + h, z, X, y + h, Z);
  }
  // Center line along the top of the newest rail. The renderer joins these into
  // continuous barriers instead of drawing overlapping collider boxes.
  function crest(...v) {
    const [x, y, z, X, Y, Z] = v.map((n) => n * W);
    walls.at(-1).line = [
      [x, y, z],
      [X, Y, Z],
    ];
  }

  // The lateral courts continue beneath the two ends of the raised crossing.
  add('hub', rect(-14, 14, -14, 14), -2, 3);
  for (const d of signs) {
    add('hub', rect(-14, 14, 14 * d, 24 * d), 2.35, 3);
    rail(-14, 23 * d, 14, 23 * d);
    add('baffle', rect(-1.2, 1.2, 3.8 * d, 12 * d), 3, 10, 0.65);
    add('neck', rect(-12, 12, 24 * d, 51 * d), 1, 3);
    rail(-12, 51 * d, 12, 51 * d, 3);
    for (const s of signs) {
      add('tower', rect(4 * s, 13 * s, 18 * d, 23.5 * d), 3, 9, 1.4);
      rail(12 * s, 24 * d, 12 * s, 44 * d, 3);
    }
  }
  for (const s of signs) {
    const shape = (k, pts, ...args) =>
      add(
        k,
        pts.map(([x, z]) => [s * x, z]),
        ...args,
      );
    shape(
      'court',
      [
        [48, -34],
        [65, -34],
        [80, -30],
        [85, -20],
        [85, 20],
        [80, 30],
        [65, 34],
        [48, 34],
      ],
      -5,
      0,
    );
    shape(
      'court',
      [
        [25, -23],
        [48, -34],
        [48, 34],
        [25, 23],
      ],
      -5,
      0,
    );
    shape('court', rect(0, 25, -23, 23), -5, 0);
    shape('ramp', rect(14, 25, -14, 14), -0.8, 3, 0, s > 0 ? ['x', 3, 0] : ['x', 0, 3]);
    shape(
      'block',
      [
        [4.9, 0],
        [8.8, -3.9],
        [12.7, 0],
        [8.8, 3.9],
      ],
      3,
      5.5,
      0.65,
    );
    shape('fin', rect(29, 41, -1.4, 1.4), 0, 1.25, 1.25);
    // Cut the rounded flag apron at the start of the incline. Sharing the two
    // seam vertices avoids a collision step and keeps the outer edge straight.
    const apron = round(
      [
        [45.5, 0],
        [65, -18],
        [65, 18],
      ],
      2.4,
    );
    const level = [],
      incline = [];
    apron.forEach((b, i) => {
      const a = apron.at(i - 1);
      if (a[0] < APRON_JOIN !== b[0] < APRON_JOIN) {
        const t = (APRON_JOIN - a[0]) / (b[0] - a[0]);
        const cut = [APRON_JOIN, a[1] + (b[1] - a[1]) * t];
        level.push(cut);
        incline.push(cut);
      }
      (b[0] < APRON_JOIN ? level : incline).push(b);
    });
    shape('apron', level, 0, FLAG_HEIGHT);
    shape(
      'apron',
      incline,
      0,
      DECK_HEIGHT,
      0,
      s > 0 ? ['x', FLAG_HEIGHT, DECK_HEIGHT] : ['x', DECK_HEIGHT, FLAG_HEIGHT],
    );
    shape('deck', rect(65, 85, -18, 18), 0, DECK_HEIGHT);
    rail(85 * s, -18, 85 * s, 18, DECK_HEIGHT);
    for (const d of signs) {
      const part = (k, pts, ...args) =>
        shape(
          k,
          pts.map(([x, z]) => [x, d * z]),
          ...args,
        );
      part(
        'wing',
        [
          [42, 3.5],
          [60, 21.5],
          [42, 21.5],
        ],
        0,
        0.95,
        2.3,
      );
      part('bank', rect(65, 80, 18, 28), -0.5, DECK_HEIGHT, 0, d > 0 ? ['z', DECK_HEIGHT, 0] : ['z', 0, DECK_HEIGHT]);
      for (const [x, z] of [
        [68, 5],
        [68, 15],
        [82, 15],
      ])
        part('pillar', rect(x - 2.3, x + 2.3, z - 2.3, z + 2.3), DECK_HEIGHT, 13, 1.05);
      part('bridge', rect(12, 62, 44, 51), 1.7, 3);
      part('access', rect(50, 62, 34, 44), -1, 3, 0, d > 0 ? ['z', 0, 3] : ['z', 3, 0]);
      for (const [x, z, X, Z, y] of [
        [14, 23, 25, 23],
        [25, 23, 48, 34],
        [48, 34, 50, 34],
        [62, 34, 65, 34],
        [65, 34, 80, 30],
        [80, 30, 85, 20],
        [85, 20, 85, 18],
        [80, 18, 85, 18, DECK_HEIGHT],
        [12, 51, 62, 51, 3],
        [62, 44, 62, 51, 3],
        [12, 44, 50, 44, 3],
      ])
        rail(x * s, z * d, X * s, Z * d, y);
      for (const x of [50, 62]) {
        part('rail', rect(x - 0.4, x + 0.4, 34, 44), -0.5, 4.2, 0, d > 0 ? ['z', 1.2, 4.2] : ['z', 4.2, 1.2]);
        crest(x * s, 1.2, 34 * d, x * s, 4.2, 44 * d);
        for (const z of [34, 44])
          part('post', rect(x - 0.65, x + 0.65, z - 0.65, z + 0.65), z === 34 ? 0 : 2.5, z === 34 ? 1.7 : 4.7, 0.35);
      }
    }
  }
  const { groundAt } = surfaceQueries(platforms, walls);
  const spot = (x, z) => ({ x: x * W, z: z * W, y: groundAt(x * W, z * W, 100) });
  const spawns = {},
    flagBases = {},
    boxSpots = [],
    waypoints = [],
    wpEdges = [];
  const node = (name, x, z) => waypoints.push({ name, ...spot(x, z) }) - 1;
  function route(lane, ...nodes) {
    for (let i = 1; i < nodes.length; i++) wpEdges.push([nodes[i - 1], nodes[i], lane]);
  }
  const mid = node('center', 0, 0);
  for (const s of signs) {
    const team = s > 0 ? 'blue' : 'red';
    flagBases[team] = spot(s * 55, 0);
    spawns[team] = [0, -10, 10, -2, 2, -8, 8, -12, 12, 0].map((z, i) => ({
      ...spot(s * (i < 3 ? 75 : 79), z),
      yaw: (-s * Math.PI) / 2,
    }));
    const flag = node(team, s * 55, 0),
      deck = node(team + ' gate', s * 74, 0),
      gap = node(team + ' gap', s * 3, 0);
    route('', flag, deck);
    route('M', gap, mid);
    for (const d of signs) {
      const lane = d < 0 ? 'N' : 'S';
      const n = (label, x, z) => node(team + lane + label, s * x, d * z);
      const disc = n(' disc', 56, 29),
        end = n(' bank', 74, 29),
        bend = n(' corner', 35, 25.5);
      const foot = n(' approach', 31, 8),
        cross = n(' crossing', 4, 7);
      route('', deck, n(' deck', 74, 15), end, disc);
      route('M', disc, bend, foot, n(' ramp', 14, 7), cross, gap);
      route('', disc, n(' cut', 63, 20.5), n(' tip', 45, 2.5), n(' fin', 37, 4), foot);
      const elbow = n(' elbow', 56, 47.5);
      route(lane, disc, elbow, n(' span', 19, 47.5));
      for (const [x, z] of [
        [56, 4],
        [53, 10.5],
        [56, 29],
        [35, 25.5],
        [33, 8],
        [14, 7],
        [29, 47.5],
        [74, 23],
      ])
        boxSpots.push(spot(s * x, d * z));
    }
  }
  for (const d of signs) {
    const lane = d < 0 ? 'N' : 'S',
      junction = node(lane + ' junction', 0, d * 47.5),
      gate = node(lane + ' gate', 0, d * 15);
    for (const team of ['blue', 'red']) {
      const find = (label) => waypoints.findIndex((w) => w.name === team + lane + label);
      route(lane, find(' span'), junction);
      route('', find(' crossing'), node(team + lane + ' turn', team === 'blue' ? 5 : -5, d * 15), gate);
    }
    route('', gate, junction);
    boxSpots.push(spot(0, d * 15), spot(0, d * 36));
  }
  return {
    platforms,
    walls,
    pads,
    flagBases,
    spawns,
    boxSpots,
    waypoints,
    wpEdges,
    BOUNDS: { x0: -87 * W, x1: 87 * W, z0: -53 * W, z1: 53 * W },
  };
}
