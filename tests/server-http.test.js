// The Rust server over HTTP, from the outside: every route and status it has, and for the
// files a browser loads the exact status, headers and bytes.
// See tests/support/rust-server.js for how the binary is found.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readBuild } from './support/build.js';
import { BOT_TYPES, cleanSetup } from '../shared/setup.js';
import { ROOT, startRustServer, request, connect } from './support/rust-server.js';

const json = (res) => JSON.parse(res.body.toString());
const post = (base, target, body, headers) => request(base, target, { method: 'POST', body, headers });

test('rust server: health, and the banner says what is being played', async (t) => {
  // Named, so the test says the same under `ARENA=stormspire npm test`
  const server = await startRustServer(t, { ARENA: 'showdown' });
  assert.match(server.stdout, /^\n  Inner Karts: showdown CTF\n  Local:   http:\/\/localhost:\d+\n(  LAN:     http:\/\/[\d.]+:\d+\n)?  Teams of 4, bots on, first to 10 captures\n\n$/);
  for (const method of ['GET', 'POST']) {
    const res = await request(server.base, '/health', { method });
    assert.equal(res.status, 200);
    assert.equal(res.body.toString(), 'ok');
  }

  const preset = await startRustServer(t, { PRESET: 'showdown', ARENA: 'stormspire', TEAM_SIZE: '2' });
  assert.match(preset.stdout, /Inner Karts: stormspire CTF\n/);
  assert.match(preset.stdout, /Teams of 2, bots off, first to 20 captures\n/);
});

test('rust server: the super user check answers 204 or 403', async (t) => {
  const server = await startRustServer(t, { SUPER_PASSWORD: 'open sesame' });
  const check = async (body) => (await post(server.base, '/api/super', body)).status;
  assert.equal(await check('{"name":"Super User","password":"open sesame"}'), 204);
  assert.equal(await check('{"name":" superuser ","password":"open sesame"}'), 204);
  assert.equal(await check('{"name":"Super User","password":"super user"}'), 403, 'the default password is replaced');
  assert.equal(await check('{"name":"Ada","password":"open sesame"}'), 403);
  assert.equal(await check('{"password":"open sesame"}'), 403);
  assert.equal(await check('null'), 403);
  assert.equal(await check('{'), 403);
  assert.equal(await check(''), 403);
  assert.equal(await check(JSON.stringify({ name: 'Super User', password: 'open sesame', pad: 'x'.repeat(600) })), 403, 'the body is capped');
  const answer = await post(server.base, '/api/super', '{}');
  assert.equal(answer.body.length, 0);
  assert.equal((await request(server.base, '/api/super')).status, 404, 'only POST is the API');
});

test('rust server: without DEBUG_TOOLS there is no super user, and the page says so', async (t) => {
  // On, unless the server is told otherwise or runs on Render, where everyone plays
  const cases = [
    [{}, true], [{ DEBUG_TOOLS: '1' }, true], [{ DEBUG_TOOLS: '0' }, false], [{ DEBUG_TOOLS: 'yes' }, false],
    [{ RENDER: 'true' }, false], [{ RENDER: 'true', DEBUG_TOOLS: '1' }, true],
  ];
  for (const [env, on] of cases) {
    const server = await startRustServer(t, env);
    const said = JSON.stringify(env);
    const html = (await request(server.base, '/')).body.toString();
    assert.equal(html.startsWith('<!doctype html>\n<html data-debug lang="en"'), on, `the page with ${said}`);
    assert.equal(html.includes('data-debug'), on, `the page with ${said}`);
    const login = await post(server.base, '/api/super', '{"name":"Super User","password":"super user"}');
    assert.equal(login.status, on ? 204 : 404, `the login with ${said}`);
    // Nobody is made the super user by the game either, whatever password they send
    const client = await connect(t, server.ws);
    client.send({ t: 'join', name: 'Ada', login: { name: 'Super User', password: 'super user' } });
    assert.equal((await client.next('welcome')).su, on, `the welcome with ${said}`);
  }
});

