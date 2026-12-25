// A table to play at: the Rust server on its manual clock, with browsers around it.
//
// The tests that guard against jitter and phantom shots run the browser's own classes
// (Prediction, Shots, ServerClock, Track) against the real server. For the same result on
// every run they must decide what the server hears, in which order, and when time moves.
// The server's test protocol gives them that (server/src/control.rs):
//
//   seat.send(message)   keeps the message until the next step
//   table.step(n)        hands the server everything kept, in the order it was sent, runs
//                        n ticks, and returns when every socket has read all the server
//                        sent it. `seat.inbox` then holds that, oldest first.
//   table.lab(...ops)    sets the match up or reads what the server holds, for what a
//                        browser cannot do or see: put a kart somewhere, hand out a weapon.
//
// Time on the server is `table.now`, in ms. It starts at EPOCH and moves only by steps, so
// a test keeps its own clock beside it and models the connection itself: it decides when
// a message "arrives" by when it calls seat.send or reads seat.inbox.
import { once } from 'node:events';
import WebSocket from 'ws';
import { startRustServer } from './rust-server.js';

export const EPOCH = 1_700_000_000_000; // MANUAL_EPOCH_MS in server/src/clock.rs
const ANSWER_MS = 10000; // the server answers in well under a millisecond
const ANSWERS = new Set(['stepped', 'lab', 'error']); // from the server itself, not from a match

// One WebSocket. Messages of the match collect in `inbox`. The server's own answers go to
// whoever waits for one.
class Socket {
  constructor(ws, label) {
    Object.assign(this, { ws, label, inbox: [], waiting: null, closed: null });
    ws.on('message', (data) => {
      const m = JSON.parse(data);
      if (!ANSWERS.has(m.t)) return this.inbox.push(m);
      const waiting = this.waiting;
      this.waiting = null;
      if (!waiting) throw new Error(`${label} got "${m.t}" without asking`);
      clearTimeout(waiting.timer);
      if (m.t === 'error') waiting.reject(new Error(`the server refused: ${m.why}`));
      else waiting.resolve(m);
    });
    ws.on('close', (code) => {
      this.closed = code;
      if (!this.waiting) return;
      clearTimeout(this.waiting.timer);
      this.waiting.reject(new Error(`${label}: the socket closed (${code}) while waiting for the server`));
      this.waiting = null;
    });
    ws.on('error', () => {});
  }

  // The server's next answer to this socket. Never hangs.
  answer(what) {
    if (this.closed !== null) return Promise.reject(new Error(`${this.label}: the socket is closed (${this.closed})`));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting = null; reject(new Error(`${this.label}: no answer to ${what} within ${ANSWER_MS} ms`)); }, ANSWER_MS);
      this.waiting = { resolve, reject, timer };
    });
  }

  // Everything received so far, or only the messages of one type, taken out of the inbox.
  take(type) {
    if (!type) return this.inbox.splice(0);
    const taken = this.inbox.filter((m) => m.t === type);
    this.inbox = this.inbox.filter((m) => m.t !== type);
    return taken;
  }
}

class Table {
  constructor(server) {
    Object.assign(this, { server, control: null, sockets: [], kept: [], now: EPOCH });
  }

  async open(t, label) {
    const ws = new WebSocket(this.server.ws);
    t.after(() => ws.terminate());
    const socket = new Socket(ws, label);
    await Promise.race([once(ws, 'open'), once(ws, 'close').then(() => { throw new Error(`${label}: the socket closed before it opened`); })]);
    // Its number on the server, for messages sent in its name
    ws.send('{"t":"step","n":0}');
    socket.conn = (await socket.answer('its first step')).conn;
    socket.send = (message) => this.kept.push([socket.conn, typeof message === 'string' ? message : JSON.stringify(message)]);
    this.sockets.push(socket);
    return socket;
  }

  // A driver: a socket that has joined, with its id and what the server told it on the way
  // in still in the inbox (welcome, look, respawn, roster).
  async join(t, name, team, more = {}) {
    const seat = await this.open(t, name);
    seat.send({ t: 'join', name, team, ...more });
    await this.step(0);
    const welcome = seat.inbox.find((m) => m.t === 'welcome');
    if (!welcome?.id) throw new Error(`${name} was not let in: ${JSON.stringify(seat.inbox)}`);
    return Object.assign(seat, { id: welcome.id, team: welcome.team, welcome });
  }

  // Someone who only watches.
  async watch(t, label = 'watcher') {
    const seat = await this.open(t, label);
    seat.send({ t: 'spectate' });
    await this.step(0);
    return seat;
  }

  // Hands over what the seats have sent, then moves time by n ticks. Zero ticks only
  // delivers, and waits for the answers.
  async step(n = 1) {
    const answers = this.sockets.map((s) => s.answer(`a step of ${n}`));
    this.control.ws.send(JSON.stringify({ t: 'step', n, first: this.kept.splice(0), all: true }));
    const [stepped] = await Promise.all(answers);
    this.now = stepped.now;
  }

  // Runs operations in the match, after everything sent so far. Returns one result each.
  async lab(...ops) {
    if (this.kept.length) await this.step(0);
    const answer = this.control.answer('the lab');
    this.control.ws.send(JSON.stringify({ t: 'lab', ops }));
    return (await answer).r;
  }

  // What the server holds of a driver: { alive, hp, weapon, pickupId, gives, kart }.
  async driver(seat) {
    return (await this.lab({ op: 'driver', id: seat.id }))[0];
  }
}

// Starts a server for one test and sits down at it. `env` is the server's environment:
// BOTS, COUNTDOWN_SECONDS and so on. The seed makes every run roll the same dice.
export async function openTable(t, env = {}, seed = 1) {
  const server = await startRustServer(t, { MANUAL_CLOCK: '1', SEED: String(seed), ...env });
  const table = new Table(server);
  table.control = await table.open(t, 'the control socket');
  return table;
}

