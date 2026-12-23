// Development only: open the game with ?physics in the address to see what the kart simulation sees.
// Nothing here is loaded otherwise. Purple: collision body. Yellow: suspension rays, red once a spring
// is fully compressed. White: contact points and surface normals. Green: velocity. Blue: the kart's axes.
import * as THREE from 'three';
import { groundAt, footing } from '/shared/map.js';
import { KART_RADIUS, KART_REACH, KART_HEIGHT } from '/shared/surfaces.js';
import { MAX_SPEED, TRAVEL } from '/shared/physics.js';

const LINES = 160;

// scene: a function, because the world is only built when the first match starts
export function createDebugView(scene) {
  const geometry = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(new Float32Array(LINES * 6), 3).setUsage(THREE.DynamicDrawUsage);
  const color = new THREE.BufferAttribute(new Float32Array(LINES * 6), 3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', position);
  geometry.setAttribute('color', color);
  const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, toneMapped: false }));
  lines.frustumCulled = false;
  lines.renderOrder = 99;
  const text = document.createElement('pre');
  text.style.cssText = 'position:fixed;left:12px;top:150px;margin:0;padding:10px 14px;z-index:6;pointer-events:none;border-radius:12px;background:#1d0d3dd9;color:#fff;font:12px/1.5 ui-monospace,Consolas,monospace';
  document.body.append(text);
  const tint = new THREE.Color(), at = {};
  let n = 0, frames = 0, steps = 0, from = performance.now(), rate = '';
  const line = (x, y, z, X, Y, Z, c) => {
    if (n >= LINES * 2) return;
    tint.set(c);
    for (const [a, b, d] of [[x, y, z], [X, Y, Z]]) { position.setXYZ(n, a, b, d); color.setXYZ(n++, tint.r, tint.g, tint.b); }
  };

  return {
    step() { steps++; },
    update(kart, pose, wheels) {
      frames++;
      const now = performance.now();
      if (now - from > 500) {
        rate = `${Math.round(steps * 1000 / (now - from))} Hz steps, ${Math.round(frames * 1000 / (now - from))} fps`;
        frames = steps = 0;
        from = now;
      }
      n = 0;
      if (!lines.parent) scene().add(lines);
      lines.visible = !!pose;
      if (!pose) { text.textContent = rate; return; }
      const fx = Math.sin(pose.yaw), fz = Math.cos(pose.yaw), spot = (side, ahead) => [pose.x + fz * side + fx * ahead, pose.z - fx * side + fz * ahead];
      // The capsule that meets walls, at its foot and its roof
      let last = null;
      for (let i = 0; i <= 24; i++) {
        const a = i / 24 * Math.PI * 2, p = spot(Math.cos(a) * KART_RADIUS, Math.sin(a) * KART_RADIUS + Math.sign(Math.sin(a)) * KART_REACH);
        if (last) for (const h of [0.05, KART_HEIGHT]) line(last[0], pose.y + h, last[1], p[0], pose.y + h, p[1], '#c58bff');
        if (i % 6 === 0) line(p[0], pose.y + 0.05, p[1], p[0], pose.y + KART_HEIGHT, p[1], '#c58bff');
        last = p;
      }
      const names = ['RL', 'RR', 'FL', 'FR'], rows = [];
      wheels.forEach((w, i) => {
        const hub = w.parent.position, [x, z] = spot(hub.x, hub.z), g = groundAt(x, z, pose.y + 0.3), travel = w.userData.travel ?? 0;
        const touching = kart.grounded && w.userData.reach != null && w.userData.reach > -TRAVEL - 0.02;
        line(x, pose.y + 0.46 + TRAVEL, z, x, touching ? g : pose.y - TRAVEL, z, travel > TRAVEL * 0.95 ? '#ff4d43' : '#ffd23f');
        if (touching) {
          footing(x, z, pose.y + 0.3, at);
          line(x - 0.2, g + 0.03, z, x + 0.2, g + 0.03, z, '#fff');
          line(x, g + 0.03, z - 0.2, x, g + 0.03, z + 0.2, '#fff');
          line(x, g, z, x - at.dx, g + 1, z - at.dz, '#fff');
        }
        rows.push(`${names[i]} ${touching ? 'contact' : 'air    '} ${(travel * 100).toFixed(0).padStart(4)} cm`);
      });
      const y = pose.y + 1.2;
      line(pose.x, y, pose.z, pose.x + kart.vx * 0.25, y + kart.vy * 0.25, pose.z + kart.vz * 0.25, '#4dff88');
      line(pose.x, y, pose.z, pose.x + fx * 3, y - Math.sin(pose.pitch) * 3, pose.z + fz * 3, '#4ba3ff');
      line(pose.x, y, pose.z, pose.x + fz * 1.5, y + Math.sin(pose.roll) * 1.5, pose.z - fx * 1.5, '#4ba3ff');
      geometry.setDrawRange(0, n);
      position.needsUpdate = color.needsUpdate = true;
      const ahead = kart.vx * fx + kart.vz * fz, side = kart.vx * fz - kart.vz * fx, deg = (v) => (v * 180 / Math.PI).toFixed(1).padStart(6) + '°';
      text.textContent = [
        rate,
        `speed   ${Math.hypot(kart.vx, kart.vz).toFixed(1).padStart(6)} of ${MAX_SPEED.toFixed(1)}   wheels ${kart.speed.toFixed(1)}`,
        `up/down ${kart.vy.toFixed(1).padStart(6)}   ${kart.grounded ? 'on the ground' : 'in the air'}`,
        `slip    ${side.toFixed(1).padStart(6)}   ${deg(Math.atan2(side, Math.abs(ahead) + 0.01))}`,
        `slope   ${deg(Math.atan(kart.dx * fx + kart.dz * fz))} ahead ${deg(Math.atan(kart.dx * fz - kart.dz * fx))} across`,
        `pitch   ${deg(kart.pitch)}   roll ${deg(kart.roll)}`,
        `springs ${(kart.sus * 100).toFixed(1).padStart(6)} cm   landing ${kart.impact.toFixed(1)}, unsettled ${kart.jolt.toFixed(2)}`,
        ...rows,
      ].join('\n');
    },
  };
}