test('rust server: rooms are created, looked up and refused over HTTP', async (t) => {
  const server = await startRustServer(t);
  const made = await post(server.base, '/api/rooms', '{"bots":2,"captures":5,"level":"easy","minutes":99}');
  assert.equal(made.status, 201);
  assert.equal(made.headers['content-type'], 'application/json');
  assert.equal(made.headers['cache-control'], 'no-store');
  const room = json(made);
  assert.match(room.code, /^[BCDFGHJKLMNPQRSTVWXZ2-9]{5}$/);
  assert.deepEqual(room.setup, { level: 'easy', pickups: 'all', bots: 2, captures: 5, minutes: 30 });
  assert.deepEqual(Object.keys(room).slice(0, 2), ['code', 'setup']);
  // Asked for as localhost, a link has to name an address other devices can reach
  if ('origin' in room) assert.match(room.origin, new RegExp(`^http://\\d+\\.\\d+\\.\\d+\\.\\d+:${server.port}$`));
  const elsewhere = json(await post(server.base, '/api/rooms', '{}', { Host: 'karts.example.com' }));
  assert.equal('origin' in elsewhere, false, 'a public host needs no other address');
  assert.deepEqual(elsewhere.setup, { level: 'normal', pickups: 'all', bots: 7, captures: 10, minutes: 0 });

  // What the boxes hold and which kinds of bots join are cleaned the way shared/setup.js does
  const setupOf = async (asked) => json(await post(server.base, '/api/rooms', JSON.stringify(asked))).setup;
  for (const asked of [
    { pickups: 'random', minutes: 0 }, { pickups: 'lobs' }, { pickups: 'nonsense' },
    { pickups: 'custom', items: ['rocket', 'mine', 'no such weapon'] }, { pickups: 'custom', items: [] }, { pickups: 'custom' },
    { bots: 4, styles: ['guard', 'runner', 'pilot'] }, { bots: 4, styles: [] }, { bots: 4, styles: Object.keys(BOT_TYPES) }, { bots: 0, styles: ['guard'] },
    { captures: 99, bots: -3, minutes: 4.6, level: 'brutal' },
  ]) assert.deepEqual(await setupOf(asked), cleanSetup(asked), JSON.stringify(asked));
  assert.deepEqual(await setupOf({ pickups: 'custom', items: ['rocket', 'mine'] }), { level: 'normal', pickups: 'custom', items: ['rocket', 'mine'], bots: 7, captures: 10, minutes: 0 });
  assert.deepEqual(await setupOf({ bots: 4, styles: ['guard', 'runner'] }), { level: 'normal', pickups: 'all', bots: 4, captures: 10, minutes: 0, styles: ['runner', 'guard'] });

  for (const code of [room.code, room.code.toLowerCase()]) {
    const found = await request(server.base, `/api/rooms/${code}`);
    assert.equal(found.status, 200);
    assert.equal(found.headers['cache-control'], 'no-store');
    assert.deepEqual({ code: json(found).code, setup: json(found).setup }, { code: room.code, setup: room.setup });
  }

  const missing = await request(server.base, '/api/rooms/NOPE');
  assert.equal(missing.status, 404);
  assert.deepEqual(json(missing), { error: 'This game has ended.' });
  assert.equal(missing.headers['cache-control'], 'no-store');
  assert.equal((await post(server.base, `/api/rooms/${room.code}`, '{}')).status, 404, 'a room is looked up with GET');

  for (const body of ['{', '', 'bots=2']) {
    const bad = await post(server.base, '/api/rooms', body);
    assert.equal(bad.status, 400, JSON.stringify(body));
    assert.deepEqual(json(bad), { error: 'Invalid settings.' });
  }
  for (const body of ['null', '[]', '"hard"', '7']) assert.equal((await post(server.base, '/api/rooms', body)).status, 201, body);

  const wrong = await request(server.base, '/api/rooms');
  assert.equal(wrong.status, 405);
  assert.deepEqual(json(wrong), { error: 'Use POST.' });

  assert.equal((await post(server.base, '/api/rooms', JSON.stringify({ pad: 'x'.repeat(980) }))).status, 201, 'just under the limit');
  await assert.rejects(post(server.base, '/api/rooms', JSON.stringify({ pad: 'x'.repeat(2000) })), 'settings over 1000 characters are dropped unanswered');
  assert.equal((await request(server.base, '/health')).status, 200, 'and the server carries on');
});

