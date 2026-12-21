import { ARENA } from '../shared/map.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Game } from './game.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 3000;

// PRESET=showdown: long 20-capture matches with bots off unless BOTS=1, for two-player tuning
const showdown = process.env.PRESET === 'showdown';
const game = new Game({
  teamSize: Number(process.env.TEAM_SIZE) || 4,
  capLimit: Number(process.env.CAPTURE_LIMIT) || (showdown ? 20 : 3),
  matchSeconds: Number(process.env.MATCH_SECONDS) || (showdown ? 900 : 480),
  bots: process.env.BOTS ? process.env.BOTS !== '0' : !showdown,
  items: process.env.ITEMS ? process.env.ITEMS.split(',').map((s) => s.trim()) : null,
});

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
  for (const [prefix, dir] of MOUNTS) {
    if (!urlPath.startsWith(prefix)) continue;
    const file = path.join(dir, urlPath.slice(prefix.length));
    if (!file.startsWith(dir)) break;
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end('Not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      if (urlPath === '/index.html') {
        let html = data.toString();
        if (ARENA === 'stormspire') {
          html = html.replace('data-arena="showdown"', 'data-arena="stormspire"')
            .replace('Showdown ·', 'Stormspire Isles ·');
        }
        if (!game.botsEnabled) html = html.replace('Bots fill empty slots.', 'Bots are off.');
        res.end(html);
      } else res.end(data);
    });
    return;
  }
  res.writeHead(404); res.end('Not found');
});

const wss = new WebSocketServer({ server, maxPayload: 4096 });
wss.on('connection', (ws) => {
  let player = null;
  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'join' && !player) player = game.addHuman(ws, msg.name, msg.team);
    else if (player) game.onMessage(player, msg);
  });
  ws.on('close', () => { if (player) game.removePlayer(player.id); });
  ws.on('error', () => {});
});

setInterval(() => game.tick(), 1000 / 30);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  Inner Karts: ${ARENA} CTF`);
  console.log(`  Local:   http://localhost:${PORT}`);
  for (const nets of Object.values(os.networkInterfaces())) {
    for (const n of nets || []) {
      if (n.family === 'IPv4' && !n.internal) console.log(`  LAN:     http://${n.address}:${PORT}`);
    }
  }
  console.log(`  Teams of ${game.teamSize}, bots ${game.botsEnabled ? 'on' : 'off'}, first to ${game.capLimit} captures\n`);
});
