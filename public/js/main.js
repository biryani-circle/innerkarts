import { Vector3 } from 'three';
import { bindGarage } from './garage.js';
import { EMOTES, EMOTE_KEYS, EMOTE_MS, cleanLook } from '/shared/garage.js';
import { Prediction } from './prediction.js';
import { Shots, fuseProgress } from './shots.js';
import { World, BLAST } from './world.js';
import { Sfx } from './audio.js';
import { bindLobby } from './lobby.js';
import { icons } from './icons.js';
import { loadSettings, saveSettings, bindSettings } from './settings.js';
import { Announcer, RANK, flagStatus, flagBanner, objective, mvp } from './ctf-hud.js';
import { isSuperName as superName } from '/shared/setup.js';
import { MIXES, mixOf } from '/shared/mixes.js';
import { ServerClock } from './clock.js';
import { Stats, verdict, rows } from './stats.js';
import { FLAG, PHASES, isLive } from '/shared/ctf.js';
import { newKart, freezeKart, knockKart, punchKart, ramming, MAX_SPEED, BOOST_SPEED } from '/shared/physics.js';
import { KART_RADIUS, bodyDist2, bodiesTouch } from '/shared/surfaces.js';
import { ARENA, KILL_Y, platforms, walls, flagBases, waypoints, wpEdges, BOUNDS } from '/shared/map.js';
import { WEAPONS, WEAPON_LIST, MAX_HP, PROJ, STICKY, LETHAL, SEQ, STRIKE, SLASH, slashHits, PUNCH, gloveAt, punchHits, chargePower, shownPower, ARROW, arrowBlocks, lobArrow, volleyPower, chargeFraction, strikeSpot, lobLaunch, shotLaunch, orbitBall } from '/shared/weapons.js';

const WEAPON_NAMES = [null, ...WEAPON_LIST];
const HOW_LABEL = { fell: '☁️', reset: '♻️', ram: '🧊' };
for (const w of WEAPON_LIST) HOW_LABEL[w] = WEAPONS[w].label;

const $ = (id) => document.getElementById(id);
const sfx = new Sfx();
const garage = bindGarage();
const lobby = bindLobby();
const looks = new Map();
let world = null, ws = null;
let myId = 0, myTeam = 'red', capLimit = 10;
const roster = new Map();
const remote = new Map();     // id -> { buf, fl, hp, w, am, rs, pose }
let kart = null, meAlive = false, prediction = null;
let me = { hp: MAX_HP, weapon: null, ammo: 0, respawnIn: 0, fl: 0, pid: 0 };
const timing = new ServerClock();
let phase = 'waiting', winner = null, timeLeft = 0, score = [0, 0], flags = null;
let lastCarryTeam = {};
const keys = new Set();
let showBoard = false;
// Fire is sent as press / release edges tagged with a sequence number and the pickup id
const fireSources = new Set();
const shots = new Shots();
let snapT = 0; // server time of the newest snapshot
let volley = null; // cannonballs or bullets still to come from one press
let pressSeq = 0, shotN = 0, spentPid = -1, hurtT = 0;
const serverClock = () => timing.at(performance.now());
let fireSeq = 0, firePid = -1, chargeT0 = 0, frozenUntil = 0;

// ---------- join ----------

// The debugging login exists only where the server allows it
const isSuperName = (name) => 'debug' in document.documentElement.dataset && superName(name);

