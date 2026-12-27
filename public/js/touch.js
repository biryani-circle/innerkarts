// Driving with two thumbs: a stick on the left, the weapon itself as the button on the right.
const RADIUS = 56;       // from the middle of the stick to its rim, in pixels
const DEAD = 0.24;       // a resting thumb does nothing
const FOLLOW = 1.35;     // further out than this and the stick comes along with the thumb
const STEPS = 8;         // each new steering value is a message, so a trembling thumb must not make many
const DRIVE_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'];

// Where the thumb is from the middle of the stick, in radii, x to the right and y down.
// Any direction drives at full speed, so a hard turn does not slow the kart. Only the lower quarter reverses.
export function stickInput(x, y) {
  const far = Math.hypot(x, y);
  if (far < DEAD) return { throttle: 0, steer: 0 };
  const side = x / Math.max(1, far);
  const steer = Math.min(1, Math.max(0, (Math.abs(side) - 0.12) / 0.68));
  return { throttle: y / far > 0.72 ? -1 : 1, steer: Math.sign(side) * Math.round(steer * STEPS) / STEPS || 0 };
}

// on: { press(), release(cancelled), tap() }. tap comes with every new touch, before anything else it does.
export function bindTouch(layer, stick, button, on) {
  const root = document.documentElement, knob = stick.firstElementChild;
  let thumb = null, finger = null, x0 = 0, y0 = 0;
  let input = null;

  const use = (yes) => root.classList.toggle('touch', yes);
  use(matchMedia('(hover: none) and (pointer: coarse)').matches);
  // A laptop can have both. Whatever was used last counts.
  window.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') use(true); }, true);
  window.addEventListener('keydown', (e) => { if (DRIVE_KEYS.includes(e.code) && !e.target.closest?.('input')) use(false); });

  const place = (x, y) => { stick.style.left = `${x}px`; stick.style.top = `${y}px`; };
  function move(e) {
    let x = (e.clientX - x0) / RADIUS, y = (e.clientY - y0) / RADIUS;
    const far = Math.hypot(x, y);
    if (far > FOLLOW) {
      const extra = 1 - FOLLOW / far;
      x0 += x * extra * RADIUS; y0 += y * extra * RADIUS;
      x -= x * extra; y -= y * extra;
      place(x0, y0);
    }
    input = stickInput(x, y);
    const shown = 1 / Math.max(1, far > FOLLOW ? FOLLOW : far);
    knob.style.transform = `translate(${x * shown * RADIUS}px, ${y * shown * RADIUS}px)`;
  }
  function letGo() {
    thumb = input = null;
    stick.classList.remove('held');
    stick.style.left = stick.style.top = knob.style.transform = '';
  }

  // preventDefault also keeps the browser from sending the same touch again as a mouse click
  layer.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    e.preventDefault();
    on.tap();
    if (thumb !== null || e.clientX > innerWidth * 0.55) return;
    thumb = e.pointerId;
    layer.setPointerCapture(thumb);
    // Never so close to the edge that there is no room to steer that way
    x0 = Math.max(RADIUS + 8, e.clientX);
    y0 = Math.min(innerHeight - RADIUS - 8, e.clientY);
    place(x0, y0);
    stick.classList.add('held');
    move(e);
  });
  layer.addEventListener('pointermove', (e) => { if (e.pointerId === thumb) move(e); });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
    layer.addEventListener(type, (e) => { if (e.pointerId === thumb) letGo(); });

  button.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    e.preventDefault();
    on.tap();
    if (finger !== null) return;
    finger = e.pointerId;
    button.setPointerCapture(finger);
    button.classList.add('held');
    on.press();
  });
  const lift = (e, cancelled) => {
    if (e.pointerId !== finger) return;
    finger = null;
    button.classList.remove('held');
    on.release(cancelled);
  };
  button.addEventListener('pointerup', (e) => lift(e, false));
  button.addEventListener('pointercancel', (e) => lift(e, true));
  // Holding to aim must not open the browser's own menu
  for (const el of [layer, button]) el.addEventListener('contextmenu', (e) => { if (root.classList.contains('touch')) e.preventDefault(); });

  return {
    get on() { return root.classList.contains('touch'); },
    get input() { return input; },
    release() { letGo(); finger = null; button.classList.remove('held'); },
  };
}

// Phones that allow it play on the whole screen, sideways. An iPhone does so from its home screen.
export async function fillScreen() {
  if (!screen.orientation?.lock || !document.fullscreenEnabled) return;
  try {
    await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    await screen.orientation.lock('landscape');
  } catch {}
}
