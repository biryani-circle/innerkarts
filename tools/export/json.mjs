// How exported data is written. The files are checked in and compared byte for byte, so the
// same data always has to give the same text.

// JSON has no way to write these, so they travel as their JavaScript names. The Rust side
// turns the names back into numbers (js::number_or_name). Queries return -Infinity for
// "no ground here" and the game calculates with it, so it must survive the trip.
const NAMED = new Map([[Infinity, 'Infinity'], [-Infinity, '-Infinity']]);

function scalar(v) {
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return '"NaN"';
    if (NAMED.has(v)) return `"${NAMED.get(v)}"`;
    // JSON.stringify drops the sign of a negative zero. The JSON grammar allows it.
    return Object.is(v, -0) ? '-0' : JSON.stringify(v);
  }
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
  throw new TypeError(`cannot export a ${typeof v}`);
}

const isObject = (v) => v !== null && typeof v === 'object';

// On one line, with the keys in the order the game created them. That order is part of the
// data: a weapon's place among the keys of WEAPONS is its number on the wire.
function compact(v) {
  if (Array.isArray(v)) return `[${v.map(compact).join(',')}]`;
  if (isObject(v)) return `{${Object.entries(v).map(([k, e]) => `${JSON.stringify(k)}:${compact(e)}`).join(',')}}`;
  return scalar(v);
}

// The first `depth` levels get a line for every entry and everything below is compact, so a
// change to one platform or one weapon shows up as one changed line.
export function stringify(value, depth = 2) {
  const write = (v, level) => {
    const open = isObject(v) && level < depth && Object.keys(v).length > 0;
    if (!open) return compact(v);
    const pad = '  '.repeat(level + 1), end = '  '.repeat(level);
    const entries = Array.isArray(v)
      ? v.map((e) => write(e, level + 1))
      : Object.entries(v).map(([k, e]) => `${JSON.stringify(k)}: ${write(e, level + 1)}`);
    const [a, b] = Array.isArray(v) ? '[]' : '{}';
    return `${a}\n${entries.map((e) => pad + e).join(',\n')}\n${end}${b}`;
  };
  return write(value, 0) + '\n';
}

// A copy with only what JSON can carry. Functions are behaviour, not data: they are left out
// and their names collected, so the list of what still has to be ported by hand is exact.
export function plainData(value, path, skipped) {
  if (typeof value === 'function') {
    skipped.push(path);
    return undefined;
  }
  if (Array.isArray(value)) {
    // Extra properties on an array (a rail's crest line, a slash path's yaw) would be lost.
    return value.map((v, i) => {
      const copy = plainData(v, `${path}[${i}]`, skipped);
      if (copy === undefined) throw new TypeError(`${path}[${i}] is not data`);
      return copy;
    });
  }
  if (isObject(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const copy = plainData(v, `${path}.${k}`, skipped);
      if (copy !== undefined) out[k] = copy;
    }
    return out;
  }
  if (value === undefined) return undefined;
  return value;
}

// Is a file on disk still what the export would write? Nearly always the two texts are the
// same. They may differ in the last digit of a few numbers when the file was written on
// another kind of processor: an arena places some pieces with Math.sin and Math.cos, and
// V8 does not compute those alike on ARM and on Intel. That is not a stale file, so numbers
// only have to agree to twelve digits. Everything else has to be identical.
export function sameExport(onDisk, fresh) {
  if (onDisk === fresh) return true;
  let old;
  try { old = JSON.parse(onDisk); } catch { return false; }
  return sameData(old, JSON.parse(fresh));
}

function sameData(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));
  if (!isObject(a) || !isObject(b)) return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a), others = Object.keys(b);
  // Keys in the same order too: the order is data.
  return keys.length === others.length && keys.every((k, i) => k === others[i] && sameData(a[k], b[k]));
}
