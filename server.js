// NovaChess server: static files + authoritative online play over WebSocket.
// Every move is validated server-side with chess.js. Clocks, resign, draw
// offers and rematches are all decided here — clients only render state.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Chess } from './vendor/chess.js';
import * as gamedb from './gamedb.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = __dirname;
const port = parseInt(process.argv[2] || process.env.PORT || '8734', 10);

/* ---------------- static files ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};
// Only publish client assets. In particular, never expose data/db.json,
// server source, tests, or local account sessions on a public deployment.
const PUBLIC_ROOT_FILES = new Set(['index.html', 'logo.svg']);
const PUBLIC_DIRS = ['css', 'js', 'vendor', 'pieces'].map((dir) => path.resolve(root, dir) + path.sep);

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';

  // ---------- HTTP API (accounts, profiles, history) ----------
  if (p.startsWith('/api/')) {
    return handleApi(req, res, p).catch((e) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Server error' }));
      console.error('api error:', e);
    });
  }

  const relative = p.replace(/^[/\\]+/, '');
  const file = path.resolve(root, relative);
  const isPublic = PUBLIC_ROOT_FILES.has(relative) || PUBLIC_DIRS.some((dir) => file.startsWith(dir));
  if (!isPublic) { res.writeHead(404); res.end('not found'); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found: ' + p); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
});

async function readBody(req, limit = 2048) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleApi(req, res, pathname) {
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
  const authUser = () => {
    const h = req.headers['authorization'] || '';
    const m = /^Bearer\s+(\S+)$/.exec(h);
    return m ? gamedb.userFromToken(m[1]) : null;
  };

  if (req.method === 'POST' && pathname === '/api/signup') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const r = gamedb.signup(body.username, body.password);
    return send(r.error ? 400 : 200, r);
  }
  if (req.method === 'POST' && pathname === '/api/login') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const r = gamedb.login(body.username, body.password);
    return send(r.error ? 400 : 200, r);
  }
  if (req.method === 'POST' && pathname === '/api/logout') {
    const body = JSON.parse((await readBody(req)) || '{}');
    return send(200, gamedb.logout(body.token));
  }
  if (req.method === 'GET' && pathname === '/api/me') {
    const u = authUser();
    return send(u ? 200 : 401, u ? { user: gamedb.publicUserOf(u) } : { error: 'Not logged in' });
  }
  if (req.method === 'POST' && pathname === '/api/profile/update') {
    const u = authUser();
    if (!u) return send(401, { error: 'Not logged in' });
    // Profile pictures are data URLs up to 400,000 characters.
    const body = JSON.parse((await readBody(req, 500000)) || '{}');
    return send(200, gamedb.updateProfile(u, body));
  }
  if (req.method === 'POST' && pathname === '/api/game/bot') {
    // rate a finished vs-computer game (client-reported; server owns the Elo)
    const u = authUser();
    if (!u) return send(401, { error: 'Not logged in' });
    const body = JSON.parse((await readBody(req)) || '{}');
    const r = gamedb.recordBotGame(u.username, {
      level: body.level,
      playerColor: body.playerColor,
      winner: body.winner === undefined ? null : body.winner,
      moves: Array.isArray(body.moves) ? body.moves.map(String) : [],
      reason: typeof body.reason === 'string' ? body.reason.slice(0, 80) : '',
    });
    return send(r.error ? 400 : 200, r.error ? { error: r.error } : r);
  }
  const prof = /^\/api\/profile\/([A-Za-z0-9_]{1,16})$/.exec(pathname);
  if (req.method === 'GET' && prof) {
    const r = gamedb.profile(prof[1]);
    return send(r ? 200 : 404, r || { error: 'User not found' });
  }
  return send(404, { error: 'Not found' });
}

/* ---------------- game rooms ---------------- */
const ID_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous chars
const rooms = new Map();

function makeId() {
  let id;
  do { id = Array.from(crypto.randomBytes(5)).map((b) => ID_CHARS[b % ID_CHARS.length]).join(''); }
  while (rooms.has(id));
  return id;
}

function parseTc(tc) {
  // "3+2" -> 3 minutes base + 2 seconds increment (base 1..90 min, inc 0..60 s).
  // "15s+0" -> 15 seconds base (used for automated tests; not offered in the UI).
  const sec = /^(\d{1,4})s\+(\d{1,2})$/.exec(String(tc || ''));
  if (sec) {
    const s = parseInt(sec[1], 10);
    if (s < 1 || s > 600) return null;
    return { baseMs: s * 1000, incMs: parseInt(sec[2], 10) * 1000 };
  }
  const m = /^(\d{1,2})\+(\d{1,2})$/.exec(String(tc || ''));
  if (!m) return null;
  const baseMin = parseInt(m[1], 10), incSec = parseInt(m[2], 10);
  if (baseMin < 1 || baseMin > 90 || incSec > 60) return null;
  return { baseMs: baseMin * 60000, incMs: incSec * 1000 };
}

