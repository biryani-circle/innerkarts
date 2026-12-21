// Chrome MediaRecorder writes a streaming WebM with an open Segment and no
// duration. Add a Duration element to Info so the replay can seek immediately.
// Keep media chunks as Blob slices, even for multi-minute recordings.
export async function withDuration(blob, ms) {
  const bytes = new Uint8Array(await blob.slice(0, 4096).arrayBuffer());
  const view = new DataView(bytes.buffer);
  function element(at) {
    const width = p => 1 + Math.clz32(bytes[p]) - 24;
    const idSize = width(at);
    if (idSize > 4) return null;
    let id = 0;
    for (let i = 0; i < idSize; i++) id = id * 256 + bytes[at++];
    const count = width(at);
    if (count > 8 || at + count > bytes.length) return null;
    const sizeAt = at;
    let size = bytes[at++] & (255 >> count);
    let open = size === (255 >> count);
    for (let i = 1; i < count; i++) {
      open &&= bytes[at] === 255;
      size = size * 256 + bytes[at++];
    }
    return { id, sizeAt, count, open, start: at, end: at + size, size };
  }
  const header = element(0);
  if (header?.id !== 0x1a45dfa3) return blob;
  const segment = element(header.end);
  if (segment?.id !== 0x18538067 || !segment.open) return blob;
  const info = element(segment.start);
  if (info?.id !== 0x1549a966 || info.end > bytes.length || info.size + 11 >= 2 ** (7 * info.count) - 1) return blob;
  let scale = 1000000;
  for (let p = info.start; p < info.end;) {
    const field = element(p);
    if (!field || field.end > info.end || field.id === 0x4489) return blob;
    if (field.id === 0x2ad7b1) {
      scale = 0;
      for (let i = field.start; i < field.end; i++) scale = scale * 256 + view.getUint8(i);
    }
    p = field.end;
  }
  const duration = new Uint8Array([0x44, 0x89, 0x88, 0, 0, 0, 0, 0, 0, 0, 0]);
  new DataView(duration.buffer).setFloat64(3, ms * 1e6 / scale);
  let size = info.size + duration.length;
  for (let i = info.start - 1; i >= info.sizeAt; i--) {
    bytes[i] = size % 256;
    size = Math.floor(size / 256);
  }
  bytes[info.sizeAt] |= 256 >> info.count;
  return new Blob([bytes.subarray(0, info.end), duration, blob.slice(info.end)], { type: blob.type });
}
