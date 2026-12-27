import { EMOTES, EMOTE_MS } from '/shared/garage.js';
import { equipment, sentryModel, MINE_SCALE } from './equipment.js';
import { createRacer, parts, HAND } from './kart.js';
import { newWreck, stepWreck, restHeight, wreckOpacity } from './wreck.js';
import { buildShowdown, MESAS } from './showdown.js';
import { bakeArenaLight } from './arena-lighting.js';
import * as THREE from 'three';
import { referenceCamera } from './reference-camera.js';
import { ease, trail, turn } from './follow.js';
import { gunTarget } from './gun-aim.js';
import { Crowd } from './crowd.js';
import { MAX_SPEED, tiltKart, seenHit, supportAt, groundTilt, groundLift } from '/shared/physics.js';
import { ARENA, BOUNDS, platforms, walls, pads, flagBases, boxSpots, groundAt, solidAt, blocked, KILL_Y } from '/shared/map.js';
import { ARROW, PROJ, PROJ_KINDS, MAX_HP, WEAPON_LIST, SEQ, WEAPONS, STRIKE, FIRE, PUNCH, gloveAt, inFire, fireRadius, orbitBall } from '/shared/weapons.js';
import { HITS } from '/shared/mixes.js';

import { FLAG, CAPTURE_RADIUS, RETURN_MS } from '/shared/ctf.js';

// Bot callouts use existing wire indices so older clients can still show
// the corresponding emote. Human drivers keep their own wheel and sprites.
const BOT_EMOTES = {
  5: ['😤', 'Rematch!'],
  7: ['😰', 'On my tail!'],
  8: ['🔥', 'On a roll!'],
  10: ['😨', 'Cover me!'],
  11: ['🏁', 'Flag in!'],
};

const side = (team) => team === 'red' ? 0 : 1;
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

const HORIZON = ARENA === 'showdown' ? 0xf6fbff : 0xd6ecff;
const CLOUD_LEVEL = -47;
// Retina screens gain little above this, while the pixel cost grows with its square
const MAX_PIXEL_RATIO = 1.5;
const MIN_PIXEL_RATIO = 0.7;
// The close camera sits this far behind its spot, in seconds of the kart's speed: 1 / CAM_FOLLOW.
// 9.23 is the gap it had at 60 frames a second when it moved a fixed share of the way per frame.
const CAM_FOLLOW = 9.23;
const ARM_STEPS = 16; // points along the camera's arm that are tested for cover

const rand = (a, b) => a + Math.random() * (b - a);

// 3-step gradient gives flat cartoon shading
const GRAD = (() => {
  const t = new THREE.DataTexture(new Uint8Array([90, 90, 90, 255, 175, 175, 175, 255, 255, 255, 255, 255]), 3, 1);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
})();
const toonMat = (o = {}) => new THREE.MeshToonMaterial({ gradientMap: GRAD, ...o });

function crateFace(g, red, light, dark) {
  g.fillStyle = red; g.fillRect(0,0,128,128);
  g.fillStyle = light; g.fillRect(0,0,128,12);
  g.fillStyle = dark; g.fillRect(0,116,128,12);
  g.fillRect(15.5,15.5,97,97);
  g.fillStyle = '#ffe81f'; g.fillRect(22,22,84,84);
  g.fillStyle = '#ffd98a';
  for (const x of [11,117]) for (const y of [11,117]) g.fillRect(x-4,y-4,8,8);
}

const UP = new THREE.Vector3(0, 1, 0), TURN = new THREE.Quaternion();
// Which way the wall faces that something hangs on, or null if it lies on the ground
function wallBehind(x, y, z) {
  if (y - groundAt(x, z, y) < 0.5) return null;
  const out = new THREE.Vector3();
  for (let i = 0; i < 24; i++) {
    const a = i * Math.PI / 12, dx = Math.sin(a), dz = Math.cos(a);
    if (solidAt(x + dx * 0.6, y, z + dz * 0.6)) out.add(new THREE.Vector3(-dx, 0, -dz));
  }
  return out.lengthSq() > 0.01 ? out.normalize() : null;
}
const FLAMES = 170; // in one fire
const FLAME = new THREE.ConeGeometry(0.62, 1, 7, 1, true).translate(0, 0.5, 0);
// One tongue of the flame on a held Molotov, a drop that ends in a point
const TONGUE = new THREE.LatheGeometry([[0, 0], [0.17, 0.1], [0.24, 0.28], [0.2, 0.5], [0.1, 0.8], [0, 1.1]].map(([r, y]) => new THREE.Vector2(r, y)), 12);
const RAG = [0, 1.05, 0]; // the top of its rag, above the middle of the bottle
const FLAME_OUTER = new THREE.MeshBasicMaterial({ color: 0xff6a14, transparent: true, opacity: 0.8, depthWrite: false, toneMapped: false });
const FLAME_INNER = new THREE.MeshBasicMaterial({ color: 0xffdf5a, transparent: true, opacity: 0.95, depthWrite: false, toneMapped: false });
const ICE_OUTER = FLAME_OUTER.clone(), ICE_INNER = FLAME_INNER.clone(); // the cold flames of a Frost Molotov
ICE_OUTER.color.setHex(0x3fb4ff);
ICE_INNER.color.setHex(0xe2fbff);
const CUT_MS = 60; // from the stroke across a slashed kart until it falls apart
const SPARKLE = [0xffffff, 0x8ff0ff, 0x39c6ff, 0xfff2a0];
// The skull gives an enemy's fake box away. Your own team's is sulfur green.
const decoyFace = (red, light, dark) => canvasTex(128, 128, (g) => {
  crateFace(g, red, light, dark);
  const shape = (color, ...points) => {
    g.fillStyle = color; g.beginPath();
    for (const [x, y] of points) g.lineTo(x, y);
    g.fill();
  };
  shape('#1466e0', [40,30], [86,28], [98,46], [94,68], [80,78], [78,98], [52,98], [49,79], [34,70], [30,46]);
  shape('#ffe81f', [42,50], [58,54], [54,68], [41,65]);
  shape('#ffe81f', [70,54], [87,50], [87,65], [74,68]);
  shape('#ffe81f', [61,72], [68,72], [65,79]);
  shape('#ffe81f', [54,86], [76,86], [76,89], [54,89]);
}, false);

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
  box: canvasTex(128, 128, (g) => {
    crateFace(g, '#f55436', '#ff8560', '#bc3537');
    g.font = '1000 94px sans-serif'; g.textAlign = 'center';
    g.fillStyle = g.strokeStyle = '#1466e0'; g.fillText('?',64,98);
    g.lineWidth = 6; g.lineJoin = 'round'; g.strokeText('?',64,98);
  }, false),
  decoy: decoyFace('#e4402f', '#f0654d', '#a92b31'),
  friendDecoy: decoyFace('#a9c22c', '#cbe04f', '#7d931d'),
  lid: canvasTex(128,128,(g) => {
    g.fillStyle = '#ff7856'; g.fillRect(0,0,128,128);
    g.fillStyle = '#e4573e';
    g.fillRect(48,0,32,128); g.fillRect(0,48,128,32);
    g.fillStyle = '#ffa276';
    for (const x of [12,116]) for (const y of [12,116]) g.fillRect(x-5,y-5,10,10);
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
  puff: canvasTex(128, 64, (g, w, h) => {
    const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.5, 'rgba(255,255,255,0.6)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
    // Tire smoke: a flat, lumpy cloud
    g.fillStyle = '#fff';
    for (const [x, y, r] of [[96, 32, 17], [80, 36, 11], [86, 20, 12], [103, 17, 11], [113, 32, 12], [102, 46, 13], [86, 47, 10]]) {
      g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
    }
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
    g.lineWidth = 7; g.strokeStyle = 'rgba(0,0,0,0.7)'; g.strokeText(text, w / 2, h / 2, w-10);
    g.fillStyle = color; g.fillText(text, w / 2, h / 2, w-10);
  }, false);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, transparent: true }));
  s.scale.set(4.4, 1.1, 1);
  return s;
}

function makeClothFlag(color, w = 2.6, h = 1.6) {
  const geo = new THREE.PlaneGeometry(w, h, 12, 6);
  geo.translate(w / 2, 0, 0);
  const pos = geo.attributes.position;
  for (let i=0; i<pos.count; i++) pos.setY(i, pos.getY(i) * (1 - pos.getX(i) / w));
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

const FLASH = new THREE.SphereGeometry(1, 24, 16), ICICLE = new THREE.OctahedronGeometry(1, 0);
const DOME_OPACITY = 0.5;
// Shots are drawn larger than life so they read at a distance. Hit sizes are in PROJ.
const SHOT_SCALE = { bullet: 1.15, rocket: 1.65, heavy: 1.6, frost: 1.7 };
const HALO = new THREE.SphereGeometry(1, 14, 10), HALO_SIZE = { heavy: 1.35, bullet: 0.7, frost: 0.75, rocket: 0.7, sticky: 1.3, shell: 1.3, molotov: 1.3 };
const HALO_COLORS = { fire: 0xff6a14, ice: 0x5cc8ff, freeze: 0x5cc8ff, strike: 0xff4fd8, nuke: 0xffe23a, punch: 0xffffff }, halos = new Map();
// Randomizer shots that look like what they do, by kind and effect. The others only glow.
const LOOKS = {
  'bullet punch': 'glove', 'bullet freeze': 'icicle', 'frost fire': 'fireball', 'rocket fire': 'firerocket', 'rocket freeze': 'icerocket',
  'sticky punch': 'bomb:glove', 'sticky sentries': 'bomb:sentry', 'molotov ice': 'coldmolotov', 'molotov mines': 'mines',
};
const FROSTY = [0xffffff, 0xaeeaff, 0x4fb8ff];
function haloMaterial(fx) {
  if (!halos.has(fx)) halos.set(fx, new THREE.MeshBasicMaterial({ color: HALO_COLORS[fx] ?? 0xb46cff, transparent: true, opacity: 0.42, depthWrite: false, toneMapped: false }));
  return halos.get(fx);
}
const SHOT_LIFT = { rocket: 0.35, heavy: 0.55, frost: 0.25 };

// ---------- particles ----------

// Every puff is one instance of a camera-facing quad, so smoke costs a single draw.
class Particles {
  constructor(scene, n = 400) {
    this.pool = Array.from({ length: n }, () => ({ life: 0, color: new THREE.Color() }));
    this.i = 0;
    this.live = [];
    const geo = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(1, 1);
    geo.setIndex(quad.index);
    geo.setAttribute('position', quad.attributes.position);
    geo.setAttribute('uv', quad.attributes.uv);
    this.puff = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.tint = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('puff', this.puff);
    geo.setAttribute('tint', this.tint);
    geo.instanceCount = 0;
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, fog: true,
      uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), map: { value: TEX.puff } },
      vertexShader: `attribute vec4 puff; attribute vec4 tint; varying vec2 vUv; varying vec4 vTint;
        #include <fog_pars_vertex>
        void main() {
          vUv = vec2( uv.x * 0.5 + ( puff.w < 0.0 ? 0.5 : 0.0 ), uv.y ); vTint = tint; // clouds have a negative size
          vec4 mvPosition = viewMatrix * vec4( puff.xyz, 1.0 );
          mvPosition.xy += position.xy * abs( puff.w );
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: `uniform sampler2D map; varying vec2 vUv; varying vec4 vTint;
        #include <fog_pars_fragment>
        void main() {
          gl_FragColor = texture2D( map, vUv ) * vTint;
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #include <fog_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }
  emit(x, y, z, vx, vy, vz, life, s0, s1, color, grav = 0, opacity = 1, cloud = false) {
    const p = this.pool[this.i];
    this.i = (this.i + 1) % this.pool.length;
    p.color.setHex(color);
    Object.assign(p, { x, y, z, life, max: life, vx, vy, vz, s0, s1, grav, op: opacity, cloud });
  }
  update(dt, eye) {
    const { live } = this;
    live.length = 0;
    for (const p of this.pool) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) continue;
      p.vy -= p.grav * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      p.d = (p.x - eye.x) ** 2 + (p.y - eye.y) ** 2 + (p.z - eye.z) ** 2;
      live.push(p);
    }
    live.sort((a, b) => b.d - a.d); // far to near, for blending
    live.forEach((p, i) => {
      const f = 1 - p.life / p.max;
      const size = p.s0 + (p.s1 - p.s0) * f;
      this.puff.setXYZW(i, p.x, p.y, p.z, p.cloud ? -size : size);
      this.tint.setXYZW(i, p.color.r, p.color.g, p.color.b, p.cloud ? p.op : p.op * (1 - f));
    });
    this.mesh.geometry.instanceCount = live.length;
    this.puff.needsUpdate = this.tint.needsUpdate = live.length > 0;
  }
}

// ---------- shared effect models ----------

