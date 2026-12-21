import { createRacer } from './kart.js';
import { buildShowdown } from './showdown.js';
import * as THREE from 'three';
import { referenceCamera } from './reference-camera.js';
import { MAX_SPEED } from '/shared/physics.js';
import { ARENA, BOUNDS, platforms, walls, pads, flagBases, boxSpots, groundAt, solidAt } from '/shared/map.js';
import { PROJ, PROJ_KINDS, SEQ, orbitBall } from '/shared/weapons.js';

export const TEAM_COLORS = { red: 0xff4d43, blue: 0x3d8bff };

// ---------- procedural textures ----------

function canvasTex(w, h, draw, repeat = true) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

const rand = (a, b) => a + Math.random() * (b - a);

// 3-step gradient gives flat cartoon shading
const GRAD = (() => {
  const t = new THREE.DataTexture(new Uint8Array([90, 90, 90, 255, 175, 175, 175, 255, 255, 255, 255, 255]), 3, 1);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
})();
const toonMat = (o = {}) => new THREE.MeshToonMaterial({ gradientMap: GRAD, ...o });

const TEX = {
  grass: canvasTex(128, 128, (g, w, h) => {
    g.fillStyle = '#7fe0b4'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#74d6a9';
    for (let i = 0; i < 4; i++) g.fillRect(0, i * 32, w, 16);
  }),
  wood: canvasTex(128, 128, (g, w, h) => {
    const rows = 4, rh = h / rows;
    for (let r = 0; r < rows; r++) {
      g.fillStyle = r % 2 ? '#ff8a7a' : '#ff9b8c';
      g.fillRect(0, r * rh, w, rh);
      g.fillStyle = '#e8665a'; g.fillRect(0, r * rh, w, 3);
      g.fillStyle = '#c94f45';
      g.beginPath(); g.arc(8, r * rh + rh / 2, 2.5, 0, 7); g.arc(w - 8, r * rh + rh / 2, 2.5, 0, 7); g.fill();
    }
  }),
  stone: canvasTex(128, 128, (g, w, h) => {
    g.fillStyle = '#c9d3f2'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#a9b5de'; g.lineWidth = 4;
    g.strokeRect(1.5, 1.5, w / 2 - 3, h / 2 - 3); g.strokeRect(w / 2 + 1.5, 1.5, w / 2 - 3, h / 2 - 3);
    g.strokeRect(1.5, h / 2 + 1.5, w - 3, h / 2 - 3);
  }),
  crate: canvasTex(64, 64, (g, w, h) => {
    g.fillStyle = '#c48b4a'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#7a4f24'; g.lineWidth = 6; g.strokeRect(3, 3, w - 6, h - 6);
    g.beginPath(); g.moveTo(4, 4); g.lineTo(w - 4, h - 4); g.stroke();
  }),
  box: canvasTex(128, 128, (g, w, h) => {
    const grd = g.createLinearGradient(0, 0, w, h);
    grd.addColorStop(0, '#ffd479'); grd.addColorStop(.48, '#ff8544'); grd.addColorStop(1, '#e72e65');
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#fff6c9'; g.lineWidth = 8; g.strokeRect(6, 6, w - 12, h - 12);
    g.beginPath(); g.arc(64,64,47,0,Math.PI*2);
    g.fillStyle = '#225bd6'; g.fill();
    g.strokeStyle = '#5efafa'; g.lineWidth = 5; g.stroke();
    g.font = 'bold 92px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#34205c'; g.fillText('?', w / 2 + 4, h / 2 + 8);
    g.fillStyle = '#fff'; g.fillText('?', w / 2, h / 2 + 4);
  }, false),
  contact: canvasTex(64, 64, (g) => {
    const radial = g.createRadialGradient(32,32,0,32,32,32);
    radial.addColorStop(0, 'rgba(36,10,54,.6)');
    radial.addColorStop(.64, 'rgba(36,10,54,.33)');
    radial.addColorStop(1, 'rgba(36,10,54,0)');
    g.fillStyle = radial;
    g.fillRect(0,0,64,64);
  }, false),
  jump: canvasTex(128, 128, (g, w, h) => {
    g.fillStyle = '#ffd23f'; g.beginPath(); g.arc(64, 64, 62, 0, 7); g.fill();
    g.fillStyle = '#ff7a1a'; g.beginPath(); g.arc(64, 64, 50, 0, 7); g.fill();
    g.fillStyle = '#fff';
    for (let i = 0; i < 2; i++) {
      const y = 30 + i * 34;
      g.beginPath(); g.moveTo(64, y); g.lineTo(96, y + 26); g.lineTo(80, y + 26); g.lineTo(64, y + 14); g.lineTo(48, y + 26); g.lineTo(32, y + 26); g.closePath(); g.fill();
    }
  }, false),
  boost: canvasTex(128, 128, (g, w, h) => {
    g.fillStyle = '#1b2a4a'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#3cf2ff';
    for (let i = 0; i < 3; i++) {
      const y = 10 + i * 38;
      g.beginPath(); g.moveTo(64, y); g.lineTo(112, y + 30); g.lineTo(92, y + 30); g.lineTo(64, y + 12); g.lineTo(36, y + 30); g.lineTo(16, y + 30); g.closePath(); g.fill();
    }
  }, false),
  puff: canvasTex(64, 64, (g, w, h) => {
    const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.5, 'rgba(255,255,255,0.6)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
  }, false),
};

function topMat(base, w, d, scale, rotate) {
  const t = base.clone();
  t.needsUpdate = true;
  if (rotate) { t.center.set(0.5, 0.5); t.rotation = Math.PI / 2; t.repeat.set(d / scale, w / scale); }
  else t.repeat.set(w / scale, d / scale);
  return toonMat({ map: t });
}

const MAT = {
  dirt: toonMat({ color: 0x3f8f8a }),
  rock: toonMat({ color: 0x6f6a8f }),
  rockDark: toonMat({ color: 0x55507a }),
  woodSide: toonMat({ color: 0xd95a4e }),
  stoneSide: toonMat({ color: 0x8e9bc9 }),
  rail: toonMat({ color: 0xffd23f }),
  crate: toonMat({ map: TEX.crate }),
  cloud: toonMat({ color: 0xffffff, emissive: 0x9fb8d8, emissiveIntensity: 0.35 }),
  leaf: toonMat({ color: 0x3fbf8a }),
  trunk: toonMat({ color: 0x8a5a3c }),
};

