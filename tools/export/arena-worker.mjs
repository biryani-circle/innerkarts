// Runs inside a worker thread whose ARENA is already set (see arenas.mjs), so everything
// imported from here on belongs to that one arena.
import { parentPort, workerData } from 'node:worker_threads';

// A task is a module next to this one, named without its ending: 'data', or
// 'golden/surfaces' for a recorder. Its default export takes the arena's name and returns
// plain data.
const { arena, task } = workerData;
const { ARENA } = await import('../../shared/map.js');
if (ARENA !== arena) throw new Error(`asked for ${arena} but shared/map.js built ${ARENA}`);
const { default: run } = await import(`./${task}.mjs`);
const result = await run(arena);
// A recorder keeps its file and a line about it. Only plain data crosses between threads.
parentPort.postMessage(result.file ? { file: result.file, summary: result.summary() } : result);
