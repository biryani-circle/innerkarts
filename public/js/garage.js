import * as THREE from 'three';
import { createRacer } from './kart.js';
import { cleanLook, presetLook, PRESETS, PRESET_GROUPS, PARTS, PART_GROUPS, SLOTS, searchGarage, DECAL_SIZE } from '../../shared/garage.js';

const $ = (id) => document.getElementById(id);
const key = 'innerkarts-look-v1', savedKey = 'innerkarts-karts-v1', recentKey = 'innerkarts-recent-v1', foldedKey = 'innerkarts-folded-v1';
const MAX_SAVED = 24;
const TABS = { Presets: [], Driver: ['hat', 'face'], Kart: ['front', 'rear', 'sides', 'hood', 'trim'], Wheels: ['wheels'], Flag: ['flag'], Image: [] };
const RECENT = 5; // options kept under Recently used

// Where to point the camera to show off each kind of part: center, zoom and kart angle
const CLOSE = {
  kart: [[0, 1.15, 0], 2.05, -0.72], hat: [[0, 2.25, 0], 1.05, -0.5], face: [[0, 1.8, 0], 0.85, -0.3],
  front: [[0.1, 0.8, 1], 1.45, -0.6], rear: [[0, 1.35, 0], 1.65, 2.5], sides: [[0, 0.9, 0], 1.55, -1.15],
  hood: [[0, 0.8, 1.1], 1.1, -0.25], trim: [[0, 0.8, 1], 1.35, -0.55], wheels: [[0.35, 0.5, 1.15], 0.62, -1.1], flag: [[0.6, 2.05, -1], 0.95, 0.35],
};
const read = (name) => {
  try { return JSON.parse(localStorage.getItem(name)); } catch { return null; }
};
const write = (name, value) => {
  try { localStorage.setItem(name, JSON.stringify(value)); return true; } catch { return false; }
};

