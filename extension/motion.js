// Sparse block matching. Work in a small, aspect-preserving copy of the tab.
// Ignore the usual HUD, the kart and the weapon button.
export const WIDTH = 192;
const median = a => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];

export function measure(previous, current, height, dt, sourceWidth) {
  if (dt <= 0 || dt > 150 || previous.length !== current.length) return null;
  const shifts = [];
  const radius = 8;
  for (let row = 0; row < 6; row++) {
    const y = Math.floor(height * (0.28 + row * 0.103));
    if (y < 12 || y >= height - 12) continue;
    for (let x = 16; x < WIDTH - 12; x += 16) {
      if (row >= 2 && Math.abs(x - WIDTH / 2) < 28) continue;
      if (row >= 4 && x > WIDTH * 0.78) continue;
      const origin = y * WIDTH + x;
      let lo = 255, hi = 0;
      for (let j = -3; j <= 3; j++) {
        for (let i = -3; i <= 3; i++) {
          const v = previous[origin + j * WIDTH + i];
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
        }
      }
      if (hi - lo < 14) continue;
      let best = Infinity, second = Infinity, shift = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const offset = dy * WIDTH + dx;
          let error = 0;
          for (let j = -3; j <= 3 && error < second; j++) {
            const p = origin + j * WIDTH;
            for (let i = p - 3; i <= p + 3; i++) error += Math.abs(previous[i] - current[i + offset]);
          }
          if (error < best) {
            second = best;
            best = error;
            shift = Math.hypot(dx, dy);
          } else if (error < second) second = error;
        }
      }
      // Reject flat edges with equally plausible matches and strong occlusions.
      if (best < 49 * 16 && best < second * 0.96) shifts.push(shift);
    }
  }
  if (shifts.length < 3) return null;
  return { speed: median(shifts) * sourceWidth / WIDTH * 1000 / dt, matches: shifts.length };
}

// Smooth over a short window and estimate the local slope by least squares.
// Never treat missing frames as stationary or differentiate across large gaps.
export function analyze(samples) {
  return samples.map((s, i) => {
    if (s.speed == null) return { ...s, acceleration: null };
    let left = i, right = i;
    while (left && s.t - samples[left - 1].t <= 165 && samples[left - 1].speed != null) left--;
    while (right + 1 < samples.length && samples[right + 1].t - s.t <= 165 && samples[right + 1].speed != null) right++;
    let x = 0, y = 0, xx = 0, xy = 0;
    const n = right - left + 1;
    for (let j = left; j <= right; j++) {
      const dt = samples[j].t - s.t;
      x += dt;
      y += samples[j].speed;
      xx += dt * dt;
      xy += dt * samples[j].speed;
    }
    const slope = n >= 3 && samples[right].t - samples[left].t >= 100
      ? 1000 * (n * xy - x * y) / (n * xx - x * x) : null;
    return { ...s, speed: Math.round(y / n), acceleration: slope == null ? null : Math.round(slope) };
  });
}

export function wHolds(events, duration) {
  const holds = [];
  let start = null;
  for (const event of events) {
    if (event.code !== 'KeyW') continue;
    if (event.down) start ??= event.t;
    else if (start !== null) {
      holds.push({ start, end: event.t });
      start = null;
    }
  }
  if (start !== null) holds.push({ start, end: duration });
  return holds;
}