try {
  const saved = localStorage.getItem('innerkarts-name') || localStorage.getItem('sbk-name') || '';
  if (!isSuperName(saved)) $('name').value = $('nickname').value = saved;
} catch {}
$('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('play').click(); });
// "Create game" first makes the room and shows its link, then PLAY enters it
$('play').addEventListener('click', async () => { if (await superOk() && !(await lobby.create())) start(); });
for (const id of ['password', 'nickname']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') $('play').click(); });
$('name').addEventListener('input', askPassword);
askPassword();

// The debugging login needs a password, and drives under a nickname
function askPassword() {
  $('password').parentElement.hidden = $('nickname').parentElement.hidden = !isSuperName($('name').value);
  $('room-status').textContent = '';
}
async function superOk() {
  const name = $('name').value, field = $('password');
  if (!isSuperName(name)) return true;
  const res = await fetch('/api/super', { method: 'POST', body: JSON.stringify({ name, password: field.value }) }).catch(() => null);
  if (res?.ok) return true;
  $('room-status').textContent = !res ? 'Could not reach the server.' : field.value ? 'Wrong password.' : 'This name needs a password.';
  field.focus();
  return false;
}
$('watch').addEventListener('click', () => start(true));

let joinAs = null;
function start(watch = false) {
  if (world || $('play').disabled) return;
  garage.close();
  document.activeElement?.blur();
  const login = isSuperName($('name').value) ? { name: $('name').value, password: $('password').value } : undefined;
  const name = $(login ? 'nickname' : 'name').value.trim() || 'Racer';
  try { localStorage.setItem('innerkarts-name', name); } catch {}
  const team = document.querySelector('input[name=team]:checked').value;
  sfx.init();
  $('join').classList.add('hidden');
  $('hud').classList.remove('hidden');
  world = new World($('game'));
  world.onThaw = (x, z) => sfx.play('thaw', volAt(x, z));
  world.spinSound = (at) => sfx.play('spin', volAt(at.x, at.z));
  world.strikeSound = (x, z) => sfx.play('explode', volAt(x, z) * 0.8);
  for (const key of Object.keys(settings)) applySetting(key);
  buildMinimapBase();
  joinAs = { t: 'join', name, team, look: garage.look, login };
  connect(watch ? { t: 'spectate' } : joinAs);
  requestAnimationFrame(loop);
}

function connect(hello) {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/${lobby.code ? '?room=' + lobby.code : ''}`);
  ws.onopen = () => send(hello);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (superUser && m.t === 's') stats.update(performance.now(), m.st, e.data.length);
    onMsg(m);
  };
  ws.onclose = (e) => announce(e.code === 4404 ? 'This game has ended' : 'Disconnected: refresh to rejoin', '#fff', 1e9, { rank: RANK.system });
}

// The page and the server must share the same map and physics, or karts end up
// under floors. An old tab reloads once. If that does not help, the server is old.
function sameBuild(build) {
  const mine = document.documentElement.dataset.build;
  let tried = false;
  try {
    tried = sessionStorage.getItem('innerkarts-reload') === mine;
    if (build === mine) sessionStorage.removeItem('innerkarts-reload');
    else sessionStorage.setItem('innerkarts-reload', mine);
  } catch { tried = true; }
  if (build === mine) return true;
  ws.onclose = null;
  ws.close();
  if (tried) announce('The game was updated. Restart the server, then refresh.', '#fff', 1e9, { rank: RANK.system });
  else location.reload();
  return false;
}

function send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }

// ---------- settings ----------

const settings = loadSettings();
const dialog = $('settings');
const showSettings = bindSettings(dialog.querySelector('form'), settings, applySetting);
// A sound at the new loudness once a slider is let go
dialog.addEventListener('change', (e) => { if (e.target.name === 'volume' || e.target.name === 'effects') sfx.play('pickup'); });

function applySetting(key) {
  const v = settings[key];
  if (key === 'volume') sfx.setVolume(v / 100);
  if (key === 'effects' || key === 'engine') sfx.setLevel(key, v / 100);
  if (key === 'quality') world.setQuality(v);
  if (key === 'camera') world.referenceView = v === 'far';
  if (key === 'shake') world.shakeOn = v;
  if (key === 'minimap') $('minimap').classList.toggle('hidden', !v);
}

function openSettings() {
  releaseControls();
  $('switch-mode').textContent = spectating ? 'Join match' : 'Spectate';
  dialog.showModal();
}
dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
$('switch-mode').addEventListener('click', () => {
  send(spectating ? joinAs : { t: 'spectate' });
  dialog.close();
});
$('leave').addEventListener('click', () => lobby.leave());

// ---------- spectating ----------

const VIEWS = ['Following', 'Red base', 'Blue base', 'Arena overview'];
let spectating = false, watchId = 0, watchPos = null;

function watchNext(step) {
  const ids = [...roster.keys()];
  if (!ids.length) { watchId = 0; return; }
  const i = ids.indexOf(watchId);
  watchId = ids[i < 0 ? 0 : (i + step + ids.length) % ids.length];
  watchPos = null;
  world.view = 0;
}

function spectatorKey(code) {
  if (code === 'KeyC') world.view = (world.view + 1) % VIEWS.length;
  if (code === 'ArrowRight' || code === 'KeyD') watchNext(1);
  if (code === 'ArrowLeft' || code === 'KeyA') watchNext(-1);
}

// The driver the camera follows, or their wreck until they respawn.
function spectatorFocus(poses) {
  if (!roster.has(watchId)) watchNext(1);
  const pose = poses.get(watchId);
  if (pose && remote.get(watchId).fl & 1) {
    if (!watchPos) world.snapCamera(pose);
    watchPos = { ...pose, y: Math.max(pose.y, -6) };
  }
  else if (watchPos) Object.assign(watchPos, world.wreckPose(watchId));
  return watchPos;
}

// ---------- reactions ----------
const EMOTE_CODES = EMOTE_KEYS.map((key) => ({ '-': 'Minus', '=': 'Equal' })[key] ?? 'Digit' + key);
function openEmotes(open) {
  $('emotes').hidden = !open;
  $('emote-toggle').setAttribute('aria-expanded', String(open));
  openEnemies(false); // one menu at a time
}
function react(index) {
  if (superUser) { if (picks[index]) takeWeapon(...picks[index]); return; }
  if (dialog.open || spectating || !meAlive || !isLive(phase) || $('emote-toggle').disabled) return;
  openEmotes(false);
  send({ t: 'emote', index });
  $('emote-toggle').disabled = true;
  setTimeout(() => { $('emote-toggle').disabled = false; }, EMOTE_MS);
}
// A super user picks weapons here instead
let superUser = false;
// The super user's second menu: enemies to try things on
const ENEMIES = [['still', 'Stands still'], ['drive', 'Drives straight'], ['chase', 'Chases you']];
let lastEnemy = 'still';
function openEnemies(open) {
  if (open) openEmotes(false);
  $('enemies').hidden = !open;
  $('enemy-toggle').setAttribute('aria-expanded', String(open));
}
function kickBots() {
  openEnemies(false);
  send({ t: 'bots' });
}
function spawnEnemy(k) {
  lastEnemy = k;
  openEnemies(false);
  if (!dialog.open && meAlive && isLive(phase)) send({ t: 'dummy', k, i: prediction?.sequence ?? 0 });
}
let lastPick = null;
function takeWeapon(w, x = null) { // x: which mix of the Randomizer, null for the normal weapon
  if (dialog.open || !meAlive || !isLive(phase)) return;
  lastPick = [w, x];
  openEmotes(false);
  if (early) { nextWeapon = [w, x]; return; } // the last one still has to fire
  if (firePid >= 0) endFire(true);
  send({ t: 'give', w, x, i: prediction?.sequence ?? 0 });
  gaveN++;
}
// A press right after picking a weapon waits until that weapon is really there
let gaveN = 0, gotN = 0, early = null, nextWeapon = null; // early: null, 'held' or 'tap'
function weaponArrived(gives) {
  gotN = gives;
  if (gotN < gaveN || !early) return;
  const tap = early === 'tap';
  early = null;
  beginFire();
  if (tap) endFire(false);
  if (nextWeapon) takeWeapon(...nextWeapon);
  nextWeapon = null;
}
const stats = new Stats();
let statsT = 0;
function showStats(t, ms) {
  if (!superUser) return;
  stats.frame(t, ms);
  if (t - statsT < 500) return;
  statsT = t;
  send({ t: 'ping', c: performance.now() });
  const now = stats.read(performance.now()), [level, text] = verdict(now), box = $('stats');
  const head = document.createElement('b');
  head.className = level;
  head.textContent = text;
  box.replaceChildren(head, ...rows(now, { pending: prediction?.pending.length, calls: world.renderer.info.render.calls, pixels: world.renderer.getPixelRatio() / (window.devicePixelRatio || 1) }).map(([name, value]) => {
    const row = document.createElement('div'), v = document.createElement('span');
    v.textContent = value;
    row.append(name, v);
    return row;
  }));
}
// The normal weapons, or every mix of the Randomizer. Both work in any game.
let mixed = false, picks = [];
function listWeapons() {
  picks = mixed ? WEAPON_LIST.flatMap((w) => MIXES[w].map((m) => [w, m.key])) : WEAPON_LIST.map((w) => [w, null]);
  const tabs = document.createElement('div');
  tabs.className = 'tabs';
  for (const [label, on] of [['Normal', false], ['Randomizer', true]]) {
    const tab = document.createElement('button');
    tab.textContent = label;
    tab.setAttribute('aria-pressed', String(mixed === on));
    tab.onclick = () => { mixed = on; listWeapons(); };
    tabs.append(tab);
  }
  $('emotes').classList.toggle('mixes', mixed);
  $('emotes').replaceChildren(tabs, ...picks.map(([w, x], index) => {
    const button = document.createElement('button'), key = document.createElement('kbd'), m = mixOf(w, x);
    key.textContent = EMOTE_KEYS[index] ?? '';
    key.hidden = !key.textContent; // more weapons than keys
    button.append(icons[w].cloneNode(), key, ' ' + (m || WEAPONS[w]).label);
    if (m) button.title = `${WEAPONS[w].label}: ${m.unit}`;
    button.onclick = () => takeWeapon(w, x);
    return button;
  }));
}
function showWeaponMenu() {
  $('stats').hidden = false;
  superUser = true;
  $('emotes').classList.add('weapons');
  $('emotes').setAttribute('aria-label', 'Weapons');
  listWeapons();
  $('emote-toggle').lastChild.textContent = ' Weapons';
  $('enemies').replaceChildren(...ENEMIES.map(([kind, label], index) => {
    const button = document.createElement('button'), key = document.createElement('kbd');
    key.textContent = index + 1;
    button.append(key, ' ' + label);
    button.onclick = () => spawnEnemy(kind);
    return button;
  }));
  const kick = document.createElement('button'), kickKey = document.createElement('kbd');
  kickKey.textContent = 'K';
  kick.append(kickKey, ' Kick all bots');
  kick.onclick = kickBots;
  $('enemies').append(kick);
  $('enemy-toggle').hidden = false;
}
EMOTES.forEach(([icon, label], index) => {
  const button = document.createElement('button');
  const glyph = document.createElement('span');
  glyph.textContent = icon;
  const key = document.createElement('kbd');
  key.textContent = EMOTE_KEYS[index];
  button.append(glyph, key, ' ' + label);
  button.onclick = () => react(index);
  $('emotes').append(button);
});
$('emote-toggle').onclick = () => openEmotes($('emotes').hidden);
$('enemy-toggle').onclick = () => openEnemies($('enemies').hidden);

// ---------- input ----------

window.addEventListener('keydown', (e) => {
  if (!world) return;
  if (e.code === 'Escape' && !($('emotes').hidden && $('enemies').hidden)) {
    openEmotes(false);
    return;
  }
  if (e.code === 'Escape' && world) {
    // An open dialog closes itself on Escape. Ignore repeats so holding the key does not flicker.
    if (e.repeat || !dialog.open) e.preventDefault();
    if (!e.repeat && !dialog.open) openSettings();
    return;
  }
  if (dialog.open) return;
  if (document.activeElement === $('name')) return;
  if (['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  if (e.code === 'KeyQ' && !spectating && meAlive) {
    // A super user's second Q takes the same weapon as last time
    if (superUser && lastPick && !$('emotes').hidden) takeWeapon(...lastPick);
    else if (!$('emote-toggle').disabled) openEmotes($('emotes').hidden);
    return;
  }
  // A super user's E opens the enemies, and a second E takes the same one as last time
  if (superUser && e.code === 'KeyE') {
    if (!$('enemies').hidden) spawnEnemy(lastEnemy);
    else if (meAlive) openEnemies(true);
    return;
  }
  if (superUser && e.code === 'KeyK') { kickBots(); return; }
  if (!$('enemies').hidden && EMOTE_CODES.includes(e.code)) { // the numbers belong to the open menu
    const enemy = ENEMIES[EMOTE_CODES.indexOf(e.code)];
    if (enemy) spawnEnemy(enemy[0]);
    return;
  }
  // By position on the number row, so it works on every keyboard layout
  const emote = EMOTE_CODES.indexOf(e.code);
  if (emote >= 0) { react(emote); return; }
  keys.add(e.code);
  if (e.code === 'Space' || e.code === 'KeyE' || e.code === 'KeyJ') firePress(e.code);
  if (e.code === 'Tab') showBoard = true;
  if (e.code === 'KeyM') announce(sfx.toggleMute() ? 'Sound off' : 'Sound on', '#fff', 900);
  if (e.code === 'KeyN') {
    settings.minimap = !settings.minimap;
    saveSettings(settings);
    applySetting('minimap');
    showSettings();
    announce(settings.minimap ? 'Mini-map on' : 'Mini-map off', '#fff', 900);
  }
  if (spectating) spectatorKey(e.code);
  if (e.code === 'KeyR' && meAlive) send({ t: 'reset' });
});
window.addEventListener('keyup', (e) => {
  keys.delete(e.code);
  if (e.code === 'Space' || e.code === 'KeyE' || e.code === 'KeyJ') fireRelease(e.code);
  if (e.code === 'Tab') showBoard = false;
});
window.addEventListener('mousedown', (e) => {
  if (world && !dialog.open && e.button === 0 && !e.target.closest('#reactions')) {
    openEmotes(false);
    firePress('Mouse');
  }
});
window.addEventListener('mouseup', (e) => { if (e.button === 0) fireRelease('Mouse'); });
window.addEventListener('blur', releaseControls);
function releaseControls() {
  openEmotes(false);
  keys.clear();
  showBoard = false;
  if (fireSources.size) { fireSources.clear(); endFire(true); }
}

function firePress(src) {
  const first = fireSources.size === 0;
  fireSources.add(src);
  if (first && meAlive && gotN < gaveN) early = 'held';
  else if (first) beginFire();
}

let mix = null; // what the Randomizer made of the weapon I pressed last
function beginFire() {
  if (!meAlive || (!me.weapon && !(me.fl & 8)) || (me.fl & 16) || !isLive(phase)) return;
  firePid = me.pid;
  send({ t: 'fire', d: 1, s: ++fireSeq, w: firePid, ...stamp() });
  chargeT0 = 0;
  if (me.fl & (8 | 128) || me.pid === spentPid) return;
  pressSeq = fireSeq;
  shotN = 0;
  const w = me.weapon, family = WEAPONS[w]?.family;
  mix = mixOf(w, me.mix);
  if (family === 'lob') { chargeT0 = performance.now(); return; }
  spentPid = me.pid;
  if (w !== 'mine') sfx.play(SHOOT_SOUND[w], 1); // each mine clicks as it drops
  if (w === 'burst') volley = { w, next: performance.now(), i: 0 };
  else if (w === 'slash') slash();
  else if (w === 'powerpunch') punch();
  else if (PROJ[w]) for (const s of shotLaunch(kart, w)) launch(w, s);
}

// The glove and the hit show at once. The kart flies off when the server says so.
let punched = new Map(); // enemies whose hit is already on this screen
let glove = null; // my own, while it is out
function punch() {
  world.punch(myId);
  glove = { t: 0, at: gloveAt(0), hit: new Set() };
}
function updateGlove(mine, dt) {
  if (!glove) return;
  const from = glove.at, was = glove.t, to = mine ? gloveAt(glove.t += dt * 1000) : null;
  if (to === null) { glove = null; return; }
  const far = was < PUNCH.outMs && glove.t >= PUNCH.outMs ? gloveAt(PUNCH.outMs) : to;
  glove.at = to;
  for (const foe of foes) {
    if (glove.hit.has(foe.id) || remote.get(foe.id)?.fl & 2 || !punchHits(mine, foe, from, far)) continue;
    glove.hit.add(foe.id);
    punched.set(foe.id, performance.now());
    pow(foe.id, foe);
  }
}
function pow(id, at) {
  world.pow(at.x, at.y, at.z);
  world.flashKart(id);
  sfx.play('pow', volAt(at.x, at.z));
  world.addShake(0.3 * volAt(at.x, at.z));
}

// Jump ahead on this screen at once, and wreck whoever is on the line as they are drawn here
let foes = []; // enemy karts in the last frame
function slash() {
  const path = prediction.slash(kart);
  shots.dodge({ x: kart.x, z: kart.z, yaw: kart.yaw }, serverClock() + SLASH.awayMs);
  world.slash(myId, path, SLASH.awayMs);
  const hit = foes.filter((foe) => !(remote.get(foe.id)?.fl & 2) && slashHits(path, foe));
  if (mix?.cut !== 'freeze') for (const foe of hit) {
    rammed.set(foe.id, performance.now());
    cutKart(foe.id);
  }
  world.holdCamera(path, (SLASH.awayMs + (hit.length ? 200 : 0)) / 1000);
}

// Shows a kart being slashed
function cutKart(id) {
  const vol = () => { const p = world.karts.get(id)?.root.position; return p ? volAt(p.x, p.z) : 0; };
  world.cut(id, () => sfx.play('cut', vol()), () => { sfx.play('explode', vol()); world.addShake(0.2 * vol()); });
}

// Show an enemy wrecked before the server says so
function wreck(foe) {
  rammed.set(foe.id, performance.now());
  world.explosion(foe.x, foe.y + 0.5, foe.z, 4);
  world.smash(foe.id);
  sfx.play('explode');
  world.addShake(0.2);
}

// Karts I just drove into with spikes, a star or while they were frozen. They wreck on
// this screen at once. If the server does not agree, they are back within a moment.
const rammed = new Map();
const isRammed = (id) => performance.now() - (rammed.get(id) ?? -1e9) < 650;
// Spikes and stars go through enemy karts instead of bouncing off them, whoever has them
const solid = (id) => {
  const r = remote.get(id);
  if (!r || !(r.fl & 1) || isRammed(id)) return false;
  return teamOf(id) === myTeam || !(ramming(kart) || r.fl & 32 || (r.fl & 128 && WEAPON_NAMES[r.w] === 'shield'));
};
function ram(mine, foes, t) {
  if (!mine || !isLive(phase)) return;
  const mr = remote.get(myId), spiky = kart.orbitT > 0, star = kart.starT > 0;
  for (const foe of foes) {
    const fl = remote.get(foe.id).fl;
    if (fl & 2 || Math.abs(foe.y - mine.y) > 1.6) continue;
    let hit = (star || fl & 16) && bodiesTouch(mine, foe, 0.25);
    if (spiky && !(fl & 32)) hit ||= bodiesTouch(mine, foe, 0.25);
    if (spiky && !(fl & 32)) for (let i = 0; i < SEQ.orbitBalls && !hit; i++) {
      hit = bodyDist2(foe, orbitBall(mine.x, mine.y, mine.z, mr.ox + (t - mr.oxT), i)) < 2.15 ** 2;
    }
    if (!hit) continue;
    if (spiky && mr.om) continue; // its nukes or airstrikes come from the server
    send({ t: 'ram', v: foe.id });
    wreck(foe);
  }
}

// Lets the server fire from the pose on this screen and make up for the trip
function stamp() { return { i: prediction?.sequence ?? 0, v: Math.round(serverClock()), b: Math.round(timing.delay) }; }

function launch(kind, state) {
  shots.launch(kind, state, pressSeq * 64 + ++shotN, myTeam === 'red' ? 0 : 1, serverClock(), mix?.hit);
}

function throwLob(held) {
  const w = me.weapon, power = chargePower(held, w);
  spentPid = firePid;
  if (w === 'cannon') { volley = { w, power, next: performance.now(), i: 0 }; return; }
  sfx.play(SHOOT_SOUND[w]);
  const s = lobLaunch(kart, power, w);
  if (w !== 'airstrike') launch(w, s); // called in by radio, so nothing flies
  // The zone stays marked from the aim on. The server's own mark takes over when it arrives.
  if (w === 'airstrike') {
    const [x, , z] = strikeSpot(kart, power);
    world.markZone({ x, z, tm: world.myTeamIndex, until: serverClock() + s.time * 1000 + STRIKE.delayMs + STRIKE.ms, press: pressSeq });
  }
}

// Later rounds leave from wherever the kart has got to by then
function updateVolley(t) {
  if (!volley) return;
  if (!meAlive || !kart || !isLive(phase)) { volley = null; return; }
  const cannon = volley.w === 'cannon';
  while (volley && t >= volley.next) {
    if (cannon) { launch('shell', lobLaunch(kart, volleyPower(volley.power, volley.i), 'cannon')); world.recoil(myId); sfx.play('lob'); }
    else for (const s of mix?.single ? [shotLaunch(kart, 'bullet')[1]] : shotLaunch(kart, 'bullet')) launch('bullet', s);
    if (!cannon && volley.i) sfx.play(mix?.single ? 'punch' : 'gun');
    volley.next += cannon ? SEQ.cannonGap : SEQ.burstGap;
    if (++volley.i >= (cannon ? SEQ.cannonBalls : WEAPONS.burst.count)) volley = null;
  }
}

// Show a hit the moment it lands on screen. Health follows from the server.
function showImpact(h) {
  const d = PROJ[h.kind];
  if (h.fx) world.spark(h.x, h.y, h.z, 0); // the server says what it does
  else if (d.blast) blast(h.x, h.y, h.z, d.blast, h.kind);
  else world.spark(h.x, h.y, h.z, h.kind === 'frost' ? 1 : 0);
  if (h.victim === undefined) return;
  world.flashKart(h.victim);
  if (h.victim !== myId || me.fl & 2) return;
  hurtT = performance.now();
  flashDamage();
  sfx.play('hit');
  world.addShake(0.26);
}

function blast(x, y, z, r, kind) {
  const big = kind === 'heavy' || kind === 'sticky';
  world.explosion(x, y, z, r, big);
  // The ring shows where it takes about half the health or more. A Lob-Grenuke's is where it kills:
  // karts whose middle is in there.
  const d = PROJ[kind === 'cannon' ? 'shell' : kind];
  const ring = kind === 'sticky' ? LETHAL + KART_RADIUS : d?.falloff?.findLast(([, dmg]) => dmg >= 45)[0];
  if (ring) world.shockwave(x, y, z, ring, BLAST.ring);
  sfx.play(big ? 'boom' : 'explode', volAt(x, z) * (r > 2 ? 1 : 0.4));
}

function fireRelease(src) {
  if (!fireSources.delete(src) || fireSources.size) return;
  endFire(false);
}

// Release goes to the pickup that was pressed; the server drops it if that item is already spent
function endFire(cancel) {
  if (early) { early = cancel ? null : 'tap'; return; }
  const held = chargeT0 ? (performance.now() - chargeT0) / 1000 : 0;
  if (firePid >= 0) send({ t: 'fire', d: 0, s: ++fireSeq, w: firePid, ...stamp(), ...(cancel ? { c: 1 } : chargeT0 ? { h: held } : {}) });
  if (chargeT0 && !cancel && kart && meAlive && me.pid === firePid) throwLob(held);
  firePid = -1;
  chargeT0 = 0;
}

function readInput() {
  if (!meAlive || !isLive(phase) || performance.now() < frozenUntil) return { throttle: 0, steer: 0 };
  const k = (c) => keys.has(c);
  const throttle = (k('KeyW') || k('ArrowUp') ? 1 : 0) - (k('KeyS') || k('ArrowDown') ? 1 : 0);
  const steer = (k('KeyD') || k('ArrowRight') ? 1 : 0) - (k('KeyA') || k('ArrowLeft') ? 1 : 0);
  return { throttle, steer };
}

// ---------- network messages ----------

function onMsg(m) {
  switch (m.t) {
    case 'welcome':
      if (m.arena !== ARENA) { ws.close(); return; }
      if (!sameBuild(m.build)) return;
      // Also arrives when switching between driving and spectating, so start clean
      myId = m.id; myTeam = m.team; capLimit = m.capLimit;
      spectating = !myId;
      if (m.su && !superUser) { mixed = !!m.random; showWeaponMenu(); }
      kart = prediction = deathPos = watchPos = null;
      meAlive = false;
      watchId = chargeT0 = 0;
      firePid = spentPid = -1;
      gaveN = gotN = 0;
      early = nextWeapon = null;
      timing.reset();
      volley = null;
      shots.clear();
      me = { hp: MAX_HP, weapon: null, ammo: 0, respawnIn: 0, fl: 0, pid: 0 };
      world.view = 0;
      world.myTeamIndex = spectating ? -1 : myTeam === 'red' ? 0 : 1;
      world.syncMines([]);
      world.syncSentries([]);
      world.syncFires([]);
      world.clearStrikes();
      rammed.clear();
      banner.clear();
      clockKey = '';
      $('team-id').textContent = spectating ? '' : teamName(myTeam) + ' team';
      $('team-id').className = myTeam || '';
      $('hud').classList.toggle('spectating', spectating);
      $('spectate').classList.toggle('hidden', !spectating);
      setText('sp-keys', '← → driver · C camera · Esc settings');
      break;
    case 'look': looks.set(m.id, cleanLook(m.look)); break;
    case 'roster': updateRoster(m.list); break;
    case 'bots': announce(m.kicked ? 'All bots kicked' : 'Bots are back', '#ffd23f', 1200, { rank: RANK.personal }); break;
    case 'noroom': announce('No room for an enemy here', '#ffd23f', 1000, { rank: RANK.personal }); break;
    case 'nofire': // someone else will never see this shot, so neither should I
      shots.refuse(m.s);
      world.unmarkZone(m.s);
      if (m.s !== pressSeq) break;
      volley = null;
      chargeT0 = 0;
      if (spentPid === me.pid) spentPid = -1; // still loaded
      break;
    case 'respawn':
      early = nextWeapon = null;
      kart = newKart(m.x, m.y, m.z, m.yaw);
      frozenUntil = 0;
      volley = null;
      prediction = new Prediction(m.seq, send);
      acc = 0;
      meAlive = true;
      world.snapCamera(kart);
      break;
    case 'kb':
      if (kart && meAlive) {
        knockKart(kart, m.vx, m.vy, m.vz);
        world.addShake(0.35);
      }
      break;
    case 'punch':
      if (kart && meAlive) { punchKart(kart, m.yaw, m.spin, m.power, m.ramp); world.addShake(0.8); world.rock(Math.sign(m.spin) * m.power); }
      break;
    case 'freeze':
      frozenUntil = performance.now() + m.d;
      if (kart && m.d) { freezeKart(kart, m.d / 1000); chargeT0 = 0; } else if (kart) kart.iceT = 0;
      break;
    case 'pong': stats.pong(performance.now(), m.c, m.ms); break;
    case 's': onSnap(m); break;
  }
}

function updateRoster(list) {
  const ids = new Set();
  for (const p of list) {
    ids.add(p.id);
    p.flag = lastCarryTeam[p.id];
    roster.set(p.id, p);
    world.ensureKart(p.id, p.team, p.name, p.id === myId, looks.get(p.id));
    if (p.id === myId) myTeam = p.team;
  }
  for (const id of [...roster.keys()]) if (!ids.has(id)) { roster.delete(id); looks.delete(id); remote.delete(id); world.removeKart(id); }
  boardDirty = true;
}

function onSnap(m) {
  const now = performance.now();
  snapT = m.st;
  timing.arrived(now, m.st);
  phase = PHASES[m.ph]; winner = m.w; timeLeft = m.tl; score = m.sc; flags = m.f;

  const seen = new Set(), slashed = new Set(m.e.filter((e) => e.k === 'slash').map((e) => e.p));
  for (const a of m.p) {
    const [id, x, y, z, yaw, hp, fl, w, am, rs, pid, ox, om] = a;
    seen.add(id);
    let r = remote.get(id);
    if (!r) { r = { buf: [] }; remote.set(id, r); }
    Object.assign(r, { fl, hp, w, am, rs, ox, om, oxT: now });
    world.setEquipment(id, WEAPON_NAMES[w], hp, fl);
    if (id === myId) {
      me = { hp, weapon: WEAPON_NAMES[w], ammo: am, respawnIn: rs, fl, pid, mix: m.self?.mix };
      if (chargeT0 && (pid !== firePid || !w || (fl & 16))) chargeT0 = 0;
      if (fl & 16 || pid !== spentPid) volley = null;
      if (!(fl & 1) && meAlive) meAlive = false;
    } else {
      r.buf.push({ t: m.st, x, y, z, yaw, hop: slashed.has(id) });
      if (r.buf.length > 30) r.buf.shift();
    }
  }
  for (const id of [...remote.keys()]) if (!seen.has(id)) remote.delete(id);

  if (meAlive && m.self && prediction) {
    const others = m.p.filter((a) => a[0] !== myId && solid(a[0])).map(([, x, y, z]) => ({ x, y, z }));
    frozenUntil = now + m.self.frozen;
    stats.corrected(now, prediction.reconcile(kart, m.self, others, isLive(phase)));
  }
  if (m.self) weaponArrived(m.self.gives);
  // Which flag each carrier holds
  lastCarryTeam = {};
  ['red', 'blue'].forEach((t, i) => { if (m.f[i][0] === FLAG.CARRIED) lastCarryTeam[m.f[i][4]] = t; });

  world.setFlags(m.f);
  for (const [id, player] of roster) {
    if (player.flag !== lastCarryTeam[id]) { player.flag = lastCarryTeam[id]; boardDirty = true; }
  }
  world.setBoxes(m.b);
  shots.sync(m.r, m.st, myId, myTeam === 'red' ? 0 : 1);
  world.syncMines(m.m);
  world.syncSentries(m.g);
  world.syncFires(m.h);
  for (const e of m.e) handleEvent(e);
  onClock();
}

// Counts the match in and out, once per second shown
let clockKey = '';
function onClock() {
  const key = phase + timeLeft;
  if (key === clockKey) return;
  clockKey = key;
  const last = phase === 'countdown' || (phase !== 'ended' && phase !== 'waiting' && timeLeft && timeLeft <= 10);
  if (last) sfx.play('count');
  if (phase === 'playing' && timeLeft === 60) { announce('ONE MINUTE LEFT', '#fff', 1800, { rank: RANK.objective }); sfx.play('warn'); }
}

const SHOOT_SOUND = { rocket: 'rocket', heavy: 'heavy', mine: 'mine', decoy: 'mine', sentry: 'lob', airstrike: 'radio', shield: 'shield', frost: 'frost', burst: 'gun', orbit: 'saw', sticky: 'lob', cannon: 'lob', slash: 'slash', powerpunch: 'punch', molotov: 'lob' };
const nameOf = (id) => roster.get(id)?.name || '???';
const teamOf = (id) => roster.get(id)?.team || 'red';
const teamName = (t) => (t === 'red' ? 'Red' : 'Blue');
const myPos = () => (kart && meAlive ? kart : world?.focus);
function volAt(x, z) {
  const p = myPos();
  if (!p) return 0.5;
  return Math.max(0, 1 - Math.hypot(x - p.x, z - p.z) / 90);
}

function handleEvent(e) {
  switch (e.k) {
    case 'emote': world.showEmote(e.p, e.index); break;
    case 'kill': {
      if (e.how === 'slash') {
        if (!(e.a === myId && isRammed(e.v))) cutKart(e.v);
      } else if (!(e.a === myId && isRammed(e.v))) { // otherwise shown on contact
        world.explosion(e.x, e.y + 0.5, e.z, 4);
        if (e.how !== 'fell') world.smash(e.v, 0, e.how === 'powerpunch' ? 24 : 13); // a punched kart flies about 2 kart lengths high
        sfx.play('explode', volAt(e.x, e.z));
      }
      feed(e.a ? `<span class="${teamOf(e.a)[0]}">${esc(nameOf(e.a))}</span> ${HOW_LABEL[e.how] || '💥'} <span class="${teamOf(e.v)[0]}">${esc(nameOf(e.v))}</span>`
        : `${HOW_LABEL[e.how] || '💥'} <span class="${teamOf(e.v)[0]}">${esc(nameOf(e.v))}</span> ${e.how === 'fell' ? 'fell off' : 'wrecked'}`);
      if (e.f && e.v !== myId) {
        const ours = e.f === myTeam; // they were running off with our flag
        announce(spectating || ours ? 'FLAG CARRIER ELIMINATED!' : 'OUR CARRIER WAS ELIMINATED!', ours ? TONES.good : spectating ? TONES.plain : TONES.bad, 2000,
          { rank: RANK.objective, sub: spectating ? nameOf(e.v) : e.how === 'fell' ? '' : ours ? 'Our flag has been dropped: touch it to return it' : 'Pick the enemy flag back up' });
      }
      if (e.v === myId) { meAlive = false; announce(e.a ? `${nameOf(e.a)} · ${HOW_LABEL[e.how] || "Wrecked"}` : e.how === 'fell' ? 'Into the clouds!' : 'Wrecked!', '#ffd23f', 1800, { rank: RANK.personal, sub: e.f ? 'You dropped the flag' : '' }); }
      else if (e.a === myId) {
        // The news of a slashed kart waits until it falls apart
        setTimeout(() => { sfx.play('kill'); announce(`You wrecked ${nameOf(e.v)}!`, '#fff', 1400, { rank: RANK.personal }); }, world.cutLeft(e.v));
      }
      break;
    }
    case 'explode':
      if (e.i && shots.ended(e, myId)) break;
      if (e.a && e.o !== myId) shots.trace(e, serverClock());
      else blast(e.x, e.y, e.z, e.r, e.w);
      break;
    case 'zone': world.markZone(e); break; // everyone sees where it comes down, until the last rocket
    case 'strike':
      world.addStrike(e);
      sfx.play('strike', Math.max(0.15, volAt(e.x, e.z)));
      break;
    case 'tracer':
      world.fireAt(e.p, e.v, e.a, e.b, e.m);
      if (e.m) sfx.play(e.m === 'burn' ? 'crackle' : 'mist', volAt(e.a[0], e.a[2]));
      else sfx.play('gun', volAt(e.a[0], e.a[2]));
      break;
    case 'shoot': {
      const v = e.p === myId ? 1 : volAt(e.x, e.z);
      if (e.p === myId && e.w !== 'mine') break; // already seen and heard here
      if (e.w === 'cannon') world.recoil(e.p);
      sfx.play(SHOOT_SOUND[e.w], v);
      break;
    }
    case 'slash': {
      if (e.p === myId) break; // already seen and heard here
      const [x, , z] = e.d[0], [X, , Z] = e.d.at(-1);
      world.slash(e.p, e.d, timing.delay + SLASH.awayMs); // other karts are drawn that much later
      sfx.play('slash', Math.max(volAt(x, z), volAt(X, Z)));
      break;
    }
    case 'punch':
      if (e.p !== myId) { world.punch(e.p); sfx.play('punch', volAt(e.x, e.z)); }
      break;
    case 'slam': { // the glove hit a kart, or a punched kart hit another
      const at = world.karts.get(e.v)?.root.position;
      if (e.p === myId) glove?.hit.add(e.v); // shown now, not again when the glove gets there on this screen
      if (at && !(e.p === myId && performance.now() - (punched.get(e.v) ?? -1e9) < 1000)) pow(e.v, at);
      if (e.c) feed(`<span class="${teamOf(e.p)[0]}">${esc(nameOf(e.p))}</span> 🥊 <b class="combo">COMBO x${e.c}</b> <span class="${teamOf(e.v)[0]}">${esc(nameOf(e.v))}</span>`);
      break;
    }
    case 'ignite':
      if (e.ice) { sfx.play('shatter', volAt(e.x, e.z)); world.shatter(e.x, e.y, e.z); world.shockwave(e.x, e.y + 0.3, e.z, 6, 0x9fe4ff); break; }
      sfx.play('ignite', volAt(e.x, e.z)); world.explosion(e.x, e.y + 0.3, e.z, 2.6);
      break;
    case 'cold':
      if (e.v === myId) { sfx.play('frost'); announce(e.ray ? 'Frostbite! Get out of its sight' : 'Frostbite! Get out of the ice', '#bfefff', 1300, { rank: RANK.personal }); }
      break;
    case 'swap':
      for (const [x, y, z] of e.d) world.sparkle(x, y, z);
      sfx.play('slash', Math.max(...e.d.map(([x, , z]) => volAt(x, z))));
      if (kart && meAlive && (e.p === myId || e.v === myId)) {
        world.snapCamera(kart);
        announce(`Swapped places with ${nameOf(e.p === myId ? e.v : e.p)}!`, '#ffd23f', 1300, { rank: RANK.personal });
      }
      break;
    case 'aim': world.aimSentry(e.i, e.x, e.z); break;
    case 'charge': if (e.p === myId) sfx.play('charge'); break;
    case 'spark':
      if (e.i && shots.ended(e, myId)) break;
      if (e.a && e.o !== myId) shots.trace(e, serverClock());
      else world.spark(e.x, e.y, e.z, e.c);
      break;
    case 'freeze':
      sfx.play('frost', e.v === myId ? 1 : 0.5);
      world.holdIce(e.v, e.d);
      if (e.v === myId) announce('Frozen! Watch out for rams', '#bfefff', 1500, { rank: RANK.personal });
      break;
    case 'shatter': world.shatter(e.x, e.y, e.z); sfx.play('shatter', volAt(e.x, e.z)); break;
    case 'deploy': world.spark(e.x, e.y + 1, e.z, 0); sfx.play('pickup', volAt(e.x, e.z) * 0.6); break;
    case 'trip': { const s = shots.live.get(e.i); if (s) s.tripped = true; break; } // it beeps, then goes off
    case 'stick': sfx.play('mine', volAt(e.x, e.z) * 0.6); break;
    case 'hit':
      if (e.v === myId && performance.now() - hurtT < 700) break; // shown on impact
      world.flashKart(e.v);
      if (e.v === myId) { flashDamage(); sfx.play('hit'); world.addShake(0.26); }
      break;
    case 'box':
      if (e.p === myId) {
        sfx.play('pickup');
        const got = mixOf(e.w, me.mix);
        if (got) announce(got.label + '!', '#ffd23f', 1500, { sub: got.unit });
      }
      break;
    case 'flag': flagEvent(e); break;
    case 'join': feed(`<span class="${e.tm[0]}">${esc(e.n)}</span> joined`); break;
    case 'leave': feed(`<span class="${e.tm[0]}">${esc(e.n)}</span> left`); break;
    case 'start':
      sfx.play('go');
      announce('CAPTURE THE FLAG!', '#ffd23f', 2000, { rank: RANK.match, sub: spectating ? '' : 'Steal their flag and bring it to your base' });
      break;
    case 'overtime':
      sfx.play('warn');
      announce('OVERTIME!', '#ffd23f', 2500, { rank: RANK.match, sub: 'The next capture wins' });
      break;
    case 'end': {
      endedAt = performance.now();
      boardDirty = true;
      const won = spectating || e.w === myTeam;
      sfx.play(e.w === 'draw' ? 'draw' : won ? 'victory' : 'defeat');
      announce(e.w === 'draw' ? 'DRAW!' : spectating ? `${e.w.toUpperCase()} TEAM WINS!` : won ? 'VICTORY!' : 'DEFEAT', e.w === 'draw' ? '#fff' : won ? '#ffd23f' : TONES.bad, 2500, { rank: RANK.match + 1 });
      break;
    }
  }
}

const TONES = { good: '#9dffa0', bad: '#ff8a83', plain: '#fff', red: '#ff8a83', blue: '#8fbaff' };
function flagEvent(e) {
  const b = flagBanner(e, { myId, myTeam: spectating ? null : myTeam, nameOf, teamOf });
  if (b?.sound) sfx.play(b.sound, b.text ? 1 : 0.7);
  if (b?.text) announce(b.text, TONES[b.tone], 2200, { rank: b.rank ?? RANK.objective, sub: b.sub });
  const who = e.p ? `<span class="${teamOf(e.p)[0]}">${esc(nameOf(e.p))}</span>` : '', flag = `the ${teamName(e.tm)} flag`;
  if (e.a === 'taken') feed(`⚑ ${who} took ${flag}`);
  else if (e.a === 'dropped') feed(`↓ ${who} dropped ${flag}`);
  else if (e.a === 'returned') feed(who ? `⌂ ${who} returned ${flag}` : `⌂ ${teamName(e.tm)} flag returned`);
  else if (e.a === 'captured') {
    feed(`★ ${who} captured ${flag}`);
    world.celebrate(teamOf(e.p));
    if (e.p === myId) world.addShake(0.2);
  }
}

// ---------- HUD ----------

function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

const banner = new Announcer((b) => {
  const el = $('announce');
  el.classList.toggle('show', !!b);
  if (!b) return;
  el.style.color = b.color;
  el.firstElementChild.textContent = b.text;
  el.lastElementChild.textContent = b.sub || '';
  el.classList.remove('pop');
  void el.offsetWidth; // restart the entrance animation
  el.classList.add('pop');
});
function announce(text, color, ms, { rank = RANK.note, sub = '' } = {}) {
  banner.push({ text, color, ms, rank, sub }, performance.now());
}

function feed(html) {
  const el = document.createElement('div');
  el.className = 'feed-item';
  el.innerHTML = html;
  const f = $('feed');
  f.prepend(el);
  while (f.children.length > 6) f.lastChild.remove();
  setTimeout(() => el.remove(), 6000);
}

let dmgT = 0;
function flashDamage() {
  $('dmg').style.opacity = 1;
  clearTimeout(dmgT);
  dmgT = setTimeout(() => { $('dmg').style.opacity = 0; }, 150);
}

const marker = new Vector3();
function updateMarkers(poses) {
  if (!flags) return;
  let previous;
  for (const [i, team] of ['red','blue'].entries()) {
    const [state,x,y,z,carrier] = flags[i];
    const el = $('marker-' + team);
    const own = team === myTeam;
    const carrying = !!(me.fl & 8), home = state === FLAG.HOME;
    el.hidden = state > FLAG.DROPPED || (spectating ? home || (carrier === watchId && !world.view)
      : !meAlive || !flagsOpen() || carrier === myId || (home && own !== carrying));
    if (el.hidden) continue;
    const pose = carrier && poses.get(carrier);
    marker.set(pose ? pose.x : x, (pose ? pose.y : y) + (carrier ? 6.4 : 5.4), pose ? pose.z : z);
    marker.applyMatrix4(world.camera.matrixWorldInverse);
    const behind = marker.z >= 0;
    if (behind) marker.z = -0.1;
    marker.applyMatrix4(world.camera.projectionMatrix);
    const left = (1 + marker.x) * innerWidth / 2;
    const top = (1 - marker.y) * innerHeight / 2;
    const side = behind || left < 75 || left > innerWidth - 75;
    const mx = Math.max(75,Math.min(innerWidth - 75,left));
    let my = side ? innerHeight * 0.48 : Math.max(168,Math.min(innerHeight-100,top));
    if (previous && Math.abs(previous.x - mx) < 140 && Math.abs(previous.y - my) < 60) {
      my = previous.y + (previous.y > innerHeight / 2 ? -64 : 64);
    }
    previous = { x: mx, y: my };
    el.style.left = mx + 'px';
    el.style.top = my + 'px';
    const verb = spectating ? (carrier ? '' : 'Dropped') : home ? (own ? 'Score here' : 'Steal') : state === FLAG.DROPPED ? (own ? 'Return' : 'Pick up') : own ? 'Stop' : 'Guard';
    el.classList.toggle('quiet', home && !own);
    el.firstElementChild.textContent = side ? (marker.x < 0 ? '◀' : '▶') : state === FLAG.CARRIED ? (own ? '⚔' : '◆') : '⚑';
    el.lastElementChild.textContent = carrier ? verb + ' ' + nameOf(carrier) : verb;
  }
}
const flagsOpen = () => phase === 'playing' || phase === 'overtime';

// Rewriting identical text still forces a page layout, so skip it
function setText(id, text) {
  const el = $(id);
  text = String(text);
  if (el.textContent !== text) el.textContent = text;
}
const FLAG_CLASS = ['home', 'carried', 'dropped', 'returning', 'returning'];
let hpShown = -1, endedAt = -1e9;
function updateHud() {
  setText('sc-red', score[0]);
  setText('sc-blue', score[1]);
  const t = Math.max(0, timeLeft);
  const clock = timeLeft === null ? `First to ${capLimit}` : `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  setText('timer', { waiting: 'Warm-up', countdown: 'Ready', playing: clock, overtime: 'OT ' + clock, ended: `Next ${t}` }[phase]);
  $('timer').classList.toggle('late', phase === 'overtime' || (phase === 'playing' && timeLeft !== null && t <= 30));
  setText('countdown', phase === 'countdown' && t > 0 ? t : '');
  if (flags) {
    for (const [i,team] of ['red','blue'].entries()) {
      const chip = $('fs-' + team), state = FLAG_CLASS[flags[i][0]];
      if (chip.dataset.state !== state) chip.dataset.state = state;
      setText('fs-' + team, flagStatus(flags[i], nameOf(flags[i][4])));
    }
  }
  if (spectating) {
    setText('sp-title', world.view ? VIEWS[world.view] : watchId ? 'Following ' + nameOf(watchId) : 'Waiting for drivers');
    $('sp-title').style.color = world.view || !watchId ? '#fff' : teamOf(watchId) === 'red' ? '#ff8a83' : '#8fbaff';
  }
  const hp = Math.max(0, me.hp);
  if (hp !== hpShown) {
    hpShown = hp;
    $('hp-fill').style.width = hp / MAX_HP * 100 + '%';
    $('hp-fill').classList.toggle('low', hp <= 35);
    setText('hp-text', hp);
  }
  $('cold').classList.toggle('on', meAlive && !!(kart?.coldT > 0));
  const carrying = !!(me.fl & 8) && meAlive;
  const w = carrying ? 'flag' : me.weapon;
  const def = WEAPONS[w];
  const slot = $('weapon');
  slot.classList.toggle('has', !!w);
  slot.classList.toggle('busy', !!(me.fl & 128) && !carrying);
  if (slot.dataset.item !== (w || '')) {
    slot.dataset.item = w || '';
    $('w-icon').replaceChildren(icons[w] || (carrying ? '⚑↘' : ''));
  }
  const own = !carrying && mixOf(w, me.mix) || def;
  setText('w-name', carrying ? 'Drop flag' : own?.label || 'No item');
  let txt = carrying ? 'Space or click' : own?.unit || 'Drive through a ? box';
  if (def && chargeT0) {
    const percent = Math.round(chargeFraction((performance.now() - chargeT0) / 1000, w) * 100);
    txt = percent + '% · release to fire';
  }
  setText('w-ammo', txt);
  setText('w-count', def && def.count > 1 ? me.ammo : '');
  const mineI = myTeam === 'red' ? 0 : 1;
  const goal = !spectating && flags && myTeam && (meAlive || !isLive(phase)) ? objective({ phase, team: myTeam, carrying, own: flags[mineI], enemy: flags[1 - mineI], nameOf }) : null;
  $('objective').classList.toggle('hidden', !goal);
  if (goal) {
    setText('objective', goal.text);
    if ($('objective').dataset.mode !== (goal.mode || '')) $('objective').dataset.mode = goal.mode || '';
  }
  world.captureHint = carrying ? { team: myTeam, open: goal?.mode === 'go' } : null;
  $('reactions').hidden = !meAlive || !isLive(phase);
  if ($('reactions').hidden && !($('emotes').hidden && $('enemies').hidden)) openEmotes(false);
  const dead = !meAlive && isLive(phase) && myId;
  $('respawn').classList.toggle('hidden', !dead);
  if (dead) setText('respawn-t', me.respawnIn > 0 ? `Respawning in ${me.respawnIn}` : 'Respawning…');
  const board = showBoard || (phase === 'ended' && performance.now() - endedAt > 2600); // after the result banner
  $('scoreboard').classList.toggle('hidden', !board);
  if (board) {
    if (boardDirty) renderScoreboard();
    setText('sb-title', phase === 'ended' ? (winner === 'draw' ? 'Draw!' : `${teamName(winner)} Team Wins!`) : 'Scoreboard');
    $('sb-title').style.color = phase === 'ended' && winner !== 'draw' ? (winner === 'red' ? '#ff8a83' : '#8fbaff') : '#fff';
    setText('sb-foot', phase === 'ended' ? `Next match in ${t}s` : `Red ${score[0]} : ${score[1]} Blue · First to ${capLimit}`);
  }
}

let boardDirty = true;
function renderScoreboard() {
  boardDirty = false;
  const star = phase === 'ended' ? mvp([...roster.values()]) : null;
  setText('sb-mvp', star ? `MVP ${star.name} · ${[[star.c, 'capture'], [star.r, 'return'], [star.k, 'wreck']].filter(([n]) => n).map(([n, word]) => `${n} ${word}${n === 1 ? '' : 's'}`).join(' · ')}` : '');
  for (const team of ['red', 'blue']) {
    const rows = [...roster.values()].filter((p) => p.team === team).sort((a, b) => b.c - a.c || b.r - a.r || b.k - a.k);
    $('sb-' + team).innerHTML = rows.map((p) => `<tr class="${p.id === myId ? 'me' : ''}"><td>${p.flag ? '<b class="has">⚑</b> ' : ''}${esc(p.name)}${p.bot ? `<span class="bot">${esc(p.st || 'Bot')}</span>` : ''}</td><td>${p.c}</td><td>${p.r}</td><td>${p.k}</td><td>${p.as}</td><td>${p.d}</td></tr>`).join('');
  }
}

// ---------- minimap ----------

const mm = { base: null, sx: 1, ox: 0, oz: 0 };
function buildMinimapBase() {
  const c = $('minimap');
  const w = c.width, h = c.height;
  mm.sx = Math.min(w / (BOUNDS.x1 - BOUNDS.x0), h / (BOUNDS.z1 - BOUNDS.z0));
  mm.ox = w / 2; mm.oz = h / 2;
  const off = document.createElement('canvas');
  off.width = w; off.height = h;
  const g = off.getContext('2d');
  const col = { grass: '#6fcf59', wood: '#c18a52', stone: '#b9bec6', court: '#ffb058' };
  for (const p of [...platforms, ...walls]) {
    if (p.kind === 'under' || p.kind === 'bollard') continue; // hidden by the crossing
    const team = ['deck','wing','apron','bank','fin'].includes(p.kind);
    g.fillStyle = team ? (p.x0 > 0 ? '#43dcff' : '#ff675d') :
      col[p.kind] || (walls.includes(p) ? '#54208d' : '#af6bed');
    if (p.points) {
      g.beginPath();
      for (const [x,z] of p.points) g.lineTo(mm.ox + x * mm.sx, mm.oz + z * mm.sx);
      g.closePath();
      g.fill();
    } else g.fillRect(mm.ox + p.x0 * mm.sx, mm.oz + p.z0 * mm.sx,
      Math.max(1, (p.x1-p.x0)*mm.sx), Math.max(1, (p.z1-p.z0)*mm.sx));
  }
  // Dotted line where the tunnel runs under the crossing
  g.strokeStyle = '#ffc56e';
  g.lineWidth = 1.5;
  g.setLineDash([2, 2]);
  for (const [a, b, lane] of wpEdges) {
    if (lane !== 'T') continue;
    g.beginPath();
    for (const { x, z } of [waypoints[a], waypoints[b]]) g.lineTo(mm.ox + x * mm.sx, mm.oz + z * mm.sx);
    g.stroke();
  }
  g.setLineDash([]);
  for (const t of ['red', 'blue']) {
    g.strokeStyle = t === 'red' ? '#ff4d43' : '#3d8bff';
    g.lineWidth = 2;
    g.beginPath(); g.arc(mm.ox + flagBases[t].x * mm.sx, mm.oz + flagBases[t].z * mm.sx, 4, 0, 7); g.stroke();
  }
  mm.base = off;
}

function drawMinimap(poses) {
  const c = $('minimap'), g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  g.drawImage(mm.base, 0, 0);
  const P = (x, z) => [mm.ox + x * mm.sx, mm.oz + z * mm.sx];
  if (flags) {
    ['red', 'blue'].forEach((t, i) => {
      const [x, y] = P(flags[i][1], flags[i][3]);
      g.fillStyle = '#fff'; g.fillRect(x - 1, y - 7, 2, 8);
      g.fillStyle = t === 'red' ? '#ff4d43' : '#3d8bff'; g.fillRect(x + 1, y - 7, 6, 4);
    });
  }
  for (const [id, p] of poses) {
    const r = remote.get(id);
    if (!r || !(r.fl & 1) || !p) continue;
    const team = teamOf(id);
    if (!spectating && team !== myTeam && !(r.fl & 8)) continue;
    const [x, y] = P(p.x, p.z);
    if (id === myId) {
      g.save(); g.translate(x, y); g.rotate(-p.yaw + Math.PI);
      g.fillStyle = '#ffd23f'; g.strokeStyle = '#000'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, -5); g.lineTo(4, 4); g.lineTo(-4, 4); g.closePath(); g.fill(); g.stroke();
      g.restore();
    } else {
      g.fillStyle = team === 'red' ? '#ff4d43' : '#3d8bff';
      g.strokeStyle = '#fff'; g.lineWidth = 1.2;
      g.beginPath(); g.arc(x, y, 3, 0, 7); g.fill(); g.stroke();
    }
  }
}

// ---------- interpolation ----------

// Did a kart get from a to b by a respawn or a Sonic Slash instead of driving?
const jumped = (a, b) => b.hop || Math.hypot(b.x - a.x, b.z - a.z) > 15;

function sample(buf, rt) {
  if (!buf.length) return null;
  if (rt <= buf[0].t) return buf[0];
  for (let i = buf.length - 2; i >= 0; i--) {
    const a = buf[i], b = buf[i + 1];
    if (rt >= a.t) {
      if (rt >= b.t) return b;
      if (jumped(a, b)) return b;
      const f = (rt - a.t) / (b.t - a.t);
      let dy = b.yaw - a.yaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f, yaw: a.yaw + dy * f,
        vx: (b.x - a.x) / (b.t - a.t) * 1000, vz: (b.z - a.z) / (b.t - a.t) * 1000 };
    }
  }
  // The next update is late: carry on for a moment instead of freezing in place
  const b = buf[buf.length - 1], a = buf[buf.length - 2];
  if (!a || b.t <= a.t || jumped(a, b)) return b;
  const v = 1 / (b.t - a.t), ms = Math.min(100, rt - b.t);
  return { ...b, x: b.x + (b.x - a.x) * v * ms, z: b.z + (b.z - a.z) * v * ms, vx: (b.x - a.x) * v * 1000, vz: (b.z - a.z) * v * 1000 };
}

