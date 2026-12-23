// shared/map.js builds one arena per process, chosen by the ARENA variable when it is first
// imported, and most of shared/ imports it. To look at both arenas from one script, each gets
// a worker thread with its own ARENA and its own copy of every module.
import { Worker } from 'node:worker_threads';

export const ARENAS = ['showdown', 'stormspire'];

const WORKER = new URL('./arena-worker.mjs', import.meta.url);

// Runs one task (see arena-worker.mjs) inside the given arena and resolves to what it returns.
export function inArena(arena, task) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER, { env: { ...process.env, ARENA: arena }, workerData: { arena, task } });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`${task} on ${arena} ended with code ${code} and no result`)));
  });
}

// The same task in every arena: { showdown: result, stormspire: result }.
export async function inEachArena(task) {
  const results = await Promise.all(ARENAS.map((arena) => inArena(arena, task)));
  return Object.fromEntries(ARENAS.map((arena, i) => [arena, results[i]]));
}
