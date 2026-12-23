// Holds drawing to a steady frame rate on a screen that refreshes faster.
// The browser calls back once per screen refresh; the pacer says which of those calls to draw on.
const EARLY = 2.5; // ms before its time that a frame may be drawn: the callbacks never arrive exactly on time

export class Pacer {
  constructor(fps = 60) {
    this.due = 0; // when the next frame should be drawn
    this.skipped = false; // a callback went by without drawing since the last frame
    this.set(fps);
  }

  // fps: frames per second, or 'max' to draw on every callback
  set(fps) { this.step = fps === 'max' ? 0 : 1000 / fps; }

  // t: the time the browser passed to the callback. True when this callback should draw.
  draw(t) {
    if (!this.step) return true;
    if (this.due - t > EARLY) { this.skipped = true; return false; }
    // Frames are counted from the last time one was due, not from when it was drawn, so a 144 Hz screen
    // still averages the target. Two cases count from now instead: a long wait (a hidden tab, a slow
    // machine) is not caught up on, and a screen that is only a touch fast (60.1 Hz) never drops a frame.
    const late = t - this.due > this.step, touchFast = !this.skipped && t < this.due;
    if (late || touchFast) this.due = t;
    this.due += this.step;
    this.skipped = false;
    return true;
  }
}