// Silent at first, then faster and faster ticks until the dynamite goes off
function tickFuses(list, clock) {
  for (const s of list) {
    if (s.kind !== 'sticky' || !s.stuck) continue;
    if (s.tripped) { // someone came close: three quick beeps
      s.trippedAt ??= clock;
      const at = (clock - s.trippedAt) / STICKY.tripMs * 3, beep = Math.min(2, Math.floor(at));
      s.lit = true;
      s.pulse = Math.max(0, 1 - (at - beep));
      if (beep !== s.beep) { s.beep = beep; sfx.play('beep', volAt(s.x, s.z)); }
      continue;
    }
    const lit = fuseProgress(s, clock), beat = Math.floor(8 * lit ** 1.6);
    s.lit = lit > 0;
    if (!s.lit) { s.pulse = 0; continue; }
    s.pulse = 1 - (8 * lit ** 1.6 - beat);
    if (beat !== s.beat) { s.beat = beat; sfx.play('tick', volAt(s.x, s.z)); }
  }
}

// ---------- main loop ----------

let last = performance.now(), acc = 0, deathPos = null, minimapT = 0;
function loop(t) {
  requestAnimationFrame(loop);
  showStats(t, t - last);
  const frame = (t - last) / 1000, dt = Math.min(0.1, frame);
  world.adaptResolution(t - last);
  last = t;
  const inp = readInput();
  timing.tick(dt);
  const clock = timing.at(t), rt = clock - timing.delay;

  // Remote karts
  const poses = new Map();
  for (const [id, r] of remote) {
    if (id === myId) continue;
    const p = sample(r.buf, rt);
    poses.set(id, p);
    world.setKartPose(id, p, isRammed(id) ? r.fl & ~1 : r.fl, lastCarryTeam[id], dt, 0, r.ox + (t - r.oxT), r.om);
  }

  // Own kart: local prediction
  if (kart && meAlive) {
    acc += Math.min(0.25, frame); // very slow frames still cover their full time
    const others = [];
    for (const [id, p] of poses) if (p && solid(id)) others.push(p);
    while (acc >= 1 / 60) {
      const { vx, vz, grounded } = kart;
      const ev = prediction.advance(kart, inp, others);
      if (ev === 'jump') sfx.play('jump');
      else if (ev === 'boostpad') sfx.play('boost', 0.5);
      else if (ev === 'land') sfx.play('land', 0.6);
      else if (grounded) { // hit a wall or another kart
        const jolt = Math.hypot(kart.vx - vx, kart.vz - vz);
        if (jolt > 5) sfx.play('bump', Math.min(1, jolt / 18));
      }
      acc -= 1 / 60;
    }
    if (kart.y < KILL_Y - 15) kart.vy = 0;
    // Camera stops above the cloud sea while you plummet
    deathPos = { x: kart.x, y: Math.max(kart.y, -6), z: kart.z, yaw: kart.yaw };
  } else acc = 0;

  updateVolley(t);

  const myFl = (me.fl & ~1) | (meAlive ? 1 : 0) | (kart && kart.boostT > 0 ? 4 : 0);
  if (kart && meAlive) {
    poses.set(myId, prediction.pose(kart, dt, acc * 60));
    const mr = remote.get(myId);
    world.setKartPose(myId, poses.get(myId), myFl, lastCarryTeam[myId], dt, kart.corner, mr ? mr.ox + (t - mr.oxT) : 0, mr?.om);
  } else if (myId) {
    world.setKartPose(myId, null, 0, null, dt);
  }
  // Lob preview: the same launch and gravity as the server, from the kart as it is drawn
  if (chargeT0 && kart && meAlive) {
    const w = me.weapon, held = (performance.now() - chargeT0) / 1000, from = poses.get(myId);
    // An Airstrike only marks where it lands, with a circle that glides along with the throw itself
    if (w === 'airstrike') world.setAimArc(null, strikeSpot(from, chargePower(held, w)));
    else {
      // A volley is aimed by its first and furthest ball
      const power = shownPower(held, w), blocks = arrowBlocks(held, w);
      world.setAimArc(lobArrow(from, w === 'cannon' ? volleyPower(power, 0) : power, w, blocks * ARROW.block + ARROW.head), null, blocks);
    }
  } else world.setAimArc(null);

  const focus = spectating ? spectatorFocus(poses) : poses.get(myId) || (deathPos && Object.assign(deathPos, world.wreckPose(myId)));
  // Shots, tested against the karts exactly as they are drawn this frame
  const mine = meAlive && !world.isAway(myId) && poses.get(myId);
  foes = [];
  for (const [id, p] of poses) if (p && id !== myId && teamOf(id) !== myTeam && remote.get(id)?.fl & 1 && !isRammed(id) && !world.isAway(id)) foes.push({ ...p, id });
  const lead = prediction ? prediction.lead(clock - snapT) : 0;
  ram(mine, foes, t);
  updateGlove(mine, dt);
  world.updateFires(clock, dt);
  let near = 0;
  for (const f of world.fires.values()) near = Math.max(near, volAt(f.x, f.z));
  if (near) sfx.play('crackle', near);
  world.updateStrikes(clock + lead); // in the time my own kart lives in, like shots
  for (const h of shots.frame(clock, dt, mine ? { ...mine, id: myId } : null, foes, lead)) showImpact(h);
  const flying = shots.visible();
  tickFuses(flying, clock);
  world.drawShots(flying);

  const speedFrac = kart && meAlive ? Math.max(0, (Math.hypot(kart.vx, kart.vz) - MAX_SPEED * 0.6) / (BOOST_SPEED - MAX_SPEED * 0.6)) : 0;
  world.update(dt, focus, speedFrac);
  let star = 0;
  for (const [id, r] of remote) if (r.fl & 1 && r.fl & 128 && WEAPON_NAMES[r.w] === 'shield') {
    const p = poses.get(id);
    if (p) star = Math.max(star, id === myId ? 1 : volAt(p.x, p.z) ** 2 * 0.6);
  }
  sfx.star(star);
  sfx.engine(kart ? Math.hypot(kart.vx, kart.vz) : 0, kart && meAlive);

  banner.tick(t);
  updateHud();
  updateMarkers(poses);
  if (settings.minimap && t - minimapT > 32) { minimapT = t; drawMinimap(poses); }
}