function newRoom(tcStr, colorPref) {
  const tc = parseTc(tcStr);
  if (!tc) return null;
  const creatorColor = colorPref === 'random' ? (crypto.randomBytes(1)[0] < 128 ? 'w' : 'b') : (colorPref === 'b' ? 'b' : 'w');
  const room = {
    id: makeId(),
    creatorColor,
    game: new Chess(),
    tc,
    users: { w: null, b: null },   // usernames of account players (null = guest)
    players: {
      w: { token: crypto.randomUUID(), socket: null },
      b: { token: crypto.randomUUID(), socket: null },
    },
    started: false,
    over: false,
    reason: null,
    winner: null,
    clock: { w: tc.baseMs, b: tc.baseMs },
    lastTick: null,
    drawOfferBy: null,
    rematchBy: new Set(),
    created: Date.now(),
    lastActivity: Date.now(),
  };
  rooms.set(room.id, room);
  return room;
}

function sendTo(room, color, msg) {
  const p = room.players[color];
  if (p && p.socket && p.socket.readyState === 1) p.socket.send(JSON.stringify(msg));
}

function broadcast(room, msg) {
  sendTo(room, 'w', msg);
  sendTo(room, 'b', msg);
}

function opponentConnected(room, color) {
  const opp = room.players[color === 'w' ? 'b' : 'w'];
  return !!(opp && opp.socket && opp.socket.readyState === 1);
}

function startMessage(room, forColor) {
  return {
    t: 'start',
    id: room.id,
    token: room.players[forColor].token, // recipient's own auth token
    color: forColor,
    tc: room.tc.baseMs / 60000 + '+' + room.tc.incMs / 1000,
    white: room.users.w || 'Guest',
    black: room.users.b || 'Guest',
    moves: room.game.history({ verbose: true }).map((m) => m.from + m.to + (m.promotion || '')),
    wms: room.clock.w,
    bms: room.clock.b,
    turn: room.game.turn(),
    over: room.over,
    reason: room.reason,
    winner: room.winner,
    drawOfferBy: room.drawOfferBy === forColor ? null : room.drawOfferBy,
    opponentConnected: opponentConnected(room, forColor),
  };
}

function startGame(room) {
  room.started = true;
  room.over = false;
  room.reason = null;
  room.winner = null;
  room.drawOfferBy = null;
  room.rematchBy.clear();
  room.lastTick = Date.now();
  room.clock = { w: room.tc.baseMs, b: room.tc.baseMs };
  room.game = new Chess();
  sendTo(room, 'w', startMessage(room, 'w'));
  sendTo(room, 'b', startMessage(room, 'b'));
}

function finish(room, reason, winner) {
  if (room.over) return;
  room.over = true;
  room.reason = reason;
  room.winner = winner;
  room.lastTick = null;
  room.drawOfferBy = null;

  // rate the game and store it in history (guest-only games are not recorded)
  let elo = null;
  if (room.started) {
    elo = gamedb.recordFinishedGame({
      white: room.users.w,
      black: room.users.b,
      tc: room.tc.baseMs / 60000 + '+' + room.tc.incMs / 1000,
      moves: room.game.history({ verbose: true }).map((m) => m.from + m.to + (m.promotion || '')),
      result: winner,
      reason,
    });
  }

  // personalized game-over: each side gets its own Elo outcome
  const base = { t: 'gameover', reason, winner };
  sendTo(room, 'w', { ...base, elo: elo ? elo.w : null });
  sendTo(room, 'b', { ...base, elo: elo ? elo.b : null });
  room.lastActivity = Date.now();
}

