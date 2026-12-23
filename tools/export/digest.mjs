// The checksum of a snapshot, as the recorded games carry it (the "snaps" rows of
// sim/tests/golden/transcript-*.json, see retired/transcript.mjs). It is kept apart from the
// recorder because it outlived it: tests/server-game.test.js checks the Rust server's
// snapshots against a recording with it, and needs no JavaScript server to do so.

// Everything in a snapshot that is a whole number, as one line of text, hashed. The same
// function is in sim/tests/transcript.rs: change both or neither.
export function digestText(m) {
  const parts = [m.ph, m.w ?? '-', m.tl, m.sc[0], m.sc[1], '|'];
  for (const p of m.p) parts.push(p[0], p[5], p[6], p[7], p[8], p[9], p[10], ';');
  parts.push('|');
  for (const f of m.f) parts.push(f[0], f[4], f[5], ';');
  parts.push('|', m.b, '|');
  for (const r of m.r) parts.push(r[0], r[1], r[8], r[9], r[10], r[11], r[12], r.length > 13 ? 1 : 0, ';');
  parts.push('|');
  for (const t of m.m) parts.push(t[0], t[4], t[5], t[6], ';');
  parts.push('|');
  for (const g of m.g) parts.push(g[0], g[4], ';');
  parts.push('|', m.e.length);
  if (m.self) parts.push('|', m.self.q, m.self.ack, m.self.gives, m.self.owed, m.self.kart.grounded ? 1 : 0, m.self.kart.hops);
  return parts.join(',');
}

export function digest(m) {
  let hash = 2166136261;
  for (const c of digestText(m)) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619) >>> 0;
  return hash;
}