// Deterministic jitter so duplicated seam vertices stay welded
function hashJitter(x, y, z) {
  const s = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453;
  return s - Math.floor(s) - 0.5;
}

function islandUnderside(w, d, depth) {
  const g = new THREE.CylinderGeometry(0.7071, 0.12, 1, 4, 4);
  g.rotateY(Math.PI / 4);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (y > 0.49) continue;
    const j = hashJitter(Math.round(x * 100), Math.round(y * 100), Math.round(z * 100));
    pos.setX(i, x * (1 + j * 0.25));
    pos.setZ(i, z * (1 - j * 0.25));
    pos.setY(i, y + j * 0.08);
  }
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, MAT.rock);
  m.scale.set(w * 1.02, depth, d * 1.02);
  return m;
}

function makeTree(s = 1) {
  const g = new THREE.Group();
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.25 * s, 0.35 * s, 2 * s, 6), MAT.trunk);
  trunk.position.y = s;
  g.add(trunk);
  for (let i = 0; i < 3; i++) {
    const c = new THREE.Mesh(new THREE.ConeGeometry((1.6 - i * 0.4) * s, 1.8 * s, 7), MAT.leaf);
    c.position.y = (2.2 + i * 1.0) * s;
    g.add(c);
  }
  g.traverse((o) => { o.castShadow = true; });
  return g;
}

function labelSprite(text, color) {
  const tex = canvasTex(256, 64, (g, w, h) => {
    g.font = 'bold 34px Nunito, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineWidth = 7; g.strokeStyle = 'rgba(0,0,0,0.7)'; g.strokeText(text, w / 2, h / 2);
    g.fillStyle = color; g.fillText(text, w / 2, h / 2);
  }, false);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, transparent: true }));
  s.scale.set(4.4, 1.1, 1);
  return s;
}

function makeClothFlag(color, w = 2.6, h = 1.6) {
  const geo = new THREE.PlaneGeometry(w, h, 12, 6);
  geo.translate(w / 2, 0, 0);
  const mat = toonMat({ color, side: THREE.DoubleSide });
  const cloth = new THREE.Mesh(geo, mat);
  cloth.userData.base = Float32Array.from(geo.attributes.position.array);
  cloth.userData.w = w;
  cloth.castShadow = true;
  return cloth;
}

function waveCloth(cloth, t, amp = 0.22) {
  const pos = cloth.geometry.attributes.position;
  const base = cloth.userData.base, w = cloth.userData.w;
  for (let i = 0; i < pos.count; i++) {
    const x = base[i * 3], y = base[i * 3 + 1];
    const f = x / w;
    pos.setZ(i, Math.sin(x * 2.4 - t * 7 + y * 0.8) * amp * f);
    pos.setY(i, y - f * f * 0.15);
  }
  pos.needsUpdate = true;
  cloth.geometry.computeVertexNormals();
}

// ---------- particles ----------

class Particles {
  constructor(scene, n = 400) {
    this.pool = [];
    this.i = 0;
    for (let k = 0; k < n; k++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: TEX.puff, transparent: true, depthWrite: false }));
      s.visible = false;
      scene.add(s);
      this.pool.push({ s, life: 0, max: 1, vx: 0, vy: 0, vz: 0, s0: 1, s1: 1, grav: 0 });
    }
  }
  emit(x, y, z, vx, vy, vz, life, s0, s1, color, grav = 0, opacity = 1) {
    const p = this.pool[this.i];
    this.i = (this.i + 1) % this.pool.length;
    p.s.position.set(x, y, z);
    p.s.material.color.setHex(color);
    p.s.material.opacity = opacity;
    p.s.visible = true;
    Object.assign(p, { life: life, max: life, vx, vy, vz, s0, s1, grav, op: opacity });
  }
  update(dt) {
    for (const p of this.pool) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) { p.s.visible = false; continue; }
      p.vy -= p.grav * dt;
      p.s.position.x += p.vx * dt; p.s.position.y += p.vy * dt; p.s.position.z += p.vz * dt;
      const f = 1 - p.life / p.max;
      const sc = p.s0 + (p.s1 - p.s0) * f;
      p.s.scale.set(sc, sc, sc);
      p.s.material.opacity = p.op * (1 - f);
    }
  }
}

// ---------- kart model ----------

function buildKart(team) {
  const root = new THREE.Group();
  const {body, paint, wheels, fronts, head} = createRacer(team);
  const chrome = new THREE.MeshStandardMaterial({color:0xeff6ff,metalness:.25,roughness:.35});
  root.add(body);

  // Carried flag
  const carry = new THREE.Group();
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.6, 6), chrome);
  pole.position.y = 1.3; carry.add(pole);
  const cloth = makeClothFlag(0xffffff, 1.5, 0.95);
  cloth.position.set(0, 2.15, 0); carry.add(cloth);
  carry.position.set(0, 1.1, -1.4);
  carry.rotation.y = Math.PI / 2;
  carry.visible = false;
  body.add(carry);

  // Shield bubble
  const shield = new THREE.Mesh(new THREE.SphereGeometry(2.3, 20, 14),
    new THREE.MeshBasicMaterial({ color: 0x7ff6ff, transparent: true, opacity: 0.28, depthWrite: false, blending: THREE.AdditiveBlending }));
  shield.position.y = 1;
  shield.visible = false;
  root.add(shield);

  // Boost flames
  const flameMat = new THREE.MeshBasicMaterial({ color: 0xffa52a, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });
  const flames = new THREE.Group();
  for (const x of [0.63, -0.63]) {
    const f = new THREE.Mesh(new THREE.ConeGeometry(0.22, 1.4, 8), flameMat);
    f.rotation.x = -Math.PI / 2;
    f.position.set(x, 1.01, -2.49);
    flames.add(f);
  }
  flames.visible = false;
  body.add(flames);

  root.traverse((o) => { if (o.isMesh && o !== shield && !flames.children.includes(o)) o.castShadow = true; });

  const contact = new THREE.Mesh(new THREE.PlaneGeometry(4.25,5.2).rotateX(-Math.PI/2),
    new THREE.MeshBasicMaterial({map:TEX.contact,transparent:true,depthWrite:false,toneMapped:false}));
  body.add(contact);

  // Frozen: translucent ice block
  const ice = new THREE.Mesh(new THREE.BoxGeometry(3.0, 2.6, 4.0),
    new THREE.MeshStandardMaterial({ color: 0xbfefff, transparent: true, opacity: 0.55, roughness: 0.1, metalness: 0.1, depthWrite: false }));
  ice.position.y = 1.2;
  ice.visible = false;
  root.add(ice);

  // Spiky: kept world-aligned so phase matches the server's contact test
  const orbit = new THREE.Group();
  const sawGeo = new THREE.IcosahedronGeometry(0.55, 1);
  const sawMat = toonMat({ color: 0x22223a });
  const spikeGeo = new THREE.ConeGeometry(0.16, 0.5, 5);
  const spikeMat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.16, roughness: 0.3 });
  for (let i = 0; i < SEQ.orbitBalls; i++) {
    const saw = new THREE.Mesh(sawGeo, sawMat);
    for (const [ax, ay, az] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const sp = new THREE.Mesh(spikeGeo, spikeMat);
      sp.position.set(ax * 0.6, ay * 0.6, az * 0.6);
      sp.lookAt(ax * 2, ay * 2, az * 2);
      sp.rotateX(Math.PI / 2);
      saw.add(sp);
    }
    orbit.add(saw);
  }
  orbit.visible = false;
  root.add(orbit);

  return { root, body, paint, wheels, fronts, head, contact, carry, carryCloth: cloth, shield, flames, ice, orbit, pitch: 0, spin: 0, lastX: 0, lastZ: 0, flash: 0, label: null };
}

