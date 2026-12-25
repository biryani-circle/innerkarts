// Start screen: quick match, or a private game with its own rules and invite link.
import { BOT_TYPES, LIMITS, cleanSetup, describeSetup } from '/shared/setup.js';
import { WEAPONS, WEAPON_LIST } from '/shared/weapons.js';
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
  const setup = cleanSetup({ ...saved, styles: undefined }); // the slider keeps its number when no kind is chosen
  for (const key of ['level', 'pickups']) form.querySelector(`[name=${key}][value=${setup[key]}]`).checked = true;
  for (const [key, { min, max }] of Object.entries(LIMITS)) Object.assign(field(key), { min, max, value: setup[key] });

  // Custom weapons: click one to take it out of the boxes or put it back
  const pool = $('pool'), kept = Array.isArray(saved.items) ? saved.items : WEAPON_LIST;
  for (const w of WEAPON_LIST) {
    const label = document.createElement('label'), input = document.createElement('input'), icon = document.createElement('img');
    Object.assign(input, { type: 'checkbox', name: 'item', value: w, checked: kept.includes(w) });
    input.setAttribute('aria-label', WEAPONS[w].label);
    Object.assign(icon, { src: `icons/${w}.png`, alt: '' });
    label.title = WEAPONS[w].label;
    label.append(input, icon);
    pool.append(label);
  }
  const chosenItems = () => [...pool.querySelectorAll('input:checked')].map((i) => i.value);
  // Boxes always hold something, so a custom game needs at least one weapon
  const noWeapon = () => picked('pickups') === 'custom' && !chosenItems().length;

  // Kinds of bots: click one to keep it out. With none left, no bots join.
  const types = $('bot-types'), welcome = Array.isArray(saved.styles) ? saved.styles : Object.keys(BOT_TYPES);
  for (const [key, { label: name, about }] of Object.entries(BOT_TYPES)) {
    const label = document.createElement('label'), input = document.createElement('input'), text = document.createElement('span');
    Object.assign(input, { type: 'checkbox', name: 'style', value: key, checked: welcome.includes(key) });
    text.textContent = name;
    label.title = about;
    label.append(input, text);
    types.append(label);
  }
  const chosenTypes = () => [...types.querySelectorAll('input:checked')].map((i) => i.value);

  // Each picker has a button that selects everything, or clears it when everything is selected
  const flips = [...form.querySelectorAll('.flip')].map((button) => ({ button, boxes: [...$(button.dataset.flip).querySelectorAll('input')] }));
  for (const { button, boxes } of flips) button.addEventListener('click', () => {
    const on = !boxes.every((b) => b.checked);
    for (const b of boxes) b.checked = on;
    show();
  });

  const custom = () => document.querySelector('[name=mode]:checked').value === 'custom';
  const picked = (name) => form.querySelector(`[name=${name}]:checked`).value;
  const status = (text) => { $('room-status').textContent = text; };

  function show() {
    for (const key of Object.keys(LIMITS)) {
      field(key).parentElement.querySelector('output').textContent = key !== 'minutes' ? field(key).value : Number(field(key).value) ? field(key).value + ' min' : 'None';
      fillRange(field(key));
    }
    if (!chosenTypes().length) field('bots').parentElement.querySelector('output').textContent = 'None';
    types.classList.toggle('off', field('bots').value === '0');
    for (const { button, boxes } of flips) button.textContent = boxes.every((b) => b.checked) ? 'Deselect all' : 'Select all';
    form.querySelector('[data-flip=pool]').hidden = picked('pickups') !== 'custom';
    pool.hidden = picked('pickups') !== 'custom';
    $('pool-count').textContent = pool.hidden ? '' : `${chosenItems().length} of ${WEAPON_LIST.length}`;
    $('mode').hidden = !!lobby.code;
    form.hidden = !!lobby.code || !custom();
    $('invite').hidden = $('copy-invite').hidden = !lobby.code;
    const creating = !lobby.code && custom();
    $('play').textContent = creating ? 'CREATE GAME' : 'PLAY';
    $('watch').hidden = creating;
    if (!busy) {
      const missing = creating && noWeapon();
      if (missing || $('play').disabled) status(missing ? 'Pick at least one weapon.' : '');
      $('play').disabled = missing;
    }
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
    const chosen = { level: picked('level'), pickups: picked('pickups'), items: chosenItems(), styles: chosenTypes() };
    for (const key of Object.keys(LIMITS)) chosen[key] = Number(field(key).value);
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
  form.addEventListener('change', show);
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