function preview() {
  const canvas = $('preview');
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-4, 4, 3, -3, 0.1, 40);
  camera.position.set(0, 5.4, 10);
  camera.lookAt(0, 0.83, 0);
  const light = new THREE.DirectionalLight(0xfff8d8, 2.25);
  light.position.set(3, 7, 5);
  const rim = new THREE.DirectionalLight(0x84eaff, 3.5);
  rim.position.set(-5, 3, -4);
  scene.add(light, rim, new THREE.HemisphereLight(0xfcfdff, 0x9ebce7, 1.9));
  const floor = new THREE.Group();
  let glow;
  scene.add(floor);
  for (const [radius, y, color] of [
    [2.89, -0.26, 0x21103f],
    [2.85, -0.175, 0xffffff],
    [2.8, -0.09, 0x3a1a75],
    [2.7, -0.052, 0x7d4be0],
  ]) {
    const disk = new THREE.Mesh(
      new THREE.CylinderGeometry(radius, radius, 0.095, 72),
      new THREE.MeshStandardMaterial({ color }),
    );
    disk.position.y = y;
    if (color === 0xffffff) glow = disk.material; // lit in the team's color
    floor.add(disk);
  }
  const shade = new THREE.Mesh(
    new THREE.CircleGeometry(1.85, 48),
    new THREE.MeshBasicMaterial({ color: 0x1d0b3d, transparent: true, opacity: 0.58 }),
  );
  shade.rotation.x = -Math.PI / 2;
  shade.position.y = 0.004;
  floor.add(shade);
  let racer,
    angle = -0.72,
    lastX;
  function render() {
    if (!racer) return;
    racer.body.rotation.y = angle;
    renderer.render(scene, camera);
  }
  // Draw little pictures of parts in a corner of the same canvas, a few per frame,
  // then put the big kart back before the browser shows anything.
  const close = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 40), jobs = [], shots = new Map();
  let working = 0;
  function work() {
    working = 0;
    const until = performance.now() + 9;
    while (jobs.length && performance.now() < until) {
      const { out, team, look, view, id } = jobs.shift();
      if (!out.isConnected) continue;
      if (!shots.has(id)) {
        const ratio = renderer.getPixelRatio(), w = Math.min(176, canvas.width), h = Math.min(132, canvas.height);
        if (!w || !h) continue;
        const [center, zoom, turn] = CLOSE[view], model = createRacer(team, look), at = new THREE.Vector3(...center);
        model.body.rotation.y = turn;
        at.applyAxisAngle(new THREE.Vector3(0, 1, 0), turn);
        close.left = -(close.right = (zoom * w) / h);
        close.bottom = -(close.top = zoom);
        close.position.set(at.x, at.y + 4.4, at.z + 9);
        close.lookAt(at);
        close.updateProjectionMatrix();
        floor.visible = false;
        if (racer) racer.body.visible = false;
        scene.add(model.body);
        renderer.setViewport(0, 0, w / ratio, h / ratio);
        renderer.render(scene, close);
        const shot = document.createElement('canvas');
        shot.width = w;
        shot.height = h;
        shot.getContext('2d').drawImage(canvas, 0, canvas.height - h, w, h, 0, 0, w, h);
        shots.set(id, shot);
        scene.remove(model.body);
        model.dispose();
        floor.visible = true;
        if (racer) racer.body.visible = true;
        renderer.setViewport(0, 0, canvas.width / ratio, canvas.height / ratio);
      }
      const shot = shots.get(id);
      out.width = shot.width;
      out.height = shot.height;
      out.getContext('2d').drawImage(shot, 0, 0);
    }
    render();
    if (jobs.length) working = requestAnimationFrame(work);
  }
  const resize = new ResizeObserver(() => {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    const width = Math.max(3.7, (2.15 * w) / h);
    camera.left = -width;
    camera.right = width;
    camera.top = (width * h) / w;
    camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
    render();
  });
  resize.observe(canvas);
  $('turn-left').onclick = () => {
    angle -= Math.PI / 3;
    render();
  };
  $('turn-right').onclick = () => {
    angle += Math.PI / 3;
    render();
  };
  canvas.onpointerdown = (e) => {
    lastX = e.clientX;
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = (e) => {
    if (!canvas.hasPointerCapture(e.pointerId)) return;
    angle += (e.clientX - lastX) * 0.018;
    lastX = e.clientX;
    render();
  };
  return {
    // Fill a small canvas with a picture of a look
    picture(out, team, look, view) {
      jobs.push({ out, team, look, view, id: team + view + JSON.stringify(look) });
      if (!working) working = requestAnimationFrame(work);
    },
    show(team, look) {
      if (racer) {
        scene.remove(racer.body);
        racer.dispose();
      }
      glow.color.set(team === 'red' ? 0xff4d43 : 0x2f9bff);
      glow.emissive.copy(glow.color).multiplyScalar(0.5);
      racer = createRacer(team, look);
      scene.add(racer.body);
      render();
    },
    close() {
      cancelAnimationFrame(working);
      jobs.length = 0;
      shots.clear();
      resize.disconnect();
      racer?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}

async function readArt(file) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
    throw Error('Choose a PNG, JPG or WebP file.');
  if (file.size > 5 * 1024 * 1024) throw Error('Choose an image under 5 MB.');
  const bitmap = await createImageBitmap(file);
  try {
    const c = document.createElement('canvas');
    c.width = c.height = DECAL_SIZE;
    const ctx = c.getContext('2d');
    const scale = DECAL_SIZE / Math.max(bitmap.width, bitmap.height);
    const w = bitmap.width * scale,
      h = bitmap.height * scale;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, (DECAL_SIZE - w) / 2, (DECAL_SIZE - h) / 2, w, h);
    const pixels = ctx.getImageData(0, 0, DECAL_SIZE, DECAL_SIZE).data;
    return btoa(String.fromCharCode(...pixels));
  } finally {
    bitmap.close();
  }
}

const sameKart = (a, b) => Object.keys(PARTS).every((slot) => a[slot] === b[slot]) && a.image === b.image && (!a.image || a.mode === b.mode);

