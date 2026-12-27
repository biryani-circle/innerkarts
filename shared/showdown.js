// Camera-derived dimensions, in outside tire spans. See docs/showdown.
import { surfaceQueries } from './surfaces.js';
export const W = 2.72;
const PODIUM_HEIGHT = 3;
export const FLAG_HEIGHT = PODIUM_HEIGHT;
export const DECK_HEIGHT = FLAG_HEIGHT + 0.45;
// Room between the court and the roof of the tunnel
export const TUNNEL_HEIGHT = 2.35;
const signs = [-1, 1];

// The two halves are the same, turned 180 degrees. Everything below is written for the blue one:
// its bank and its bridge are on the side where z < 0, and its spawn area is where z > 0.
// turned(s) takes a blue point to the half of team side s.
export const turned = (s) => ([x, z]) => [s * x, s * z];
export const FLAG_X = 51.5;
// The home deck, the bank up to it and the four pillars on it
export const DECK = { x0: 61, x1: 80, z0: -12, z1: 23.5 };
export const BANK = { x0: 66, x1: 80, z0: -21.5, z1: DECK.z0 };
export const PILLAR = 2.3; // half its width
// The front row stands one kart back from the lip, and the corner pillar one kart in from the bank's
// side. That ledge is a way round to the flag for one kart at a time.
export const PILLARS = [[64.65, -8.2], [64.65, 2.8], [64.65, 13.9], [77.2, -8.2]];
export const CREST = [55, -29.3]; // the middle of the disc on the court
// The bridge leaves the corner of the crossing at 45 degrees. u runs along it from there, v across it
// toward the court: it lies between v = -WIDTH and 0, and the way down to the court beyond that.
// Its floor has STRIPES equal stripes, two kart lengths each, and the way down is as wide as the last 3.5.
export const STRIPES = 11;
export const BRIDGE = { width: 5.66, length: 42.2, access: 42.2 * (1 - 3.5 / STRIPES), run: 9 };
const corner = [13, -16.5];
export const onBridge = (u, v) => [corner[0] + (u + v) * Math.SQRT1_2, corner[1] + (v - u) * Math.SQRT1_2];
// The outer edges of the court, from the crossing to the base. They bend outward first and then back
// in, and the bridge comes down in the gap between the first two. The piece before that gap is in line
// with it, or the court would end short of the ramp.
export const NEAR_EDGE = [[13, -20.5], [22, -20.5], [25, -20.75], [28, -21.6], [31, -23], [34, -25.1], onBridge(BRIDGE.access - 4.2, BRIDGE.run), onBridge(BRIDGE.access, BRIDGE.run)];
export const FAR_EDGE = [onBridge(BRIDGE.length, BRIDGE.run), [52, -42.2], [55.5, -43.9], [59.5, -44.5], [64, -43.8], [69, -41.3], [73.5, -37.5], [77.5, -32.3], [80, -26.5], [80, BANK.z0]];
export const CLOSED_EDGE = [[13, 20.5], [22, 20.5], [27, 22.9], [32, 25], [37, 26.2], [53, 26.2], [57, 25.4], [61, 23.9]];

const rect = (x, X, z, Z) => [
  [x, z],
  [X, z],
  [X, Z],
  [x, Z],
];

// Round corners shared by the visible outline and the collider: arcs of a circle that begin this far from the
// corner. A corner can have its own distance as a third number.
const CORNER_STEPS = 6;
function round(points, r) {
  const out = [];
  points.forEach(([x, z, own = r], i) => {
    if (!own) return out.push([x, z]);
    const toward = ([a, b]) => {
      const f = Math.min(0.45, own / Math.hypot(a - x, b - z));
      return [(a - x) * f, (b - z) * f];
    };
    const [a, b] = toward(points.at(i - 1)),
      [c, d] = toward(points[(i + 1) % points.length]);
    // As a rational curve, which is an exact arc as long as both ends are equally far from the corner
    const reach = Math.min(Math.hypot(a, b), Math.hypot(c, d)),
      [p, q] = [reach / Math.hypot(a, b), reach / Math.hypot(c, d)];
    const w = Math.hypot(a * p - c * q, b * p - d * q) / (2 * reach);
    for (let j = 0; j <= CORNER_STEPS; j++) {
      const t = j / CORNER_STEPS,
        u = 1 - t,
        all = u * u + 2 * u * t * w + t * t;
      out.push([x + (a * p * u * u + c * q * t * t) / all, z + (b * p * u * u + d * q * t * t) / all]);
    }
  });
  return out;
}