function handleMove(room, color, { from, to, promotion }) {
  if (!room.started || room.over) return sendTo(room, color, { t: 'error', msg: 'Game is not active.' });
  if (room.game.turn() !== color) return sendTo(room, color, { t: 'error', msg: 'Not your turn.' });
  if (typeof from !== 'string' || typeof to !== 'string' || !/^[a-h][1-8]$/.test(from) || !/^[a-h][1-8]$/.test(to)) {
    return sendTo(room, color, { t: 'error', msg: 'Malformed move.' });
  }
  if (promotion && !['q', 'r', 'b', 'n'].includes(promotion)) {
    return sendTo(room, color, { t: 'error', msg: 'Bad promotion piece.' });
  }
  let move;
  try { move = room.game.move({ from, to, promotion: promotion || undefined }); } catch { move = null; }
  if (!move) return sendTo(room, color, { t: 'error', msg: 'Illegal move.' });

  // clocks: deduct elapsed from the mover, then add the increment
  const now = Date.now();
  if (room.lastTick != null) {
    room.clock[color] = Math.max(0, room.clock[color] - (now - room.lastTick));
  }
  room.clock[color] += room.tc.incMs;
  room.lastTick = now;
  room.drawOfferBy = null; // any move cancels a pending draw offer
  room.lastActivity = now;

  broadcast(room, {
    t: 'move',
    uci: move.from + move.to + (move.promotion || ''),
    from: move.from,
    to: move.to,
    promotion: move.promotion || null,
    san: move.san,
    color,
    wms: room.clock.w,
    bms: room.clock.b,
    turn: room.game.turn(),
  });

  // server-side game-end detection
  if (room.game.isCheckmate()) finish(room, 'checkmate', room.game.turn() === 'w' ? 'b' : 'w');
  else if (room.game.isStalemate()) finish(room, 'stalemate', null);
  else if (room.game.isThreefoldRepetition()) finish(room, 'threefold', null);
  else if (room.game.isInsufficientMaterial()) finish(room, 'insufficient', null);
  else if (room.game.isDrawByFiftyMoves()) finish(room, 'fifty-move', null);
  else if (room.game.isDraw()) finish(room, 'draw', null);
}

/* ---------------- clock ticker + room GC ---------------- */
setInterval(() => {
  const now = Date.now();
  const clockBroadcastDue = (now % 1000) < 500; // ~twice per second
  for (const room of rooms.values()) {
    if (room.started && !room.over && room.lastTick != null) {
      const active = room.game.turn();
      room.clock[active] -= now - room.lastTick;
      room.lastTick = now;
      if (room.clock[active] <= 0) {
        room.clock[active] = 0;
        finish(room, 'timeout', active === 'w' ? 'b' : 'w');
      } else if (clockBroadcastDue) {
        broadcast(room, { t: 'clock', wms: room.clock.w, bms: room.clock.b, turn: active });
      }
    }
    const anyoneConnected = ['w', 'b'].some((c) => room.players[c].socket && room.players[c].socket.readyState === 1);
    if (!anyoneConnected && now - room.lastActivity > 15 * 60000) rooms.delete(room.id);
  }
}, 250);

/* ---------------- websocket handling ---------------- */
const wss = new WebSocketServer({ server });

function attach(room, color, socket) {
  const prev = room.players[color].socket;
  if (prev && prev !== socket && prev.readyState === 1) prev.close();
  room.players[color].socket = socket;
  room.users[color] = socket.user || null; // null = guest
  room.lastActivity = Date.now();
}

