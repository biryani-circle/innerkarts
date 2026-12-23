// Headless bot-vs-bot sanity check: runs a match faster than real time and reports stats.
// Usage: node server/simtest.js [seconds]. RED and BLUE set each team's bot level.
import { Game } from './game.js';
import { ARENA } from '../shared/map.js';
import { TICK_HZ, TICK_MS } from '../shared/net.js';

const seconds = Number(process.argv[2]) || 240;
const realNow = Date.now;
const seeded = process.env.SEED !== undefined;
let seed = Number(process.env.SEED) >>> 0;
if (seeded) {
  console.log('Seed', seed);
  Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}
let fake = seeded ? 1e9 : realNow();
Date.now = () => fake;

const game = new Game({ teamSize: 4, capLimit: 99, matchSeconds: 99999, alwaysRun: true,
  botLevel: { red: process.env.RED || 'normal', blue: process.env.BLUE || 'normal' } });
const counts = { pickups: {}, kill: {}, flag: {}, shoot: {}, effect: {} };
game.broadcastSnapshot = () => {
  for (const e of game.events) {
    if (e.k === 'box') counts.pickups[e.w] = (counts.pickups[e.w] || 0) + 1;
    if (e.k === 'kill') counts.kill[e.how] = (counts.kill[e.how] || 0) + 1;
    if (e.k === 'flag') counts.flag[e.a] = (counts.flag[e.a] || 0) + 1;
    if (e.k === 'shoot') counts.shoot[e.w] = (counts.shoot[e.w] || 0) + 1;
    if (['freeze', 'shatter', 'stick'].includes(e.k)) counts.effect[e.k] = (counts.effect[e.k] || 0) + 1;
  }
  game.events = [];
};

const ticks = seconds * TICK_HZ;
for (let i = 0; i < ticks; i++) { fake += TICK_MS; game.tick(); }
Date.now = realNow;

console.log(`Simulated ${seconds}s of 4v4 bots on ${ARENA}`);
console.log('Score', game.score);
console.log('Deaths by cause', counts.kill);
console.log('Flag events', counts.flag);
console.log('Pickups', counts.pickups);
console.log('Firing events (includes individual burst volleys)', counts.shoot);
console.log('Item effects', counts.effect);
for (const p of game.players.values()) {
  console.log(`  ${p.team.padEnd(4)} ${p.name.padEnd(9)} ${p.brain.style.label.padEnd(11)} ${p.brain.job.padEnd(8)} K${p.kills} D${p.deaths} C${p.caps}`);
}
