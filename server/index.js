import { ARENA } from '../shared/map.js';
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Game } from './game.js';
import { DEBUG_TOOLS, isSuperUser } from './super.js';
import { Rooms } from './rooms.js';
import { readBuild } from './build.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 3000;

// PRESET=showdown: long 20-capture matches with bots off unless BOTS=1, for two-player tuning
const showdown = process.env.PRESET === 'showdown';
const items = process.env.ITEMS ? process.env.ITEMS.split(',').map((s) => s.trim()) : null;
// A value of 0 is a real choice here, such as no overtime or no time limit
const seconds = (name, fallback) => { const v = Number(process.env[name] || NaN); return v >= 0 ? v : fallback; };
const pacing = {
  countdownSeconds: seconds('COUNTDOWN_SECONDS', 3),
  overtimeSeconds: seconds('OVERTIME_SECONDS', 120),
  flagReturnSeconds: seconds('FLAG_RETURN_SECONDS', 20),
};
const game = new Game({
  ...pacing,
  teamSize: Number(process.env.TEAM_SIZE) || 4,
  capLimit: Number(process.env.CAPTURE_LIMIT) || (showdown ? 20 : 10),
  matchSeconds: seconds('MATCH_SECONDS', showdown ? 900 : 0), // 0 is no time limit
  bots: process.env.BOTS ? process.env.BOTS !== '0' : !showdown,
  botLevel: process.env.BOT_LEVEL,
  items,
});
const rooms = new Rooms({ items, pacing });

const lanAddress = () => Object.values(os.networkInterfaces()).flat()
  .find((n) => n.family === 'IPv4' && !n.internal)?.address;

// GET /api/rooms/CODE looks a game up, POST /api/rooms creates one
function roomApi(req, res, code) {
  const reply = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const describe = (room) => {
    const { hostname, port } = new URL('http://' + (req.headers.host || 'localhost'));
    // A localhost link only works on this computer, so offer the network address instead
    const lan = ['localhost', '127.0.0.1'].includes(hostname) && lanAddress();
    return { code: room.code, setup: room.setup, ...(lan ? { origin: `http://${lan}:${port || 80}` } : {}) };
  };
  if (code) {
    const room = req.method === 'GET' && rooms.find(code);
    return room ? reply(200, describe(room)) : reply(404, { error: 'This game has ended.' });
  }
  if (req.method !== 'POST') return reply(405, { error: 'Use POST.' });
  let text = '';
  req.on('data', (chunk) => {
    text += chunk;
    if (text.length > 1000) req.destroy();
  });
  req.on('end', () => {
    let raw;
    try { raw = JSON.parse(text); } catch { return reply(400, { error: 'Invalid settings.' }); }
    const room = rooms.create(raw);
    return room ? reply(201, describe(room)) : reply(503, { error: 'The server is full. Try again later.' });
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
const MOUNTS = [
  ['/shared/', path.join(ROOT, 'shared')],
  ['/vendor/', path.join(ROOT, 'node_modules/three/build')],
  ['/', path.join(ROOT, 'public')],
];

const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (urlPath === '/') urlPath = '/index.html';
  if (urlPath === '/health') { res.writeHead(200); res.end('ok'); return; }
  if (DEBUG_TOOLS && urlPath === '/api/super' && req.method === 'POST') {
    let text = '';
    req.on('data', (part) => { if (text.length < 500) text += part; });
    req.on('end', () => {
      let ok = false;
      try { const { name, password } = JSON.parse(text); ok = isSuperUser(name, password); } catch {}
      res.writeHead(ok ? 204 : 403); res.end();
    });
    return;
  }
  const api = urlPath.match(/^\/api\/rooms(?:\/(\w+))?$/);
  if (api) { try { roomApi(req, res, api[1]); } catch { res.writeHead(400); res.end(); } return; }
  for (const [prefix, dir] of MOUNTS) {
    if (!urlPath.startsWith(prefix)) continue;
    const file = path.join(dir, urlPath.slice(prefix.length));
    if (!file.startsWith(dir)) break;
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end('Not found'); return; }
      const head = { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' };
      if (urlPath !== '/index.html') {
        // The browser asks each time but only downloads what changed
        head.ETag = `W/"${crypto.createHash('sha1').update(data).digest('base64url')}"`;
        if (req.headers['if-none-match']?.replace(/^W\//, '') === head.ETag.slice(2)) { res.writeHead(304, head); res.end(); return; }
      }
      res.writeHead(200, head);
      if (urlPath === '/index.html') {
        // The files on disk right now, which can be newer than this process
        let html = data.toString().replace('data-build=""', `data-build="${readBuild()}"`);
        if (DEBUG_TOOLS) html = html.replace('<html ', '<html data-debug ');
        if (ARENA === 'stormspire') {
          html = html.replace('data-arena="showdown"', 'data-arena="stormspire"')
            .replace('Showdown arena', 'Stormspire Isles arena');
        }
        if (!game.botsEnabled) html = html.replace('Bots fill empty slots.', 'Bots are off.');
        res.end(html);
      } else res.end(data);
    });
    return;
  }
  res.writeHead(404); res.end('Not found');
});

const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 });
wss.on('connection', (ws, req) => {
  // ?room=CODE picks a private game. Without it, everyone shares the quick match.
  const code = new URL(req.url, 'http://x').searchParams.get('room');
  const room = code === null ? { game } : rooms.find(code);
  if (!room) { ws.close(4404, 'This game has ended.'); return; }
  const match = room.game;
  let player = null;
  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'join') {
      if (player) return;
      match.watchers.delete(ws);
      player = match.addHuman(ws, msg.name, msg.team, msg.look, msg.login);
    } else if (msg.t === 'spectate') {
      if (match.watchers.has(ws)) return;
      if (player) match.removePlayer(player.id);
      player = null;
      match.addWatcher(ws);
    } else if (player) match.onMessage(player, msg);
  });
  ws.on('close', () => { match.watchers.delete(ws); if (player) match.removePlayer(player.id); });
  ws.on('error', () => {});
});

// A plain interval rounds to whole milliseconds and drifts, which slowly starves or
// floods the input queues. Aim at fixed times, and catch up after a short stall.
const TICK_MS = 1000 / 30;
let nextTick = performance.now();
(function run() {
  const now = performance.now();
  for (let i = 0; i < 3 && nextTick <= now; i++) {
    nextTick += TICK_MS;
    game.tick();
    rooms.tick();
  }
  if (nextTick <= now) nextTick = now + TICK_MS; // a long stall: start over
  setTimeout(run, Math.max(1, nextTick - performance.now()));
})();

// After a restart the previous copy can hold the port for a moment, so try again for a while.
let tries = 0;
wss.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && ++tries <= 20) return setTimeout(() => server.listen(PORT, '0.0.0.0'), 250);
  console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Stop the other server or set PORT.` : err);
  process.exit(1);
});
server.on('listening', () => {
  console.log(`\n  Inner Karts: ${ARENA} CTF`);
  console.log(`  Local:   http://localhost:${PORT}`);
  for (const nets of Object.values(os.networkInterfaces())) {
    for (const n of nets || []) {
      if (n.family === 'IPv4' && !n.internal) console.log(`  LAN:     http://${n.address}:${PORT}`);
    }
  }
  console.log(`  Teams of ${game.teamSize}, bots ${game.botsEnabled ? 'on' : 'off'}, first to ${game.capLimit} captures\n`);
});
server.listen(PORT, '0.0.0.0');
