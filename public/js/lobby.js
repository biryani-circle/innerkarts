// Start screen: quick match, or a private game with its own rules and invite link.
import { LIMITS, cleanSetup, describeSetup } from '/shared/setup.js';
import { fillRange } from './settings.js';

const KEY = 'innerkarts-setup';
const $ = (id) => document.getElementById(id);

export function bindLobby() {
  const form = $('setup'), params = new URLSearchParams(location.search);
  const field = (name) => form.querySelector(`[name=${name}]`);
  const lobby = { code: null };
  let link = '', busy = false;

  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
  const setup = cleanSetup(saved);
  form.querySelector(`[value=${setup.level}]`).checked = true;
  // The last stop of the match length slider means no time limit
  const FOREVER = LIMITS.minutes.max + 1;
  for (const [key, { min, max }] of Object.entries(LIMITS)) Object.assign(field(key), { min, max: key === 'minutes' ? FOREVER : max, value: setup[key] });
  if (!setup.minutes) field('minutes').value = FOREVER;
  const chosenValue = (key) => { const v = Number(field(key).value); return key === 'minutes' && v === FOREVER ? 0 : v; };

  const custom = () => document.querySelector('[name=mode]:checked').value === 'custom';
  const status = (text) => { $('room-status').textContent = text; };

  function show() {
    for (const key of Object.keys(LIMITS)) {
      field(key).parentElement.querySelector('output').textContent = key !== 'minutes' ? field(key).value : chosenValue(key) ? chosenValue(key) + ' min' : '∞';
      if (key === 'minutes') field(key).setAttribute('aria-valuetext', chosenValue(key) ? chosenValue(key) + ' minutes' : 'No time limit');
      fillRange(field(key));
    }
    $('mode').hidden = !!lobby.code;
    form.hidden = !!lobby.code || !custom();
    $('invite').hidden = $('copy-invite').hidden = !lobby.code;
    const creating = !lobby.code && custom();
    $('play').textContent = creating ? 'CREATE GAME' : 'PLAY';
    $('watch').hidden = creating;
  }

  function enter(room) {
    lobby.code = room.code;
    link = `${room.origin || location.origin}/?room=${room.code}`;
    $('invite-rules').textContent = describeSetup(room.setup);
    $('invite-link').value = link;
    status('');
    show();
  }

  function setUrl(code) {
    if (code) params.set('room', code); else params.delete('room');
    const query = params.toString();
    history.replaceState(null, '', location.pathname + (query ? '?' + query : ''));
  }

  // Returns true if it made a game, so the caller waits for a second press to play
  lobby.create = async () => {
    if (busy) return true;
    if (lobby.code || !custom()) return false;
    const chosen = { level: form.querySelector('[name=level]:checked').value };
    for (const key of Object.keys(LIMITS)) chosen[key] = chosenValue(key);
    try { localStorage.setItem(KEY, JSON.stringify(chosen)); } catch {}
    busy = true;
    try {
      const res = await fetch('/api/rooms', { method: 'POST', body: JSON.stringify(chosen) });
      const room = await res.json();
      if (!res.ok) throw new Error(room.error);
      setUrl(room.code);
      enter(room);
    } catch (e) {
      status(e instanceof TypeError || e instanceof SyntaxError ? 'Could not reach the server.' : e.message);
    }
    busy = false;
    return true;
  };

  lobby.leave = () => { setUrl(null); location.reload(); };
  $('invite-leave').addEventListener('click', lobby.leave);

  // Clipboard access needs HTTPS or localhost. On a plain network address, copy from a text field.
  async function copy() {
    try { await navigator.clipboard.writeText(link); return true; } catch {}
    const box = document.createElement('textarea');
    box.value = link;
    (document.querySelector('dialog[open]') || document.body).append(box);
    box.select();
    const ok = document.execCommand('copy');
    box.remove();
    return ok;
  }
  for (const button of document.querySelectorAll('[data-copy]')) {
    const label = button.textContent;
    button.addEventListener('click', async () => {
      button.textContent = (await copy()) ? 'Copied' : 'Press Ctrl+C';
      if (button.textContent !== 'Copied') $('invite-link').select();
      setTimeout(() => { button.textContent = label; }, 1500);
    });
  }

  $('mode').addEventListener('change', () => { status(''); show(); });
  form.addEventListener('input', show);
  show();

  const invited = params.get('room');
  if (invited) {
    busy = true;
    $('play').disabled = $('watch').disabled = true;
    fetch('/api/rooms/' + encodeURIComponent(invited)).then(async (res) => {
      if (res.ok) enter(await res.json());
      else { setUrl(null); status('That game has ended. Create a new one or join the quick match.'); }
    }).catch(() => status('Could not reach the server.')).finally(() => {
      busy = false;
      $('play').disabled = $('watch').disabled = false;
    });
  }
  return lobby;
}