export function bindGarage() {
  const old = read(key);
  // Looks saved before parts could be mixed only had a design name
  const look = cleanLook(old && PRESETS[old.design] ? { ...PRESETS[old.design], mode: old.mode, image: old.image } : old);
  const mine = (Array.isArray(read(savedKey)) ? read(savedKey) : []).slice(0, MAX_SAVED)
    .filter((k) => typeof k?.name === 'string').map((k) => ({ name: k.name.slice(0, 16), look: cleanLook(k.look) }));
  const stage = preview();
  const status = $('art-status'), options = $('options');
  let tab = 'Presets', slot = null, query = '';
  const strings = (name) => (Array.isArray(read(name)) ? read(name) : []).filter((v) => typeof v === 'string');
  const folded = new Set(strings(foldedKey)); // sections the player closed
  const exists = (id) => { const [kind, name] = id.split(':'); return kind === 'preset' ? !!PRESETS[name] : !!PARTS[kind]?.includes(name); };
  let recent = strings(recentKey).filter(exists).slice(0, RECENT);
  function used(id) {
    recent = [id, ...recent.filter((r) => r !== id)].slice(0, RECENT);
    write(recentKey, recent);
  }
  const side = () => (document.querySelector('input[name=team]:checked').value === 'red' ? 'red' : 'blue');
  function say(text, error = false) {
    status.textContent = text;
    status.classList.toggle('error', error);
  }
  function wear(next) {
    Object.assign(look, next);
    refresh();
  }

  function card(name, picture, view, pick, chosen) {
    const box = document.createElement('div'), btn = document.createElement('button'), art = document.createElement('canvas');
    box.className = 'pick';
    btn.type = 'button';
    btn.append(art, name);
    btn.onclick = pick;
    btn.chosen = chosen;
    box.append(btn);
    options.append(box);
    stage.picture(art, side(), picture, view);
    return box;
  }
  // A section that can be folded away. Returns whether its options should be drawn.
  function section(title, count, id = title) {
    const el = document.createElement('button'), n = document.createElement('span');
    const open = !folded.has(id);
    el.type = 'button';
    el.className = 'group';
    el.setAttribute('aria-expanded', String(open));
    n.textContent = count;
    el.append(title, n);
    el.onclick = () => {
      if (!folded.delete(id)) folded.add(id);
      write(foldedKey, [...folded]);
      const top = options.scrollTop;
      drawOptions();
      options.scrollTop = top;
      [...options.querySelectorAll('.group')].find((g) => g.firstChild.data === title)?.focus({ preventScroll: true });
    };
    options.append(el);
    return open;
  }
  function presetCard(name) {
    // Your own image stays on when you try another kart
    const kart = presetLook(name), dressed = () => ({ ...kart, image: look.image, mode: look.mode });
    return card(name, kart, 'kart', () => { used('preset:' + name); wear(dressed()); }, () => sameKart(look, dressed()));
  }
  function partCard(part, name) {
    return card(name, cleanLook({ [part]: name }), part, () => { used(`${part}:${name}`); wear({ [part]: name }); }, () => look[part] === name);
  }
  const anyCard = (part, name) => (part === 'preset' ? presetCard(name) : partCard(part, name));

  function drawResults() {
    const found = searchGarage(query);
    const karts = mine.filter((k) => k.name.toLowerCase().includes(query.toLowerCase()));
    const total = found.length + karts.length;
    // Results share one grid, each with the part it belongs to
    const label = (box, kind) => {
      const el = document.createElement('small');
      el.textContent = kind;
      box.querySelector('button').append(el);
    };
    for (const kart of karts) label(savedCard(kart), 'My karts');
    for (const { slot: part, name } of found) label(anyCard(part, name), part === 'preset' ? 'Kart' : SLOTS[part][0]);
    if (total) return;
    const none = document.createElement('div'), title = document.createElement('b');
    none.className = 'none';
    title.textContent = `Nothing called “${query}”`;
    none.append(title, 'Try a name, a part or a theme:', document.createElement('br'));
    for (const idea of ['hat', 'gold', 'food', 'countries']) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = idea;
      btn.onclick = () => { search.value = idea; find(); search.focus(); };
      none.append(btn);
    }
    options.append(none);
  }
  function savedCard(kart) {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'delete';
    del.textContent = '×';
    del.setAttribute('aria-label', `Delete ${kart.name}`);
    del.onclick = () => {
      mine.splice(mine.indexOf(kart), 1);
      write(savedKey, mine);
      drawOptions();
      say(`Deleted ${kart.name}`);
    };
    const box = card(kart.name, kart.look, 'kart', () => wear(kart.look), () => sameKart(look, kart.look));
    box.append(del);
    return box;
  }

  function drawOptions() {
    options.replaceChildren();
    options.scrollTop = 0;
    options.hidden = tab === 'Image' && !query;
    $('art').hidden = tab !== 'Image' || !!query;
    if (query) drawResults();
    else if (tab === 'Presets') {
      if (mine.length && section('My karts', mine.length)) mine.forEach(savedCard);
      if (recent.length > 2 && section('Recently used', recent.length)) for (const id of recent) anyCard(...id.split(':'));
      for (const [title, group] of Object.entries(PRESET_GROUPS)) {
        const names = Object.keys(group);
        if (section(title, names.length)) names.forEach(presetCard);
      }
    } else if (slot) {
      const about = document.createElement('p');
      about.className = 'about';
      about.textContent = SLOTS[slot][1];
      options.append(about);
      const groups = PART_GROUPS[slot];
      if (!groups) for (const name of PARTS[slot]) partCard(slot, name);
      else for (const [title, names] of Object.entries(groups)) if (section(title, names.length, `${slot}:${title}`)) for (const name of names) partCard(slot, name);
    }
    refresh();
  }

  const search = $('search');
  let typing = 0;
  function find() {
    clearTimeout(typing);
    const next = search.value.trim();
    $('search-clear').hidden = !search.value;
    if (next === query) return;
    if (!next) say('');
    query = next;
    drawTabs();
  }
  function endSearch() { search.value = ''; find(); }
  search.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(find, search.value ? 110 : 0); });
  search.addEventListener('keydown', (e) => { if (e.key === 'Escape') endSearch(); if (e.key === 'Enter') find(); });
  $('search-clear').onclick = () => { endSearch(); search.focus(); };

  function drawTabs() {
    const fill = (root, names, current, pick) => root.replaceChildren(...names.map(([id, label]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(id === current && !query));
      btn.onclick = () => { search.value = query = ''; $('search-clear').hidden = true; pick(id); say(''); drawTabs(); };
      return btn;
    }));
    fill($('tabs'), Object.keys(TABS).map((t) => [t, t]), tab, (t) => { tab = t; slot = TABS[t][0] || null; });
    fill($('slots'), TABS[tab].map((t) => [t, SLOTS[t][0]]), slot, (t) => { slot = t; });
    $('slots').hidden = TABS[tab].length < 2 || !!query;
    $('customize').classList.toggle('searching', !!query);
    drawOptions();
  }

  function refresh() {
    stage.show(side(), look);
    for (const btn of options.querySelectorAll('.pick > button:first-child')) btn.setAttribute('aria-pressed', String(btn.chosen()));
    for (const mode of ['sticker', 'wrap']) $(mode).setAttribute('aria-pressed', String(look.mode === mode));
    $('remove-image').hidden = !look.image;
    $('upload').textContent = look.image ? 'Replace' : '+ Add image';
    if (tab === 'Image' && !query) say(look.image ? 'Image added · Visible to everyone in the match' : 'PNG, JPG or WebP · Visible to everyone in the match');
    if (!write(key, look)) say('This look will last for this session only.');
  }

  $('save-kart').onsubmit = (e) => {
    e.preventDefault();
    const name = $('kart-name').value.trim() || `My kart ${mine.length + 1}`;
    const same = mine.findIndex((k) => k.name.toLowerCase() === name.toLowerCase());
    if (same < 0 && mine.length >= MAX_SAVED) return say(`You can keep ${MAX_SAVED} karts. Delete one first.`, true);
    const kart = { name, look: { ...look } };
    if (same >= 0) mine[same] = kart;
    else mine.unshift(kart);
    const kept = write(savedKey, mine);
    $('kart-name').value = '';
    endSearch();
    tab = 'Presets';
    slot = null;
    drawTabs();
    say(kept ? `${same >= 0 ? 'Updated' : 'Saved'} ${name}` : 'Saved for this session only: browser storage is full or blocked.', !kept);
  };
  $('surprise').onclick = () => {
    wear(Object.fromEntries(Object.entries(PARTS).map(([part, list]) => [part, list[Math.floor(Math.random() * list.length)]])));
    say('');
  };
  for (const mode of ['sticker', 'wrap']) $(mode).onclick = () => wear({ mode });
  for (const el of document.querySelectorAll('input[name=team]')) el.onchange = drawOptions;
  const input = $('image-file');
  let request = 0;
  async function upload(file) {
    if (!file) return;
    const id = ++request;
    $('play').disabled = $('watch').disabled = true;
    try {
      const image = await readArt(file);
      if (id !== request) return;
      look.image = image;
      refresh();
    } catch (e) {
      if (id !== request) return;
      say(e instanceof DOMException ? 'Could not read this image. Try another file.' : e.message, true);
    } finally {
      if (id === request) $('play').disabled = $('watch').disabled = false;
    }
  }
  $('upload').onclick = () => input.click();
  input.onchange = () => {
    upload(input.files[0]);
    input.value = '';
  };
  $('remove-image').onclick = () => {
    request++;
    $('play').disabled = $('watch').disabled = false;
    look.image = '';
    refresh();
  };
  const panel = $('garage');
  panel.ondragover = (e) => {
    e.preventDefault();
    panel.classList.add('dragging');
  };
  panel.ondragleave = () => panel.classList.remove('dragging');
  panel.ondrop = (e) => {
    e.preventDefault();
    panel.classList.remove('dragging');
    endSearch();
    tab = 'Image';
    slot = null;
    drawTabs();
    upload(e.dataTransfer.files[0]);
  };
  drawTabs();
  return { look, close: stage.close };
}