const STAR_BUBBLE = new THREE.SphereGeometry(3.05, 32, 22);
const STAR_MATERIAL = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, toneMapped: false, // additive light would wash out on the bright court
  uniforms: { t: { value: 0 } },
  vertexShader: `varying vec3 vN; varying vec3 vV; varying vec3 vP;
    void main() {
      vec4 mv = modelViewMatrix * vec4( position, 1.0 );
      vN = normalize( normalMatrix * normal ); vV = normalize( -mv.xyz ); vP = position;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: `uniform float t; varying vec3 vN; varying vec3 vV; varying vec3 vP;
    void main() {
      float rim = pow( 1.0 - abs( dot( normalize( vN ), normalize( vV ) ) ), 2.2 );
      float hue = vP.y * 0.16 + atan( vP.x, vP.z ) * 0.159155 - t * 0.9;
      vec3 rainbow = clamp( abs( mod( hue * 6.0 + vec3( 0.0, 4.0, 2.0 ), 6.0 ) - 3.0 ) - 1.0, 0.0, 1.0 );
      float shine = pow( 0.5 + 0.5 * sin( vP.y * 2.6 + t * 9.0 ), 8.0 );
      gl_FragColor = vec4( mix( rainbow, vec3( 1.0 ), shine * 0.35 ), min( 0.92, 0.3 + rim * 0.9 + shine * 0.12 ) );
    }`,
});
// A white-hot core inside two crossed glow cards, so a round shines from every side
const BULLET = new THREE.BoxGeometry(0.17, 0.17, 2.6);
const BULLET_MATERIAL = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
const GLOW_MATERIAL = new THREE.MeshBasicMaterial({
  transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
  map: canvasTex(32, 128, (g, w, h) => {
    // Orange tail at the bottom, hot yellow nose at the top
    for (let y = 0; y < h; y++) {
      const t = 1 - y / h, body = Math.min(1, t * 1.5) * Math.min(1, (1 - t) * 9);
      const grd = g.createLinearGradient(0, 0, w, 0), hot = `255,${Math.round(120 + 110 * t)},${Math.round(20 + 90 * t)}`;
      grd.addColorStop(0, `rgba(${hot},0)`); grd.addColorStop(0.5, `rgba(${hot},${body})`); grd.addColorStop(1, `rgba(${hot},0)`);
      g.fillStyle = grd; g.fillRect(0, y, w, 1);
    }
  }, false),
});
const GLOW = (() => {
  const g = new THREE.PlaneGeometry(1, 1).rotateX(Math.PI / 2), a = g.attributes.position, uv = g.attributes.uv; // length along +z
  const pos = [], tex = [], idx = [];
  for (const turn of [0, 1]) for (let i = 0; i < 4; i++) {
    pos.push(turn ? 0 : a.getX(i), turn ? a.getX(i) : 0, a.getZ(i));
    tex.push(uv.getX(i), a.getZ(i) + 0.5);
  }
  for (const n of [0, 4]) for (const i of g.index.array) idx.push(i + n);
  const out = new THREE.BufferGeometry().setIndex(idx);
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(tex, 2));
  return out;
})();
// And in icy blue, for the wake of a snowball
const FROST_MATERIAL = GLOW_MATERIAL.clone();
FROST_MATERIAL.map = canvasTex(32, 128, (g, w, h) => {
  for (let y = 0; y < h; y++) {
    const t = 1 - y / h, body = 0.85 * t * Math.min(1, (1 - t) * 9), grd = g.createLinearGradient(0, 0, w, 0);
    const c = `${Math.round(90 + 150 * t)},${Math.round(200 + 50 * t)},255`;
    grd.addColorStop(0, `rgba(${c},0)`); grd.addColorStop(0.5, `rgba(${c},${body})`); grd.addColorStop(1, `rgba(${c},0)`);
    g.fillStyle = grd; g.fillRect(0, y, w, 1);
  }
}, false);
function glowCard(width, length, z = 0, material = GLOW_MATERIAL) {
  const m = new THREE.Mesh(GLOW, material);
  m.scale.set(width, width, length);
  m.position.z = z;
  return m;
}
const AIM_STEPS = 48; // as many as lobPreview has
const AIM_TOP = 14; // the landing circle climbs platforms, not the pillars on them
const AIM_HALF = 1.6; // half the width of the arrowhead
const AIM_MATERIAL = new THREE.ShaderMaterial({
  side: THREE.DoubleSide, toneMapped: false,
  uniforms: { t: { value: 0 }, len: { value: 1 }, blocks: { value: 0 }, tint: { value: new THREE.Color(0xffffff) } },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * viewMatrix * vec4( position, 1.0 ); }',
  // blocks: the stem is made of that many separate blocks, the last of them still growing. Otherwise it is
  // a stem with arrows running along it, then a wide head. The arrows all have one real size and
  // the path brightens as it goes, so they visibly tip over and flatten where the throw levels off.
  fragmentShader: `uniform float t; uniform float len; uniform float blocks; uniform vec3 tint; varying vec2 vUv;
    void main() {
      float side = abs( vUv.y * 2.0 - 1.0 ), left = len - vUv.x, tip = blocks > 0.0 ? ${ARROW.head.toFixed(2)} : min( len * 0.5, clamp( len * 0.25, 2.4, 6.0 ) ), gap = 2.4;
      bool head = left < tip;
      float edge = head ? left / tip : 0.45;
      if ( side > edge ) discard;
      if ( blocks > 0.0 && ! head && mod( vUv.x, ${ARROW.block.toFixed(2)} ) > ${(ARROW.block - ARROW.gap).toFixed(2)} ) discard;
      float at = fract( ( vUv.x + side * gap * 0.9 ) / gap - t * 2.5 );
      float arrow = head || blocks > 0.0 ? 0.0 : smoothstep( 0.45, 0.5, at ) * smoothstep( 1.0, 0.95, at ) * smoothstep( 0.36, 0.32, side );
      gl_FragColor = vec4( mix( tint * mix( 0.86, 1.0, smoothstep( 0.0, 0.5, vUv.x / len ) ), vec3( 0.5, 0.56, 0.7 ), arrow * 0.6 ), 1.0 );
      #include <colorspace_fragment>
    }`,
});
// My team's weapons are green and the enemy's red, but only the weapon itself, the circles that mark an area and a
// Lob-Grenuke's blast. Other impacts, shots, muzzle flashes, trails, smoke and fire look the same whoever fired them.
// A spectator sees plain colors. key: which model goes with it.
const RED = 0xff1420, GREEN = 0x2fe02a;
const BURN = { fire: 0xff5a10, heart: 0xffe45c, flash: 0xfffbe6, sparks: [0xff7a1a, 0xffd84a], ball: [0xffe14a, 0xff9d1c, 0xff5a12], puffs: [0xffe21f, 0xffc414, 0xff9a2e, 0x7d6a4c] };
const TONES = {
  plain: { key: '', zone: RED },
  ally: { key: ':ally', zone: GREEN },
  enemy: { key: ':enemy', zone: RED },
};
// Every blast looks the same, whoever's it was
export const BLAST = { ring: 0xff8a1f, dome: 0xffcf14, wave: 0xffe9b0 };
const SHOT = { smoke: 0xb9b4b8, trail: 0xff8a26, puff: 0xbbbbbb, tail: 0xffc04d, muzzle: 0xffa200, mist: 0x6fd0ff };
// Cracks across the ice block, in the order they appear. They start at a few points and branch out over the
// faces until the block is full of them. The same for every kart, but each one draws its own part.
const ICE = [3.0, 2.6, 4.0];
const CRACKS = (() => {
  let seed = 41;
  const rnd = (a, b) => a + (seed = seed * 16807 % 2147483647) / 2147483647 * (b - a), lines = [];
  const [X, Y, Z] = ICE.map((v) => v / 2);
  // Each face as its middle, two directions along it with their half lengths, and when its first crack starts
  for (const [n, u, U, v, V, start] of [
    [[0, 1, 0], [1, 0, 0], X, [0, 0, 1], Z, 0], [[0, 0, -1], [1, 0, 0], X, [0, 1, 0], Y, 0.1], [[1, 0, 0], [0, 0, 1], Z, [0, 1, 0], Y, 0.25],
    [[-1, 0, 0], [0, 0, 1], Z, [0, 1, 0], Y, 0.18], [[0, 0, 1], [1, 0, 0], X, [0, 1, 0], Y, 0.35],
  ]) {
    const out = [X, Y, Z][n.findIndex(Boolean)];
    const at = (a, b, lift) => [0, 1, 2].map((i) => n[i] * (out + lift) + u[i] * a + v[i] * b);
    const grow = (a, b, way, t, wide, left) => {
      for (; left > 0; left--) {
        const long = rnd(0.12, 0.24), A = a + Math.cos(way) * long, B = b + Math.sin(way) * long, thin = wide * 0.93;
        const inside = Math.abs(A) < U && Math.abs(B) < V;
        const p = Math.max(-U, Math.min(U, A)), q = Math.max(-V, Math.min(V, B)), sx = -Math.sin(way), sy = Math.cos(way);
        const quad = (w, W, lift) => {
          const c = [at(a + sx * w, b + sy * w, lift), at(a - sx * w, b - sy * w, lift), at(p - sx * W, q - sy * W, lift), at(p + sx * W, q + sy * W, lift)];
          return [c[0], c[1], c[2], c[0], c[2], c[3]].flat();
        };
        lines.push({ t, xyz: [...quad(wide * 2, thin * 2, 0.006), ...quad(wide, thin, 0.014)] }); // a dark edge with a white core
        if (!inside) return;
        [a, b, wide, t] = [A, B, thin, t + long * 0.32];
        if (rnd(0, 1) < 0.3) grow(a, b, way + (rnd(0, 1) < 0.5 ? -1 : 1) * rnd(0.5, 1.1), t, wide * 0.75, Math.min(left, 7));
        way += rnd(-0.45, 0.45);
      }
    };
    const a = rnd(-0.4, 0.4) * U, b = rnd(-0.4, 0.4) * V, first = rnd(0, 6), arms = 5;
    for (let i = 0; i < arms; i++) grow(a, b, first + i / arms * Math.PI * 2 + rnd(-0.3, 0.3), start + i * 0.07, 0.03, 16);
  }
  lines.sort((a, b) => a.t - b.t);
  const dark = new THREE.Color(0x3f8fc4), color = [];
  for (let i = 0; i < 12; i++) color.push(...(i < 6 ? dark.toArray() : [1, 1, 1]));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(lines.flatMap((l) => l.xyz), 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(lines.flatMap(() => color), 3));
  return { geometry: g, times: lines.map((l) => l.t / lines.at(-1).t) };
})();
// Air streaming off a Spiky: straight bands that start at the back of the kart and stay behind it for
// a moment. spots: where each one leaves the kart, as [side, up, half its width]
const WIND = { points: 18, seconds: 0.42, from: 5, spots: [[-1.6, 0.5, 0.05], [1.6, 0.5, 0.05], [-1.45, 1.05, 0.11], [1.45, 1.05, 0.11], [-0.85, 1.55, 0.07], [0.85, 1.55, 0.07]] };
WIND.bands = WIND.spots.length;
const WIND_MATERIAL = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
function windMesh() {
  const n = WIND.bands * WIND.points * 2, index = [], g = new THREE.BufferGeometry();
  for (let b = 0; b < WIND.bands; b++) for (let i = 0; i < WIND.points - 1; i++) {
    const a = (b * WIND.points + i) * 2;
    index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  g.setIndex(index);
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 4).fill(1), 4).setUsage(THREE.DynamicDrawUsage));
  const mesh = new THREE.Mesh(g, WIND_MATERIAL);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  return mesh;
}
const STRIKE_HIGH = 38; // where its rockets come into sight
const STRIKE_WARN_MS = 900; // how long before its rocket a landing spot lights up
const RING = new THREE.RingGeometry(0.82, 1, 48).rotateX(-Math.PI / 2);
const MUZZLE = new THREE.ConeGeometry(0.6, 1.9, 7, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.95);
const BULLET_SPEED = 170;
const ROUND_GAP = 0.036; // seconds between drawn rounds

// ---------- kart model ----------

function buildKart(team, look) {
  const root = new THREE.Group();
  const {body, paint, wheels, fronts, head, reach, dispose} = createRacer(team, look);
  const chrome = new THREE.MeshStandardMaterial({color:0xeff6ff,metalness:.25,roughness:.35});
  root.add(body);

  // Carried flag
  const carry = new THREE.Group();
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 3.7, 6), chrome);
  pole.position.y = 1.85; carry.add(pole);
  const cloth = makeClothFlag(0xffffff, 2.35, 1.65);
  cloth.position.set(0, 2.86, 0); carry.add(cloth);
  carry.position.set(0, 1.1, -1.4);
  carry.rotation.y = Math.PI / 4;
  carry.visible = false;
  body.add(carry);

  // Shield bubble
  const shield = new THREE.Mesh(new THREE.SphereGeometry(2.3, 20, 14),
    new THREE.MeshBasicMaterial({ color: 0x7ff6ff, transparent: true, opacity: 0.28, depthWrite: false, blending: THREE.AdditiveBlending }));
  shield.position.y = 1;
  shield.visible = false;
  root.add(shield);

  // Invincibility: a rainbow bubble around everything, brightest at its rim
  const star = new THREE.Mesh(STAR_BUBBLE, STAR_MATERIAL);
  star.position.y = 1;
  star.visible = false;
  root.add(star);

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

  root.traverse((o) => { if (o.isMesh && o !== shield && o !== star && !flames.children.includes(o)) o.castShadow = true; });

  const contact = new THREE.Mesh(new THREE.PlaneGeometry(4.25,5.2).rotateX(-Math.PI/2),
    new THREE.MeshBasicMaterial({map:TEX.contact,transparent:true,depthWrite:false,toneMapped:false}));
  body.add(contact);

  // Frozen: translucent ice block
  const ice = new THREE.Mesh(new THREE.BoxGeometry(...ICE),
    new THREE.MeshStandardMaterial({ color: 0xbfefff, transparent: true, opacity: 0.58, roughness: 0.06, metalness: 0.35, envMapIntensity: 1.5, depthWrite: false }));
  ice.position.y = 1.2;
  ice.visible = false;
  root.add(ice);
  const cracks = new THREE.Mesh(CRACKS.geometry.clone(), new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, toneMapped: false }));
  ice.add(cracks);

  // Spiky: kept world-aligned so phase matches the server's contact test
  const orbit = new THREE.Group();
  for (let i = 0; i < SEQ.orbitBalls; i++) orbit.add(equipment('spikes'));
  orbit.visible = false;
  root.add(orbit);

  // Made for this kart alone. Everything else on it is shared.
  const own = [pole, cloth, shield, ...flames.children, contact, ice, cracks];
  const disposeAll = () => {
    dispose();
    for (const o of own) { o.geometry.dispose(); o.material.dispose(); }
  };
  return { root, body, paint, reach, dispose: disposeAll, wheels, fronts, head, contact, carry, carryCloth: cloth, shield, star: false, starBubble: star, gunT: 0, flames, ice, cracks, iceT: 0, orbit, tilt: { pitch: 0, roll: 0 }, spin: 0, lastX: 0, lastZ: 0, flash: 0, label: null };
}

// ---------- world ----------

export class World {
  constructor(canvas) {
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' }));
    r.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
    this.pace = { ms: 0, n: 0, before: 0, from: 0, done: false };
    r.setSize(window.innerWidth, window.innerHeight);
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.localClippingEnabled = true; // for karts cut in half
    r.toneMapping = THREE.CustomToneMapping; // PBR Neutral, see arena-lighting.js
    r.toneMappingExposure = 1;

    this.scene = new THREE.Scene();
    this.view = 0;
    this.scene.fog = ARENA === 'showdown' ? new THREE.Fog(HORIZON, 260, 820) : new THREE.Fog(HORIZON, 160, 520);
    this.referenceView = true;
    this.shakeOn = true;
    this.cameraSpeed = 0;
    this.camera = new THREE.PerspectiveCamera(this.referenceView ? 60 : 70, window.innerWidth / window.innerHeight, 0.1, 1500);
    this.camera.position.set(-130, 50, 0);
    this.camera.lookAt(0, 0, 0);
    this.time = 0;
    this.shake = 0;
    this.rocked = null;
    this.camYaw = Math.PI / 2;
    this.camReady = false;
    this.wrecks = [];
    this.duck = 0;
    this.camY = null;
    this.camGoal = new THREE.Vector3();
    this.camWas = { yaw: 0, y: 0, goal: new THREE.Vector3() }; // what the camera followed, a frame ago
    this.camLook = new THREE.Vector3();
    this.captureHint = null; // set while the local driver carries a flag

    this.buildSky();
    this.buildLights();
    this.buildClouds();
    if (ARENA === 'showdown') {
      bakeArenaLight(r, buildShowdown(this.scene, platforms, walls), BOUNDS);
    } else {
      this.buildMap();
      this.buildDecor();
    }
    this.buildObjectives();

    this.karts = new Map();
    this.crowd = null;
    this.shots = new Map(); // projectile -> its model
    this.bullets = [];
    this.freeBullets = [];
    this.muzzles = [];
    this.freeMuzzles = [];
    this.rings = [];
    this.slashes = [];
    this.fires = new Map(); // burning ground, by id
    this.freeRings = [];
    this.mines = new Map();
    this.sentries = new Map();
    const arc = new THREE.BufferGeometry(), strip = [], n = (AIM_STEPS + 1) * 2;
    arc.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
    arc.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2).setUsage(THREE.DynamicDrawUsage));
    for (let i = 0; i < AIM_STEPS * 2; i += 2) strip.push(i, i + 1, i + 2, i + 1, i + 3, i + 2);
    arc.setIndex(strip);
    this.aimArc = new THREE.Mesh(arc, AIM_MATERIAL);
    this.aimArc.frustumCulled = false;
    this.aimArc.visible = false;
    this.scene.add(this.aimArc);
    this.strikes = [];
    this.zones = []; // areas an Airstrike is about to hit
    const spot = (r, R, opacity, rows = 1, around = 96) => new THREE.Mesh(new THREE.RingGeometry(r, R, around, rows).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: GREEN, transparent: true, opacity, depthWrite: false, depthTest: false, side: THREE.DoubleSide, toneMapped: false }));
    this.aimSpot = new THREE.Group().add(spot(STRIKE.radius - 0.55, STRIKE.radius, 0.95), spot(0.01, STRIKE.radius - 0.55, 0.16, 8, 48), spot(0.01, 0.8, 0.95));
    for (const m of this.aimSpot.children) {
      const p = m.geometry.attributes.position;
      m.userData.flat = Float32Array.from({ length: p.count * 2 }, (_, i) => i % 2 ? p.getZ(i >> 1) : p.getX(i >> 1));
      m.frustumCulled = false;
    }
    this.aimSpot.visible = false;
    this.camTurn = 3.9;
    this.scene.add(this.aimSpot);
    this.armLen = 1;
    this.particles = new Particles(this.scene, 900);
    // Each skid quad starts at the previous tire edge, so both sides of a
    // turn stay connected even when the outside wheel travels much farther.
    const tracks = new THREE.BufferGeometry();
    this.skidVertices = new THREE.BufferAttribute(new Float32Array(900 * 4 * 3), 3).setUsage(THREE.DynamicDrawUsage);
    tracks.setAttribute('position', this.skidVertices);
    const triangles = [];
    for (let i = 0; i < this.skidVertices.count; i += 4) triangles.push(i, i+2, i+1, i+1, i+2, i+3);
    tracks.setIndex(triangles);
    tracks.setDrawRange(0, 0);
    const rubber = new THREE.MeshBasicMaterial({
      color: 0x3a2418, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2,
    });
    rubber.forceSinglePass = true;
    this.skids = new THREE.Mesh(tracks, rubber);
    this.skidI = 0;
    this.skids.frustumCulled = false;
    this.scene.add(this.skids);
    this.flashes = [];
    this.freeFlashes = [];
    this.models = new Map();
    this.warmUp();
    r.shadowMap.autoUpdate = false;
    this.shadowAge = 1;

    window.addEventListener('resize', () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    });
  }

  buildSky() {
    const showdown = ARENA === 'showdown';
    this.sunDir = (showdown ? new THREE.Vector3(-70, 100, -32) : new THREE.Vector3(60, 100, 48)).normalize();
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false, toneMapped: false,
      uniforms: {
        top: { value: new THREE.Color(showdown ? 0x6db8f8 : 0x1f6fe0) },
        mid: { value: new THREE.Color(showdown ? 0xcfeaff : 0x86c8ff) },
        bot: { value: new THREE.Color(HORIZON) },
        sun: { value: this.sunDir },
      },
      vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform vec3 top; uniform vec3 mid; uniform vec3 bot; uniform vec3 sun; varying vec3 vP;
        void main(){ vec3 d = normalize(vP); float h = max(d.y, 0.0);
        vec3 c = mix(bot, mid, smoothstep(0.0, 0.16, h)); c = mix(c, top, smoothstep(0.08, 0.75, h));
        float s = max(dot(d, sun), 0.0);
        c += vec3(1.0, 0.78, 0.5) * (pow(s, 8.0) * 0.16 + pow(s, 90.0) * 0.4);
        c = mix(c, vec3(1.0, 0.98, 0.9), smoothstep(0.9988, 0.9993, s));
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
        }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1000, 32, 16), mat);
    this.sky.renderOrder = 2; // after the arena, so covered sky is never shaded
    this.scene.add(this.sky);

    // The sky doubles as the reflection and fill-light source
    const env = new THREE.Scene();
    env.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), mat));
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(env, 0.02).texture;
    pmrem.dispose();
  }

  buildLights() {
    const showdown = ARENA === 'showdown';
    this.scene.add(new THREE.HemisphereLight(showdown ? 0xf6e6ff : 0xd8eeff, 0xffb48a, showdown ? 1.75 : 1.3));
    const sun = (this.sun = new THREE.DirectionalLight(0xfff0d4, showdown ? 2.15 : 2.3));
    sun.castShadow = true;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.06;
    sun.shadow.radius = 2.5;
    this.scene.add(sun);
    this.scene.add(sun.target);
    // Light-space axes, used to move the shadow map in whole texels
    this.sunRight = new THREE.Vector3(0, 1, 0).cross(this.sunDir).normalize();
    this.sunUp = this.sunDir.clone().cross(this.sunRight);
    this.shadowRange = 0;
    this.aimSun(0, 0, 0, 80);
  }

  // Snapping to texels stops shadow edges from crawling while the camera moves
  aimSun(x, y, z, range) {
    const { shadow, target, position } = this.sun;
    if (range !== this.shadowRange) {
      this.shadowRange = range;
      Object.assign(shadow.camera, { left: -range, right: range, top: range, bottom: -range, near: 1, far: 620 });
      shadow.camera.updateProjectionMatrix();
      const size = Math.min(range > 100 ? 4096 : 2048, this.renderer.capabilities.maxTextureSize);
      if (shadow.mapSize.x !== size) {
        shadow.mapSize.set(size, size);
        shadow.map?.dispose();
        shadow.map = null;
      }
    }
    const texel = (2 * range) / shadow.mapSize.x;
    target.position.set(x, y, z);
    for (const axis of [this.sunRight, this.sunUp]) {
      const d = target.position.dot(axis);
      target.position.addScaledVector(axis, Math.round(d / texel) * texel - d);
    }
    position.copy(target.position).addScaledVector(this.sunDir, 300);
  }

  buildClouds() {
    // A soft sea hides the bases of the towers, so nothing ends in mid-air
    const sea = new THREE.Mesh(
      new THREE.CircleGeometry(990, 64).rotateX(-Math.PI / 2),
      new THREE.ShaderMaterial({
        fog: false, toneMapped: false,
        uniforms: { haze: { value: new THREE.Color(HORIZON) }, t: { value: 0 } },
        vertexShader: 'varying vec3 w; void main(){ vec4 p = modelMatrix * vec4(position, 1.0); w = p.xyz; gl_Position = projectionMatrix * viewMatrix * p; }',
        fragmentShader: `varying vec3 w; uniform vec3 haze; uniform float t;
          float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
            return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
          float fbm(vec2 p){ return noise(p)*0.55 + noise(p*2.1+7.0)*0.3 + noise(p*4.3+3.0)*0.15; }
          void main(){
            vec2 p = w.xz * 0.014 + t * 0.01;
            float a = fbm(p), lit = clamp((a - fbm(p + vec2(0.16, 0.13))) * 2.2 + 0.5, 0.0, 1.0);
            vec3 c = mix(vec3(0.47, 0.6, 0.88), vec3(1.0, 0.95, 0.92), smoothstep(0.15, 0.75, a) * 0.65 + lit * 0.35);
            c = mix(c, haze, smoothstep(180.0, 760.0, distance(w, cameraPosition)));
            gl_FragColor = vec4(c, 1.0);
            #include <colorspace_fragment>
          }`,
      }),
    );
    sea.position.y = CLOUD_LEVEL;
    sea.renderOrder = 1;
    this.cloudSea = sea;
    this.scene.add(sea);

    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, emissive: 0x9fb6e6, emissiveIntensity: 0.22 });
    const inst = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 3), mat, 420);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    // Fixed seed: every player sees the same sky, and spacing can be checked once
    let seed = 7;
    const rnd = (a, b) => { seed = (seed * 16807) % 2147483647; return a + (seed / 2147483647) * (b - a); };
    const placed = ARENA === 'showdown' ? MESAS.map(({ x, z, r }) => ({ x, z, r: r * 1.25 })) : [];
    let n = 0;
    const cluster = (cx, cy, cz, size) => {
      const puffs = 6 + Math.floor(rnd(0, 3));
      for (let i = 0; i < puffs && n < 420; i++) {
        const f = (i / (puffs - 1)) * 2 - 1, r = size * (1 - 0.55 * f * f) * rnd(0.75, 1);
        p.set(cx + f * size * 1.7, cy + r * 0.3, cz + rnd(-0.35, 0.35) * size);
        s.set(r * 1.15, r * 0.78, r);
        inst.setMatrixAt(n++, m.compose(p, q, s));
      }
    };
    // Banks stay outside the arena footprint and clear of each other and the towers
    const scatter = (count, near, far, low, high, small, large) => {
      for (let tries = 0; count && tries < 900; tries++) {
        const a = rnd(0, Math.PI * 2), d = rnd(near, far), size = rnd(small, large);
        const x = Math.cos(a) * d, z = Math.sin(a) * d * 0.85, r = size * 2.9;
        if (Math.abs(x) < BOUNDS.x1 + r && Math.abs(z) < BOUNDS.z1 + r) continue;
        if (placed.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + r)) continue;
        placed.push({ x, z, r });
        cluster(x, rnd(low, high), z, size);
        count--;
      }
    };
    scatter(18, 210, 470, CLOUD_LEVEL - 2, CLOUD_LEVEL + 3, 9, 17);
    scatter(16, 400, 640, 60, 135, 9, 17);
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
      if (ARENA !== 'showdown') {
        const ring = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.6, 0.25, 36),
          toonMat({ color, emissive: color, emissiveIntensity: 0.35 }));
        ring.position.set(b.x, b.y + 0.06, b.z);
        ring.receiveShadow = true;
        this.scene.add(ring);
        const inner = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 2.6, 0.28, 36), toonMat({ color: 0xffffff }));
        inner.position.copy(ring.position);
        this.scene.add(inner);
      } else {
        const light = new THREE.Mesh(new THREE.CircleGeometry(6.6,64).rotateX(-Math.PI/2),
          new THREE.MeshBasicMaterial({ color: 0xf6efff, transparent: true, opacity: 0.28, depthWrite: false }));
        light.position.set(b.x,b.y+0.025,b.z);
        this.scene.add(light);
      }

      // Where a capture counts
      const zone = new THREE.Mesh(new THREE.RingGeometry(CAPTURE_RADIUS - 0.45, CAPTURE_RADIUS, 64).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false }));
      zone.position.set(b.x, b.y + 0.05, b.z);
      this.scene.add(zone);

      const flag = new THREE.Group();
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 4.4, 8), new THREE.MeshStandardMaterial({ color: 0xeeeeee, metalness: 0.7, roughness: 0.3 }));
      pole.position.y = 2.2;
      pole.castShadow = true;
      flag.add(pole);
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.25, 10, 8), new THREE.MeshStandardMaterial({ color, metalness: 0.6, roughness: 0.3 }));
      ball.position.y = 4.5;
      flag.add(ball);
      const cloth = makeClothFlag(color);
      cloth.position.y = 3.5;
      cloth.rotation.y = team === 'red' ? Math.PI / 2 : -Math.PI / 2;
      flag.add(cloth);
      const column = new THREE.CylinderGeometry(0.7, 0.7, 60, 20, 1, true);
      const fade = Array.from(column.attributes.position.array).map((_, i, a) => (a[i - (i % 3) + 1] > 0 ? 0 : 1));
      column.setAttribute('color', new THREE.Float32BufferAttribute(fade, 3));
      const beam = new THREE.Mesh(column,
        new THREE.MeshBasicMaterial({ color, vertexColors: true, transparent: true, opacity: 0.25, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
      beam.position.y = 30;
      beam.visible = false;
      flag.add(beam);
      flag.position.set(b.x, b.y, b.z);
      this.scene.add(flag);
      this.flagObjs[team] = { flag, cloth, beam, zone, state: FLAG.HOME, x: b.x, y: b.y, z: b.z, from: null, t: 0 };
    }

    const face = new THREE.MeshStandardMaterial({ map: TEX.box, emissiveMap: TEX.box, emissive: 0xffffff, emissiveIntensity: 0.22 });
    const lid = new THREE.MeshStandardMaterial({ map: TEX.lid });
    const cube = new THREE.BoxGeometry(1.95, 1.95, 1.95);
    // Sides first, then lids: two material groups instead of six
    const ix = Array.from(cube.index.array);
    cube.setIndex([...ix.slice(0, 12), ...ix.slice(24), ...ix.slice(12, 24)]);
    cube.clearGroups();
    cube.addGroup(0, 24, 0);
    cube.addGroup(24, 12, 1);
    this.boxObjs = boxSpots.map((b) => ({ x: b.x, y: b.y + 0.07, z: b.z, visible: true }));
    this.boxCube = cube;
    this.boxMatrix = new THREE.Matrix4();
    this.boxCubes = new THREE.InstancedMesh(cube, [face, lid], boxSpots.length);
    this.boxCubes.castShadow = true;
    this.boxShades = new THREE.InstancedMesh(new THREE.PlaneGeometry(2.8, 2.8).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: TEX.contact, transparent: true, depthWrite: false }), boxSpots.length);
    for (const m of [this.boxCubes, this.boxShades]) {
      m.frustumCulled = false;
      this.scene.add(m);
    }
  }

  updateBoxes(t) {
    const m = this.boxMatrix;
    let n = 0;
    this.boxObjs.forEach((b, i) => {
      if (!b.visible) return;
      m.makeRotationY(t * 0.85 + i).setPosition(b.x, b.y + 1.46 + Math.sin(t * 2 + i) * 0.15, b.z);
      this.boxCubes.setMatrixAt(n, m);
      this.boxShades.setMatrixAt(n++, m.makeTranslation(b.x, b.y, b.z));
    });
    for (const mesh of [this.boxCubes, this.boxShades]) {
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  // ---------- dynamic objects ----------

  ensureKart(id, team, name, isMe, look) {
    let k = this.karts.get(id);
    if (k && k.team === team) return k;
    if (k) this.removeKart(id);
    k = buildKart(team, look);
    k.team = team;
    k.look = look;
    if (!isMe) {
      k.label = labelSprite(name, team === 'red' ? '#ffb0aa' : '#b5d2ff');
      k.label.position.y = 3.8;
      k.health = new THREE.Sprite(new THREE.SpriteMaterial({ color: TEAM_COLORS[team], depthWrite: false }));
      k.health.center.x = 0.5;
      k.health.position.y = 3.18;
      const track = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x25244a, depthWrite: false }));
      k.track = track;
      track.scale.set(3,0.29,1);
      track.position.y = 3.18;
      k.health.renderOrder = 2;
      k.root.add(track, k.health);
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
    this.dropWind(k);
    k.dispose();
    k.label?.material.map.dispose();
    k.label?.material.dispose();
    k.track?.material.dispose();
    k.health?.material.dispose();
    this.karts.delete(id);
  }

  showEmote(id, index, bot = false) {
    const k = this.karts.get(id);
    if (!k || !EMOTES[index]) return;
    if (k.bubble) k.root.remove(k.bubble);
    const [icon, word] = (bot && BOT_EMOTES[index]) || EMOTES[index];
    k.bubble = this.spawnModel((bot ? 'bot-emote:' : 'emote:') + index, () => {
      const font = '900 46px system-ui', ruler = document.createElement('canvas').getContext('2d');
      ruler.font = font;
      const w = Math.ceil(ruler.measureText(word).width) + 146, mid = w / 2; // as wide as the words need
      const map = canvasTex(w,144,(g) => {
        g.fillStyle = '#132956';
        g.beginPath(); g.roundRect(0,0,w,121,48); g.fill();
        g.beginPath(); g.moveTo(mid-26,112); g.lineTo(mid,143); g.lineTo(mid+26,112); g.fill();
        g.fillStyle = 'white';
        g.beginPath(); g.roundRect(7,7,w-14,107,42); g.fill();
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.font = '70px system-ui'; g.fillText(icon,62,62);
        g.textAlign = 'left';
        g.fillStyle = '#132956'; g.font = font; g.fillText(word,110,62);
      },false);
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({map,transparent:true,depthWrite:false}));
      sprite.userData.aspect = w / 144;
      sprite.renderOrder = 3;
      return sprite;
    });
    k.bubble.position.y = 5.65;
    k.root.add(k.bubble);
    k.emoteStart = performance.now();
  }

  // mix: what the Randomizer made of the weapon
  setEquipment(id, weapon, hp, fl, mix = null) {
    const k = this.karts.get(id);
    if (!k) return;
    if (k.health) {
      // Shift the sprite's own anchor, so the left edge lines up from every camera angle
      const width = Math.max(0.01, 2.9 * hp / MAX_HP);
      k.health.scale.set(width, 0.18, 1);
      k.health.center.x = 1.45 / width;
    }
    k.star = weapon === 'shield' && !!(fl & 128);
    // Secret pickups stay off the kart. Only the owner's badge shows them. The radio that calls an Airstrike
    // is in the driver's hand, but not on an enemy's screen.
    if (mix?.carpet) weapon = 'airstrike'; // no cannon: the bombs are called in
    const cold = mix?.hit === 'ice';
    const radio = weapon === 'airstrike' && this.tone(side(k.team)) !== TONES.enemy;
    if ((fl & 8) || (WEAPONS[weapon]?.secret && !radio)) weapon = null;
    // The ones that stay on the field are held in the color they will have there
    const tint = weapon === 'sticky' || weapon === 'sentry' ? this.tone(side(k.team)).key : cold ? 'cold' : '';
    if (k.equipped === weapon && k.tint === tint) return;
    k.equipped = weapon;
    k.tint = tint;
    k.reach(weapon === 'slash' || weapon === 'airstrike');
    if (k.mount) k.body.remove(k.mount);
    k.mount = null;
    if (!weapon) return;
    k.mount = equipment(weapon === 'minigun' ? 'gunbody' : weapon === 'airstrike' ? 'radio' : weapon === 'molotov' ? cold ? 'molotov:ice:held' : 'molotov:held' : weapon + tint);
    if (weapon === 'minigun') {
      const barrels = equipment('barrels');
      barrels.name = 'barrels';
      k.mount.add(barrels);
    }
    if (weapon === 'molotov') k.mount.add(k.wick = this.makeWick(cold));
    if (weapon === 'slash') { // upright in the driver's right hand
      k.mount.position.set(...HAND);
      k.mount.rotation.x = -Math.PI / 2;
    } else if (weapon === 'airstrike') { // held up beside the helmet, turned a little toward the driver's face
      k.mount.position.set(...HAND);
      k.mount.rotation.set(-0.12, -0.6, 0.1);
    } else k.mount.position.set(0, 1.48, 1.52);
    if (weapon === 'cannon') k.mount.rotation.x = -0.17; // points up along its high arc
    k.body.add(k.mount);
  }

  recoil(id) {
    const k = this.karts.get(id);
    if (k?.equipped === 'cannon') k.mount.position.z = 1.19;
  }

  aimGun(id, from, to) {
    const sentry = this.sentries.get(id);
    if (sentry) {
      sentry.yaw = Math.atan2(to[0] - from[0], to[2] - from[2]);
      sentry.aimT = 0.4;
      return;
    }
    const k = this.karts.get(id);
    if (k?.equipped === 'minigun') {
      k.mount.rotation.y = Math.atan2(to[0]-from[0], to[2]-from[2]) - k.root.rotation.y;
    }
  }

  // One batch of rounds from a kart or sentry, drawn from its barrel as it is on screen now
  // mix: 'burn' or 'freeze', the Randomizer's
  fireAt(id, victim, a, b, mix = null) {
    this.aimGun(id, a, b);
    const target = this.karts.get(victim), k = this.karts.get(id);
    const goal = target?.root.visible ? target.root.position.clone().setY(target.root.position.y + 0.9) : new THREE.Vector3(...b);
    if (k?.equipped === 'minigun') { k.gunGoal = goal; k.gunVictim = victim; k.gunHold = 0.12; k.gunMix = mix; return; }
    const from = new THREE.Vector3(...a), dir = goal.clone().sub(from).normalize();
    this.shootRound(from.addScaledVector(dir, 0.9), goal, 0.7);
  }

  shootRound(from, to, size = 1) {
    const far = from.distanceTo(to);
    if (far < 0.5) return;
    const m = this.freeBullets.pop() || new THREE.Mesh(BULLET, BULLET_MATERIAL).add(glowCard(1.15, 5.6, -0.9));
    m.position.copy(from);
    m.lookAt(to);
    this.scene.add(m);
    this.bullets.push({ m, dir: to.clone().sub(from).divideScalar(far), left: far });
    const f = this.freeMuzzles.pop() || new THREE.Mesh(MUZZLE, new THREE.MeshBasicMaterial({ color: 0xffa200, transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    f.position.copy(from);
    f.quaternion.copy(m.quaternion);
    f.rotateZ(Math.random() * 6);
    f.scale.set(size, size, size * rand(0.7, 1.3));
    this.scene.add(f);
    this.muzzles.push({ m: f, t: 0.05 });
    this.particles.emit(from.x, from.y, from.z, 0, 0.3, 0, 0.09, 2.4 * size, 1.2 * size, TONES.plain.wave, 0, 1);
  }

  // Turns a gun that is not hitting anyone toward the nearest enemy in range and in sight,
  // or straight ahead when there is none.
  pointGun(k, dt) {
    if ((k.gunSeek = (k.gunSeek || 0) - dt) <= 0) {
      k.gunSeek = 0.1; // looking through the arena every frame would be a waste
      const enemies = [];
      for (const kart of this.karts.values()) if (kart.team !== k.team && kart.root.visible) enemies.push({ kart, at: kart.root.position });
      k.gunFoe = gunTarget(k.root.position, enemies, solidAt)?.kart;
    }
    const foe = k.gunFoe?.root.visible ? k.gunFoe.root.position : null, at = k.root.position;
    const goal = foe ? Math.atan2(foe.x - at.x, foe.z - at.z) - k.root.rotation.y : 0;
    k.mount.rotation.y += turn(goal - k.mount.rotation.y) * ease(foe ? 14 : 8, dt);
  }

  // With an enemy in range and in sight the gun fires at it. Otherwise it only spins,
  // though the server keeps using up rounds. Before it is used it already points at them.
  updateGun(k, dt, firing) {
    k.gunHold = (k.gunHold || 0) - dt;
    k.gunAge = firing ? (k.gunAge || 0) + dt : 0;
    if (k.equipped !== 'minigun') return;
    const mount = k.mount, tracking = firing && k.gunHold > 0 && k.gunGoal;
    if (!tracking) this.pointGun(k, dt);
    if (!firing) return;
    if (tracking) {
      const target = this.karts.get(k.gunVictim);
      if (target?.root.visible) k.gunGoal.copy(target.root.position).y += 0.9;
      mount.rotation.y = Math.atan2(k.gunGoal.x - k.root.position.x, k.gunGoal.z - k.root.position.z) - k.root.rotation.y;
    }
    mount.getObjectByName('barrels').rotation.z += dt * (tracking ? 34 : 17) * Math.min(1, k.gunAge * 1000 / SEQ.minigunStartup);
    if (!tracking) {
      mount.position.z = 1.52;
      mount.rotation.z = k.gunT = 0;
      if ((k.spinT = (k.spinT || 0) - dt) <= 0) { k.spinT = 0.1; this.spinSound?.(k.root.position); }
      return;
    }
    mount.position.z = 1.52 - Math.random() * 0.13; // rattle
    mount.rotation.z = rand(-0.05, 0.05);
    for (k.gunT -= dt; k.gunT <= 0; k.gunT += ROUND_GAP) {
      mount.updateWorldMatrix(true, false);
      const from = mount.localToWorld(new THREE.Vector3(rand(-0.2, 0.2), rand(-0.2, 0.2), 1.7));
      const to = k.gunGoal.clone();
      to.x += rand(-0.5, 0.5); to.y += rand(-0.3, 0.4); to.z += rand(-0.5, 0.5);
      if (k.gunMix) { this.spray(from, to, k.gunMix); continue; }
      this.shootRound(from, to);
      // Spent shell
      if (Math.random() < 0.5) this.particles.emit(from.x, from.y + 0.2, from.z, rand(-3, 3), rand(2, 4), rand(-3, 3), 0.35, 0.22, 0.16, 0xffc94a, 16, 1);
    }
  }

  // Flames or freezing mist, streaming from the barrel to the target
  spray(from, to, mix) {
    const dir = to.clone().sub(from), life = dir.length() / 75, colors = mix === 'burn' ? BURN.ball : [0xd8f6ff, 0x8fe3ff, 0xffffff];
    dir.divideScalar(life);
    for (let i = 0; i < 4; i++) {
      const lead = Math.random() * 0.036;
      this.particles.emit(from.x + dir.x * lead, from.y + dir.y * lead, from.z + dir.z * lead, dir.x + rand(-1.5, 1.5), dir.y + rand(-1, 1), dir.z + rand(-1.5, 1.5), life, 0.7, 3, colors[Math.floor(Math.random() * 3)], 0, 0.9);
    }
  }

  updateGunfire(dt) {
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i], step = BULLET_SPEED * dt;
      b.left -= step;
      b.m.position.addScaledVector(b.dir, step);
      const { x, y, z } = b.m.position;
      if (b.left > 0 && !solidAt(x, y, z)) continue;
      this.impact(x, y, z, b.dir);
      this.scene.remove(b.m);
      this.freeBullets.push(b.m);
      this.bullets.splice(i, 1);
    }
    for (let i = this.muzzles.length - 1; i >= 0; i--) {
      const f = this.muzzles[i];
      if ((f.t -= dt) > 0) continue;
      this.scene.remove(f.m);
      this.freeMuzzles.push(f.m);
      this.muzzles.splice(i, 1);
    }
  }

  // Another kart is only known by where it is. When it suddenly stops at a wall, or the ground suddenly takes it
  // up, it hit that, and its body tips like my own would.
  seeHits(k, tilt, under, dt) {
    const step = Math.max(dt, 0.001), was = k.seen, now = { x: tilt.x, y: under, z: tilt.z };
    k.seen = now;
    if (!was || Math.hypot(now.x - was.x, now.z - was.z) > 3) return;
    [now.vx, now.vy, now.vz] = [(now.x - was.x) / step, (now.y - was.y) / step, (now.z - was.z) / step];
    if (was.vx === undefined) return;
    const x = was.vx - now.vx, z = was.vz - now.vz, lost = Math.hypot(x, z);
    if (lost > 3 && blocked(tilt.x + x / lost * 0.5, tilt.z + z / lost * 0.5, under, tilt.yaw)) seenHit(tilt, x / lost, z / lost, Math.min(lost, 36));
    const v = Math.hypot(now.vx, now.vz), up = Math.min(12, now.vy) - Math.max(-4, was.vy);
    if (tilt.grounded && v > 1 && up > 2) seenHit(tilt, now.vx / v, now.vz / v, Math.min(up, v * 0.6), true);
  }

  // pose: {x,y,z,yaw}; fl: alive|shield|boost|carry bits; carryTeam: which flag is carried
  setKartPose(id, pose, fl, carryTeam, dt, steer = 0, orbitMs = 0, orbitMix = 0) {
    const k = this.karts.get(id);
    if (!k) return;
    if (k.cut) { this.stepCut(id, k); return; }
    const alive = !!(fl & 1), away = performance.now() < k.awayUntil;
    k.root.visible = alive && !away;
    if (k.awayUntil && !away) { // back from a Sonic Slash
      k.awayUntil = 0;
      if (alive && pose) {
        this.sparkle(pose.x, pose.y, pose.z);
        k.tilt = { ...groundTilt(pose.x, pose.y, pose.z, pose.yaw), pitchV: 0, rollV: 0 };
      }
    }
    if (k.bubble) {
      const t = (performance.now() - k.emoteStart) / EMOTE_MS;
      if (t >= 1 || !alive) {
        k.root.remove(k.bubble);
        k.bubble = null;
      } else {
        const pop = Math.min(1,t*16,(1-t)*9);
        k.bubble.scale.set(2.4*k.bubble.userData.aspect*pop,2.4*pop,1);
        k.bubble.position.y = (fl & 8 ? 6.4 : 5.55) + 0.24*t;
      }
    }
    if (!alive || !pose) { k.skid = null; k.ice.visible = false; k.iceT = 0; this.dropWind(k); return; }
    k.root.position.set(pose.x, pose.y, pose.z);
    k.root.rotation.y = pose.yaw;
    k.vx = pose.vx ?? k.vx;
    k.vz = pose.vz ?? k.vz;
    if (k.far) { // one of a crowd: where it is, is all that shows
      k.lastX = pose.x; k.lastZ = pose.z;
      k.carry.visible = !!carryTeam; // a carrier is drawn in full from the next look
      k.skid = null;
      return;
    }
    if (k.equipped === 'cannon') k.mount.position.z = Math.min(1.52,k.mount.position.z + dt * 3);

    // My own kart brings its simulated tilt. Others are worked out from the ground they are on.
    const fx = Math.sin(pose.yaw), fz = Math.cos(pose.yaw);
    if (pose.pitch !== undefined) k.tilt = { pitch: pose.pitch, roll: pose.roll, dip: pose.dip };
    else {
      const under = supportAt(pose.x, pose.y, pose.z);
      const up = pose.y - under, tilt = { ...k.tilt, x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw, vy: 0, grounded: Math.abs(up) < 0.4, climb: 0 };
      // Off the ground with a wall right at one of its sides: it is riding up that wall
      if (up > 0.15 && up < 3) for (const [x, z] of [[fx, fz], [-fx, -fz], [fz, -fx], [-fz, fx]]) {
        if (!blocked(pose.x + x * 0.5, pose.z + z * 0.5, under, pose.yaw)) continue;
        Object.assign(tilt, { climb: 1, climbX: x, climbZ: z, climbY: under });
        break;
      }
      this.seeHits(k, tilt, under, dt);
      tiltKart(tilt, dt);
      k.tilt = tilt;
    }
    // The weight shifts as a kart speeds up and brakes. Only for show, so the aim stays true.
    const pace = (pose.x - k.lastX) * fx + (pose.z - k.lastZ) * fz;
    // My own kart knows its real speed. The way it moves on screen also holds small network corrections, which would rock it.
    // Other karts bring the speed of their path, measured over several positions. From one frame to the next it is too rough.
    const v = pose.vx !== undefined ? pose.vx * fx + pose.vz * fz : Math.abs(pace) < 3 ? pace / Math.max(dt, 0.001) : 0;
    k.pace = (k.pace ?? v) + (v - (k.pace ?? v)) * ease(14, dt);
    const push = Math.max(-45, Math.min(45, (k.pace - (k.wasPace ?? k.pace)) / Math.max(dt, 0.001)));
    k.wasPace = k.pace;
    k.dive = (k.dive || 0) + (push * -0.0022 - (k.dive || 0)) * ease(8, dt);
    k.body.rotation.x = k.tilt.pitch + k.dive;
    k.body.rotation.z = k.tilt.roll;
    // Up at once where a part would be underground, then back down gently
    k.lift = Math.max(groundLift({ x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw, pitch: k.body.rotation.x, roll: k.body.rotation.z, dip: k.tilt.dip }), (k.lift || 0) * Math.exp(-dt * 12));
    k.body.position.y = k.lift - (k.tilt.dip || 0);
    const ground = groundAt(pose.x,pose.z,pose.y);
    k.contact.visible = Number.isFinite(ground) && Math.abs(pose.y - ground) < .3;
    if (k.contact.visible) k.contact.position.y = ground - pose.y + .13;

    // Keep the helmet stable over the driver while banking slightly into a turn.
    const lean = steer * Math.min(1,Math.hypot(pose.vx || 0,pose.vz || 0) / MAX_SPEED);
    k.head.rotation.z += (lean * .21 - k.head.rotation.z) * ease(10, dt);
    k.head.rotation.y += (-lean * .4 - k.head.rotation.y) * ease(10, dt);

    // Use simulation velocity for slip, including frames between physics steps.
    const moved = Math.hypot(pose.x - k.lastX, pose.z - k.lastZ);
    const slip = Math.abs((pose.vx || 0) * fz - (pose.vz || 0) * fx);
    if (k.contact.visible && slip > 1.6 && moved < 4) {
      const gap = k.skid ? Math.hypot(pose.x - k.skid.x, pose.z - k.skid.z) : Infinity;
      if (gap > 0.45) {
        const next = { x: pose.x, z: pose.z, fx, fz, y: ground + 0.055 };
        for (const side of [-1.15, 1.15]) {
          if (gap < 4 && Math.abs(next.y - k.skid.y) < 0.9) this.addSkid(k.skid, next, side);
          if (slip > 4 && Math.random() < 0.75) {
            this.particles.emit(pose.x - fx * 1.1 + fz * side, pose.y + 0.35, pose.z - fz * 1.1 - fx * side,
              rand(-0.5, 0.5), rand(0.1, 0.5), rand(-0.5, 0.5), rand(0.3, 0.65), rand(1.1, 2.1), 0.2, 0xa9d3e6, 0, 0.62, true);
          }
        }
        k.skid = next;
      }
    } else k.skid = null;

    // Wheels
    const dir = (pose.x - k.lastX) * fx + (pose.z - k.lastZ) * fz >= 0 ? 1 : -1;
    if (moved < 5) k.spin += (moved / 0.46) * dir;
    k.lastX = pose.x; k.lastZ = pose.z;
    for (const w of k.wheels) w.rotation.x = k.spin;
    for (const f of k.fronts) f.rotation.y += (-steer * 0.45 - f.rotation.y) * ease(10, dt);

    const star = k.star && !!(fl & 2);
    if (star) {
      // The bubble breathes and the paint runs through the same rainbow
      const hue = (this.time * 0.9) % 1;
      k.starBubble.scale.setScalar(1 + Math.sin(this.time * 11) * 0.035);
      k.paint.emissive.setHSL(hue, 1, 0.5);
      k.paint.emissiveIntensity = 0.75;
      if (Math.random() < dt * 45) {
        const a = Math.random() * 6.28;
        this.particles.emit(pose.x + Math.sin(a) * 2.4, pose.y + rand(0, 2.6), pose.z + Math.cos(a) * 2.4, 0, 1.4, 0, 0.5, 0.75, 0,
          new THREE.Color().setHSL(Math.random(), 1, 0.62).getHex());
      }
    } else if (fl & 512) { // frostbite: blue all over, with cold breath behind it
      k.warmPaint ??= k.paint.color.getHex();
      k.paint.color.setHex(0x2c5aa8); // or a red kart would only turn pink
      k.paint.emissive.setHex(0x2f9dff);
      k.paint.emissiveIntensity = 0.85 + 0.12 * Math.sin(this.time * 9);
      if (Math.random() < dt * 22) this.particles.emit(pose.x + rand(-1.2, 1.2), pose.y + rand(0.6, 2), pose.z + rand(-1.6, 1.6), rand(-0.5, 0.5), rand(0.4, 1.4), rand(-0.5, 0.5), 0.8, 0.35, 1.1, 0xd8f4ff, 0, 0.55, true);
    } else if (k.starBubble.visible || k.cold) k.paint.emissiveIntensity = 0;
    k.cold = !!(fl & 512) && !star;
    if (!k.cold && k.warmPaint !== undefined) { k.paint.color.setHex(k.warmPaint); k.warmPaint = undefined; }
    k.starBubble.visible = star;
    this.updateGun(k, dt, k.equipped === 'minigun' && !!(fl & 128));
    if (k.equipped === 'molotov') this.updateWick(k, dt);
    k.shield.visible = !!(fl & 2) && !star;
    if (k.shield.visible) {
      k.shield.rotation.y += dt * 2;
      k.shield.material.opacity = 0.22 + Math.sin(this.time * 8) * 0.06;
    }
    const spiky = !!(fl & 32), boosting = !!(fl & 4) && !spiky;
    this.updateWind(k, pose, spiky, dt);
    k.flames.visible = boosting;
    if (boosting) {
      const s = 0.8 + Math.random() * 0.5;
      k.flames.children.forEach((f) => f.scale.set(1, s, 1));
      if (Math.random() < 0.6) {
        this.particles.emit(pose.x - fx * 2.4, pose.y + 0.9, pose.z - fz * 2.4, rand(-1, 1), rand(0.5, 2), rand(-1, 1), 0.35, 0.6, 1.6, 0xffb347, 0, 0.8);
      }
    }
    this.burnKart(k, alive && !!(fl & 256), dt);
    this.updateIce(k, pose, !!(fl & 16), dt);
    k.orbit.visible = !!(fl & 32);
    if (k.orbit.visible) {
      k.orbit.rotation.y = -pose.yaw;
      k.orbit.position.y = 0;
      this.dressOrbit(k, orbitMix >> 5);
      k.orbit.children.forEach((saw, i) => {
        const b = orbitBall(0, 0, 0, orbitMs, i);
        saw.position.set(b.x, b.y, b.z);
        saw.rotation.y += dt * 14;
        saw.visible = !(orbitMix >> i & 1); // it already went off
      });
    }
    k.carry.visible = !!(fl & 8);
    if (k.carry.visible && carryTeam) {
      k.carry.rotation.y = Math.PI * 0.28 + Math.sin(this.time * 4) * 0.16;
      k.carryCloth.material.color.setHex(TEAM_COLORS[carryTeam]);
      waveCloth(k.carryCloth, this.time + k.lastX * 0.01, 0.18);
    }
    if (k.flash > 0 && !star && !k.cold) {
      k.flash -= dt;
      k.paint.emissive.setHex(k.flash > 0 ? 0xffffff : 0x000000);
      k.paint.emissiveIntensity = Math.max(0, k.flash * 6);
    }
  }

  // The Randomizer hangs nukes or airstrike rockets around a Spiky instead of spiked balls
  dressOrbit(k, touch) {
    if ((k.orbitTouch || 0) === touch) return;
    k.orbitTouch = touch;
    k.orbit.clear();
    const kind = { nuke: 'heavy', strike: 'missile' }[HITS[touch - 1]] || 'spikes', tint = kind === 'spikes' ? '' : this.tone(side(k.team)).key;
    for (let i = 0; i < SEQ.orbitBalls; i++) {
      const ball = equipment(kind + tint);
      if (tint || kind !== 'spikes') ball.scale.setScalar(kind === 'heavy' ? 1.15 : 1.7);
      k.orbit.add(ball);
    }
  }

  // Cracks spread through the ice for as long as it holds. Then it breaks open by itself.
  // ms: how long that ice will hold
  holdIce(id, ms = PROJ.frost.freeze) {
    const k = this.karts.get(id);
    if (k) k.held = ms / 1000;
  }

  updateIce(k, pose, on, dt) {
    const held = k.held || PROJ.frost.freeze / 1000;
    if (!on) {
      if (k.ice.visible) {
        this.thaw(pose.x, pose.y, pose.z);
        this.onThaw?.(pose.x, pose.z);
      }
      k.ice.visible = false;
      k.iceT = 0;
      return;
    }
    k.ice.visible = true;
    k.iceT = Math.min(held, k.iceT + dt);
    const now = k.iceT / held;
    // Slowly at first, then faster and faster, so they fill the block only just before it breaks
    const spread = Math.max(0, (now - 0.05) / 0.9) ** 1.9;
    let n = 0;
    while (n < CRACKS.times.length && CRACKS.times[n] < spread) n++;
    k.cracks.geometry.setDrawRange(0, n * 12);
    const shake = Math.max(0, now - 0.8) * 0.2; // about to give way
    k.ice.position.set(rand(-shake, shake), 1.2, rand(-shake, shake));
  }

  thaw(x, y, z) {
    for (let i = 0; i < 16; i++) {
      this.particles.emit(x + rand(-1.4, 1.4), y + rand(0.3, 2.3), z + rand(-1.4, 1.4), rand(-3.5, 3.5), rand(1, 4.5), rand(-3.5, 3.5), rand(0.35, 0.6), 0.35, 0.8, 0xd8f6ff, 14, 1);
    }
  }

  // Fades in as a Spiky picks up speed, and streams on for a moment after it ends
  updateWind(k, pose, on, dt) {
    if (!on && !k.wind) return;
    if (!k.wind) {
      this.scene.add(k.wind = windMesh());
      k.wind.userData = { trail: [], power: 0 };
    }
    const { trail } = k.wind.userData, now = this.time, last = trail[0], speed = Math.abs(k.pace || 0);
    const power = k.wind.userData.power += ((on ? Math.min(1, Math.max(0, speed - WIND.from) / (MAX_SPEED * 0.7)) : 0) - k.wind.userData.power) * Math.min(1, dt * 7);
    if (last && Math.hypot(pose.x - last.x, pose.z - last.z) > 6) trail.length = 0; // moved by a Sonic Slash
    if (!last || now - last.t > WIND.seconds / WIND.points) trail.unshift({ x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw, t: now, power });
    while (trail.length && now - trail.at(-1).t > WIND.seconds) trail.pop();
    if (!on && (!trail.length || power < 0.01)) { this.dropWind(k); return; }
    const path = [{ x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw, t: now, power }, ...trail];
    const { position, color } = k.wind.geometry.attributes;
    for (let b = 0; b < WIND.bands; b++) for (let i = 0; i < WIND.points; i++) {
      const p = path[Math.min(i, path.length - 1)], age = (now - p.t) / WIND.seconds, v = (b * WIND.points + i) * 2;
      const [across, high, half] = WIND.spots[b], sin = Math.sin(p.yaw), cos = Math.cos(p.yaw);
      const wide = half * Math.sin(Math.PI * Math.min(1, age + 0.04) ** 0.6), tail = -1.8;
      for (const s of [0, 1]) {
        const side = across + (s ? wide : -wide), up = high + (s ? wide : -wide) * 0.5;
        position.setXYZ(v + s, p.x + sin * tail + cos * side, p.y + up, p.z + cos * tail - sin * side);
        color.setW(v + s, i < path.length ? 0.85 * p.power * (1 - age) ** 1.3 : 0);
      }
    }
    position.needsUpdate = color.needsUpdate = true;
  }

  dropWind(k) {
    if (!k.wind) return;
    this.scene.remove(k.wind);
    k.wind.geometry.dispose();
    k.wind = null;
  }

  addSkid(from, to, side) {
    const v = this.skidVertices;
    let i = this.skidI;
    for (const p of [from, to]) {
      for (const offset of [side - 0.23, side + 0.23]) {
        v.setXYZ(i++, p.x - p.fx * 1.1 + p.fz * offset, p.y, p.z - p.fz * 1.1 - p.fx * offset);
      }
    }
    this.skidI = i % v.count;
    v.needsUpdate = true;
    const range = this.skids.geometry.drawRange;
    range.count = Math.max(range.count, i / 4 * 6);
  }

  flashKart(id) {
    const k = this.karts.get(id);
    if (k) k.flash = 0.15;
  }

  setFlags(f) {
    ['red', 'blue'].forEach((team, i) => {
      const [state, x, y, z] = f[i];
      const o = this.flagObjs[team];
      if (state !== o.state) {
        const p = o.flag.position;
        // Both ways home start from where the flag was last seen
        if (state === FLAG.RETURNING || state === FLAG.RESETTING) { o.from = { x: o.x, y: Math.max(o.y, KILL_Y), z: o.z }; o.t = 0; }
        else o.from = null;
        if (state === FLAG.DROPPED) p.set(x, y, z);
        if (o.state > FLAG.DROPPED && state === FLAG.HOME) this.shockwave(x, y, z, CAPTURE_RADIUS, TEAM_COLORS[team]);
        o.state = state;
      }
      Object.assign(o, { x, y, z });
      o.flag.visible = state !== FLAG.CARRIED;
      o.beam.visible = state === FLAG.DROPPED || (ARENA === 'showdown' && state === FLAG.HOME);
      o.beam.material.opacity = state === FLAG.DROPPED ? .25 : .13;
    });
  }

  updateFlags(dt, t) {
    for (const team of ['red', 'blue']) {
      const o = this.flagObjs[team], p = o.flag.position, hint = this.captureHint?.team === team ? this.captureHint : null;
      if (o.flag.visible) waveCloth(o.cloth, team === 'red' ? t : t + 1.3);
      let size = 1, spin = 0;
      if (o.from) {
        const k = Math.min(1, (o.t += dt) / (RETURN_MS / 1000));
        if (o.state === FLAG.RETURNING) { // a teammate sent it back: it flies home in an arc
          const e = k * k * (3 - 2 * k);
          p.set(o.from.x + (o.x - o.from.x) * e, o.from.y + (o.y - o.from.y) * e + Math.sin(Math.PI * k) * 14, o.from.z + (o.z - o.from.z) * e);
          spin = k * Math.PI * 4;
          this.particles.emit(p.x, p.y + 2, p.z, rand(-1, 1), rand(-1, 1), rand(-1, 1), 0.5, 0.7, 0.1, TEAM_COLORS[team], 0, 0.9);
        } else { // it vanishes here and appears at its base
          const at = k < 0.5 ? o.from : o;
          p.set(at.x, at.y, at.z);
          size = Math.max(0.01, Math.abs(1 - 2 * k));
        }
      } else if (o.state === FLAG.DROPPED) {
        const f = 1 - Math.exp(-dt * 22); // between the server's updates
        p.set(p.x + (o.x - p.x) * f, p.y + (o.y - p.y) * f, p.z + (o.z - p.z) * f);
        spin = t * 1.6;
      } else p.set(o.x, o.y, o.z);
      o.flag.scale.setScalar(size);
      o.flag.rotation.y = spin;
      o.zone.material.color.setHex(!hint ? TEAM_COLORS[team] : hint.open ? 0xffd23f : 0xff2020);
      o.zone.material.opacity = hint ? 0.7 + Math.sin(t * 7) * 0.3 : 0.55;
      o.zone.scale.setScalar(hint?.open ? 1 + Math.sin(t * 7) * 0.03 : 1);
    }
  }

  // Confetti and rings in the scoring team's color
  celebrate(team) {
    const { x, y, z } = flagBases[team], colors = [TEAM_COLORS[team], 0xffffff, 0xffd23f];
    for (const size of [1, 1.8, 2.6]) this.shockwave(x, y, z, CAPTURE_RADIUS * size, TEAM_COLORS[team]);
    for (let i = 0; i < 90; i++) {
      const a = Math.random() * 6.28, s = rand(2, 11);
      this.particles.emit(x, y + 1.5, z, Math.cos(a) * s, rand(10, 24), Math.sin(a) * s, rand(1.1, 2), rand(0.35, 0.6), 0.25, colors[i % 3], 20, 1);
    }
  }

  // The colors of a team's weapons on this screen. team: 0 red, 1 blue, or nothing
  tone(team) { return team == null || !(this.myTeamIndex >= 0) ? TONES.plain : team === this.myTeamIndex ? TONES.ally : TONES.enemy; }

  setBoxes(bits) {
    this.boxObjs.forEach((box, i) => {
      const visible = bits[i] === '1';
      if (box.visible && !visible && this.time > 0) {
        const { x,y,z } = box;
        this.spark(x,y+1,z,false);
      }
      box.visible = visible;
    });
  }

  // Clones share geometry and materials, so a shot allocates nothing on the GPU
  spawnModel(key, build) {
    if (!this.models.has(key)) this.models.set(key, build());
    const g = this.models.get(key).clone();
    this.scene.add(g);
    return g;
  }

  makeProj(kind, team) {
    return this.spawnModel(`${kind}|${this.tone(team).key}`, () => this.buildProj(kind, this.tone(team)));
  }

  buildProj(kind, tone) {
    const g = new THREE.Group();
    const std = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.5, ...o });
    const glow = (c, r) => new THREE.Mesh(new THREE.SphereGeometry(r, 8, 6), new THREE.MeshBasicMaterial({ color: c }));
    if (kind === 'heavy') {
      g.add(equipment('heavy' + tone.key));
      const tail = glow(SHOT.tail, 0.5);
      tail.position.z = -1.2;
      g.add(tail);
    } else if (kind === 'sentry') {
      g.add(equipment('sentry' + tone.key));
    } else if (kind === 'rocket') {
      g.add(equipment('missile' + tone.key));
      const tail = glow(SHOT.tail, 0.3);
      tail.position.z = -1.05;
      g.add(tail);
    } else if (kind === 'bullet') {
      g.add(equipment('bullet'), glowCard(1.5, 4.6, -1.7));
    } else if (kind === 'glove') { // the Randomizer's bullets
      const glove = equipment('glove');
      glove.scale.setScalar(1.7);
      g.add(glove);
    } else if (kind === 'icicle') {
      const spike = new THREE.Mesh(ICICLE, new THREE.MeshStandardMaterial({ color: 0xaeeaff, emissive: 0x2f8fd0, emissiveIntensity: 0.6, roughness: 0.15, flatShading: true }));
      spike.scale.set(0.24, 0.24, 1.15);
      g.add(spike);
    } else if (kind === 'fireball') {
      const ball = glow(BURN.fire, 0.62);
      ball.name = 'ball';
      g.add(ball, glow(BURN.heart, 0.45).translateZ(0.24));
    } else if (kind === 'firerocket' || kind === 'icerocket') {
      g.add(equipment('missile' + tone.key));
      const cold = kind === 'icerocket', tail = glow(cold ? 0x8fe3ff : BURN.fire, 0.42), nose = new THREE.Mesh(HALO, haloMaterial(cold ? 'ice' : 'fire'));
      tail.position.z = -1.05;
      nose.position.z = 0.5;
      nose.scale.setScalar(0.62);
      g.add(tail, nose);
    } else if (kind === 'coldmolotov') {
      g.add(equipment('molotov:ice' + tone.key));
    } else if (kind === 'mines') {
      for (const [x, y, z] of [[0, 0.35, 0], [-0.55, -0.3, 0.2], [0.55, -0.3, -0.2]]) {
        const m = equipment(tone === TONES.ally ? 'mine:friend' : 'mine:enemy');
        m.position.set(x, y, z);
        m.scale.setScalar(0.6);
        g.add(m);
      }
    } else if (kind.startsWith('bomb:')) { // a Lob-Grenuke with something else inside
      const model = kind === 'bomb:glove' ? equipment('glove') : equipment('sentry' + tone.key), light = glow(tone === TONES.ally ? 0x64ff48 : 0xff2323, 0.2);
      if (kind === 'bomb:glove') { model.scale.setScalar(1.6); model.rotation.x = -Math.PI / 2; model.position.y = 0.2; }
      light.position.y = 1.25;
      light.name = 'light';
      g.add(model, light);
    } else if (kind === 'frost') {
      const ball = equipment('snowball');
      ball.name = 'ball';
      g.add(ball, glowCard(2.1, 7.5, -3.6, FROST_MATERIAL));
    } else if (kind === 'shell') {
      g.add(equipment('shell'));
    } else if (kind === 'molotov') {
      g.add(equipment('molotov' + tone.key));
    } else if (kind === 'sticky') {
      g.add(equipment('sticky' + tone.key));
      const light = glow(tone === TONES.ally ? 0x64ff48 : 0xff2323, 0.18);
      light.position.y = 0.55;
      light.name = 'light';
      g.add(light);
    }
    g.traverse((o) => { if (o.isMesh && o.material !== GLOW_MATERIAL && o.material !== FROST_MATERIAL) o.castShadow = true; });
    return g;
  }

  // list: projectiles from shots.js, each with the position to draw this frame
  drawShots(list) {
    const seen = new Set(list);
    for (const s of list) {
      if (this.shots.has(s)) continue;
      const look = LOOKS[`${s.kind} ${s.fx}`], g = this.makeProj(look || s.kind, s.team);
      g.scale.setScalar(SHOT_SCALE[s.kind] || 1);
      if (s.fx && !look) { // a glow that says it will do something else
        const halo = new THREE.Mesh(HALO, haloMaterial(s.fx));
        halo.scale.setScalar(HALO_SIZE[s.kind] || 1);
        g.add(halo);
      }
      this.shots.set(s, g);
    }
    for (const [s, g] of this.shots) if (!seen.has(s)) { this.scene.remove(g); this.shots.delete(s); }
  }

  // Throw guide: one curved arrow along the given path, facing the camera. It keeps its real width,
  // so it narrows with distance, and ends in a head.
  // land: the middle of the area an Airstrike will cover, shown on its own
  setAimArc(points, land = null, blocks = 0) {
    this.aimLand(land);
    if (!points || points.length < 2) { this.aimArc.visible = false; return; }
    const { position, uv } = this.aimArc.geometry.attributes, eye = this.camera.position;
    const p = new THREE.Vector3(), side = new THREE.Vector3(), along = new THREE.Vector3(), last = points.length - 1;
    let run = 0;
    for (let i = 0; i <= last; i++) {
      p.fromArray(points[i]);
      along.fromArray(points[Math.min(last, i + 1)]).sub(side.fromArray(points[Math.max(0, i - 1)]));
      if (i) run += Math.hypot(...points[i].map((v, a) => v - points[i - 1][a]));
      side.copy(eye).sub(p).cross(along).normalize().multiplyScalar(AIM_HALF);
      position.setXYZ(i * 2, p.x + side.x, p.y + side.y, p.z + side.z);
      position.setXYZ(i * 2 + 1, p.x - side.x, p.y - side.y, p.z - side.z);
      uv.setXY(i * 2, run, 0);
      uv.setXY(i * 2 + 1, run, 1);
    }
    position.needsUpdate = uv.needsUpdate = true;
    AIM_MATERIAL.uniforms.len.value = run;
    AIM_MATERIAL.uniforms.blocks.value = blocks;
    this.aimArc.visible = true;
  }

  // Shape that lies on whatever ground is below it, seen from the sky.
  // color and lit (which spots to paint) are for burning ground, which may be under a roof.
  groundPatch(x, y, z, r, R, opacity, rows = 1, around = 72, color = RED, lit = null) {
    const pos = [], idx = [], on = [];
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= around; i++) {
      const a = (i / around) * Math.PI * 2, d = r + (R - r) * j / rows, X = x + Math.cos(a) * d, Z = z + Math.sin(a) * d;
      const g = groundAt(X, Z, lit ? y + FIRE.tall : 200);
      pos.push(X, (g > -Infinity ? g : y) + 0.17, Z);
      if (lit) on.push(g > -Infinity && lit(X, g, Z));
    }
    // Nothing is painted down a cliff, only on ground a kart can stand on
    const level = (...v) => { const h = v.map((i) => pos[i * 3 + 1]); if (Math.max(...h) - Math.min(...h) < 1.2 && (!lit || v.every((i) => on[i]))) idx.push(...v); };
    for (let j = 0; j < rows; j++) for (let i = 0; i < around; i++) {
      const k = j * (around + 1) + i;
      level(k, k + around + 1, k + 1);
      level(k + 1, k + around + 1, k + around + 2);
    }
    const geo = new THREE.BufferGeometry().setIndex(idx);
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
      polygonOffset: true, polygonOffsetFactor: -3 }));
    this.scene.add(m);
    return m;
  }

  // The circle lies on whatever is below it, like the one that marks the zone after the throw
  aimLand(at) {
    this.aimSpot.visible = !!at;
    if (!at) return;
    const [x, y, z] = at, top = y + AIM_TOP, middle = groundAt(x, z, top), level = middle > -Infinity ? middle : y;
    for (const { geometry, userData } of this.aimSpot.children) {
      const p = geometry.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const X = x + userData.flat[i * 2], Z = z + userData.flat[i * 2 + 1], g = groundAt(X, Z, top);
        p.setXYZ(i, X, (g > -Infinity ? g : level) + 0.2, Z);
      }
      p.needsUpdate = true;
    }
  }

  // The circle around the area an Airstrike will hit, from the call until the last rocket.
  // press: my own throw, marked before the server has heard of it
  markZone({ x, z, tm, until, press = null, r: R = STRIKE.radius }) {
    const old = this.zoneAt(x, z, tm, until);
    if (old) this.dropPatches(old.area);
    const g = groundAt(x, z, 200), y = g > -Infinity ? g : KILL_Y - 30, { zone } = this.tone(tm);
    this.zones = this.zones.filter((o) => o !== old);
    const area = [this.groundPatch(x, y, z, R - 0.55, R, 0.95, 1, 120, zone), this.groundPatch(x, y, z, 0.01, R - 0.55, 0.16, 16, 96, zone)];
    for (const m of area) m.material.depthTest = false; // seen through walls, like the circle while aiming
    this.zones.push({ x, z, tm, until, press, area });
  }

  zoneAt(x, z, tm, until) { return this.zones.find((o) => o.tm === tm && Math.hypot(o.x - x, o.z - z) < 6 && Math.abs(o.until - until) < 1000); }

  // The server refused that throw
  unmarkZone(press) {
    for (const o of this.zones) if (o.press === press) o.until = 0;
  }

  // yaw: the way the driver aimed. The rockets follow it, from behind the driver down into the circle at 45 degrees.
  // fx: what falls instead of rockets, as a place in HITS
  addStrike({ x, z, tm, until, d, yaw = 0, r, fx }) {
    if (!this.zoneAt(x, z, tm, until)) this.markZone({ x, z, tm, until, r });
    this.strikes.push({ tm, fall: { nuke: 'heavy', fire: 'fireball' }[HITS[fx - 1]], sin: Math.sin(yaw), cos: Math.cos(yaw), drops: d.map(([X, Y, Z, at]) => ({ x: X, y: Y, z: Z, at, lean: rand(-0.12, 0.12), mark: null, rocket: null })) });
  }

  dropPatches(list) {
    for (const m of list) { this.scene.remove(m); m.geometry.dispose(); m.material.dispose(); }
  }

  clearStrikes() {
    for (const o of this.zones) this.dropPatches(o.area);
    this.zones = [];
    for (const s of this.strikes) {
      for (const p of s.drops) { if (p.mark) this.dropPatches(p.mark); if (p.rocket) this.scene.remove(p.rocket); }
    }
    this.strikes = [];
  }

  // clock: server time as my own kart lives it, so a rocket lands here when it really hits me
  updateStrikes(clock) {
    this.zones = this.zones.filter((o) => {
      if (clock > o.until) { this.dropPatches(o.area); return false; }
      o.area[0].material.opacity = 0.75 + 0.25 * Math.sin(clock / 70);
      o.area[1].material.opacity = 0.14 + 0.05 * Math.sin(clock / 70);
      return true;
    });
    for (const s of this.strikes) {
      const tone = this.tone(s.tm);
      for (const p of s.drops) {
        const left = p.at - clock;
        if (left > STRIKE_WARN_MS) continue;
        if (left <= 0) {
          if (p.mark) this.dropPatches(p.mark);
          if (p.rocket) this.scene.remove(p.rocket);
          p.done = true;
          if (left < -400) continue; // the tab was in the background
          this.explosion(p.x, p.y + 0.4, p.z, STRIKE.blast);
          if (!s.fall) this.strikeSound?.(p.x, p.z);
          continue;
        }
        // Each landing spot: a ring at the reach of its blast that fills as the rocket nears
        p.mark ||= [this.groundPatch(p.x, p.y, p.z, STRIKE.blast - 0.4, STRIKE.blast, 0.9, 1, 32, tone.zone), this.groundPatch(p.x, p.y, p.z, 0.01, STRIKE.blast - 0.4, 0, 3, 32, tone.zone),
          this.groundPatch(p.x, p.y, p.z, 0.01, 0.7, 1, 1, 16, tone.zone)];
        p.mark[1].material.opacity = 0.1 + 0.5 * (1 - left / STRIKE_WARN_MS) ** 2;
        if (left > STRIKE.fallMs) continue;
        if (!p.rocket) {
          p.rocket = s.fall ? this.makeProj(s.fall, s.tm) : this.spawnModel('strike' + tone.key, () => {
            const g = equipment('missile' + tone.key);
            g.add(glowCard(1.5, 3.4, -2));
            return g;
          });
          p.rocket.scale.setScalar(s.fall ? 2.2 : 1.9);
        }
        // h is how high it still is, and how far back along its way
        const h = left / STRIKE.fallMs * STRIKE_HIGH, X = p.x - h * (s.sin - s.cos * p.lean), Y = p.y + 0.7 + h, Z = p.z - h * (s.cos + s.sin * p.lean);
        p.rocket.position.set(X, Y, Z);
        p.rocket.lookAt(X + s.sin - s.cos * p.lean, Y - 1, Z + s.cos + s.sin * p.lean);
        this.particles.emit(X - s.sin * 1.8, Y + 1.8, Z - s.cos * 1.8, 0, 1, 0, 0.45, 0.9, 2.2, SHOT.smoke, 0, 0.6);
      }
      s.drops = s.drops.filter((p) => !p.done);
    }
    this.strikes = this.strikes.filter((s) => s.drops.length);
  }

  // A round striking something: white flash, bright chips that bounce off, a wisp of smoke
  impact(x, y, z, dir) {
    const out = dir ? [-dir.x * 5, -dir.z * 5] : [0, 0];
    this.particles.emit(x, y, z, 0, 0, 0, 0.09, 2.3, 0.5, 0xffffff, 0, 1);
    this.particles.emit(x, y, z, 0, 0, 0, 0.16, 0.8, 2.1, SHOT.muzzle, 0, 0.85);
    for (let i = 0; i < 4; i++) this.particles.emit(x, y, z, out[0] + rand(-7, 7), rand(2, 9), out[1] + rand(-7, 7), rand(0.18, 0.38), 0.34, 0.06, i % 2 ? 0xffffff : BURN.puffs[1], 26, 1);
    if (Math.random() < 0.4) this.particles.emit(x, y, z, out[0] * 0.2, 1.4, out[1] * 0.2, 0.45, 0.4, 1.3, 0x8d857e, 0, 0.5);
  }

  spark(x, y, z, frost) {
    if (frost) this.dome(x, y, z, 2.6, 0x8fe3ff);
    else this.impact(x, y, z);
    for (let i = 0; i < 6; i++) {
      this.particles.emit(x, y, z, rand(-3, 3), rand(1, 4), rand(-3, 3), 0.3, 0.4, 0.9, frost ? 0xbfefff : BURN.puffs[0], 6, 1);
    }
  }

  shatter(x, y, z) {
    for (let i = 0; i < 24; i++) {
      this.particles.emit(x, y + 1, z, rand(-7, 7), rand(2, 9), rand(-7, 7), rand(0.5, 0.9), 0.5, 1.2, 0xd8f6ff, 14, 1);
    }
  }

  makeMine(team) {
    const friendly = team === this.myTeamIndex;
    return this.spawnModel('mine:' + friendly, () => {
      const base = equipment(friendly ? 'mine:friend' : 'mine:enemy');
      const light = new THREE.Mesh(new THREE.SphereGeometry(0.145 * MINE_SCALE, 8, 6),
        new THREE.MeshBasicMaterial({color:0xffc6b5, toneMapped:false}));
      light.position.y = 0.68 * MINE_SCALE;
      return new THREE.Group().add(base, light);
    });
  }

  makeDecoy(team) {
    const friendly = team === this.myTeamIndex, map = friendly ? TEX.friendDecoy : TEX.decoy;
    return this.spawnModel('decoy:' + friendly, () => {
      const crate = new THREE.Mesh(this.boxCube, [
        new THREE.MeshStandardMaterial({ map, emissiveMap: map, emissive: 0xffffff, emissiveIntensity: 0.22 }),
        friendly ? new THREE.MeshStandardMaterial({ color: 0xb4cc38 }) : this.boxCubes.material[1],
      ]);
      crate.castShadow = true;
      const shade = new THREE.Mesh(this.boxShades.geometry, this.boxShades.material);
      shade.position.y = 0.07;
      return new THREE.Group().add(crate, shade);
    });
  }

  makeSentry(team) {
    const friendly = team === this.myTeamIndex;
    return this.spawnModel('drone:' + friendly, () => sentryModel(friendly));
  }

  // Burning ground: scorched earth, a rim that tells friend from foe, and flames wherever it really burns
  syncFires(list) {
    const seen = new Set();
    for (const [id, x, y, z, team, until, fireSize = 1, ice = 0] of list) {
      seen.add(id);
      if (this.fires.has(id)) continue;
      const f = { x, y, z, size: fireSize }, R = fireRadius(f), count = Math.ceil(FLAMES * fireSize * fireSize * (ice ? 0.6 : 1)), lit = (X, g, Z) => inFire(f, { x: X, y: g, z: Z });
      const tone = this.tone(team);
      const patches = [this.groundPatch(x, y, z, 0.01, R, 0.5, Math.max(4, Math.round(9 * fireSize)), 48, ice ? 0xa9e6ff : 0x3a0d04, lit), this.groundPatch(x, y, z, R - 0.4, R, 0.95, 1, 72, tone.zone, lit)];
      const spots = [];
      for (let i = 0; i < count; i++) { // spread evenly, like the seeds of a sunflower
        const r = (R - 0.7) * Math.sqrt((i + 0.5) / count), a = i * 2.4, X = x + Math.cos(a) * r, Z = z + Math.sin(a) * r, g = groundAt(X, Z, y + FIRE.tall);
        if (g > -Infinity && lit(X, g, Z)) spots.push({ x: X, y: g, z: Z, size: rand(0.75, 1.3), beat: rand(0, 6.28), pace: rand(9, 15) });
      }
      const flames = (ice ? [ICE_OUTER, ICE_INNER] : [FLAME_OUTER, FLAME_INNER]).map((m, i) => {
        const mesh = new THREE.InstancedMesh(FLAME, m, Math.max(1, spots.length));
        mesh.count = spots.length;
        mesh.frustumCulled = false;
        mesh.renderOrder = 1 + i / 2; // over the scorched ground
        this.scene.add(mesh);
        return mesh;
      });
      this.fires.set(id, { x, y, z, ice, until, patches, spots, flames, age: 0 });
    }
    for (const [id, f] of this.fires) if (!seen.has(id)) {
      this.dropPatches(f.patches);
      for (const m of f.flames) { this.scene.remove(m); m.dispose(); }
      this.fires.delete(id);
    }
  }

  // The burning rag of a held Molotov: flames around the top of the cloth. Every flame carries its bright core inside it, so the two colors move as one.
  makeWick(cold = false) {
    const wick = new THREE.Group();
    wick.userData = { x: 0, z: 0, cold }; // wind
    for (const [x, y, wide, tall, beat] of [[0, 0.92, 1.55, 1.35, 0], [0.15, 0.95, 0.85, 0.75, -0.6], [-0.15, 0.96, 0.8, 0.8, 0.5]]) {
      const tongue = new THREE.Mesh(TONGUE, cold ? ICE_OUTER : FLAME_OUTER), core = new THREE.Mesh(TONGUE, cold ? ICE_INNER : FLAME_INNER);
      tongue.position.set(x, y, 0);
      tongue.renderOrder = 1;
      tongue.userData = { x, y, wide, tall, beat };
      core.position.y = 0.05;
      core.scale.set(0.58, 0.6, 0.58);
      core.renderOrder = 1.5;
      wick.add(tongue.add(core));
    }
    return wick;
  }

  // It flickers, streams back in the wind of driving, and gives off sparks and a little smoke
  updateWick(k, dt) {
    const { wick } = k, wind = wick.userData, t = performance.now() / 1000, at = wick.localToWorld(new THREE.Vector3(...RAG));
    const yaw = k.root.rotation.y, sin = Math.sin(yaw), cos = Math.cos(yaw), vx = k.vx || 0, vz = k.vz || 0, ease = 1 - Math.exp(-dt * 9);
    wind.x += (vx * cos - vz * sin - wind.x) * ease;
    wind.z += (vx * sin + vz * cos - wind.z) * ease;
    const back = -0.7 * Math.atan(wind.z / 26) + 0.07 * Math.sin(t * 7), aside = 0.7 * Math.atan(wind.x / 26) + 0.09 * Math.sin(t * 5.3 + 1);
    // One rhythm for the whole fire, the small flames only a moment before or after the big one.
    // Each leans about the burning end of the rag, so it stays wrapped around the cloth.
    for (const m of wick.children) {
      const { x, y, wide, tall, beat } = m.userData, lick = Math.sin(t * 13 + beat) * 0.6 + Math.sin(t * 22 + beat) * 0.4;
      m.scale.set(wide * (1 - 0.08 * lick), tall * (1 + 0.22 * lick), wide * (1 - 0.08 * lick));
      m.rotation.set(back, 0, aside);
      m.position.set(0, y - 1.18, 0).applyEuler(m.rotation);
      m.position.x += x; m.position.y += 1.18;
    }
    if (Math.random() < dt * 9) this.particles.emit(at.x, at.y + 0.4, at.z, rand(-0.7, 0.7), rand(2, 4), rand(-0.7, 0.7), rand(0.25, 0.5), 0.15, 0.04, (wind.cold ? FROSTY : BURN.sparks)[Math.random() < 0.5 ? 1 : 0], 0, 1);
    if (Math.random() < dt * 3) this.particles.emit(at.x, at.y + 0.9, at.z, rand(-0.2, 0.2), rand(1.2, 2), rand(-0.2, 0.2), 0.5, 0.18, 0.45, 0x3d3835, 0, 0.18, true);
    // Now and then a glowing scrap of cloth drops off
    if (Math.random() < dt * 1.5) this.particles.emit(at.x, at.y - 0.3, at.z, rand(-0.4, 0.4), rand(0, 0.8), rand(-0.4, 0.4), 0.6, 0.12, 0.05, wind.cold ? 0x4fb8ff : 0xff6a1c, 7, 1);
  }

  // Flames on a kart in the fire, and for a moment after it got out
  burnKart(k, on, dt) {
    if (!on && !k.blaze) return;
    if (!k.blaze) {
      k.blaze = new THREE.Group();
      for (const [x, y, z, size] of [[-1.05, 0.75, 1.1, 0.8], [1.05, 0.75, 0.9, 0.9], [-0.95, 0.9, -1.2, 1.1], [0.95, 0.9, -1.4, 1], [0, 1.15, -1.75, 1.3], [0, 0.95, 1.6, 0.75]]) {
        for (const [m, wide, tall] of [[FLAME_OUTER, 0.95, 1.7], [FLAME_INNER, 0.5, 0.95]]) {
          const mesh = new THREE.Mesh(FLAME, m);
          mesh.position.set(x, y, z);
          mesh.renderOrder = m === FLAME_OUTER ? 1 : 1.5;
          mesh.userData = { wide: size * wide, tall: size * tall, beat: x * 3 + z * 5 };
          k.blaze.add(mesh);
        }
      }
      k.body.add(k.blaze);
    }
    k.blaze.visible = on;
    if (!on) return;
    const t = performance.now() / 1000;
    for (const m of k.blaze.children) {
      const u = m.userData;
      m.scale.set(u.wide, u.tall * (0.72 + 0.28 * Math.sin(t * 17 + u.beat)), u.wide);
      m.rotation.y = t * 2 + u.beat;
    }
    if (Math.random() < dt * 14) {
      const p = k.root.position;
      this.particles.emit(p.x + rand(-1, 1), p.y + 1.6, p.z + rand(-1, 1), rand(-1, 1), rand(3, 6), rand(-1, 1), rand(0.3, 0.6), 0.22, 0.05, Math.random() < 0.5 ? 0xffd75a : 0xff7a1f, 0, 1);
    }
  }

  // clock: server time on this screen
  updateFires(clock, dt) {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), at = new THREE.Vector3(), size = new THREE.Vector3();
    for (const f of this.fires.values()) {
      f.age += dt;
      // Flares up, burns and dies down over its last second, so everyone sees the end coming
      const heat = Math.min(1, f.age / 0.25) * Math.min(1, Math.max(0, (f.until - clock) / 1000));
      f.patches[0].material.opacity = 0.5 * Math.min(1, heat * 2);
      f.patches[1].material.opacity = 0.95 * Math.min(1, heat * 2);
      f.spots.forEach((s, i) => {
        const lick = 0.75 + 0.25 * Math.sin(clock / 1000 * s.pace + s.beat), wide = s.size * (0.6 + 0.4 * heat), tall = s.size * heat * lick;
        q.setFromAxisAngle(up, s.beat + clock / 900);
        f.flames.forEach((mesh, j) => mesh.setMatrixAt(i, m.compose(at.set(s.x, s.y + 0.05, s.z), q, size.set(wide * (j ? 0.55 : 1), Math.max(0.01, tall * (j ? 1.25 : 2.3) * (f.ice ? 0.55 : 1)), wide * (j ? 0.55 : 1)))));
      });
      for (const mesh of f.flames) mesh.instanceMatrix.needsUpdate = true;
      for (let n = dt * 34 * heat; n > 0 && f.spots.length; n--) {
        if (Math.random() > n) break;
        const s = f.spots[Math.floor(Math.random() * f.spots.length)];
        if (f.ice) this.particles.emit(s.x, s.y + 0.4, s.z, rand(-0.6, 0.6), rand(0.5, 1.6), rand(-0.6, 0.6), 1, 0.5, 1.4, 0xdaf5ff, 0, 0.45, true);
        else if (Math.random() < 0.3) this.particles.emit(s.x, s.y + 1.6, s.z, rand(-0.4, 0.4), rand(2, 3.5), rand(-0.4, 0.4), 1.1, 0.7, 2.2, 0x3d3835, 0, 0.35, true);
        else this.particles.emit(s.x, s.y + 0.8, s.z, rand(-1, 1), rand(3, 6), rand(-1, 1), rand(0.4, 0.8), 0.22, 0.05, BURN.sparks[Math.random() < 0.5 ? 1 : 0], 0, 1);
      }
    }
  }

  // The glove shoots out on its spring and snaps back
  punch(id) {
    const k = this.karts.get(id);
    if (!k) return;
    if (k.punch) k.body.remove(k.punch.g);
    const glove = equipment('glove'), coil = equipment('coil'), g = new THREE.Group().add(glove, coil);
    glove.scale.setScalar(PUNCH.size / 0.52); // as big as what it hits
    g.position.set(0, 0.95, 1.5);
    k.body.add(g);
    k.punch = { g, glove, coil, t: 0 };
  }

  updatePunches(dt) {
    for (const k of this.karts.values()) {
      if (!k.punch) continue;
      const p = k.punch, at = gloveAt((p.t += dt) * 1000);
      if (at === null) { k.body.remove(p.g); k.punch = null; continue; }
      const z = at - 1.5 - 0.42 * p.glove.scale.x; // from the mount to the back of the glove
      p.glove.position.z = z;
      p.coil.scale.set(1.3, 1.3, Math.max(0.05, z - 0.6));
    }
  }

  // Where a punch lands
  pow(x, y, z) {
    this.shockwave(x, y, z, 4.5, 0xffe05a);
    this.particles.emit(x, y + 0.9, z, 0, 0, 0, 0.13, 3.4, 1, 0xffffff, 0, 1);
    for (let i = 0; i < 14; i++) this.particles.emit(x, y + 0.9, z, rand(-11, 11), rand(2, 10), rand(-11, 11), rand(0.25, 0.5), 0.45, 0.08, i % 2 ? 0xffe05a : 0xff5a26, 18, 1);
  }

  syncSentries(list) {
    const seen = new Set();
    for (const [id, x, y, z, team] of list) {
      seen.add(id);
      if (this.sentries.has(id)) continue;
      const g = this.makeSentry(team);
      g.position.set(x, y, z);
      this.sentries.set(id, { g, y, team, age: 0, yaw: Math.random() * 6, aimT: 0 });
    }
    for (const [id, s] of this.sentries) if (!seen.has(id)) { this.scene.remove(s.g); this.sentries.delete(id); }
  }

  // A Randomizer sentry shoots at someone there
  aimSentry(id, x, z) {
    const s = this.sentries.get(id);
    if (!s) return;
    s.yaw = Math.atan2(x - s.g.position.x, z - s.g.position.z);
    s.aimT = 0.5;
  }

  updateSentries(dt, t) {
    for (const s of this.sentries.values()) {
      s.age += dt;
      s.aimT -= dt;
      if (s.aimT <= 0) s.yaw += dt * 0.9; // look around while idle
      s.g.rotation.y += turn(s.yaw - s.g.rotation.y) * ease(12, dt);
      // Unfold from the ball, then hover
      s.g.scale.setScalar(Math.min(1, 0.4 + s.age * 2.4));
      s.g.position.y = s.y + Math.sin(t * 2.4 + s.yaw * 0.1) * 0.12;
      s.g.getObjectByName('rotor').rotation.y += dt * 19;
    }
  }

  syncMines(list) {
    const seen = new Set();
    for (const [id, x, y, z, team, armed, decoy] of list) {
      seen.add(id);
      let m = this.mines.get(id);
      if (!m && decoy) {
        m = { g: this.makeDecoy(team), decoy: true, y };
        m.g.position.set(x, y, z);
        this.mines.set(id, m);
      }
      if (!m) {
        const g = this.makeMine(team);
        g.position.set(x, y, z);
        // Match the slope without tilting mines across a platform edge.
        const slope = (dx,dz) => {
          const dy = groundAt(x+dx,z+dz,y) - y;
          return Math.abs(dy) < 0.3 ? dy/0.5 : 0;
        };
        g.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),
          new THREE.Vector3(-slope(0.5,0),1,-slope(0,0.5)).normalize());
        m = { g, light: g.children[1], enemy: team !== this.myTeamIndex };
        this.mines.set(id, m);
      }
      m.armed = armed;
    }
    for (const [id, m] of this.mines) if (!seen.has(id)) { this.scene.remove(m.g); this.mines.delete(id); }
  }

  // Translucent dome that grows to the blast radius
  dome(x, y, z, r, color, opacity = DOME_OPACITY) {
    const flash = this.freeFlashes.pop() || new THREE.Mesh(FLASH, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }));
    flash.material.color.setHex(color);
    flash.material.opacity = opacity;
    flash.scale.setScalar(r * 0.3);
    flash.position.set(x, y, z);
    this.scene.add(flash);
    this.flashes.push({ m: flash, t: 0, r, opacity });
  }

  // big: the Nuke and the dynamite, with a flash, a shockwave and a rising cloud
  explosion(x, y, z, r = 5, big = false) {
    this.dome(x, y, z, r, BLAST.dome);
    if (r > 3) this.shockwave(x, y, z, r, big ? 0xffffff : BLAST.wave);
    if (big) {
      // Solid fire in the middle, kept small enough not to hide the karts around it
      const fire = Math.min(r, 8);
      this.dome(x, y, z, fire * 0.62, BURN.fire, 0.95);
      this.dome(x, y, z, fire * 0.4, BURN.heart, 1);
      this.particles.emit(x, y + 0.6, z, 0, 0, 0, 0.16, fire * 1.5, fire * 2.1, BURN.flash, 0, 1);
      for (let i = 0; i < 16; i++) { // burning debris
        const a = Math.random() * 6.28, s = rand(6, 15);
        this.particles.emit(x, y + 0.4, z, Math.cos(a) * s, rand(6, 15), Math.sin(a) * s, rand(0.5, 0.9), 0.55, 0.1, BURN.sparks[i % 2 ? 0 : 1], 26, 1);
      }
      for (let i = 0; i < 14; i++) { // fireball
        const a = i * 0.9, out = i % 2 ? 4.5 : 2;
        this.particles.emit(x + Math.cos(a) * 0.8, y + rand(0.4, 1.6), z + Math.sin(a) * 0.8, Math.cos(a) * out, rand(1.5, 5), Math.sin(a) * out,
          rand(0.4, 0.7), 2.6, 4.6, BURN.ball[i % 3], 0, 1);
      }
      for (let i = 0; i < 6; i++) { // smoke that is left rising once the fire fades
        const a = i * 1.05;
        this.particles.emit(x + Math.cos(a), y + 1, z + Math.sin(a), Math.cos(a) * 1.2, rand(4, 6), Math.sin(a) * 1.2, rand(1, 1.4), 0.6, 4, 0x75665a, 2, 0.6);
      }
    }
    // Puffs burn from yellow to orange, with a little smoke
    const n = Math.round(8 + r * 2.5);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = rand(0.5, 1) * r * 0.9;
      const col = BURN.puffs[i % 4];
      this.particles.emit(x, y + 0.4, z, Math.cos(a) * s, rand(1, 5), Math.sin(a) * s, rand(0.5, 1.0), rand(0.9, 1.6), rand(2.2, 3.8), col, 2, 0.95);
    }
    if (this.focus) {
      const d = Math.hypot(x - this.focus.x, z - this.focus.z);
      this.shake = Math.max(this.shake, Math.max(0, 1 - d / 30) * 0.55);
    }
  }

  // The flash a kart leaves in, and the one it comes back in
  sparkle(x, y, z) {
    this.dome(x, y + 0.9, z, 3, 0xd9fbff, 0.85);
    this.particles.emit(x, y + 1, z, 0, 0, 0, 0.14, 5.5, 1, 0xffffff);
    for (let i = 0; i < 26; i++) {
      const a = Math.random() * 6.28, out = rand(3, 11);
      this.particles.emit(x + Math.sin(a) * 0.8, y + rand(0.3, 1.8), z + Math.cos(a) * 0.8, Math.sin(a) * out, rand(1, 8), Math.cos(a) * out,
        rand(0.25, 0.6), rand(0.35, 0.7), 0, SPARKLE[i % 4], 9);
    }
  }

  // Sonic Slash: the kart vanishes for ms and a blade of light is left along its path
  slash(id, path, ms) {
    const k = this.karts.get(id);
    if (k) { k.awayUntil = performance.now() + ms; k.skid = null; }
    this.sparkle(...path[0]);
    // One strip lies flat and one stands up, so it shows from behind and from the side
    const [ax, , az] = path[0], [bx, , bz] = path.at(-1), d = Math.hypot(bx - ax, bz - az) || 1;
    this.blade(path.map(([x, y, z]) => [x, y + 0.95, z]), [[(bz - az) / d, 0, (ax - bx) / d], [0, 1, 0]], 0.62, 0.4);
    for (const [x, y, z] of path) {
      this.particles.emit(x + rand(-0.6, 0.6), y + rand(0.5, 1.5), z + rand(-0.6, 0.6), rand(-2, 2), rand(0, 3), rand(-2, 2), rand(0.3, 0.7), rand(0.25, 0.5), 0, SPARKLE[Math.floor(Math.random() * 4)], 4);
    }
  }

  // Streaks of light along points, pointed at both ends, each widening toward one of sides
  blade(points, sides, half, life, front = false) {
    const pos = [], col = [], idx = [], last = points.length - 1, c = new THREE.Color();
    for (const side of sides) for (const [width, hex] of [[half, 0x1fb8ff], [half * 0.34, 0xffffff]]) {
      const base = pos.length / 3;
      points.forEach((p, i) => {
        const w = width * Math.sqrt(Math.sin(Math.PI * (0.04 + 0.92 * i / (last || 1))));
        for (const s of [-w, w]) {
          pos.push(...p.map((v, a) => v + side[a] * s));
          c.setHex(hex); col.push(c.r, c.g, c.b);
        }
        if (i < last) { const j = base + i * 2; idx.push(j, j + 1, j + 2, j + 1, j + 3, j + 2); }
      });
    }
    const geo = new THREE.BufferGeometry().setIndex(idx);
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, depthTest: !front, side: THREE.DoubleSide, toneMapped: false }));
    if (front) m.renderOrder = 5;
    this.scene.add(m);
    this.slashes.push({ m, t: 0, life });
  }

  // Is this kart in the middle of a Sonic Slash?
  isAway(id) { return performance.now() < (this.karts.get(id)?.awayUntil ?? 0); }

  // A kart on the line of a Sonic Slash. A stroke crosses it at once (onCut), and it falls apart in
  // two halves right behind it (onBurst).
  cut(id, onCut, onBurst) {
    const k = this.karts.get(id);
    if (k) k.cut = { at: performance.now(), onCut, onBurst };
  }
  // How long until a slashed kart falls apart, or 0
  cutLeft(id) {
    const c = this.karts.get(id)?.cut;
    return c ? Math.max(0, c.at + CUT_MS - performance.now()) : 0;
  }
  stepCut(id, k) {
    const now = performance.now(), c = k.cut, { x, y, z } = k.root.position;
    k.root.visible = true;
    if (c.onCut) {
      const e = this.camera.matrixWorld.elements, turn = Math.random() < 0.5 ? 0.6 : Math.PI - 0.6;
      const mix = (a, b) => [0, 1, 2].map((i) => e[i] * a + e[4 + i] * b); // along the screen
      const along = mix(Math.cos(turn), Math.sin(turn)), side = mix(-Math.sin(turn), Math.cos(turn)), mid = [x, y + 0.9, z];
      this.blade(Array.from({ length: 13 }, (_, i) => mid.map((v, a) => v + along[a] * (i - 6) * 0.55)), [side], 0.3, 0.32, true);
      this.flashKart(id);
      for (let i = 0; i < 16; i++) { // sparks fly along the stroke
        const s = rand(5, 16) * (i % 2 ? 1 : -1);
        this.particles.emit(...mid, along[0] * s + rand(-2, 2), along[1] * s + rand(0, 4), along[2] * s + rand(-2, 2), rand(0.2, 0.45), rand(0.3, 0.55), 0, SPARKLE[i % 4], 14);
      }
      c.onCut();
      c.onCut = null;
    }
    if (now < c.at + CUT_MS) return;
    k.cut = null;
    k.root.visible = false;
    this.explosion(x, y + 0.5, z, 4);
    this.smash(id, -1);
    this.smash(id, 1);
    c.onBurst();
  }

  // Ring along the ground that ends at the real edge of the blast
  shockwave(x, y, z, r, color) {
    const m = this.freeRings.pop() || new THREE.Mesh(RING, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    const g = groundAt(x, z, y + 0.5);
    m.material.color.setHex(color);
    m.position.set(x, (g > y - 3 ? g : y) + 0.16, z);
    m.scale.setScalar(0.1);
    this.scene.add(m);
    this.rings.push({ m, t: 0, r });
  }

  // Throw a smashed kart into the air. The driver respawns on time; this is only the husk.
  // half: only the left (1) or right (-1) half of a kart that was cut lengthwise.
  smash(id, half = 0, up = 13) {
    const k = this.karts.get(id);
    if (!k) return;
    if (this.wrecks.length > 11) this.dropWreck(0);
    const p = k.root.position, racer = createRacer(k.team, k.look);
    const root = new THREE.Group(), tumble = new THREE.Group();
    racer.body.position.y = -0.85; // roll around the middle of the kart
    const paints = new Set();
    racer.body.traverse((o) => { for (const m of [o.material ?? []].flat()) paints.add(m); });
    const plane = half ? new THREE.Plane() : null;
    for (const m of paints) {
      m.transparent = true;
      if (half) { m.clippingPlanes = [plane]; m.clipShadows = true; m.side = THREE.DoubleSide; }
    }
    racer.paint.color.setHex(0xcfc6c2); // a little soot
    root.add(tumble.add(racer.body));
    this.scene.add(root);
    const yaw = k.root.rotation.y, out = half * 5;
    const state = newWreck({ x: p.x, y: p.y, z: p.z, yaw, vx: (k.vx || 0) + Math.cos(yaw) * out, vz: (k.vz || 0) - Math.sin(yaw) * out, up }, id);
    if (half) state.spin = -half * Math.abs(state.spin); // the halves fall away from each other
    const w = { id, root, tumble, racer, paints, state, puff: 0, plane, half };
    this.wrecks.push(w);
    this.poseWreck(w);
    return w;
  }

  poseWreck({ root, tumble, paints, state, plane, half }) {
    root.position.set(state.x, state.y + restHeight(state.roll), state.z);
    root.rotation.y = state.yaw;
    tumble.rotation.z = state.roll;
    if (plane) {
      root.updateMatrixWorld(true);
      plane.normal.set(half, 0, 0);
      plane.constant = 0;
      plane.applyMatrix4(tumble.matrixWorld);
    }
    for (const m of paints) m.opacity = Math.max(0, wreckOpacity(state));
  }

  dropWreck(i) {
    const [w] = this.wrecks.splice(i, 1);
    this.scene.remove(w.root);
    w.racer.dispose();
  }

  updateWrecks(dt) {
    if (!this.wrecks.length) return;
    const pushers = [];
    for (const k of this.karts.values())
      if (k.root.visible) pushers.push({ x: k.root.position.x, y: k.root.position.y, z: k.root.position.z, vx: k.vx || 0, vz: k.vz || 0 });
    for (let i = this.wrecks.length - 1; i >= 0; i--) {
      const w = this.wrecks[i], s = w.state;
      let alive = true;
      for (let left = Math.min(dt, 0.1); left > 1e-4 && alive; left -= 1 / 60) alive = stepWreck(s, pushers, Math.min(left, 1 / 60));
      if (!alive) { this.dropWreck(i); continue; }
      this.poseWreck(w);
      w.puff -= dt;
      if (w.puff <= 0 && s.age < 4.6) {
        w.puff = s.age < 1.2 ? 0.06 : 0.16;
        const burning = s.age < 3;
        this.particles.emit(s.x + rand(-0.4, 0.4), s.y + 1.4, s.z + rand(-0.4, 0.4), rand(-0.3, 0.3), rand(1.2, 2.2), rand(-0.3, 0.3),
          rand(0.9, 1.4), 0.9, rand(2, 2.8), burning && Math.random() < 0.7 ? 0xe2a21c : 0x94784a, 0, 0.8, true);
      }
    }
  }

  // Where the camera looks while a driver waits to respawn
  wreckPose(id) {
    const w = this.wrecks.findLast((o) => o.id === id);
    return w && { x: w.state.x, y: Math.max(w.state.y, -6), z: w.state.z };
  }

  // A punch tips the whole view to one side and back
  rock(v) { this.rocked = { t: 0, v }; }
  addShake(v) { this.shake = Math.min(0.8, Math.max(this.shake, v)); }

  // After my own slash the camera stays where it was for a moment, so the karts it cut are in
  // view, and then glides along the path to catch up.
  holdCamera(path, seconds) {
    const a = path[0], b = path.at(-1);
    this.slide = { x: a[0] - b[0], y: a[1] - b[1], z: a[2] - b[2], hold: seconds, t: 0 };
  }

  snapCamera(target) {
    this.slide = null;
    this.cameraSpeed = 0;
    this.camYaw = target.yaw;
    this.camReady = false;
    this.duck = 0;
    this.camY = null;
  }

  // Draw one of everything while the match loads. Otherwise the first rocket, mine
  // or shield compiles its shader mid-race and freezes the game.
  warmUp() {
    const temp = [];
    for (const [id, team] of [[-1, 'red'], [-2, 'blue']]) {
      const k = this.ensureKart(id, team, '', false);
      temp.push(k.root, this.smash(id).root, this.smash(id, 1).root);
      this.karts.delete(id);
    }
    for (const kind of WEAPON_LIST) {
      if (WEAPONS[kind].secret) continue;
      const m = equipment(kind);
      this.scene.add(m);
      temp.push(m);
    }
    for (const team of [this.myTeamIndex, -1]) {
      for (const kind of PROJ_KINDS) temp.push(this.makeProj(kind, team));
      temp.push(this.makeMine(team), this.makeSentry(team), this.makeDecoy(team));
    }
    this.explosion(0, 0, 0, 4, true);
    this.slash(0, [[0, 0, 0], [0, 0, 5]], 0);
    this.shootRound(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 1, 5));
    temp.push(this.bullets[0].m, this.muzzles[0].m, this.rings[0].m, this.flashes[0].m, this.slashes[0].m, this.aimArc, this.aimSpot);
    const wind = windMesh();
    this.scene.add(wind);
    temp.push(wind);
    for (const { flag } of Object.values(this.flagObjs)) temp.push(flag);
    const undo = [];
    for (const root of temp) root.traverse((o) => {
      undo.push([o, o.visible, o.frustumCulled]);
      o.visible = true;
      o.frustumCulled = false;
    });
    this.updateBoxes(0);
    this.particles.update(0, this.camera.position);
    this.renderer.render(this.scene, this.camera);
    for (const [o, visible, culled] of undo) { o.visible = visible; o.frustumCulled = culled; }
    const keep = new Set([this.aimArc, this.aimSpot, ...Object.values(this.flagObjs).map((f) => f.flag)]);
    for (const root of temp) if (!keep.has(root)) this.scene.remove(root);
    while (this.flashes.length) this.freeFlashes.push(this.flashes.pop().m);
    this.freeBullets.push(this.bullets.pop().m);
    this.freeMuzzles.push(this.muzzles.pop().m);
    this.freeRings.push(this.rings.pop().m);
    this.slashes.length = 0; // not disposed either, for the same reason
    this.wrecks.length = 0; // not disposed, so the fading shader stays compiled
    for (const p of this.particles.pool) p.life = 0;
  }

  // auto adapts to the machine, high is native resolution, low is for weak GPUs
  setQuality(quality) {
    const dpr = window.devicePixelRatio;
    this.pace = { ms: 0, n: 0, before: 0, from: 0, done: quality !== 'auto', slow: quality === 'low' };
    this.renderer.setPixelRatio(Math.min(dpr, quality === 'high' ? 2 : quality === 'low' ? 1 : MAX_PIXEL_RATIO));
  }

  // Lower the resolution in steps while frames run slow. If a step does not help,
  // the GPU is not the limit, so restore it and stop.
  adaptResolution(ms) {
    const p = this.pace, r = this.renderer;
    if (p.done || this.time < 2 || ms > 250) return;
    p.ms += ms;
    if (++p.n < 60) return;
    const avg = p.ms / p.n, ratio = r.getPixelRatio();
    p.ms = p.n = 0;
    if (p.from) {
      if (avg > p.before * 0.93) { r.setPixelRatio(p.from); p.done = true; return; }
      p.from = 0;
    }
    if (avg < 19) return; // about 53 fps
    p.slow = true;
    if (ratio <= MIN_PIXEL_RATIO) { p.done = true; return; }
    p.before = avg;
    p.from = ratio;
    r.setPixelRatio(Math.max(MIN_PIXEL_RATIO, ratio * 0.8));
  }

  // ---------- frame ----------

  update(dt, focus, speedFrac) {
    this.time += dt;
    const t = this.time;
    this.focus = focus;

    this.updateFlags(dt, t);
    this.updateBoxes(t);
    if (this.boostPads) for (const m of this.boostPads) m.material.opacity = 0.75 + Math.sin(t * 6) * 0.2;
    this.cloudSea.material.uniforms.t.value = t;
    if (this.crystal) this.crystal.rotation.y = t * 0.2;

    for (const [r, g] of this.shots) {
      const { x, y, z } = r.draw;
      if (r.stuck) {
        // Dynamite: swell and light up on every tick
        const pulse = r.pulse ?? 0;
        if (r.heldAt !== r.x + r.z) { r.heldAt = r.x + r.z; r.wall = wallBehind(r.x, r.y, r.z); }
        g.position.set(x, y, z);
        g.scale.setScalar((SHOT_SCALE[r.kind] || 1) * (1 + 0.28 * pulse));
        g.rotation.z = Math.sin(t * 45) * 0.06 * pulse;
        if (r.wall) { // its bottom lies flat against the wall, with the clock facing out
          g.quaternion.setFromUnitVectors(UP, r.wall).multiply(TURN.setFromAxisAngle(UP, g.rotation.z));
          g.position.addScaledVector(r.wall, -0.1);
        }
        const light = g.getObjectByName('light');
        if (light) { light.visible = pulse > 0.4; light.scale.setScalar(1 + pulse * 1.4); }
        if (r.lit && Math.random() < dt * 40) this.particles.emit(x, y + 0.9, z, rand(-1.5, 1.5), rand(1, 3), rand(-1.5, 1.5), 0.22, 0.3, 0.05, BURN.sparks[1], 6, 1); // fuse
        continue;
      }
      g.position.set(x, y + (SHOT_LIFT[r.kind] || 0), z);
      g.rotation.y = Math.atan2(r.vx, r.vz);
      // Point along the flight, which now climbs and dips with the kart that fired
      if (!PROJ[r.kind].grav) { g.rotation.order = 'YXZ'; g.rotation.x = -Math.atan2(r.vy || 0, Math.hypot(r.vx, r.vz)); }
      if (r.kind === 'rocket' || r.kind === 'heavy') {
        if (Math.random() < 0.9) this.particles.emit(x, y, z, rand(-0.5, 0.5), rand(0.3, 1.2), rand(-0.5, 0.5), 0.6, r.kind === 'heavy' ? 1 : 0.4, r.kind === 'heavy' ? 3 : 1.6, r.fx === 'freeze' ? 0xd8f6ff : SHOT.smoke, 0, 0.7);
        // Bright at the nozzle, then the smoke above lingers
        this.particles.emit(x - r.vx * 0.02, y, z - r.vz * 0.02, 0, 0.3, 0, 0.22, r.kind === 'heavy' ? 1.1 : r.fx === 'fire' ? 1 : 0.5, 0.4, r.fx === 'freeze' ? FROSTY[2] : r.fx === 'fire' ? BURN.fire : SHOT.trail, 0, 0.9);
      } else if (r.kind === 'frost' && r.fx === 'fire') {
        for (let i = 0; i < 2; i++) this.particles.emit(x, y, z, rand(-0.8, 0.8), rand(0.3, 1.6), rand(-0.8, 0.8), 0.4, 1.3, 0.2, BURN.ball[Math.floor(Math.random() * 3)], 0, 0.9);
      } else if (r.kind === 'bullet' && r.fx === 'freeze') {
        this.particles.emit(x, y, z, 0, 0.2, 0, 0.35, 0.4, 0.1, FROSTY[1], 0, 0.8);
      } else if (r.kind === 'frost') {
        g.getObjectByName('ball').rotation.x += dt * 9;
        // A lingering mist with flakes falling out of it
        this.particles.emit(x, y, z, rand(-0.3, 0.3), rand(-0.1, 0.4), rand(-0.3, 0.3), 0.85, 0.95, 0.3, SHOT.mist, 0, 0.8);
        if (Math.random() < 0.6) this.particles.emit(x, y, z, rand(-1.5, 1.5), rand(0, 1.5), rand(-1.5, 1.5), 0.6, 0.17, 0.05, 0xffffff, 7, 1);
      } else if (r.kind === 'molotov') {
        g.rotation.x = t * 13; // tumbles end over end
        this.particles.emit(x, y, z, rand(-0.5, 0.5), rand(0.5, 2), rand(-0.5, 0.5), 0.35, 0.8, 0.1, (r.fx === 'ice' ? FROSTY : BURN.sparks)[Math.random() < 0.5 ? 0 : 1], 0, r.fx === 'mines' ? 0 : 0.9);
      } else if (PROJ[r.kind].grav && Math.random() < 0.4) {
        this.particles.emit(x, y, z, 0, 0.4, 0, 0.4, 0.3, 0.8, SHOT.puff, 0, 0.6);
      }
    }
    for (const m of this.mines.values()) {
      if (m.decoy) {
        const crate = m.g.children[0];
        crate.position.y = 1.53 + Math.sin(t * 2) * 0.15;
        crate.rotation.y = t * 0.85;
      } else m.light.visible = !!m.armed && m.enemy && Math.sin(t * 10) > 0; // only a threat blinks
    }
    this.updateSentries(dt, t);
    this.updateGunfire(dt);
    this.updatePunches(dt);
    STAR_MATERIAL.uniforms.t.value = AIM_MATERIAL.uniforms.t.value = t;
    for (let i = this.slashes.length - 1; i >= 0; i--) {
      const { m } = this.slashes[i], k = (this.slashes[i].t += dt) / this.slashes[i].life;
      m.material.opacity = 1 - k * k;
      if (k < 1) continue;
      this.scene.remove(m);
      m.geometry.dispose();
      m.material.dispose();
      this.slashes.splice(i, 1);
    }
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const f = this.rings[i], k = (f.t += dt) / 0.42;
      if (k >= 1) { this.scene.remove(f.m); this.freeRings.push(f.m); this.rings.splice(i, 1); continue; }
      f.m.scale.setScalar(f.r * (1 - (1 - k) ** 3));
      f.m.material.opacity = 1 - k * k;
    }

    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i];
      f.t += dt;
      const k = f.t / 0.55;
      if (k >= 1) { this.scene.remove(f.m); this.freeFlashes.push(f.m); this.flashes.splice(i, 1); continue; }
      f.m.scale.setScalar(f.r * (1 - 0.7 * (1 - k) ** 3));
      f.m.material.opacity = f.opacity * (1 - k);
    }
    this.crowd ??= new Crowd(this.scene, TEAM_COLORS);
    this.crowd.sort(this.karts, this.camera.position, performance.now());
    this.crowd.draw(this.karts);
    this.updateWrecks(dt);
    this.particles.update(dt, this.camera.position);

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
      this.aimSun(0, 0, 0, 260);
      this.camReady = false;
    } else if (focus) {
      if (this.slide) {
        const s = this.slide, f = Math.min(1, Math.max(0, (s.t - s.hold) / 0.35)), left = 1 - f * f * (3 - 2 * f);
        s.t += dt;
        focus = { ...focus, x: focus.x + s.x * left, y: focus.y + s.y * left, z: focus.z + s.z * left };
        if (f === 1) this.slide = null;
      }
      if (cam.near !== .25) { cam.near = .25; cam.updateProjectionMatrix(); }
      // The camera trails what it follows: the kart's heading, its height and the spot behind it. `was` is
      // where those stood a frame ago, which is what keeps the gaps steady when frames are unevenly spaced.
      const was = this.camWas;
      if (!this.camReady) { was.yaw = focus.yaw; was.y = focus.y; }
      // While aiming, the camera stays right behind the kart. Seen from an angle, a throw looks bent.
      // After a punch it stays behind for a while, or it would turn along and hide how the kart spins.
      const follow = focus.slideT > 0 ? 0.8 : this.aimArc.visible ? 14 : 3.9;
      this.camTurn += (follow - this.camTurn) * ease(focus.slideT > 0 ? 40 : 8, dt);
      this.camYaw = focus.yaw - trail(turn(was.yaw - this.camYaw), turn(focus.yaw - was.yaw), this.camTurn, dt);
      was.yaw = focus.yaw;
      let reference;
      if (this.referenceView) {
        const speed = Math.min(1, Math.hypot(focus.vx || 0, focus.vz || 0) / MAX_SPEED);
        this.cameraSpeed += (speed - this.cameraSpeed) * (1 - Math.exp(-dt * 7));
        reference = referenceCamera(this.cameraSpeed);
      }
      // Curbs and lips lift the kart in one frame. The camera takes a moment longer.
      if (this.camY === null || Math.abs(focus.y - this.camY) > 5) this.camY = was.y = focus.y;
      this.camY = focus.y - trail(was.y - this.camY, focus.y - was.y, 16, dt);
      was.y = focus.y;
      const fy = this.camY;
      const back = reference?.back ?? 9.5;
      let up = reference?.up ?? 4.3;
      // Duck below a roof, starting just before the kart drives under it
      let room = up;
      for (const ahead of [0, 4])
        for (let h = 2; h < up + 0.8; h += 0.4) {
          if (!solidAt(focus.x + Math.sin(this.camYaw) * ahead, fy + h, focus.z + Math.cos(this.camYaw) * ahead)) continue;
          if (h > 4) room = Math.min(room, h - 1.1); // lower than that is a wall, not a roof
          break;
        }
      this.duck += (up - room - this.duck) * ease(7, dt);
      up -= this.duck;
      // Spring arm: pull in at once when cover blocks the view, ease back out after it clears.
      // Looking through a wall for even a frame is worse than a camera that moves quickly.
      const covered = (f) => solidAt(focus.x - Math.sin(this.camYaw) * back * f, fy + 1.5 + (up - 1.5) * f, focus.z - Math.cos(this.camYaw) * back * f);
      let arm = 1;
      for (let i = 1; i <= ARM_STEPS; i++) {
        if (!covered(i / ARM_STEPS)) continue;
        // Find where the cover begins between this point and the last free one. Stopping at the points
        // themselves moved the camera in jerks of a sixteenth of the arm while driving along a wall.
        let free = (i - 1) / ARM_STEPS, hit = i / ARM_STEPS;
        for (let n = 0; n < 6; n++) { const mid = (free + hit) / 2; if (covered(mid)) hit = mid; else free = mid; }
        arm = Math.max(0.045, hit - 1 / ARM_STEPS);
        break;
      }
      this.armLen = arm < this.armLen ? arm : this.armLen + (arm - this.armLen) * ease(1.5, dt);
      const desired = this.camGoal.set(focus.x - Math.sin(this.camYaw) * back * this.armLen, fy + 1.5 + (up - 1.5) * Math.max(.37, this.armLen), focus.z - Math.cos(this.camYaw) * back * this.armLen);
      if (reference || !this.camReady) { cam.position.copy(desired); this.camReady = true; }
      else for (const a of ['x', 'y', 'z']) cam.position[a] = desired[a] - trail(was.goal[a] - cam.position[a], desired[a] - was.goal[a], CAM_FOLLOW, dt);
      was.goal.copy(desired);
      const look = this.camLook.set(focus.x + Math.sin(this.camYaw) * 5, fy + (reference?.aimHeight ?? 1.4), focus.z + Math.cos(this.camYaw) * 5);
      if (this.shake > 0) {
        // A quick sway that fades out, the same at any frame rate
        const kick = this.shakeOn ? this.shake * this.shake * 0.6 : 0;
        look.x += Math.sin(t * 61) * kick;
        look.y += Math.sin(t * 47 + 1) * kick;
        this.shake = Math.max(0, this.shake - dt * 2.5);
      }
      cam.lookAt(look);
      if (this.rocked) {
        const r = this.rocked;
        r.t += dt;
        if (this.shakeOn) cam.rotateZ(r.v * 0.3 * Math.exp(-2.6 * r.t) * Math.sin(8 * r.t));
        if (r.t > 1.8) this.rocked = null;
      }
      // A phone held upright would see little more than its own kart, so it looks wider
      const upright = Math.atan(0.414 / cam.aspect) * 360 / Math.PI;
      const fov = Math.max(upright, reference?.fov ?? (70 + Math.max(0, speedFrac) * 10));
      if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * ease(4, dt); cam.updateProjectionMatrix(); }
      // Center the shadow map ahead of the camera, where the player is looking
      this.aimSun(focus.x + Math.sin(this.camYaw) * 45, 0, focus.z + Math.cos(this.camYaw) * 45, 90);
    } else {
      const a = t * 0.08;
      cam.position.set(Math.cos(a) * 140, 60, Math.sin(a) * 100);
      cam.lookAt(0, 0, 0);
    }
    this.scene.fog.near = this.view === 3 ? cam.position.y + 80 : (ARENA === 'showdown' ? 260 : 160);
    this.scene.fog.far = this.view === 3 ? cam.position.y + 320 : (ARENA === 'showdown' ? 820 : 520);
    this.sky.position.copy(cam.position);
    // Shadows redraw the whole arena: 60 Hz is plenty, 30 Hz once the GPU struggles.
    // The shadow matrix only moves with the map, so skipped frames stay aligned.
    this.shadowAge += dt;
    if (this.shadowAge > (this.pace.slow ? 1 / 32 : 1 / 65)) {
      this.shadowAge = 0;
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.renderer.render(this.scene, cam);
  }
}
