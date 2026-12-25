// Camera-derived dimensions, in outside tire spans. See docs/showdown.
import { surfaceQueries } from './surfaces.js';
export const W = 2.72;
const PODIUM_HEIGHT = 3;
export const FLAG_HEIGHT = PODIUM_HEIGHT;
export const DECK_HEIGHT = FLAG_HEIGHT + 0.45;
// The two halves rotate 180 degrees. Each has one bank and one outer bridge.
export const hasApproach = (teamSide, side) => teamSide === -side;
// Room between the court and the roof of the tunnel
export const TUNNEL_HEIGHT = 2.35;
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
    (['post', 'rail', 'pillar', 'baffle', 'block', 'tower', 'under', 'bollard'].includes(kind) ? walls : platforms).push(p);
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

  // The crossing is a roof. The courts continue beneath it: a passage under each
  // end, joined by a corridor that runs straight under the middle.
  add('hub', rect(-14, 14, -24, 24), TUNNEL_HEIGHT, PODIUM_HEIGHT);
  for (const s of signs)
    add('under', [[14, 14], [8, 12.8], [4.6, 10.5], [4.6, -10.5], [8, -12.8], [14, -14]].map(([x, z]) => [s * x, z]), -0.5, TUNNEL_HEIGHT);
  for (const d of signs) {
    // The outer wall bulges in, so the passage bends past the corridor.
    add('under', [[-9, 23.2], [-4.5, 19.6], [4.5, 19.6], [9, 23.2]].map(([x, z]) => [x, d * z]), -0.5, TUNNEL_HEIGHT);
    for (const s of signs) add('bollard', Array.from({ length: 10 }, (_, i) => {
      const a = (i * Math.PI) / 5;
      return [5.6 * s + 1.7 * Math.cos(a), 10.6 * d + 1.7 * Math.sin(a)];
    }), -0.3, 1.1);
    rail(-14, 23 * d, 14, 23 * d);
    add('baffle', rect(-1.2, 1.2, 3.8 * d, 12 * d), 3, 10, 0.65);
    add('neck', rect(-4, 4, 24 * d, 51 * d), 1.7, 3);
    rail(-4, 51 * d, 4, 51 * d, 3);
    for (const s of signs) {
      add('tower', rect(4 * s, 13 * s, 18 * d, 23.5 * d), 3, 9, 1.4);
      rail(4 * s, 24 * d, 4 * s, (hasApproach(s, d) ? 44 : 51) * d, 3);
    }
  }
  for (const s of signs) {
    const shape = (k, pts, ...args) =>
      add(
        k,
        pts.map(([x, z]) => [s * x, z]),
        ...args,
      );
    // The corner behind the bank is filled out, so the bank reaches all the way to the outer rail
    const corner = (d) => (hasApproach(s, d) ? [[83, 32 * d], [85, 30 * d]] : [[80, 30 * d], [85, 20 * d]]);
    shape(
      'court',
      [
        [48, -34],
        [65, -34],
        ...corner(-1),
        ...corner(1).reverse(),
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
    shape(
      'ramp', rect(14, 25, -14, 14), -0.8, PODIUM_HEIGHT, 0,
      s > 0 ? ['x', PODIUM_HEIGHT, 0] : ['x', 0, PODIUM_HEIGHT],
    );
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
    // A flat flag triangle meets the higher deck at a short vertical lip.
    // On the side of the bank its corner is blunt, so a kart that squeezed past the pillar has room to turn in.
    shape('apron', [[45.5, 0], ...(s > 0 ? [[63, -17.9], [65, -17.9], [65, 18]] : [[65, -18], [65, 17.9], [63, 17.9]])], 0, FLAG_HEIGHT, 2.4);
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
          [41, 3.2],
          [62.3, 24.5],
          [41, 24.5],
        ],
        0,
        0.5,
        2.3,
      );
      const approach = hasApproach(s, d);
      if (approach) part('bank', rect(70, 85, 18, 28), -0.5, DECK_HEIGHT, 0, d > 0 ? ['z', DECK_HEIGHT, 0] : ['z', 0, DECK_HEIGHT]);
      for (const [x, z] of [
        [68, 5],
        // The way around this one is a shortcut from the bank to the flag. It is so tight that a third
        // of the kart hangs over the edge.
        [68, approach ? 15.06 : 15],
        [82, 15],
      ])
        part('pillar', rect(x - 2.3, x + 2.3, z - 2.3, z + 2.3), DECK_HEIGHT, 13, 1.05);
      for (const [x, z, X, Z, y] of [
        [14, 23, 25, 23],
        [25, 23, 48, 34],
        ...(approach ? [[48, 34, 50, 34], [62, 34, 65, 34]] : [[48, 34, 65, 34]]),
        ...(approach
          ? [[65, 34, 83, 32], [83, 32, 85, 30], [85, 30, 85, 28]]
          : [[65, 34, 80, 30], [80, 30, 85, 20], [85, 20, 85, 18], [65.2, 18, 85, 18, DECK_HEIGHT]]),
      ])
        rail(x * s, z * d, X * s, Z * d, y);
      if (!approach) continue;
      // The rail along the back of the bank slopes with it
      const high = DECK_HEIGHT + 1.25;
      part('rail', rect(84.57, 85.43, 18, 28), -0.5, high, 0, d > 0 ? ['z', high, 1.25] : ['z', 1.25, high]);
      crest(85 * s, high, 18 * d, 85 * s, 1.25, 28 * d);
      part('bridge', rect(4, 62, 44, 51), 1.7, 3);
      part('access', rect(50, 62, 34, 44), -1, 3, 0, d > 0 ? ['z', 0, 3] : ['z', 3, 0]);
      rail(4 * s, 51 * d, 62 * s, 51 * d, 3);
      rail(62 * s, 44 * d, 62 * s, 51 * d, 3);
      rail(4 * s, 44 * d, 50 * s, 44 * d, 3);
      for (const x of [50, 62]) {
        part('rail', rect(x - 0.4, x + 0.4, 34, 44), -0.5, 4.2, 0, d > 0 ? ['z', 1.2, 4.2] : ['z', 4.2, 1.2]);
        crest(x * s, 1.2, 34 * d, x * s, 4.2, 44 * d);
        for (const z of [34, 44])
          part('post', rect(x - 0.65, x + 0.65, z - 0.65, z + 0.65), z === 34 ? 0 : 2.5, z === 34 ? 1.7 : 4.7, 0.35);
      }
    }
  }
  const { groundAt } = surfaceQueries(platforms, walls);
  // The highest ground at a point, or the court under the roof when from is 0
  const spot = (x, z, from = 100) => ({ x: x * W, z: z * W, y: groundAt(x * W, z * W, from) });
  const spawns = {},
    flagBases = {},
    boxSpots = [],
    waypoints = [],
    wpEdges = [];
  const node = (name, x, z, from) => waypoints.push({ name, ...spot(x, z, from) }) - 1;
  function route(lane, ...nodes) {
    for (let i = 1; i < nodes.length; i++) wpEdges.push([nodes[i - 1], nodes[i], lane]);
  }
  const mid = node('center', 0, 0);
  // Under the crossing: each passage has a hall that opens onto the corridor.
  const core = node('tunnel', 0, 0, 0),
    halls = signs.map((d) => node((d < 0 ? 'N' : 'S') + ' tunnel hall', 0, d * 15.6, 0));
  for (const hall of halls) route('T', hall, core);
  for (const x of [-1.6, 1.6]) boxSpots.push(spot(x, 0, 0));
  for (const s of signs) {
    const team = s > 0 ? 'blue' : 'red';
    flagBases[team] = spot(s * 55, 0);
    // Line up at the closed end of the deck, facing the bank, as in the recording.
    // The first spot is the middle of the back row. The chase camera fits behind it.
    spawns[team] = [9, 5, 1].flatMap((z) => [75, 72, 78].map((x) => ({
      ...spot(s * x, s * z),
      yaw: s > 0 ? Math.PI : 0,
    })));
    const flag = node(team, s * 55, 0),
      deck = node(team + ' gate', s * 74, 0),
      gap = node(team + ' gap', s * 3, 0);
    wpEdges.push([deck, flag, '', 'drop']);
    route('M', gap, mid);
    for (const d of signs) {
      const lane = d < 0 ? 'N' : 'S';
      const n = (label, x, z, from) => node(team + lane + label, s * x, d * z, from);
      const disc = n(' disc', 56, 29),
        bend = n(' corner', 35, 25.5),
        foot = n(' approach', 31, 8),
        cross = n(' crossing', 4, 7),
        tip = n(' tip', 45, 2.5);
      route('T', bend, n(' tunnel mouth', 20, 18.4, 0), n(' tunnel bend', 9, 16.8, 0), halls[signs.indexOf(d)]);
      route('M', disc, bend, foot, n(' ramp', 14, 7), cross, gap);
      route('', disc, n(' cut', 66, 23.5), tip, n(' fin', 37, 4), foot);
      // Carriers can drive off the nose to the court. Returning needs the bank.
      wpEdges.push([flag, tip, '', 'drop']);
      for (const [x,z] of [[56,4], [53,10.5], [35,25.5], [33,8], [14,7], [48,17]]) // the last is the middle of a corner triangle
        boxSpots.push(spot(s * x, d * z));
      if (!hasApproach(s, d)) continue;
      route('', deck, n(' deck', 75, 15), n(' bank', 77, 29), disc);
      route(lane, disc, n(' elbow', 56, 47.5), n(' span', 19, 47.5), node(lane + ' junction', 0, d * 47.5));
      // No box on the bank, the ramp from the court up to the spawn deck
      for (const [x,z] of [[56,29], [29,47.5]]) boxSpots.push(spot(s * x, d * z));
    }
  }
  for (const d of signs) {
    const lane = d < 0 ? 'N' : 'S',
      junction = waypoints.findIndex((w) => w.name === lane + ' junction'),
      gate = node(lane + ' gate', 0, d * 15);
    for (const team of ['blue', 'red']) {
      const cross = waypoints.findIndex((w) => w.name === team + lane + ' crossing');
      route('', cross, node(team + lane + ' turn', team === 'blue' ? 5 : -5, d * 15), gate);
    }
    route('', gate, junction);
    boxSpots.push(spot(0, d * 15), spot(0, d * 36), spot(0, d * 15.6, 0));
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