test('rust server: the forty-first room is refused', async (t) => {
  const server = await startRustServer(t);
  const codes = new Set();
  for (let i = 0; i < 40; i++) {
    const made = await post(server.base, '/api/rooms', '{}');
    assert.equal(made.status, 201, `room ${i + 1}`);
    codes.add(json(made).code);
  }
  assert.equal(codes.size, 40, 'every room has its own code');
  const full = await post(server.base, '/api/rooms', '{}');
  assert.equal(full.status, 503);
  assert.deepEqual(json(full), { error: 'The server is full. Try again later.' });
});

// What a browser can tell apart: the status, these headers and the bytes
const seen = ({ status, headers, body }) => ({
  status, type: headers['content-type'], cache: headers['cache-control'], etag: headers.etag, body: body.toString('base64'),
});

// What the server has to answer, in the same terms. These are the answers of the Node
// server this one replaced, which browsers and their caches were used to.
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
};
const NOT_FOUND = { status: 404, type: undefined, cache: undefined, etag: undefined, body: Buffer.from('Not found').toString('base64') };
// A file of the repository as it is on disk, with the weak ETag of its bytes
const file = (name) => {
  const data = fs.readFileSync(path.join(ROOT, name));
  const etag = `W/"${crypto.createHash('sha1').update(data).digest('base64url')}"`;
  return { status: 200, type: TYPES[path.extname(name)], cache: 'no-cache', etag, body: data.toString('base64') };
};
const unchanged = (name) => ({ ...file(name), status: 304, body: '' });
// The page is filled in for the build, the arena, the bots and the super user's tools
// (on unless DEBUG_TOOLS or RENDER says otherwise), and has no ETag
const page = (env) => {
  let html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8').replace('data-build=""', `data-build="${readBuild()}"`);
  if (env.DEBUG_TOOLS !== '0') html = html.replace('<html ', '<html data-debug ');
  if (env.ARENA === 'stormspire') html = html.replace('data-arena="showdown"', 'data-arena="stormspire"').replace('Showdown arena', 'Stormspire Isles arena');
  if (env.BOTS === '0') html = html.replace('Bots fill empty slots.', 'Bots are off.');
  return { status: 200, type: TYPES['.html'], cache: 'no-cache', etag: undefined, body: Buffer.from(html).toString('base64') };
};
const THREE = 'node_modules/three/build/three.module.js';
// Each path a browser may ask for, and the file it gets. PAGE is the page, null is "Not found".
const PAGE = Symbol('the page');
const TARGETS = [
  ['/', PAGE], ['/index.html', PAGE], ['/?room=ABCDE', PAGE], ['/%69ndex.html', PAGE], ['/js/../index.html', PAGE],
  ['/style.css', 'public/style.css'], ['/menu.css', 'public/menu.css'], ['/favicon.svg', 'public/favicon.svg'],
  ['/js/main.js', 'public/js/main.js'], ['/js/./main.js', 'public/js/main.js'], ['/js//main.js', 'public/js/main.js'],
  ['/shared/net.js', 'shared/net.js'], ['/shared/physics.js', 'shared/physics.js'], ['/vendor/three.module.js', THREE],
  ['/vendor/three.module.min.js', 'node_modules/three/build/three.module.min.js'], // the one the page imports
  ['/nope.js', null], ['/js', null], ['/js/', null], ['/shared', null], ['/shared/', null], ['/vendor/', null], ['/js/main.js/', null],
  ['/api', null], ['/api/rooms/', null], ['/api/rooms/AB-CD', null],
  // Ways out of the mounted directories, which must all end at "Not found"
  ['/../package.json', null], ['/..%2fpackage.json', null], ['/js/..%2f..%2fpackage.json', null], ['/shared/..%2fpackage.json', null],
  ['/shared/%2e%2e/package.json', null], ['/vendor/..%2f..%2f..%2fpackage.json', null], ['/shared/..%2fpublic/index.html', null],
  // Back inside the same directory by a detour, which is served
  ['/shared/..%2fshared/net.js', 'shared/net.js'], ['/js/..%2fstyle.css', 'public/style.css'],
];