// ---------- world ----------

export class World {
  constructor(canvas) {
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }));
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.setSize(window.innerWidth, window.innerHeight);
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;

    this.scene = new THREE.Scene();
    this.view = 0;
    this.scene.fog = ARENA === 'showdown' ? new THREE.Fog(0xfffaff, 310, 780) : new THREE.Fog(0xcfe9ff, 160, 520);
    this.referenceView = new URLSearchParams(location.search).get('camera') !== 'classic';
    this.cameraSpeed = 0;
    this.camera = new THREE.PerspectiveCamera(this.referenceView ? 60 : 70, window.innerWidth / window.innerHeight, 0.1, 1500);
    this.camera.position.set(-130, 50, 0);
    this.camera.lookAt(0, 0, 0);
    this.time = 0;
    this.shake = 0;
    this.camYaw = Math.PI / 2;
    this.camReady = false;

    this.buildSky();
    this.buildLights();
    this.buildClouds();
    if (ARENA === 'showdown') {
      buildShowdown(this.scene, platforms, walls);
    } else {
      this.buildMap();
      this.buildDecor();
    }
    this.buildObjectives();

    this.karts = new Map();
    this.projs = new Map();
    this.mines = new Map();
    this.sentries = new Map();
    this.aimDots = [];
    const dotMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false });
    for (let i = 0; i < 48; i++) {
      const d = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 6), dotMat);
      d.visible = false;
      this.scene.add(d);
      this.aimDots.push(d);
    }
    this.aimRing = new THREE.Mesh(new THREE.RingGeometry(1.2, 1.6, 24).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffe066, transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide }));
    this.aimRing.visible = false;
    this.scene.add(this.aimRing);
    this.armLen = 1;
    this.particles = new Particles(this.scene, 500);
    this.skids = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.45, 0.9).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x2a2a3a, transparent: true, opacity: 0.32, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }), 900);
    this.skids.count = 0;
    this.skidI = 0;
    this.skids.frustumCulled = false;
    this.scene.add(this.skids);
    this._sm = new THREE.Matrix4();
    this._sq = new THREE.Quaternion();
    this.flashes = [];
    this.tracers = [];

    window.addEventListener('resize', () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    });
  }

  buildSky() {
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: {
        top: { value: new THREE.Color(0x3d8cf0) },
        mid: { value: new THREE.Color(ARENA === 'showdown' ? 0xd9f2ff : 0xa8d8ff) },
        bot: { value: new THREE.Color(0xf3f9ff) },
      },
      vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform vec3 top; uniform vec3 mid; uniform vec3 bot; varying vec3 vP;
        void main(){ float h = vP.y; vec3 c = h > 0.0 ? mix(mid, top, pow(h, 0.55)) : mix(mid, bot, pow(-h, 0.45));
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
        }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1000, 32, 16), mat);
    this.sky.renderOrder = -1;
    this.scene.add(this.sky);

    const sun = new THREE.Mesh(new THREE.SphereGeometry(30, 20, 12), new THREE.MeshBasicMaterial({ color: 0xfff5cc, fog: false }));
    sun.position.set(380, 520, 260);
    this.sunDisc = sun;
    this.scene.add(sun);
  }

  buildLights() {
    this.scene.add(new THREE.HemisphereLight(0xd8eeff, 0x6b5a3a, 1.25));
    const sun = (this.sun = new THREE.DirectionalLight(0xfff1d6, 2.4));
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const c = sun.shadow.camera;
    c.left = -70; c.right = 70; c.top = 70; c.bottom = -70; c.near = 1; c.far = 260;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.04;
    this.scene.add(sun);
    this.scene.add(sun.target);
    this.sunOffset = new THREE.Vector3(60, 110, 45);
  }

  buildClouds() {
    const geo = new THREE.SphereGeometry(1, 10, 8);
    const count = 520;
    const inst = new THREE.InstancedMesh(geo, MAT.cloud, count);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    let n = 0;
    const cluster = (cx, cy, cz, size) => {
      const puffs = 5 + Math.floor(Math.random() * 4);
      for (let i = 0; i < puffs && n < count; i++) {
        const r = size * rand(0.5, 1);
        p.set(cx + rand(-1.6, 1.6) * size, cy + rand(-0.2, 0.4) * size, cz + rand(-1, 1) * size);
        s.set(r * 1.3, r * 0.75, r);
        m.compose(p, q, s);
        inst.setMatrixAt(n++, m);
      }
    };
    // Sea of clouds below the arena
    for (let i = 0; i < 55; i++) {
      const a = Math.random() * Math.PI * 2, d = rand(20, 460);
      cluster(Math.cos(a) * d, rand(-48, -34), Math.sin(a) * d, rand(10, 22));
    }
    // Distant high clouds
    for (let i = 0; i < 22; i++) {
      const a = Math.random() * Math.PI * 2, d = rand(ARENA === 'showdown' ? 330 : 220, 520);
      cluster(Math.cos(a) * d, rand(10, 90), Math.sin(a) * d, rand(8, 18));
    }
    inst.count = n;
    inst.instanceMatrix.needsUpdate = true;
    this.clouds = inst;
    this.scene.add(inst);
  }

  buildMap() {
    const group = new THREE.Group();
    for (const p of platforms) {
      const w = p.x1 - p.x0, d = p.z1 - p.z0;
      const cx = (p.x0 + p.x1) / 2, cz = (p.z0 + p.z1) / 2;
      if (p.kind === 'grass') {
        const slab = new THREE.Mesh(new THREE.BoxGeometry(w, 1.6, d),
          [MAT.dirt, MAT.dirt, topMat(TEX.grass, w, d, 6), MAT.dirt, MAT.dirt, MAT.dirt]);
        slab.position.set(cx, p.top - 0.8, cz);
        slab.receiveShadow = true;
        group.add(slab);
        const depth = Math.min(34, 8 + (w + d) * 0.22);
        const under = islandUnderside(w, d, depth);
        under.position.set(cx, p.top - 1.6 - depth / 2, cz);
        group.add(under);
        // Hanging rocks for flavour
        for (let i = 0; i < 3; i++) {
          const rk = new THREE.Mesh(new THREE.DodecahedronGeometry(rand(1, 2.5)), MAT.rockDark);
          rk.position.set(cx + rand(-w / 3, w / 3), p.top - depth - rand(-2, 6), cz + rand(-d / 3, d / 3));
          group.add(rk);
        }
        continue;
      }
      const h = p.top - p.bottom;
      const geo = new THREE.BoxGeometry(w, h, d);
      if (p.ramp) {
        const pos = geo.attributes.position;
        const midY = (p.top + p.bottom) / 2;
        for (let i = 0; i < pos.count; i++) {
          if (pos.getY(i) <= 0) continue;
          const wx = pos.getX(i) + cx, wz = pos.getZ(i) + cz;
          const r = p.ramp;
          const t = r.axis === 'x' ? (wx - p.x0) / w : (wz - p.z0) / d;
          pos.setY(i, r.y0 + (r.y1 - r.y0) * t - midY);
        }
        geo.computeVertexNormals();
      }
      const side = p.kind === 'wood' ? MAT.woodSide : MAT.stoneSide;
      const top = p.kind === 'wood' ? topMat(TEX.wood, w, d, 4, w > d) : topMat(TEX.stone, w, d, 5);
      const mesh = new THREE.Mesh(geo, [side, side, top, side, side, side]);
      mesh.position.set(cx, (p.top + p.bottom) / 2, cz);
      mesh.receiveShadow = true;
      mesh.castShadow = p.kind === 'stone';
      group.add(mesh);
      if (p.kind === 'wood') {
        // Support beams under bridges
        const long = Math.max(w, d);
        for (let a = -long / 2 + 3; a < long / 2; a += 9) {
          const beam = new THREE.Mesh(new THREE.BoxGeometry(w > d ? 0.8 : w, 0.8, w > d ? d : 0.8), MAT.woodSide);
          beam.position.set(w > d ? cx + a : cx, p.bottom - 0.4, w > d ? cz : cz + a);
          group.add(beam);
        }
      }
    }

    this.buildCurbs(group);

    for (const wl of walls) {
      const w = wl.x1 - wl.x0, d = wl.z1 - wl.z0, h = wl.y1 - wl.y0;
      const mat = wl.kind === 'wood' ? MAT.rail : wl.kind === 'crate' ? MAT.crate : [MAT.stoneSide, MAT.stoneSide, topMat(TEX.stone, w, d, 3), MAT.stoneSide, MAT.stoneSide, MAT.stoneSide];
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set((wl.x0 + wl.x1) / 2, (wl.y0 + wl.y1) / 2, (wl.z0 + wl.z1) / 2);
      m.castShadow = true;
      m.receiveShadow = true;
      group.add(m);
      if (wl.kind === 'wood') {
        // Posts along rails
        const long = Math.max(w, d);
        for (let a = -long / 2; a <= long / 2 + 0.01; a += 4) {
          const post = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.5, 0.5), MAT.trunk);
          post.position.set(w > d ? m.position.x + a : m.position.x, wl.y0 + 0.75, w > d ? m.position.z : m.position.z + a);
          post.castShadow = true;
          group.add(post);
        }
      }
    }

    for (const pd of pads) {
      if (pd.type === 'jump') {
        const top = toonMat({ map: TEX.jump, emissive: 0xff8800, emissiveIntensity: 0.25 });
        const m = new THREE.Mesh(new THREE.CylinderGeometry(pd.r, pd.r + 0.2, 0.3, 28), [MAT.stoneSide, top, MAT.stoneSide]);
        m.position.set(pd.x, pd.y + 0.05, pd.z);
        m.rotation.y = Math.atan2(pd.dx, pd.dz);
        m.receiveShadow = true;
        group.add(m);
      } else {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(4, 4),
          new THREE.MeshBasicMaterial({ map: TEX.boost, transparent: true, opacity: 0.95 }));
        m.rotation.x = -Math.PI / 2;
        m.rotation.z = Math.atan2(pd.dx, pd.dz) + Math.PI;
        m.position.set(pd.x, pd.y + 0.03, pd.z);
        group.add(m);
        this.boostPads = this.boostPads || [];
        this.boostPads.push(m);
      }
    }
    this.scene.add(group);
  }

  // Painted gold/white curbs, only along edges that drop into the void
  buildCurbs(group) {
    const segs = [];
    const SEG = 2;
    for (const p of platforms) {
      if (p.ramp) continue;
      const edges = [
        [p.x0, p.z0, p.x1, p.z0, 0, -1], [p.x0, p.z1, p.x1, p.z1, 0, 1],
        [p.x0, p.z0, p.x0, p.z1, -1, 0], [p.x1, p.z0, p.x1, p.z1, 1, 0],
      ];
      for (const [ax, az, bx, bz, nx, nz] of edges) {
        const len = Math.hypot(bx - ax, bz - az);
        const n = Math.max(1, Math.round(len / SEG));
        for (let i = 0; i < n; i++) {
          const t = (i + 0.5) / n;
          const x = ax + (bx - ax) * t, z = az + (bz - az) * t;
          const out = groundAt(x + nx * 0.8, z + nz * 0.8, p.top + 0.1);
          if (out > p.top - 1.5) continue; // connected to something walkable
          segs.push({ x: x - nx * 0.35, z: z - nz * 0.35, y: p.top, along: nx === 0, len: len / n, odd: i % 2 });
        }
      }
    }
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.12, 0.7), toonMat({ color: 0xffffff }), segs.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3();
    const yAxis = new THREE.Vector3(0, 1, 0), gold = new THREE.Color(0xffc93c), white = new THREE.Color(0xffffff);
    segs.forEach((g, i) => {
      q.setFromAxisAngle(yAxis, g.along ? 0 : Math.PI / 2);
      pos.set(g.x, g.y + 0.04, g.z);
      sc.set(g.len + 0.02, 1, 1);
      m.compose(pos, q, sc);
      inst.setMatrixAt(i, m);
      inst.setColorAt(i, g.odd ? white : gold);
    });
    inst.receiveShadow = true;
    group.add(inst);
  }

  buildDecor() {
    // Trees on the outer corners of home islands (outside the driving lines)
    for (const s of [-1, 1]) {
      for (const [x, z] of [[100, -20], [100, 20], [62, -21], [62, 21]]) {
        const t = makeTree(0.9);
        t.position.set(x * s, 0, z);
        this.scene.add(t);
      }
    }
    // Distant floating islets
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + rand(-0.15, 0.15);
      const d = rand(170, 280);
      const w = rand(14, 34), dd = rand(14, 30);
      const x = Math.cos(a) * d, z = Math.sin(a) * d * 0.8, y = rand(-25, 25);
      const top = new THREE.Mesh(new THREE.BoxGeometry(w, 1.6, dd), [MAT.dirt, MAT.dirt, topMat(TEX.grass, w, dd, 6), MAT.dirt, MAT.dirt, MAT.dirt]);
      top.position.set(x, y - 0.8, z);
      this.scene.add(top);
      const depth = 10 + (w + dd) * 0.3;
      const under = islandUnderside(w, dd, depth);
      under.position.set(x, y - 1.6 - depth / 2, z);
      this.scene.add(under);
      const trees = 1 + Math.floor(Math.random() * 4);
      for (let k = 0; k < trees; k++) {
        const t = makeTree(rand(0.8, 1.6));
        t.position.set(x + rand(-w / 3, w / 3), y, z + rand(-dd / 3, dd / 3));
        this.scene.add(t);
      }
    }
    // A tall crystal spire in the far distance, purely scenic
    const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(14, 0),
      toonMat({ color: 0x9fe6ff, emissive: 0x3aa0d0, emissiveIntensity: 0.5 }));
    crystal.scale.set(1, 3, 1);
    crystal.position.set(0, 40, -320);
    this.crystal = crystal;
    this.scene.add(crystal);
  }

  buildObjectives() {
    this.flagObjs = {};
    for (const team of ['red', 'blue']) {
      const b = flagBases[team];
      const color = TEAM_COLORS[team];
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.6, 0.25, 36),
        toonMat({ color, emissive: color, emissiveIntensity: 0.35 }));
      ring.position.set(b.x, b.y + 0.06, b.z);
      ring.receiveShadow = true;
      this.scene.add(ring);
      const inner = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 2.6, 0.28, 36), toonMat({ color: 0xffffff }));
      inner.position.copy(ring.position);
      this.scene.add(inner);

      const flag = new THREE.Group();
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 4.4, 8), new THREE.MeshStandardMaterial({ color: 0xeeeeee, metalness: 0.7, roughness: 0.3 }));
      pole.position.y = 2.2;
      pole.castShadow = true;
      flag.add(pole);
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), new THREE.MeshStandardMaterial({ color: 0xffd23f, metalness: 0.6, roughness: 0.3 }));
      ball.position.y = 4.5;
      flag.add(ball);
      const cloth = makeClothFlag(color);
      cloth.position.y = 3.5;
      flag.add(cloth);
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 60, 12, 1, true),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.25, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
      beam.position.y = 30;
      beam.visible = false;
      flag.add(beam);
      flag.position.set(b.x, b.y, b.z);
      this.scene.add(flag);
      this.flagObjs[team] = { flag, cloth, beam };
    }

    this.boxObjs = boxSpots.map((b) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.6, 1.6),
        new THREE.MeshBasicMaterial({ map: TEX.box, toneMapped:false }));
      m.position.set(b.x, b.y + 1.3, b.z);
      m.castShadow = true;
      this.scene.add(m);
      return m;
    });
  }

  // ---------- dynamic objects ----------

  ensureKart(id, team, name, isMe) {
    let k = this.karts.get(id);
    if (k && k.team === team) return k;
    if (k) this.removeKart(id);
    k = buildKart(team);
    k.team = team;
    if (!isMe) {
      k.label = labelSprite(name, team === 'red' ? '#ffb0aa' : '#b5d2ff');
      k.label.position.y = 3.3;
      k.root.add(k.label);
    }
    k.root.visible = false;
    this.scene.add(k.root);
    this.karts.set(id, k);
    return k;
  }

  removeKart(id) {
    const k = this.karts.get(id);
    if (!k) return;
    this.scene.remove(k.root);
    k.paint.dispose();
    this.karts.delete(id);
  }

  // pose: {x,y,z,yaw}; fl: alive|shield|boost|carry bits; carryTeam: which flag is carried
  setKartPose(id, pose, fl, carryTeam, dt, steer = 0, orbitMs = 0) {
    const k = this.karts.get(id);
    if (!k) return;
    const alive = !!(fl & 1);
    k.root.visible = alive;
    if (!alive || !pose) return;
    k.root.position.set(pose.x, pose.y, pose.z);
    k.root.rotation.y = pose.yaw;

    // Terrain pitch
    const fx = Math.sin(pose.yaw), fz = Math.cos(pose.yaw);
    const gf = groundAt(pose.x + fx * 1.3, pose.z + fz * 1.3, pose.y + 0.8);
    const gb = groundAt(pose.x - fx * 1.3, pose.z - fz * 1.3, pose.y + 0.8);
    let target = 0;
    if (gf > -Infinity && gb > -Infinity && Math.abs(gf - gb) < 1.6 && Math.abs(pose.y - (gf + gb) / 2) < 0.6) target = -Math.atan2(gf - gb, 2.6);
    k.pitch += (target - k.pitch) * Math.min(1, dt * 12);
    k.body.rotation.x = k.pitch;
    const ground = groundAt(pose.x,pose.z,pose.y);
    k.contact.visible = Number.isFinite(ground) && Math.abs(pose.y - ground) < .3;
    if (k.contact.visible) k.contact.position.y = ground - pose.y + .13;

    // Keep the helmet stable over the driver while banking slightly into a turn.
    const lean = steer * Math.min(1,Math.hypot(pose.vx || 0,pose.vz || 0) / MAX_SPEED);
    k.head.rotation.z += (lean * .21 - k.head.rotation.z) * Math.min(1,dt*10);
    k.head.rotation.y += (-lean * .4 - k.head.rotation.y) * Math.min(1,dt*10);

    // Drift: sideways slip leaves skid marks and smoke under the rear wheels
    const mvx = (pose.x - k.lastX) / Math.max(dt, 1e-3), mvz = (pose.z - k.lastZ) / Math.max(dt, 1e-3);
    const slip = Math.abs(mvx * fz - mvz * fx);
    const onGround = gf > -Infinity && Math.abs(pose.y - gf) < 0.4;
    if (onGround && slip > 4 && slip < 60) {
      for (const side of [0.95, -0.95]) {
        const wx = pose.x - fx * 1.1 + fz * side, wz = pose.z - fz * 1.1 - fx * side;
        this.addSkid(wx, pose.y + 0.03, wz, pose.yaw);
        if (Math.random() < 0.35) this.particles.emit(wx, pose.y + 0.3, wz, rand(-1, 1), rand(0.5, 1.5), rand(-1, 1), 0.6, 0.5, 1.8, 0xe8ecf5, 0, 0.7);
      }
    }

    // Wheels
    const moved = Math.hypot(pose.x - k.lastX, pose.z - k.lastZ);
    const dir = (pose.x - k.lastX) * fx + (pose.z - k.lastZ) * fz >= 0 ? 1 : -1;
    if (moved < 5) k.spin += (moved / 0.46) * dir;
    k.lastX = pose.x; k.lastZ = pose.z;
    for (const w of k.wheels) w.rotation.x = k.spin;
    for (const f of k.fronts) f.rotation.y += (-steer * 0.45 - f.rotation.y) * Math.min(1, dt * 10);

    k.shield.visible = !!(fl & 2);
    if (k.shield.visible) { k.shield.rotation.y += dt * 2; k.shield.material.opacity = 0.22 + Math.sin(this.time * 8) * 0.06; }
    const boosting = !!(fl & 4) || (!!(fl & 32) && moved / Math.max(dt,.001) > MAX_SPEED);
    k.flames.visible = boosting;
    if (boosting) {
      const s = 0.8 + Math.random() * 0.5;
      k.flames.children.forEach((f) => f.scale.set(1, s, 1));
      if (Math.random() < 0.6) {
        this.particles.emit(pose.x - fx * 2.4, pose.y + 0.9, pose.z - fz * 2.4, rand(-1, 1), rand(0.5, 2), rand(-1, 1), 0.35, 0.6, 1.6, 0xffb347, 0, 0.8);
      }
    }
    k.ice.visible = !!(fl & 16);
    k.orbit.visible = !!(fl & 32);
    if (k.orbit.visible) {
      k.orbit.rotation.y = -pose.yaw;
      k.orbit.position.y = 0;
      k.orbit.children.forEach((saw, i) => {
        const b = orbitBall(0, 0, 0, orbitMs, i);
        saw.position.set(b.x, b.y, b.z);
        saw.rotation.y += dt * 14;
      });
    }
    k.carry.visible = !!(fl & 8);
    if (k.carry.visible && carryTeam) {
      k.carryCloth.material.color.setHex(TEAM_COLORS[carryTeam]);
      waveCloth(k.carryCloth, this.time + k.lastX * 0.01, 0.18);
    }
    if (k.flash > 0) {
      k.flash -= dt;
      k.paint.emissive.setHex(k.flash > 0 ? 0xffffff : 0x000000);
      k.paint.emissiveIntensity = Math.max(0, k.flash * 6);
    }
  }

  addSkid(x, y, z, yaw) {
    this._sq.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this._sm.compose(new THREE.Vector3(x, y, z), this._sq, new THREE.Vector3(1, 1, 1));
    this.skids.setMatrixAt(this.skidI, this._sm);
    this.skidI = (this.skidI + 1) % 900;
    this.skids.count = Math.min(900, this.skids.count + 1);
    this.skids.instanceMatrix.needsUpdate = true;
  }

  flashKart(id) {
    const k = this.karts.get(id);
    if (k) k.flash = 0.15;
  }

  setFlags(f, players) {
    ['red', 'blue'].forEach((team, i) => {
      const [state, x, y, z] = f[i];
      const o = this.flagObjs[team];
      o.flag.visible = state !== 1;
      o.flag.position.set(x, y, z);
      o.beam.visible = state === 2 || (ARENA === 'showdown' && state === 0);
      o.beam.material.opacity = state === 2 ? .25 : .13;
    });
  }

  setBoxes(bits) {
    for (let i = 0; i < this.boxObjs.length; i++) this.boxObjs[i].visible = bits[i] === '1';
  }

  makeProj(kind, team) {
    const g = new THREE.Group();
    const std = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.5, ...o });
    const glow = (c, r) => new THREE.Mesh(new THREE.SphereGeometry(r, 8, 6), new THREE.MeshBasicMaterial({ color: c }));
    const teamCol = team === 0 ? TEAM_COLORS.red : TEAM_COLORS.blue;
    if (kind === 'rocket' || kind === 'heavy') {
      const s = kind === 'heavy' ? 2.1 : 1;
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.22 * s, 0.22 * s, 1.2 * s, 8), std(kind === 'heavy' ? 0x3b4252 : 0xeeeeee, { metalness: 0.4 }));
      body.rotation.x = Math.PI / 2;
      g.add(body);
      const nose = new THREE.Mesh(new THREE.ConeGeometry(0.22 * s, 0.5 * s, 8), std(kind === 'heavy' ? 0xffd23f : 0xff3b2f));
      nose.rotation.x = Math.PI / 2;
      nose.position.z = 0.85 * s;
      g.add(nose);
      const tail = glow(0xffc04d, 0.3 * s);
      tail.position.z = -0.7 * s;
      g.add(tail);
    } else if (kind === 'bullet') {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.1, 5), new THREE.MeshBasicMaterial({ color: 0xffd84d }));
      m.rotation.x = Math.PI / 2;
      g.add(m);
    } else if (kind === 'frost') {
      g.add(new THREE.Mesh(new THREE.IcosahedronGeometry(0.45, 0), std(0xd8f6ff, { emissive: 0x4fc3ff, emissiveIntensity: 0.6 })));
    } else if (kind === 'shell') {
      g.add(new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8), std(0x1f232b, { metalness: 0.6 })));
    } else if (kind === 'sticky') {
      g.add(new THREE.Mesh(new THREE.SphereGeometry(0.55, 12, 8), std(0x7a3cff)));
      const light = glow(teamCol, 0.18);
      light.position.y = 0.55;
      light.name = 'light';
      g.add(light);
    } else if (kind === 'drone') {
      g.add(new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.5, 0.9), std(0x55606f)));
    }
    g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    this.scene.add(g);
    return g;
  }

  syncProjectiles(list, recvT) {
    const seen = new Set();
    for (const [id, ki, x, y, z, vx, vy, vz, stuck, team] of list) {
      seen.add(id);
      const kind = PROJ_KINDS[ki];
      let r = this.projs.get(id);
      if (!r) {
        r = { g: this.makeProj(kind, team), kind, grav: PROJ[kind].grav };
        this.projs.set(id, r);
      }
      Object.assign(r, { x, y, z, vx, vy, vz, stuck, t: recvT });
    }
    for (const [id, r] of this.projs) if (!seen.has(id)) { this.scene.remove(r.g); this.projs.delete(id); }
  }

  syncSentries(list) {
    const seen = new Set();
    for (const [id, x, y, z, yaw, team] of list || []) {
      seen.add(id);
      let s = this.sentries.get(id);
      if (!s) {
        const g = new THREE.Group();
        const hull = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.9, 0.6, 10), toonMat({ color: team === 0 ? TEAM_COLORS.red : TEAM_COLORS.blue }));
        g.add(hull);
        const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 1.2, 6), new THREE.MeshStandardMaterial({ color: 0x2b2f38 }));
        barrel.rotation.x = Math.PI / 2;
        barrel.position.set(0, 0, 0.7);
        g.add(barrel);
        const rotor = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.05, 0.18), new THREE.MeshStandardMaterial({ color: 0xdddddd }));
        rotor.position.y = 0.45;
        g.add(rotor);
        g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
        this.scene.add(g);
        s = { g, rotor };
        this.sentries.set(id, s);
      }
      s.g.position.set(x, y, z);
      s.yaw = yaw;
    }
    for (const [id, s] of this.sentries) if (!seen.has(id)) { this.scene.remove(s.g); this.sentries.delete(id); }
  }

  // Dotted throw preview; points come from the shared lob simulation
  setAimArc(points) {
    const n = points ? points.length : 0;
    for (let i = 0; i < this.aimDots.length; i++) {
      const d = this.aimDots[i];
      const j = Math.floor((i * n) / this.aimDots.length);
      d.visible = i % 2 === 0 && j < n;
      if (d.visible) d.position.set(...points[j]);
    }
    this.aimRing.visible = n > 0;
    if (n) {
      const [x, y, z] = points[n - 1];
      this.aimRing.position.set(x, y + 0.1, z);
    }
  }

  spark(x, y, z, frost) {
    for (let i = 0; i < 6; i++) {
      this.particles.emit(x, y, z, rand(-3, 3), rand(1, 4), rand(-3, 3), 0.3, 0.4, 0.9, frost ? 0xbfefff : 0xffe27a, 6, 1);
    }
  }

  shatter(x, y, z) {
    for (let i = 0; i < 24; i++) {
      this.particles.emit(x, y + 1, z, rand(-7, 7), rand(2, 9), rand(-7, 7), rand(0.5, 0.9), 0.5, 1.2, 0xd8f6ff, 14, 1);
    }
  }

  syncMines(list) {
    const seen = new Set();
    for (const [id, x, y, z, team, armed] of list) {
      seen.add(id);
      let m = this.mines.get(id);
      if (!m) {
        const g = new THREE.Group();
        const base = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.9, 0.35, 14), new THREE.MeshStandardMaterial({ color: 0x2b2f38, roughness: 0.6 }));
        base.position.y = 0.18;
        base.castShadow = true;
        g.add(base);
        const light = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 6), new THREE.MeshBasicMaterial({ color: team === 0 ? TEAM_COLORS.red : TEAM_COLORS.blue }));
        light.position.y = 0.42;
        g.add(light);
        g.position.set(x, y, z);
        this.scene.add(g);
        m = { g, light };
        this.mines.set(id, m);
      }
      m.armed = armed;
    }
    for (const [id, m] of this.mines) if (!seen.has(id)) { this.scene.remove(m.g); this.mines.delete(id); }
  }

  explosion(x, y, z, r = 5) {
    const flash = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xffb03a, transparent: true, opacity: 0.9, depthWrite: false }));
    flash.position.set(x, y, z);
    this.scene.add(flash);
    this.flashes.push({ m: flash, t: 0, r });
    const n = Math.round(10 + r * 4);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = rand(3, 10);
      const col = [0xffd166, 0xff8c42, 0xff5a36, 0x666666][i % 4];
      this.particles.emit(x, y + 0.5, z, Math.cos(a) * s, rand(2, 10), Math.sin(a) * s, rand(0.5, 1.0), rand(0.8, 1.6), rand(2.5, 4.5), col, 8, 0.95);
    }
    if (this.focus) {
      const d = Math.hypot(x - this.focus.x, z - this.focus.z);
      this.shake = Math.max(this.shake, Math.max(0, 1 - d / 30) * 0.8);
    }
  }

  tracer(a, b) {
    const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...a), new THREE.Vector3(...b)]);
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xfff27a, transparent: true, opacity: 1 }));
    this.scene.add(line);
    this.tracers.push({ line, t: 0.09 });
    this.particles.emit(b[0], b[1], b[2], 0, 1, 0, 0.15, 0.4, 1.0, 0xfff27a, 0, 1);
  }

  addShake(v) { this.shake = Math.max(this.shake, v); }

  snapCamera(target) {
    this.cameraSpeed = 0;
    this.camYaw = target.yaw;
    this.camReady = false;
  }

  // ---------- frame ----------

  update(dt, focus, speedFrac) {
    this.time += dt;
    const t = this.time;
    this.focus = focus;

    waveCloth(this.flagObjs.red.cloth, t);
    waveCloth(this.flagObjs.blue.cloth, t + 1.3);
    for (const [i, b] of this.boxObjs.entries()) {
      b.rotation.y = t * 1.4 + i;
      b.rotation.x = Math.sin(t * 0.9 + i) * 0.25;
      b.position.y = boxSpots[i].y + 1.3 + Math.sin(t * 2 + i) * 0.2;
    }
    if (this.boostPads) for (const m of this.boostPads) m.material.opacity = 0.75 + Math.sin(t * 6) * 0.2;
    this.clouds.rotation.y = t * 0.004;
    if (this.crystal) this.crystal.rotation.y = t * 0.2;

    const now = performance.now();
    for (const r of this.projs.values()) {
      if (r.stuck) {
        r.g.position.set(r.x, r.y, r.z);
        const light = r.g.getObjectByName('light');
        if (light) light.visible = Math.sin(t * 16) > 0;
        continue;
      }
      const e = Math.min(0.15, (now - r.t) / 1000);
      const x = r.x + r.vx * e, y = r.y + r.vy * e - 0.5 * r.grav * e * e, z = r.z + r.vz * e;
      r.g.position.set(x, y, z);
      r.g.rotation.y = Math.atan2(r.vx, r.vz);
      if (r.kind === 'rocket' || r.kind === 'heavy') {
        if (Math.random() < 0.9) this.particles.emit(x, y, z, rand(-0.5, 0.5), rand(0.3, 1.2), rand(-0.5, 0.5), 0.6, r.kind === 'heavy' ? 1 : 0.4, r.kind === 'heavy' ? 3 : 1.6, 0xdddddd, 0, 0.7);
      } else if (r.kind === 'frost') {
        r.g.rotation.x += dt * 9;
        if (Math.random() < 0.8) this.particles.emit(x, y, z, rand(-0.4, 0.4), rand(-0.2, 0.6), rand(-0.4, 0.4), 0.45, 0.4, 1.1, 0xcff4ff, 0, 0.8);
      } else if (r.grav && Math.random() < 0.4) {
        this.particles.emit(x, y, z, 0, 0.4, 0, 0.4, 0.3, 0.8, 0xbbbbbb, 0, 0.5);
      }
    }
    for (const s of this.sentries.values()) {
      s.rotor.rotation.y += dt * 30;
      s.g.rotation.y += (Math.atan2(Math.sin(s.yaw - s.g.rotation.y), Math.cos(s.yaw - s.g.rotation.y))) * Math.min(1, dt * 10);
      s.g.position.y += Math.sin(t * 3 + s.g.position.x) * 0.004;
    }
    for (const m of this.mines.values()) m.light.visible = !m.armed || Math.sin(t * 10) > 0;

    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i];
      f.t += dt;
      const k = f.t / 0.4;
      if (k >= 1) { this.scene.remove(f.m); this.flashes.splice(i, 1); continue; }
      f.m.scale.setScalar(f.r * (0.3 + k * 0.9));
      f.m.material.opacity = 0.9 * (1 - k);
    }
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const tr = this.tracers[i];
      tr.t -= dt;
      if (tr.t <= 0) { this.scene.remove(tr.line); tr.line.geometry.dispose(); this.tracers.splice(i, 1); continue; }
      tr.line.material.opacity = tr.t / 0.09;
    }
    this.particles.update(dt);

    // Chase camera
    const cam = this.camera;
    if (this.view) {
      const x = BOUNDS.x1, z = BOUNDS.z1;
      if (this.view === 3) {
        const height = 1.16 * Math.max(z, x / cam.aspect) / Math.tan(Math.PI / 6);
        cam.position.set(0, height, .001);
        cam.lookAt(0, 0, 0);
      } else {
        const sign = this.view === 1 ? -1 : 1;
        cam.position.set(sign*x*1.08, z*.68, -sign*z*.73);
        cam.lookAt(-sign*x*.08, 0, 0);
      }
      cam.near = 1;
      cam.fov = 60;
      cam.updateProjectionMatrix();
      this.sun.position.copy(this.sunOffset);
      this.sun.target.position.set(0,0,0);
      this.camReady = false;
    } else if (focus) {
      if (cam.near !== .25) { cam.near = .25; cam.updateProjectionMatrix(); }
      let dy = focus.yaw - this.camYaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.camYaw += dy * Math.min(1, dt * 5);
      let reference;
      if (this.referenceView) {
        const speed = Math.min(1, Math.hypot(focus.vx || 0, focus.vz || 0) / MAX_SPEED);
        this.cameraSpeed += (speed - this.cameraSpeed) * (1 - Math.exp(-dt * 7));
        reference = referenceCamera(this.cameraSpeed);
      }
      const back = reference?.back ?? 9.5, up = reference?.up ?? 4.3;
      // Spring arm: pull in at once when cover blocks the view, ease back out after it clears
      let arm = 1;
      for (let i = 1; i <= 16; i++) {
        const f = i / 16;
        if (solidAt(focus.x - Math.sin(this.camYaw) * back * f, focus.y + 1.5 + (up - 1.5) * f, focus.z - Math.cos(this.camYaw) * back * f)) { arm = Math.max(0.045, (i - 1.5) / 16); break; }
      }
      this.armLen = arm < this.armLen ? arm : this.armLen + (arm - this.armLen) * Math.min(1, dt * 1.5);
      const desired = new THREE.Vector3(focus.x - Math.sin(this.camYaw) * back * this.armLen, focus.y + 1.5 + (up - 1.5) * Math.max(.37, this.armLen), focus.z - Math.cos(this.camYaw) * back * this.armLen);
      if (reference || !this.camReady) { cam.position.copy(desired); this.camReady = true; }
      else cam.position.lerp(desired, Math.min(1, dt * 8));
      const look = new THREE.Vector3(focus.x + Math.sin(this.camYaw) * 5, focus.y + (reference?.aimHeight ?? 1.4), focus.z + Math.cos(this.camYaw) * 5);
      if (this.shake > 0) {
        look.x += rand(-1, 1) * this.shake * 0.6;
        look.y += rand(-1, 1) * this.shake * 0.6;
        this.shake = Math.max(0, this.shake - dt * 2.5);
      }
      cam.lookAt(look);
      const fov = reference?.fov ?? (70 + Math.max(0, speedFrac) * 10);
      if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * Math.min(1, dt * 4); cam.updateProjectionMatrix(); }
      this.sun.position.set(focus.x + this.sunOffset.x, focus.y + this.sunOffset.y, focus.z + this.sunOffset.z);
      this.sun.target.position.set(focus.x, focus.y, focus.z);
    } else {
      const a = t * 0.08;
      cam.position.set(Math.cos(a) * 140, 60, Math.sin(a) * 100);
      cam.lookAt(0, 0, 0);
    }
    this.scene.fog.near = this.view === 3 ? cam.position.y + 80 : (ARENA === 'showdown' ? 310 : 160);
    this.scene.fog.far = this.view === 3 ? cam.position.y + 320 : (ARENA === 'showdown' ? 780 : 520);
    this.sky.position.copy(cam.position);
    this.renderer.render(this.scene, cam);
  }
}
