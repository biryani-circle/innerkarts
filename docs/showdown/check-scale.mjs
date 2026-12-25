import { ARENA } from '../../shared/map.js';
// Run from the repository with node docs/showdown/check-scale.mjs.
// This reads the local model dimensions from a snapshot of buildKart below.
// Update the three geometry constants if the kart changes. No game state is written.
import assert from 'node:assert/strict';
import { referenceCamera } from '../../public/js/reference-camera.js';
import { PerspectiveCamera, Vector3 } from 'three';
import { newKart, stepKart } from '../../shared/physics.js';
import { STEP, TICK_HZ } from '../../shared/net.js';

const tireRadius = 0.46, rearZ = -1.1, outsideX = 1.15 + 0.42 / 2;
function project(name, fov, back, up, pitch) {
  const camera = new PerspectiveCamera(fov, 16 / 9, 0.1, 1500);
  camera.position.set(0, up, -back);
  camera.lookAt(0, up - Math.tan(pitch * Math.PI / 180), 1 - back);
  camera.updateMatrixWorld();
  let width = 0, bottom = 0;
  for (let i = 0; i < 360; i++) {
    const a = i * Math.PI / 180;
    const p = new Vector3(outsideX, tireRadius * (1 - Math.cos(a)), rearZ + tireRadius * Math.sin(a)).project(camera);
    width = Math.max(width, Math.abs(p.x) * 1920);
    bottom = Math.max(bottom, (1 - p.y) * 540);
  }
  return { name, fov, back, up, pitch: +pitch.toFixed(2), width: Math.round(width), bottom: Math.round(bottom) };
}
function trial(name, fraction, width, bottom) {
  const { fov, back, up, aimHeight } = referenceCamera(fraction);
  const pitch = Math.atan2(up - aimHeight, back + 5) * 180 / Math.PI;
  const result = project(name, fov, back, up, pitch);
  assert.ok(Math.abs(result.width - width) < 2 && Math.abs(result.bottom - bottom) < 2);
  return result;
}
console.table([
  project('Local at rest', 70, 9.5, 4.3, Math.atan2(4.3 - 1.4, 9.5 + 5) * 180 / Math.PI),
  trial('Trial near', 0, 142, 727),
  trial('Trial moving', 1, 121, 644)
]);

// Reproduce the camera estimate from the striped lane.
// [horizon, longitudinal vanishing x, transverse vanishing x] in the 1920 x 1080 clip.
const lane = [[111,711,5119],[113,758,6078],[109,832,9210],[110,891,16100]];
console.table(lane.map(([h,x,z], i) => {
  const focal = Math.sqrt((960-x)*(z-960) - (540-h)**2);
  return {frameSeconds:(1233+2*i)/10, fovY: +(360/Math.PI*Math.atan(540/focal)).toFixed(2),
    pitchDown: +(180/Math.PI*Math.atan((540-h)/focal)).toFixed(2)};
}));

// Current local code on the clear part of the home island, no collisions or boosts.
const kart = ARENA === 'showdown' ? newKart(-108,0,35,Math.PI/2) : newKart(-100,0,0,Math.PI/2);
const startX = kart.x;
const rows = [];
// Hold W for 1.25 seconds, then coast for two, in the steps the game itself takes.
const steps = (seconds) => Math.round(seconds * TICK_HZ);
for (let i = 1; i <= steps(3.25); i++) {
  stepKart(kart,{ throttle: i <= steps(1.25) ? 1 : 0, steer:0 },STEP);
  if (i%steps(0.25)===0) rows.push({seconds:i/TICK_HZ, motor:+kart.speed.toFixed(2), forward:+kart.vx.toFixed(2),
    distance:+(kart.x-startX).toFixed(2)});
}
console.table(rows);