test('rust server: files are sent byte for byte, with the status and headers browsers know', async (t) => {
  for (const env of [{ ARENA: 'showdown' }, { ARENA: 'stormspire', BOTS: '0', DEBUG_TOOLS: '0' }]) {
    const rust = await startRustServer(t, env);
    for (const [target, name] of TARGETS) {
      const expected = name === PAGE ? page(env) : name ? file(name) : NOT_FOUND;
      assert.deepEqual(seen(await request(rust.base, target)), expected, `GET ${target} with ${JSON.stringify(env)}`);
    }
    const html = (await request(rust.base, '/')).body.toString();
    assert.ok(html.includes(`data-build="${readBuild()}"`), 'the page carries the fingerprint of shared/');
    assert.equal(html.includes('data-arena="stormspire"'), env.ARENA === 'stormspire');
    assert.equal(html.includes('Bots are off.'), env.BOTS === '0');
    assert.equal(html.includes('<html data-debug '), env.DEBUG_TOOLS !== '0');

    // The browser asks again with the ETag it has and is told nothing changed
    for (const [target, name] of [['/style.css', 'public/style.css'], ['/shared/net.js', 'shared/net.js'], ['/vendor/three.module.js', THREE]]) {
      const { etag } = (await request(rust.base, target)).headers;
      assert.match(etag, /^W\/"[\w-]{27}"$/);
      for (const sent of [etag, etag.slice(2), '"something else"', `${etag}, "x"`]) {
        const same = sent === etag || sent === etag.slice(2);
        const ours = await request(rust.base, target, { headers: { 'If-None-Match': sent } });
        assert.deepEqual(seen(ours), same ? unchanged(name) : file(name), `GET ${target} If-None-Match: ${sent}`);
        assert.equal(ours.status, same ? 304 : 200);
      }
    }
    const always = await request(rust.base, '/', { headers: { 'If-None-Match': '*' } });
    assert.equal(always.status, 200, 'the page is sent every time');
    assert.equal(always.headers.etag, undefined);

    const head = await request(rust.base, '/style.css', { method: 'HEAD' });
    assert.deepEqual([head.status, head.body.length], [200, 0]);
  }
});

test('rust server: a path that cannot be decoded is a bad request, not a crash', async (t) => {
  const server = await startRustServer(t);
  for (const target of ['/%', '/%zz', '/%ff', '/js/%c3']) assert.equal((await request(server.base, target)).status, 400, target);
  assert.equal((await request(server.base, '/health')).status, 200);
});

test('rust server: it serves from STATIC_DIR wherever it is started', async (t) => {
  const server = await startRustServer(t, { STATIC_DIR: ROOT }, { cwd: '/' });
  const page = await request(server.base, '/');
  assert.equal(page.status, 200);
  assert.ok(page.body.toString().includes(`data-build="${readBuild()}"`));
});

test('rust server: it refuses to start on settings it cannot use, and says why', async (t) => {
  const fails = async (env, options, message) => {
    const server = await startRustServer(t, env, { ...options, expectExit: true });
    const [code] = await server.exited;
    assert.equal(code, 1);
    assert.match(server.stderr, message);
    assert.equal(server.stdout, '', 'no banner for a server that is not listening');
  };
  await fails({ PORT: '70000' }, {}, /PORT must be a whole number from 1 to 65535/);
  await fails({ STATIC_DIR: '/nowhere' }, {}, /Cannot read the game's scripts in \/nowhere\/shared.*STATIC_DIR/);
  await fails({ MANUAL_CLOCK: '1', SEED: 'lucky' }, {}, /SEED must be a whole number/);
});

test('rust server: a taken port is retried, then reported', async (t) => {
  const first = await startRustServer(t);
  const began = Date.now();
  const second = await startRustServer(t, { PORT: first.port }, { expectExit: true });
  const [code] = await second.exited;
  assert.equal(code, 1);
  assert.match(second.stderr, new RegExp(`Port ${first.port} is in use\\. Stop the other server or set PORT\\.`));
  assert.ok(Date.now() - began > 4000, 'it kept trying for five seconds first, as a restart needs');
});