export function showdown() {
  const platforms = [],
    walls = [],
    pads = [];
  // slope: [from, to, y0, y1] is y0 high at the first point and y1 at the second.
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
      ramp: slope && incline(...slope),
    };
    (['post', 'rail', 'pillar', 'baffle', 'block', 'tower', 'under', 'bollard'].includes(kind) ? walls : platforms).push(p);
  }
  function incline([x, z], [X, Z], y0, y1) {
    const dx = X - x, dz = Z - z;
    if (dx && dz) {
      const run = Math.hypot(dx, dz), nx = dx / run, nz = dz / run;
      return { axis: 'line', y0: y0 * W, y1: y1 * W, nx, nz, c: (x * nx + z * nz) * W, run: run * W };
    }
    const [low, high] = dx + dz > 0 ? [y0, y1] : [y1, y0];
    return { axis: dx ? 'x' : 'z', y0: low * W, y1: high * W };
  }
  // A barrier between two points. Y is the height of the ground at its far end.
  function rail([x, z], [X, Z], y = 0, Y = y, h = 1.25) {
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
      Math.min(y, Y) - 0.35,
      Math.max(y, Y) + h,
      Y === y ? 0.18 : 0,
      Y === y ? null : [[x, z], [X, Z], y + h, Y + h],
    );
    // Center line along the top. The renderer joins these into continuous barriers instead of
    // drawing overlapping collider boxes.
    walls.at(-1).line = [
      [x, y + h, z],
      [X, Y + h, Z],
    ].map((v) => v.map((n) => n * W));
  }

  // The crossing is a roof. The courts continue beneath it: a passage under each
  // end, joined by a corridor that runs straight under the middle. The bridges leave from two of its corners.
  const mouth = onBridge(0, -BRIDGE.width);
  add('hub', signs.flatMap((s) => [[-13, -24], [mouth[0] + mouth[1] + 24, -24], corner].map(turned(s))), TUNNEL_HEIGHT, PODIUM_HEIGHT);
  for (const s of signs) {
    const place = turned(s);
    const shape = (kind, outline, bottom, top, radius, slope) =>
      add(
        kind,
        outline.map(([x, z, r]) => [...place([x, z]), r]),
        bottom,
        top,
        radius,
        slope && [place(slope[0]), place(slope[1]), slope[2], slope[3]],
      );
    const fence = (points, ...heights) => {
      for (let i = 1; i < points.length; i++) rail(place(points[i - 1]), place(points[i]), ...heights);
    };

    // Under the crossing
    shape('under', [[13, 11.8], [7.6, 10.6], [4.6, 8.4], [4.6, -8.4], [7.6, -10.6], [13, -11.8]], -0.5, TUNNEL_HEIGHT);
    // The outer wall bulges in, so the passage bends past the corridor.
    shape('under', [[-9, -20.7], [-4.5, -17.2], [4.5, -17.2], [9, -20.7]], -0.5, TUNNEL_HEIGHT);
    for (const x of [-5.6, 5.6])
      shape('bollard', Array.from({ length: 12 }, (_, i) => {
        const a = (i * Math.PI) / 6;
        return [x + 1.7 * Math.cos(a), -8.5 + 1.7 * Math.sin(a)];
      }), -0.3, 1.1);
    fence([[-13, -20.5], [13, -20.5]]);

    // On the crossing: a wall closes each end, right up to the rail of the bridge. In front of it stands a
    // tall wedge that points at the other team's ramp: its long side makes the lane to the bridge, and its
    // plain side the way through the middle, between it and the other wedge.
    shape('tower', [[-12.4, -18.2, 1.8], [5.6, -18.2, 1.8], [8.75, -20.75, 0.4], [6, -23.5, 0.4], [-12.4, -23.5, 1.8]], 3, 8.2);
    shape('baffle', [[-7.35, -1.55, 1.2], [7.35, -10.9, 1.2], [6.9, -3.2, 2.4]], 3, 8.2);
    // A low triangle on the edge of the ramp, with its point down the slope. It stands in line with the fin
    // and the nose of the flag platform, four kart lengths from the tall wedges on both sides.
    shape('block', [[13, -3.8], [16.8, 0], [13, 3.8]], 1.8, 4.9, 1.2);

    // The court, cut into convex pieces wherever its edge bends outward
    const cuts = [0, ...NEAR_EDGE.slice(1, -1).map(([x]) => x)];
    const edgeAt = (edge, x) => {
      const i = Math.max(1, edge.findIndex(([X]) => X >= x)), [a, b] = [edge[i - 1], edge[i]];
      return [x, x <= a[0] ? a[1] : a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0])];
    };
    for (let i = 1; i < cuts.length; i++) {
      const [x, X] = [cuts[i - 1], cuts[i]];
      const closed = CLOSED_EDGE.filter(([a]) => a > x && a < X && a > 22);
      shape('court', [edgeAt(NEAR_EDGE, x), edgeAt(NEAR_EDGE, X), edgeAt(CLOSED_EDGE, X), ...closed.reverse(), edgeAt(CLOSED_EDGE, x)], -5, 0);
    }
    const last = cuts.at(-1);
    shape('court', [
      ...NEAR_EDGE.slice(-2), ...FAR_EDGE, [DECK.x1, 15], // hidden under the deck, where it has to stay convex
      ...CLOSED_EDGE.filter(([x]) => x > last).reverse(), edgeAt(CLOSED_EDGE, last),
    ], -5, 0);
    fence(NEAR_EDGE);
    fence(FAR_EDGE);
    fence(CLOSED_EDGE);

    shape('ramp', rect(13, 22, -11.8, 11.8), -0.8, PODIUM_HEIGHT, 0, [[13, 0], [22, 0], PODIUM_HEIGHT, 0]);
    shape('fin', [[27, -1.9, 1.5], [38, -1.1, 0.95], [38, 1.1, 0.95], [27, 1.9, 1.5]], 0, 0.97); // only just higher than the wings
    // A flat flag triangle meets the higher deck at a short vertical lip. Its big round corners tuck in under
    // the corner of the deck, where it goes on for a little.
    shape('apron', [[44.5, 0, 2.8], [55.7, -12.2, 2.6], [59, -12.2, 1.5], [DECK.x0 + 1.5, -10, 0], [DECK.x0 + 1.5, 10, 0], [59, 12.2, 1.5], [55.7, 12.2, 2.6]], 0, FLAG_HEIGHT);
    for (const d of signs) shape('wing', [[39.8, 1.5 * d, 4], [54.6, 18.2 * d, 3], [39.8, 14.8 * d, 2.8]], 0, 0.87);

    // The home deck reaches further to the closed side, where its team starts.
    shape('deck', [[DECK.x0, DECK.z0, 1.1], [DECK.x1, DECK.z0], [DECK.x1, DECK.z1], [DECK.x0, DECK.z1]], 0, DECK_HEIGHT);
    fence([[DECK.x0 + 0.43, DECK.z1], [DECK.x1, DECK.z1], [DECK.x1, DECK.z0]], DECK_HEIGHT);
    shape('bank', rect(BANK.x0, BANK.x1, BANK.z0, BANK.z1), -0.5, DECK_HEIGHT, 0, [[73, BANK.z1], [73, BANK.z0], DECK_HEIGHT, 0]);
    fence([[DECK.x1, BANK.z1], [DECK.x1, BANK.z0]], DECK_HEIGHT, 0);
    for (const [x, z] of PILLARS) shape('pillar', rect(x - PILLAR, x + PILLAR, z - PILLAR, z + PILLAR), DECK_HEIGHT, 13, 1.9);

    // One straight bridge from the crossing, and a wide way down from its end
    const { width, length, access, run } = BRIDGE;
    const strip = (u, U, v, V) => [onBridge(u, v), onBridge(U, v), onBridge(U, V), onBridge(u, V)];
    shape('bridge', strip(0, length, -width, 0), 1.7, 3);
    shape('access', strip(access, length, 0, run), -1, 3, 0, [onBridge(access, 0), onBridge(access, run), 3, 0]);
    fence([mouth, onBridge(length, -width), onBridge(length, 0)], 3);
    fence([onBridge(0, 0), onBridge(access, 0)], 3);
    for (const u of [access, length]) {
      if (u === access) fence([onBridge(u, 0.02), onBridge(u, run)], 2.95, -0.05);
      else fence([onBridge(u, 0), onBridge(u, run)], 3, -0.05);
      for (const [v, y] of [[0, 2.5], [run, 0]]) {
        const [x, z] = onBridge(u, v);
        shape('post', Array.from({ length: 10 }, (_, i) => [x + 0.8 * Math.cos((i * Math.PI) / 5), z + 0.8 * Math.sin((i * Math.PI) / 5)]), y, y + 2.2);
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
  boxSpots.push(spot(0, 0));
  // Under the crossing: each passage has a hall that opens onto the corridor.
  const core = node('tunnel', 0, 0, 0),
    halls = signs.map((d) => node((d < 0 ? 'N' : 'S') + ' tunnel hall', 0, d * 13.2, 0)),
    gates = signs.map((d) => node((d < 0 ? 'N' : 'S') + ' gate', d * 0.5, d * 12.9)),
    turns = [];
  for (const hall of halls) route('T', hall, core);
  for (const x of [-1.6, 1.6]) boxSpots.push(spot(x, 0, 0));
  for (const s of signs) {
    const team = s > 0 ? 'blue' : 'red';
    const at = (x, z, from) => spot(s * x, s * z, from);
    flagBases[team] = at(FLAG_X, 0);
    // Line up at the closed end of the deck, facing the bank, as in the recording.
    // The first spot is the middle of the back row. The chase camera fits behind it.
    spawns[team] = [16, 12.5, 9].flatMap((z) => [73, 70, 76].map((x) => ({
      ...at(x, z),
      yaw: s > 0 ? Math.PI : 0,
    })));
    // Twelve on each court and one on its bridge. These two are off either end of the fin.
    boxSpots.push(at(42, 0), at(24.8, 0));
    const flag = node(team, s * FLAG_X, 0),
      deck = node(team + ' deck', s * 71, s * -2.7),
      cross = node(team + ' crossing', s * 9.7, 0);
    wpEdges.push([deck, flag, '', 'drop']);
    route('M', cross, mid);
    // side: -1 is the side of the bank and the bridge, 1 the closed side
    for (const side of signs) {
      const d = s * side, end = signs.indexOf(d), lane = d < 0 ? 'N' : 'S', open = side < 0;
      const n = (label, x, z, from) => node(team + lane + label, s * x, s * side * z, from);
      const disc = open ? n(' disc', ...[CREST[0], -CREST[1]]) : n(' court', 49.5, 21.6),
        bend = n(' corner', 36.8, 19.6),
        foot = n(' approach', 29, 7.5),
        tip = n(' tip', 43, 1.7),
        ramp = n(' ramp', 13, 7.6),
        turn = n(' turn', open ? 8.6 : 7.4, 14.6);
      turns.push(turn);
      route('T', bend, n(' tunnel mouth', 19, 16.2, 0), n(' tunnel bend', 8.6, 14.6, 0), halls[end]);
      route('M', disc, bend, foot, ramp, cross);
      route('', ramp, turn, gates[end]);
      route('', disc, n(' cut', 58.2, 17.6), tip, n(' fin', 37.2, 3.2), foot);
      // Carriers can drive off the nose to the court. Returning needs the bank.
      wpEdges.push([flag, tip, '', 'drop']);
      // Beside the flag, in the alley, in the middle of the triangle, then along the edge of the court
      for (const [x, z] of [[52.5, 4], [49.6, 8.6], [44.7, 11.5], ...(open ? [[36.1, 18]] : [[46.5, 20.8], [30.4, 19]])])
        boxSpots.push(at(x, side * z));
      if (!open) continue;
      route('', deck, n(' ledge', 71, 9), n(' bank', 73, 23.5), disc);
      // Straight from the disc up the ramp, then along the bridge to the crossing
      const middle = -BRIDGE.width / 2,
        up = (label, u, v = middle) => node(team + lane + label, ...turned(s)(onBridge(u, v)));
      route(lane, disc, up(' elbow', 35), up(' span', 16), up(' junction', -1.6), turn);
      // No box on the bank, the ramp from the court up to the spawn deck
      boxSpots.push(at(...CREST), at(...onBridge(29, middle)));
    }
  }
  for (const d of signs) boxSpots.push(spot(d * 0.5, d * 12.4), spot(0, d * 13.2, 0));
  return {
    platforms,
    walls,
    pads,
    flagBases,
    spawns,
    boxSpots,
    waypoints,
    wpEdges,
    BOUNDS: { x0: -83 * W, x1: 83 * W, z0: -53 * W, z1: 53 * W },
  };
}
