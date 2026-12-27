// Player preferences: saved in the browser, edited in the Escape window.
const KEY = 'innerkarts-settings';
const defaults = { volume: 70, effects: 100, engine: 100, quality: 'auto', camera: 'far', shake: true, minimap: false, stats: false };
const VERSION = 2; // since 2 the mini-map starts switched off
const allowed = { quality: ['auto', 'high', 'low'], camera: ['far', 'close'] };

export function loadSettings() {
  const s = { ...defaults };
  if (new URLSearchParams(location.search).get('camera') === 'classic') s.camera = 'close';
  try {
    const saved = JSON.parse(localStorage.getItem(KEY)) || {};
    // Older saves hold every setting, touched or not, so theirs says nothing about the mini-map.
    if (saved.version !== VERSION) delete saved.minimap;
    for (const k of Object.keys(defaults)) {
      const v = saved[k];
      if (typeof v !== typeof defaults[k] || (allowed[k] && !allowed[k].includes(v))) continue;
      s[k] = typeof v === 'number' ? Math.max(0, Math.min(100, v)) : v;
    }
  } catch {}
  return s;
}

export function saveSettings(s) {
  try { localStorage.setItem(KEY, JSON.stringify({ ...s, version: VERSION })); } catch {}
}

// Connects the form fields to the settings object. Each field is named after its key.
export function bindSettings(form, settings, apply) {
  const show = () => {
    for (const el of form.elements) {
      if (!(el.name in settings)) continue;
      if (el.type === 'radio') el.checked = el.value === settings[el.name];
      else if (el.type === 'checkbox') el.checked = settings[el.name];
      else el.value = settings[el.name];
      if (el.type !== 'range') continue;
      el.nextElementSibling.textContent = settings[el.name] + '%';
      fillRange(el);
    }
  };
  form.addEventListener('input', ({ target: el }) => {
    if (!(el.name in settings)) return;
    settings[el.name] = el.type === 'checkbox' ? el.checked : el.type === 'range' ? Number(el.value) : el.value;
    show();
    saveSettings(settings);
    apply(el.name);
  });
  show();
  return show;
}

// Colors the track of a slider up to its handle
export function fillRange(el) {
  el.style.setProperty('--fill', (el.value - el.min) / (el.max - el.min) * 100 + '%');
}
