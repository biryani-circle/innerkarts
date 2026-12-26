// When to draw the next frame.
//
// Browsers run requestAnimationFrame once per screen refresh, so a 120 Hz screen never shows
// more than 120 FPS however fast the game is. On this computer (localhost) the next frame
// starts as soon as the graphics chip is done with the last one instead, to see the real
// maximum. Everyone else keeps the normal pace: the extra frames never reach a screen, they
// only cost battery.
export const uncapped = (host) => ['localhost', '127.0.0.1', '[::1]'].includes(host);

// Returns next(draw), which calls draw(time) once, like requestAnimationFrame.
export function frames(gl, free = uncapped(location.hostname)) {
  if (!free) return (draw) => requestAnimationFrame(draw);
  const { port1, port2 } = new MessageChannel();
  let draw = null, fence = null;
  port1.onmessage = () => {
    // Without this wait frames would only pile up in front of the chip and the count would lie
    if (fence && !gl.isContextLost() && gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED) return port2.postMessage(0);
    if (fence) gl.deleteSync(fence);
    fence = null;
    const now = draw;
    draw = null;
    now(performance.now());
    fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
  };
  return (next) => {
    draw = next;
    // A hidden tab rests, as it does with requestAnimationFrame
    if (document.hidden) requestAnimationFrame(() => port2.postMessage(0));
    else port2.postMessage(0);
  };
}
