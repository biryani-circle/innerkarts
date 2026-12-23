export const KART_RADIUS = 1.3;
// Nose and tail reach this much further than the sides.
export const KART_REACH = 0.85;
export const KART_HEIGHT = 1.5;
export const STEP = 0.7;
// The nose is ahead of the wheels, so near the top of a ramp it sees a taller step.
const NOSE_STEP = 1;
// A kart held against a wall keeps enough wheel speed to steer at the full rate.
const WALL_SPEED = 8.4;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function topAt(p, x, z) {
  if (!p.ramp) return p.top ?? p.y1;
  const r = p.ramp;
  const t = r.axis === 'x' ? (x - p.x0) / (p.x1 - p.x0) : (z - p.z0) / (p.z1 - p.z0);
  return r.y0 + (r.y1 - r.y0) * clamp(t, 0, 1);
}

const box = (p) => [
  { nx: 1, nz: 0, c: p.x0 }, { nx: -1, nz: 0, c: -p.x1 },
  { nx: 0, nz: 1, c: p.z0 }, { nx: 0, nz: -1, c: -p.z1 },
];

// Room a kart at this heading needs in front of a face: a capsule along its length.
const reach = (e, yaw) => KART_RADIUS + KART_REACH * Math.abs(Math.sin(yaw) * e.nx + Math.cos(yaw) * e.nz);
// Squared distance on the ground from a point to the middle line of a kart's body
export function bodyDist2(k, p) {
  const fx = Math.sin(k.yaw), fz = Math.cos(k.yaw), dx = p.x - k.x, dz = p.z - k.z;
  const t = clamp(dx * fx + dz * fz, -KART_REACH, KART_REACH);
  return (dx - fx * t) ** 2 + (dz - fz * t) ** 2;
}
// Do two karts touch, counting their full length? pad is the extra room allowed.
export function bodiesTouch(a, b, pad = 0) {
  const r2 = (KART_RADIUS * 2 + pad) ** 2;
  for (const [k, o] of [[a, b], [b, a]]) {
    const fx = Math.sin(o.yaw) * KART_REACH, fz = Math.cos(o.yaw) * KART_REACH;
    for (const t of [-1, 0, 1]) if (bodyDist2(k, { x: o.x + fx * t, z: o.z + fz * t }) < r2) return true;
  }
  return false;
}
function touches(p, x, z, yaw) {
  const r = KART_RADIUS + KART_REACH;
  if (x < p.x0 - r || x > p.x1 + r || z < p.z0 - r || z > p.z1 + r) return false;
  for (const e of p.edges ?? box(p)) if (x * e.nx + z * e.nz < e.c - reach(e, yaw) - 1e-7) return false;
  return true;
}
// Does the side of p stop a kart here, rather than being low enough to drive onto?
function stops(p, x, z, y, yaw, fenced) {
  const above = fenced ? Infinity : topAt(p, x, z) - y;
  if (above <= STEP) return false;
  return contains(p, x, z, KART_RADIUS) || (yaw !== undefined && above > NOSE_STEP && touches(p, x, z, yaw));
}
// The face a kart is closest to leaving through, and how far that is
function exit(p, k) {
  let depth = Infinity, face;
  for (const e of p.edges ?? box(p)) {
    const overlap = k.x * e.nx + k.z * e.nz - e.c + reach(e, k.yaw);
    if (overlap < depth) { depth = overlap; face = e; }
  }
  return { depth, face };
}

// Convex outlines use inward-facing half planes. The expanded edge test gives
// a kart a small clearance around angled curbs and the sides of pillars.
function contains(p, x, z, r) {
  if (x < p.x0 - r || x > p.x1 + r || z < p.z0 - r || z > p.z1 + r) return false;
  if (p.edges) {
    for (const e of p.edges) if (x * e.nx + z * e.nz < e.c - r - 1e-7) return false;
  } else if (r) {
    const dx = x - clamp(x, p.x0, p.x1),
      dz = z - clamp(z, p.z0, p.z1);
    if (dx * dx + dz * dz > r * r) return false;
  }
  return true;
}

