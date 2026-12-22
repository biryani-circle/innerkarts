// npm run icons: draws public/icons/*.png from the weapon models in headless Chrome.
// Set CHROME to the browser's path if it is not found.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { WEAPON_LIST } from '../shared/weapons.js';

const root = path.resolve(import.meta.dirname, '..');
const mounts = [['/addons/', 'node_modules/three/examples/jsm'], ['/vendor/', 'node_modules/three/build'], ['/shared/', 'shared'], ['/tools/', 'tools'], ['/', 'public']];
const page = `<!doctype html><script type="importmap">{"imports":{"three":"/vendor/three.module.js"}}</script>
<script>const fail = (e) => fetch('/fail', { method: 'POST', body: String(e.reason?.stack || e.message || e) }); addEventListener('error', fail); addEventListener('unhandledrejection', fail);</script>
<script type="module" src="/tools/icon-art.js"></script>`;
const chrome = process.env.CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((file) => fs.existsSync(file));
if (!chrome) throw new Error('Chrome not found. Set CHROME to its path.');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'icons-'));
let browser;
function finish(code, message) {
  console.log(message);
  clearTimeout(timer);
  server.close();
  server.closeAllConnections();
  browser.once('exit', () => { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); process.exit(code); });
  browser.kill();
}
const server = http.createServer((req, res) => {
  if (req.method === 'POST') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString();
      res.end();
      if (req.url !== '/save') return finish(1, text);
      const images = JSON.parse(text), missing = WEAPON_LIST.filter((kind) => !images[kind]);
      if (missing.length) return finish(1, 'No icon for ' + missing.join(', '));
      for (const kind of WEAPON_LIST) fs.writeFileSync(path.join(root, 'public/icons', kind + '.png'), Buffer.from(images[kind].split(',')[1], 'base64'));
      finish(0, `Rendered ${WEAPON_LIST.length} icons.`);
    });
    return;
  }
  if (req.url === '/') { res.setHeader('Content-Type', 'text/html'); return res.end(page); }
  const [prefix, dir] = mounts.find(([p]) => req.url.startsWith(p)), base = path.join(root, dir), file = path.join(base, req.url.slice(prefix.length));
  fs.readFile(file, (err, data) => {
    if (err || !file.startsWith(base)) { res.statusCode = 404; return res.end(); }
    res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream');
    res.end(data);
  });
});
const timer = setTimeout(() => finish(1, 'Timed out.'), 60000);
server.listen(0, '127.0.0.1', () => {
  browser = spawn(chrome, ['--headless=new', '--no-first-run', '--enable-unsafe-swiftshader', `--user-data-dir=${profile}`, `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
});
