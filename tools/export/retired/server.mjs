// The Node server, taken out of git for a recorder to run.
//
// server/*.js is no longer in this tree. Its last version is in the history, at the commit
// NODE_SERVER of ../recordings.mjs. checkOut() writes that server/ into a temporary
// directory, next to a link to the shared/ of this tree: so the old server plays by the
// rules as they are here now, which is what its recordings are to be compared with.
//
// A recorder runs in a worker thread (../arena-worker.mjs). It finds the directory in
// INNERKARTS_NODE_SERVER, which record.mjs sets before it starts any.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NODE_SERVER } from '../recordings.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] });

// Writes the server of that commit to a new temporary directory and returns the directory.
// Remove it when done.
export function checkOut(commit = NODE_SERVER) {
  let names;
  try { names = git('ls-tree', '--name-only', `${commit}:server`).split('\n').filter((name) => name.endsWith('.js')); } catch {
    throw new Error(`commit ${commit} is not in this clone, or has no server/. Fetch it:\n  git fetch https://github.com/biryani-circle/innerkarts ${commit}`);
  }
  // Its real name: a module that is reached by two names is loaded twice.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'innerkarts-node-server-')));
  fs.mkdirSync(path.join(dir, 'server'));
  for (const name of names) fs.writeFileSync(path.join(dir, 'server', name), git('show', `${commit}:server/${name}`));
  fs.symlinkSync(path.join(ROOT, 'shared'), path.join(dir, 'shared'), 'dir');
  return dir;
}

// A file of the server that was checked out, as an address to import or to read.
export function serverFile(name) {
  const dir = process.env.INNERKARTS_NODE_SERVER;
  if (!dir) throw new Error('no Node server is checked out: run this through tools/export/retired/record.mjs');
  return new URL(`server/${name}`, pathToFileURL(`${dir}/`));
}
