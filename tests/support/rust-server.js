// Starts the Rust server (and, to compare, the Node one) for the black-box tests in
// tests/server-*.test.js, and holds the small tools those tests share.
//
// Nothing here compiles Rust unless it is asked to:
//   RUST_SERVER_BUILD=1   run `cargo build -j 3 -p innerkarts-server` once before the first start
//   RUST_SERVER_BIN=path  test this binary instead of target/debug/innerkarts-server
// Without a binary, or with one that is older than the Rust sources, the tests are skipped
// and say how to get a fresh one: passing against old code would prove nothing, and a plain
// `npm test` should neither compile Rust nor fail for want of it.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BINARY = process.env.RUST_SERVER_BIN || path.join(ROOT, 'target/debug/innerkarts-server');
const BUILD = ['cargo', 'build', '-j', '3', '-p', 'innerkarts-server'];
const SOURCES = ['server/src', 'server/Cargo.toml', 'sim/src', 'sim/data', 'sim/Cargo.toml', 'Cargo.toml'];
const START_MS = 15000; // a debug build on a busy machine still prints its banner well within this

const newest = (file) => {
  const stat = fs.statSync(file);
  if (!stat.isDirectory()) return stat.mtimeMs;
  return Math.max(0, ...fs.readdirSync(file).map((name) => newest(path.join(file, name))));
};

let checked = null; // null: not looked yet. Otherwise { skip: why }, { error: why } or {} for ready.
function binaryState() {
  if (checked) return checked;
  if (process.env.RUST_SERVER_BUILD === '1') {
    console.error(`# building the Rust server: ${BUILD.join(' ')}`);
    const built = spawnSync(BUILD[0], BUILD.slice(1), { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
    if (built.status !== 0) return (checked = { error: `\`${BUILD.join(' ')}\` failed${built.error ? `: ${built.error.message}` : ''}` });
  }
  if (!fs.existsSync(BINARY)) {
    return (checked = { skip: `no Rust server at ${path.relative(ROOT, BINARY)}: build it with \`${BUILD.join(' ')}\` or set RUST_SERVER_BUILD=1` });
  }
  if (!process.env.RUST_SERVER_BIN && fs.statSync(BINARY).mtimeMs < Math.max(...SOURCES.map((s) => newest(path.join(ROOT, s))))) {
    return (checked = { skip: `${path.relative(ROOT, BINARY)} is older than the Rust sources: rebuild it with \`${BUILD.join(' ')}\` or set RUST_SERVER_BUILD=1` });
  }
  return (checked = {});
}

// Call first in every test that needs the Rust server: `if (needsRustServer(t)) return;`
// Skips the test when there is no fresh binary and fails it when a requested build failed.
export function needsRustServer(t) {
  const { skip, error } = binaryState();
  if (error) throw new Error(error);
  if (skip) t.skip(skip);
  return Boolean(skip);
}

// A port nobody listens on right now.
export async function freePort() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

// Starts a server and waits for its banner. Never hangs: a server that exits or stays
// silent fails the test with what it wrote to stderr.
async function start(t, command, args, env, options = {}) {
  const port = env.PORT ?? await freePort();
  const child = spawn(command, args, { cwd: options.cwd || ROOT, env: { ...process.env, MANUAL_CLOCK: '', SEED: '', ...env, PORT: String(port) } });
  let stdout = '', stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const exited = once(child, 'exit');
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; } });
  const name = path.basename(args[0] || command);
  const timer = new Promise((_, reject) => setTimeout(() => reject(new Error(`${name} printed no banner within ${START_MS} ms\n${stderr}`)), START_MS).unref());
  const died = once(child, 'exit').then(([code, signal]) => { throw new Error(`${name} exited (${signal || `code ${code}`}) before it was listening\n${stderr}`); });
  const failed = once(child, 'error').then(([error]) => { throw new Error(`${name} could not be started: ${error.message}`); });
  if (!options.expectExit) await Promise.race([once(child.stdout, 'data'), timer, died, failed]);
  died.catch(() => {}); failed.catch(() => {}); timer.catch(() => {});
  return {
    child, port, exited,
    base: `http://localhost:${port}`,
    ws: `ws://localhost:${port}`,
    get stdout() { return stdout; },
    get stderr() { return stderr; },
  };
}

export const startRustServer = (t, env = {}, options) => start(t, BINARY, [], env, options);
export const startNodeServer = (t, env = {}) => start(t, process.execPath, ['server/index.js'], env);

// One HTTP request with the path sent exactly as written. `fetch` would tidy it up first.
export function request(base, target, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const { hostname, port } = new URL(base);
    const req = http.request({ hostname, port, path: target, method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

// A WebSocket that keeps everything it receives, so a test can wait for a message
// without missing the ones that came before it started waiting.
export async function connect(t, url) {
  const ws = new WebSocket(url);
  const inbox = [], waiting = [];
  let closed = null;
  const settle = () => {
    for (const w of [...waiting]) {
      const at = inbox.findIndex(w.wanted);
      if (at >= 0) { waiting.splice(waiting.indexOf(w), 1); clearTimeout(w.timer); w.resolve(inbox.splice(at, 1)[0]); }
      else if (closed) { waiting.splice(waiting.indexOf(w), 1); clearTimeout(w.timer); w.reject(new Error(`the socket closed (${closed.code}) while waiting for ${w.what}`)); }
    }
  };
  ws.on('message', (data) => { inbox.push(JSON.parse(data)); settle(); });
  const closing = new Promise((resolve) => ws.on('close', (code, reason) => { closed = { code, reason: String(reason) }; settle(); resolve(closed); }));
  ws.on('error', () => {});
  t.after(() => ws.terminate());
  const client = {
    ws, inbox, closing,
    send: (message) => ws.send(typeof message === 'string' ? message : JSON.stringify(message)),
    // The first message, already here or still to come, that is of this type or passes this test.
    next(wanted, ms = 5000) {
      const what = typeof wanted === 'string' ? `"${wanted}"` : 'a message';
      const test = typeof wanted === 'string' ? (m) => m.t === wanted : wanted;
      return new Promise((resolve, reject) => {
        const w = { wanted: test, what, resolve, reject };
        w.timer = setTimeout(() => { waiting.splice(waiting.indexOf(w), 1); reject(new Error(`no ${what} within ${ms} ms`)); }, ms);
        waiting.push(w);
        settle();
      });
    },
    // Everything of this type received so far, taken out of the inbox.
    take(type) {
      const taken = inbox.filter((m) => m.t === type);
      for (const m of taken) inbox.splice(inbox.indexOf(m), 1);
      return taken;
    },
  };
  await Promise.race([once(ws, 'open'), closing.then(() => { throw new Error(`the socket closed (${closed.code}) before it opened`); })]);
  return client;
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