wss.on('connection', (socket) => {
  socket.isAlive = true;
  socket.room = null;
  socket.color = null;
  socket.on('pong', () => { socket.isAlive = true; });

  socket.on('close', () => {
    const room = socket.room;
    if (!room) return;
    for (const c of ['w', 'b']) {
      if (room.players[c].socket === socket) {
        room.players[c].socket = null;
        room.lastActivity = Date.now();
        if (!room.over) sendTo(room, c === 'w' ? 'b' : 'w', { t: 'peer-left' });
      }
    }
  });

  socket.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    const send = (m) => { if (socket.readyState === 1) socket.send(JSON.stringify(m)); };
    const validToken = () => socket.room && msg.token === socket.room.players[socket.color]?.token;

    switch (msg.t) {
      case 'create': {
        const room = newRoom(msg.tc, msg.color);
        if (!room) return send({ t: 'error', msg: 'Bad time control.' });
        socket.user = msg.auth ? (gamedb.userFromToken(msg.auth)?.username || null) : null;
        const color = room.creatorColor;
        socket.room = room;
        socket.color = color;
        attach(room, color, socket);
        return send({ t: 'created', id: room.id, token: room.players[color].token, color, tc: room.tc.baseMs / 60000 + '+' + room.tc.incMs / 1000 });
      }
      case 'join': {
        const room = rooms.get(String(msg.id || '').toUpperCase());
        if (!room) return send({ t: 'error', msg: 'Game not found. Check the code/link.' });
        const connected = ['w', 'b'].filter((c) => room.players[c].socket && room.players[c].socket.readyState === 1);
        const free = ['w', 'b'].find((c) => !connected.includes(c));
        if (!free) return send({ t: 'error', msg: 'This game already has two players.' });
        socket.user = msg.auth ? (gamedb.userFromToken(msg.auth)?.username || null) : null;
        socket.room = room;
        socket.color = free;
        attach(room, free, socket);
        send(startMessage(room, free));
        if (!room.started) {
          startGame(room);
        } else {
          sendTo(room, free === 'w' ? 'b' : 'w', { t: 'peer-back' });
        }
        return;
      }
      case 'rejoin': {
        const room = rooms.get(String(msg.id || '').toUpperCase());
        if (!room) return send({ t: 'error', msg: 'Game not found.' });
        const color = ['w', 'b'].find((c) => room.players[c].token === msg.token);
        if (!color) return send({ t: 'error', msg: 'Invalid session.' });
        socket.user = msg.auth ? (gamedb.userFromToken(msg.auth)?.username || null) : null;
        socket.room = room;
        socket.color = color;
        attach(room, color, socket);
        send(startMessage(room, color));
        if (!room.over) sendTo(room, color === 'w' ? 'b' : 'w', { t: 'peer-back' });
        return;
      }
      case 'move': {
        if (!socket.room || !validToken()) return send({ t: 'error', msg: 'Not in a game.' });
        return handleMove(socket.room, socket.color, msg);
      }
      case 'resign': {
        if (!socket.room || !validToken()) return send({ t: 'error', msg: 'Invalid session.' });
        const room = socket.room;
        if (!room.started || room.over) return send({ t: 'error', msg: 'Cannot resign now.' });
        return finish(room, 'resign', socket.color === 'w' ? 'b' : 'w');
      }
      case 'abandon': {
        // player left to start a new game: the running game is lost by abandonment
        if (!socket.room || !validToken()) return send({ t: 'error', msg: 'Invalid session.' });
        const room = socket.room;
        if (!room.started || room.over) return; // nothing to abandon
        return finish(room, 'abandon', socket.color === 'w' ? 'b' : 'w');
      }
      case 'draw-offer': {
        if (!socket.room || !validToken()) return send({ t: 'error', msg: 'Invalid session.' });
        const room = socket.room;
        if (!room.started || room.over) return send({ t: 'error', msg: 'Cannot offer a draw now.' });
        if (room.drawOfferBy && room.drawOfferBy !== socket.color) return finish(room, 'draw-agreed', null);
        room.drawOfferBy = socket.color;
        sendTo(room, socket.color === 'w' ? 'b' : 'w', { t: 'draw-offer', by: socket.color });
        sendTo(room, socket.color, { t: 'draw-pending' });
        return;
      }
      case 'draw-accept': {
        if (!socket.room || !validToken()) return send({ t: 'error', msg: 'Invalid session.' });
        const room = socket.room;
        if (!room.drawOfferBy || room.drawOfferBy === socket.color) return send({ t: 'error', msg: 'No draw to accept.' });
        return finish(room, 'draw-agreed', null);
      }
      case 'draw-decline': {
        if (!socket.room || !validToken()) return send({ t: 'error', msg: 'Invalid session.' });
        const room = socket.room;
        if (!room.drawOfferBy) return send({ t: 'error', msg: 'No draw offer.' });
        room.drawOfferBy = null;
        sendTo(room, socket.color === 'w' ? 'b' : 'w', { t: 'draw-declined' });
        return;
      }
      case 'rematch': {
        if (!socket.room || !validToken()) return send({ t: 'error', msg: 'Invalid session.' });
        const room = socket.room;
        if (!room.over) return send({ t: 'error', msg: 'Game still running.' });
        const opp = socket.color === 'w' ? 'b' : 'w';
        if (!opponentConnected(room, socket.color)) return send({ t: 'error', msg: 'Opponent is not connected.' });
        room.rematchBy.add(socket.color);
        if (room.rematchBy.has(opp)) {
          // swap colors (and account identities) for the rematch
          const pw = room.players.w;
          room.players.w = room.players.b;
          room.players.b = pw;
          const uw = room.users.w;
          room.users.w = room.users.b;
          room.users.b = uw;
          for (const c of ['w', 'b']) if (room.players[c].socket) room.players[c].socket.color = c;
          startGame(room);
        } else {
          sendTo(room, opp, { t: 'rematch-offer', by: socket.color });
          sendTo(room, socket.color, { t: 'rematch-pending' });
        }
        return;
      }
      case 'leave': {
        const room = socket.room;
        if (!room) return;
        for (const c of ['w', 'b']) if (room.players[c].socket === socket) room.players[c].socket = null;
        socket.room = null;
        socket.color = null;
        return;
      }
      case 'ping': return send({ t: 'pong' });
      default: return send({ t: 'error', msg: 'Unknown message.' });
    }
  });
});

// heartbeat: drop dead connections
setInterval(() => {
  for (const client of wss.clients) {
    if (client.isAlive === false) { client.terminate(); continue; }
    client.isAlive = false;
    try { client.ping(); } catch { /* ignore */ }
  }
}, 15000);

server.listen(port, () => console.log(`NovaChess server: http://localhost:${port}`));
