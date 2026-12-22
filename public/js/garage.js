import * as THREE from 'three';
import { createRacer } from './kart.js';
import { cleanLook, PAINTS, DESIGNS, DECAL_SIZE } from '../../shared/garage.js';

const $ = (id) => document.getElementById(id);
const key = 'innerkarts-look-v1';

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
  for (const [radius, y, color] of [
    [2.89, -0.26, 0x102c61],
    [2.85, -0.175, 0x47e5ff],
    [2.8, -0.09, 0x173679],
    [2.7, -0.052, 0x4485d4],
  ]) {
    const disk = new THREE.Mesh(
      new THREE.CylinderGeometry(radius, radius, 0.095, 72),
      new THREE.MeshStandardMaterial({ color }),
    );
    disk.position.y = y;
    scene.add(disk);
  }
  const shade = new THREE.Mesh(
    new THREE.CircleGeometry(1.85, 48),
    new THREE.MeshBasicMaterial({ color: 0x0b2e67, transparent: true, opacity: 0.58 }),
  );
  shade.rotation.x = -Math.PI / 2;
  shade.position.y = 0.004;
  scene.add(shade);
  let racer,
    angle = -0.72,
    lastX;
  function render() {
    if (!racer) return;
    racer.body.rotation.y = angle;
    renderer.render(scene, camera);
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
    show(team, look) {
      if (racer) {
        scene.remove(racer.body);
        racer.dispose();
      }
      racer = createRacer(team, look);
      scene.add(racer.body);
      render();
    },
    close() {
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

export function bindGarage() {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(key));
  } catch {}
  const look = cleanLook(saved);
  const stage = preview();
  const status = $('art-status');
  const hint = status.textContent;
  function refresh() {
    const team = document.querySelector('input[name=team]:checked').value;
    stage.show(team === 'red' ? 'red' : 'blue', look);
    $('paint-name').textContent = look.paint;
    for (const btn of document.querySelectorAll('#customize [data-option]')) {
      btn.setAttribute('aria-pressed', String(btn.value === look[btn.dataset.option]));
    }
    $('remove-image').hidden = !look.image;
    $('upload').textContent = look.image ? 'Replace' : '+ Add image';
    status.classList.remove('error');
    status.textContent = look.image ? 'Image added · Visible to everyone in the match' : hint;
    try {
      localStorage.setItem(key, JSON.stringify(look));
    } catch {
      status.textContent = 'This look will last for this session only.';
    }
  }
  function option(button, group, value) {
    button.dataset.option = group;
    button.value = value;
    button.onclick = () => {
      look[group] = value;
      refresh();
    };
  }
  for (const [name, tint] of Object.entries(PAINTS)) {
    const btn = document.createElement('button');
    btn.title = name;
    btn.setAttribute('aria-label', name);
    btn.style.setProperty(
      '--paint',
      tint === null ? 'linear-gradient(130deg,#f12247 50%,#2aa7ff 50%)' : '#' + tint.toString(16).padStart(6, '0'),
    );
    option(btn, 'paint', name);
    $('paints').append(btn);
  }
  for (const name of DESIGNS) {
    const btn = document.createElement('button');
    btn.textContent = name;
    option(btn, 'design', name);
    $('designs').append(btn);
  }
  for (const name of ['sticker', 'wrap']) option($(name), 'mode', name);
  for (const el of document.querySelectorAll('input[name=team]')) el.onchange = refresh;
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
      status.classList.add('error');
      status.textContent = e instanceof DOMException ? 'Could not read this image. Try another file.' : e.message;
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
    upload(e.dataTransfer.files[0]);
  };
  refresh();
  return { look, close: stage.close };
}
