export const KART_RADIUS = 1.3;
export const KART_HEIGHT = 1.5;
export const STEP = 0.7;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function topAt(p, x, z) {
  if (!p.ramp) return p.top ?? p.y1;
  const r = p.ramp;
  const t = r.axis === 'x' ? (x - p.x0) / (p.x1 - p.x0) : (z - p.z0) / (p.z1 - p.z0);
  return r.y0 + (r.y1 - r.y0) * clamp(t, 0, 1);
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
    for (let i = cell(p.x0 - KART_RADIUS); i <= cell(p.x1 + KART_RADIUS); i++) {
      for (let j = cell(p.z0 - KART_RADIUS); j <= cell(p.z1 + KART_RADIUS); j++) {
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
  // The rear wheels can climb a side triangle or the step between the flag and the pillars.
  function reverseLedge(k, x, z) {
    for (const p of near(x, z)) {
      // Only the front lip of the home deck can be climbed from the flag.
      const deck = p.kind === 'deck';
      if (!deck && p.kind !== 'wing') continue;
      if (deck && (p.top - k.y > KART_HEIGHT || !near(k.x, k.z).some(
        (base) => base.kind === 'apron' && contains(base, k.x, k.z, 0),
      ))) continue;
      if (!contains(p, x, z, KART_RADIUS) || contains(p, k.x, k.z, 0)) continue;
      let closest = Infinity, face;
      for (const e of p.edges) {
        const distance = x * e.nx + z * e.nz - e.c;
        if (distance < closest) { closest = distance; face = e; }
      }
      if (deck && face.nx * Math.sign(x) < 0.99) continue;
      if (Math.sin(k.yaw) * face.nx + Math.cos(k.yaw) * face.nz > -0.35) continue;
      if ((x - k.x) * face.nx + (z - k.z) * face.nz <= 0) continue;
      if (p.top >= k.y - STEP) return p.top;
    }
    return null;
  }
  function blocked(x, z, y) {
    for (const p of near(x, z)) {
      if ((p.bottom ?? p.y0) >= y + KART_HEIGHT || (p.top ?? p.y1) <= y + STEP) continue;
      if (contains(p, x, z, KART_RADIUS) && topAt(p, x, z) > y + STEP) return true;
    }
    return false;
  }
  // Dropping off an edge can leave part of the kart inside the expanded
  // footprint. Separate it along the closest outward normal before driving.
  function separateKart(k, slide = false) {
    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      for (const p of near(k.x, k.z)) {
        if ((p.bottom ?? p.y0) >= k.y + KART_HEIGHT || topAt(p, k.x, k.z) <= k.y + STEP ||
            !contains(p, k.x, k.z, KART_RADIUS)) continue;
        const edges = p.edges ?? [
          { nx: 1, nz: 0, c: p.x0 }, { nx: -1, nz: 0, c: -p.x1 },
          { nx: 0, nz: 1, c: p.z0 }, { nx: 0, nz: -1, c: -p.z1 },
        ];
        let depth = Infinity, face;
        for (const e of edges) {
          const overlap = k.x * e.nx + k.z * e.nz - e.c + KART_RADIUS;
          if (overlap < depth) { depth = overlap; face = e; }
        }
        k.x -= face.nx * (depth + 0.001);
        k.z -= face.nz * (depth + 0.001);
        if (slide) {
          // Strip only inward velocity. A glancing hit keeps the tangential
          // component and a square hit cannot store speed against the wall.
          const into = k.vx * face.nx + k.vz * face.nz;
          if (into > 0) {
            k.vx -= into * face.nx;
            k.vz -= into * face.nz;
            const along = Math.hypot(k.vx, k.vz);
            k.speed = Math.sign(k.speed) * Math.min(Math.abs(k.speed), along + 1.5);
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
  return { groundAt, blocked, solidAt, separateKart, reverseLedge };
}
