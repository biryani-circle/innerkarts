// Smoothing that looks the same at any frame rate, and when frames are unevenly spaced.

// The share of the way to a goal to cover in dt seconds, at rate k per second.
export const ease = (k, dt) => 1 - Math.exp(-k * dt);

// How far behind a moving goal to be after dt seconds of following it at rate k.
// gap: how far behind it was before. step: how far the goal moved in that time.
// Easing toward the goal by a share per frame leaves a gap that depends on the length of that
// frame, so on a screen that draws 14 and 21 ms frames in turn the gap trembles, and with it the kart on screen.
// This is exact for a goal that moves steadily: the gap settles at speed / k whatever the frames do.
export function trail(gap, step, k, dt) {
  if (!(dt > 0)) return gap + step;
  const lead = step / (k * dt);
  return lead + (gap - lead) * Math.exp(-k * dt);
}

// Shrinks every offset toward nothing like a spring that does not bounce: gently at first, so
// that what is drawn with it never changes its speed at a stroke. drift: how fast each one is
// changing. k: per second, and about 5 / k seconds later the offsets are gone.
export function settle(offset, drift, k, dt) {
  const fade = Math.exp(-k * dt);
  for (const key of Object.keys(offset)) {
    const pull = drift[key] + k * offset[key];
    offset[key] = (offset[key] + pull * dt) * fade;
    drift[key] = (drift[key] - k * pull * dt) * fade;
  }
}

// The shortest way round from one angle to another
export const turn = (a) => Math.atan2(Math.sin(a), Math.cos(a));
