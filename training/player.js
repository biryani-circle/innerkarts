// Load the archived map choice before importing game modules.
const $ = id => document.getElementById(id);
const tape = await (await fetch('/match.json')).json();
document.documentElement.dataset.arena = tape.start.arena;
const { World } = await import('/public/js/world.js');
const { cleanLook } = await import('/shared/garage.js');
const { WEAPON_LIST, PROJ_KINDS, SLASH } = await import('/shared/weapons.js');
const { FLAG } = await import('/shared/ctf.js');
const w = new World($('game'));
w.myTeamIndex = -1;
const roster = new Map(), looks = new Map(), frames = [];
for (const [tick, m] of tape.frames) {
  if (m.t === 'look') looks.set(m.id, cleanLook(m.look));
  if (m.t === 'roster') for (const p of m.list) roster.set(p.id,p);
  if (m.t === 's') frames.push({tick,m});
}
for (const [id,p] of roster) {
  w.ensureKart(id,p.team,p.name,false,looks.get(id) ?? cleanLook());
  $('cam').add(new Option('#'+id+' '+p.name,id));
}
$('match').textContent = tape.start.arena.toUpperCase()+'   /   '+tape.start.seed;
$('seek').max = frames.length-1;
for (const m of tape.marks) $('marks').add(new Option((m.tick/tape.hz).toFixed(1)+'s  '+m.label,m.start));
let index = 0, playing = false, bank = 0, last = performance.now(), rec;
const shots = new Map();
function draw(i, advance) {
  const {tick,m} = frames[i];
  const dt = advance ? 1/tape.hz : 0.0001;
  const cam = Number($('cam').value);
  w.view = cam < 0 ? -cam : 0;
  w.setFlags(m.f);
  w.setBoxes(m.b);
  w.syncMines(m.m);
  w.syncSentries(m.g);
  w.syncFires(m.h);
  let focus;
  for (const [id,x,y,z,yaw,hp,fl,weapon] of m.p) {
    const pose = {x,y,z,yaw};
    const f = m.f.findIndex(a=>a[0]===FLAG.CARRIED && a[4]===id);
    w.setEquipment(id,WEAPON_LIST[weapon-1] ?? null,hp,fl);
    w.setKartPose(id,pose,fl,f<0?undefined:['red','blue'][f],dt);
    if (id===cam) focus=pose;
  }
  const current = new Set();
  for (const [id,kind,x,y,z,vx,vy,vz,stuck,team] of m.r) {
    current.add(id);
    const obj=shots.get(id) ?? {};
    Object.assign(obj,{kind:PROJ_KINDS[kind],x,y,z,vx,vy,vz,stuck,team,draw:{x,y,z}});
    shots.set(id,obj);
  }
  for (const id of shots.keys()) if (!current.has(id)) shots.delete(id);
  w.drawShots([...shots.values()]);
  if (advance) for (const e of m.e) {
    if (e.k==='kill') w.explosion(e.x,e.y+0.5,e.z,4);
    if (e.k==='explode') w.explosion(e.x,e.y,e.z,e.r);
    if (e.k==='emote') w.showEmote(e.p,e.index,true);
    if (e.k==='shoot' && e.w==='cannon') w.recoil(e.p);
    if (e.k==='zone') w.markZone(e);
    if (e.k==='strike') w.addStrike(e);
    if (e.k==='slash') w.slash(e.p,e.d,SLASH.awayMs);
  }
  w.updateFires(m.st,dt);
  w.updateStrikes(m.st);
  w.update(dt,focus,0);
  $('score').textContent = 'RED   '+m.sc[0]+'   •   '+m.sc[1]+'   BLUE';
  $('seek').value = i;
  $('clock').textContent = (tick/tape.hz).toFixed(2)+' / '+(frames.at(-1).tick/tape.hz).toFixed(0)+'s';
}
function jump(i) {
  index=Math.min(frames.length-1,Math.max(0,i));
  w.camReady=false;
  w.clearStrikes();
  bank=0;
  draw(index,false);
}
function play(yes) {
  if (yes && index===frames.length-1) jump(0);
  playing=yes;
  $('play').textContent=yes?'Pause':'Play';
  if (!yes && rec?.state==='recording') rec.stop();
}
$('seek').oninput=e=>jump(+e.target.value);
$('marks').onchange=e=>{
  if (e.target.value!=='') jump(frames.findIndex(f=>f.tick>=+e.target.value));
  e.target.selectedIndex=0;
};
$('cam').onchange=()=>jump(index);
$('play').onclick=()=>play(!playing);
const format = globalThis.MediaRecorder && ['video/webm;codecs=vp9','video/webm'].find(x=>MediaRecorder.isTypeSupported(x));
$('save').disabled = !format || !$('game').captureStream;
$('save').onclick=()=>{
  if (rec?.state==='recording') { rec.stop(); return; }
  const chunks=[], stream=$('game').captureStream(60);
  rec=new MediaRecorder(stream,{mimeType:format,videoBitsPerSecond:12000000});
  rec.ondataavailable=e=>chunks.push(e.data);
  rec.onstop=()=>{
    stream.getTracks().forEach(t=>t.stop());
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob(chunks,{type:format}));
    link.download=tape.start.arena+'-'+tape.start.seed+'.webm';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    $('save').textContent='Record WebM';
  };
  rec.start();
  $('save').textContent='Stop recording';
  play(true);
};
function animate(now) {
  if (playing) {
    bank+=Math.min(0.1,(now-last)/1000)*tape.hz*Number($('rate').value);
    while (bank>=1 && index<frames.length-1) { draw(++index,true); bank--; }
    if (index===frames.length-1) play(false);
  }
  last=now;
  requestAnimationFrame(animate);
}
jump(0);
requestAnimationFrame(animate);
