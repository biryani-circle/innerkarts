// Runs inside a worker thread whose ARENA is already set (see arenas.mjs), so everything
// imported from here on belongs to that one arena.
import { parentPort, workerData } from 'node:worker_threads';

// A task is a module with a default export that takes the arena's name and returns plain
// data. Add a line here for each new kind of export or golden recording.
const TASKS = {
  data: () => import('./data.mjs'),
  'golden/surfaces': () => import('./golden/surfaces.mjs'),
  'golden/physics': () => import('./golden/physics.mjs'),
  'golden/drive': () => import('./golden/drive.mjs'),
  'golden/weapons': () => import('./golden/weapons.mjs'),
  'golden/transcript-match': () => import('./golden/transcript-match.mjs'),
  'golden/transcript-arsenal': () => import('./golden/transcript-arsenal.mjs'),
  'golden/transcript-lobby': () => import('./golden/transcript-lobby.mjs'),
  'golden/transcript-solo': () => import('./golden/transcript-solo.mjs'),
  'golden/bots': () => import('./golden/bots.mjs'),
  'golden/brains': () => import('./golden/brains.mjs'),
};

const { arena, task } = workerData;
const { ARENA } = await import('../../shared/map.js');
if (ARENA !== arena) throw new Error(`asked for ${arena} but shared/map.js built ${ARENA}`);
const { default: run } = await TASKS[task]();
const result = await run(arena);
// A recorder keeps its file and a line about it. Only plain data crosses between threads.
parentPort.postMessage(result.file ? { file: result.file, summary: result.summary() } : result);