export function surfaceQueries(platforms, walls) {
  // A small spatial index keeps bot sight lines and swept projectiles inexpensive.
  const cell = (v) => Math.floor(v / 24);
  const grid = new Map(),
    empty = [];
  for (const p of [...platforms, ...walls]) {
    const r = KART_RADIUS + KART_REACH;
    for (let i = cell(p.x0 - r); i <= cell(p.x1 + r); i++) {
      for (let j = cell(p.z0 - r); j <= cell(p.z1 + r); j++) {
        const id = i * 1024 + j;
        if (!grid.has(id)) grid.set(id, []);
        grid.get(id).push(p);
      }
    }
  }
  const near = (x, z) => grid.get(cell(x) * 1024 + cell(z)) || empty;
  function groundAt(x, z, y) {
    let best = -Infinity;
    for (const p of near(x, z)) {
      if (!contains(p, x, z, 0)) continue;
      const t = topAt(p, x, z);
      if (t <= y + STEP && t > best) best = t;
    }
    return best;
  }
  // The same ground with its slope, written into out: dx and dz are the rise per unit along x and z.
  // They come from the ramp itself, so they are exact and change only where the visible slope does.
  function footing(x, z, y, out) {
    out.y = -Infinity;
    out.dx = out.dz = 0;
    for (const p of near(x, z)) {
      if (!contains(p, x, z, 0)) continue;
      const t = topAt(p, x, z), r = p.ramp;
      if (t > y + STEP || t <= out.y) continue;
      out.y = t;
      out.dx = r?.axis === 'x' ? (r.y1 - r.y0) / (p.x1 - p.x0) : 0;
      out.dz = r?.axis === 'z' ? (r.y1 - r.y0) / (p.z1 - p.z0) : 0;
    }
    return out;
  }
  // The rear wheels can climb a side triangle or the step between the flag and the pillars.
  function reverseLedge(k, x, z) {
    for (const p of near(x, z)) {
      // Only the front lip of the home deck can be climbed from the flag.
      const deck = p.kind === 'deck';
      if (!deck && p.kind !== 'wing') continue;
      if (deck && (p.top - k.y > KART_HEIGHT || !near(k.x, k.z).some(
        (base) => base.kind === 'apron' && contains(base, k.x, k.z, 0),
      ))) continue;
      if (!touches(p, x, z, k.yaw) || contains(p, k.x, k.z, 0)) continue;
      const { face } = exit(p, { x, z, yaw: k.yaw });
      if (deck && face.nx * Math.sign(x) < 0.99) continue;
      if (Math.sin(k.yaw) * face.nx + Math.cos(k.yaw) * face.nz > -0.35) continue;
      if ((x - k.x) * face.nx + (z - k.z) * face.nz <= 0) continue;
      if (p.top >= k.y - STEP) return p.top;
    }
    return null;
  }
  // An outer rail reaches up to the sky, except for a kart on a floor that passes over it.
  const floors = new Set(platforms);
  function fenced(p, x, z, y) {
    if (!p.fence) return false;
    for (const q of near(x, z)) {
      if (!floors.has(q) || !contains(q, x, z, 0)) continue;
      const t = topAt(q, x, z);
      if (t > p.top + 0.1 && t <= y + STEP) return false;
    }
    return true;
  }
  // With a heading, the kart's full length has to fit.
  function blocked(x, z, y, yaw) {
    for (const p of near(x, z)) {
      if ((p.bottom ?? p.y0) >= y + KART_HEIGHT || (!p.fence && (p.top ?? p.y1) <= y + STEP)) continue;
      if (stops(p, x, z, y, yaw, fenced(p, x, z, y))) return true;
    }
    return false;
  }
  // Rolling off an edge leaves the tail over the platform. Ease the kart clear
  // while it is still within a step of the top, before the side turns solid.
  function slideOff(k, distance) {
    for (const p of near(k.x, k.z)) {
      const above = topAt(p, k.x, k.z) - k.y;
      if (above <= 0 || above > NOSE_STEP || !touches(p, k.x, k.z, k.yaw) || contains(p, k.x, k.z, 0)) continue;
      const { depth, face } = exit(p, k), move = Math.min(distance, depth + 0.001);
      if (blocked(k.x - face.nx * move, k.z - face.nz * move, k.y, k.yaw)) continue;
      k.x -= face.nx * move;
      k.z -= face.nz * move;
    }
  }
  // Move a kart out through the closest face. Overlap left by falling or turning
  // is released at most limit units at a time, so it never jumps sideways.
  function separateKart(k, slide = false, limit = Infinity) {
    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      for (const p of near(k.x, k.z)) {
        if ((p.bottom ?? p.y0) >= k.y + KART_HEIGHT || !stops(p, k.x, k.z, k.y, k.yaw, fenced(p, k.x, k.z, k.y))) continue;
        const { depth, face } = exit(p, k), move = Math.min(depth + 0.001, limit);
        if (move <= 0) continue;
        limit -= move;
        k.x -= face.nx * move;
        k.z -= face.nz * move;
        if (slide) {
          // Strip only inward velocity. A glancing hit keeps the tangential
          // component and a square hit cannot store speed against the wall.
          const into = k.vx * face.nx + k.vz * face.nz;
          if (into > 0) {
            k.vx -= into * face.nx;
            k.vz -= into * face.nz;
            const along = Math.hypot(k.vx, k.vz);
            k.speed = Math.sign(k.speed) * Math.min(Math.abs(k.speed), Math.max(along + 1.5, WALL_SPEED));
          }
        }
        moved = true;
      }
      if (!moved) break;
    }
  }
  function solidAt(x, y, z) {
    for (const p of near(x, z)) {
      if (y >= (p.bottom ?? p.y0) && y <= topAt(p, x, z) && contains(p, x, z, 0)) return true;
    }
    return false;
  }
  // The face a small object enters between a, in the open, and b, inside something solid or under
  // its top. Returns the outward normal and f, the fraction of the way at which they touch.
  function surfaceHit(a, b) {
    let best = null;
    for (const p of near(b.x, b.z)) {
      const r = p.ramp, dx = r?.axis === 'x' ? (r.y1 - r.y0) / (p.x1 - p.x0) : 0, dz = r?.axis === 'z' ? (r.y1 - r.y0) / (p.z1 - p.z0) : 0;
      if (!contains(p, b.x, b.z, 0) || b.y > topAt(p, b.x, b.z)) continue;
      const top = topAt(p, b.x, b.z), bottom = p.bottom ?? p.y0;
      if (b.y < bottom && a.y < bottom) continue;
      let f = -1, n = null;
      // Each face as the distance outside it at a and at b. The last one crossed is where it goes in.
      const face = (from, to, x, y, z) => {
        if (from < 0 || from - to < 1e-9) return;
        const t = from / (from - to);
        if (t > f) { f = t; n = { x, y, z }; }
      };
      const len = Math.hypot(dx, 1, dz);
      face(a.y - (top + (a.x - b.x) * dx + (a.z - b.z) * dz), b.y - top, -dx / len, 1 / len, -dz / len);
      if (b.y >= bottom) face(bottom - a.y, bottom - b.y, 0, -1, 0);
      for (const e of p.edges ?? box(p)) face(e.c - a.x * e.nx - a.z * e.nz, e.c - b.x * e.nx - b.z * e.nz, -e.nx, 0, -e.nz);
      if (n && (!best || f < best.f)) best = { f: Math.min(1, f), n };
    }
    return best;
  }
  return { groundAt, footing, surfaceHit, blocked, solidAt, separateKart, reverseLedge, slideOff };
}
