// Fitted to the supplied 16:9 capture. Distances are in Inner Karts units.
// Keep the lens and pitch fixed while the chase distance changes.
export function referenceCamera(fraction) {
  const t = Math.min(1, Math.max(0, fraction));
  const back = 16.47 + 3.36 * t;
  const up = 11.03 + 0.14 * t;
  const pitch = 24.64;
  return { back, up, pitch, fov: 60, aimHeight: up - (back + 5) * Math.tan(pitch * Math.PI / 180) };
}
