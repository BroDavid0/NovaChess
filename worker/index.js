import { Chess } from '../vendor/chess.js';
import * as db from './db.js';

const ID_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };

function parseTc(tc) {
  const sec = /^(\d{1,4})s\+(\d{1,2})$/.exec(String(tc || ''));
  if (sec) {
    const seconds = parseInt(sec[1], 10);
    const increment = parseInt(sec[2], 10);
    if (seconds < 1 || seconds > 600 || increment > 60) return null;
    return { baseMs: seconds * 1000, incMs: increment * 1000 };
  }
  const match = /^(\d{1,2})\+(\d{1,2})$/.exec(String(tc || ''));
  if (!match) return null;
  const baseMin = parseInt(match[1], 10);
  const incSec = parseInt(match[2], 10);
  if (baseMin < 1 || baseMin > 90 || incSec > 60) return null;
  return { baseMs: baseMin * 60000, incMs: incSec * 1000 };
}

function movesOf(game) {
  return game.history({ verbose: true }).map((m) => m.from + m.to + (m.promotion || ''));
}

function serializeRoom(room) {
  return {
    id: room.id,
    creatorColor: room.creatorColor,
    tc: room.tc,
    users: room.users,
    players: {
      w: { token: room.players.w.token },
      b: { token: room.players.b.token },
    },
    started: room.started,
    over: room.over,
    reason: room.reason,
    winner: room.winner,
    clock: room.clock,
    lastTick: room.lastTick,
    drawOfferBy: room.drawOfferBy,
    rematchBy: Array.from(room.rematchBy),
    presence: room.presence,
    created: room.created,
    lastActivity: room.lastActivity,
    moves: movesOf(room.game),
  };
}

function deserializeRoom(data) {
  const room = {
    ...data,
    players: {
      w: { token: data.players.w.token },
      b: { token: data.players.b.token },
    },
    rematchBy: new Set(data.rematchBy || []),
    presence: data.presence || { w: false, b: false },
  };
  room.game = new Chess();
  for (const uci of data.moves || []) {
    try {
      room.game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
    } catch {
      break;
    }
  }
  return room;
}

function randomId(existing) {
  let id;
  do {
    const bytes = new Uint8Array(5);
    crypto.getRandomValues(bytes);
    id = Array.from(bytes, (b) => ID_CHARS[b % ID_CHARS.length]).join('');
  } while (existing[id]);
  return id;
}

export class NovaChessServer {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.ready = this.init();
  }

  async init() {
    const stored = await this.ctx.storage.kv.get('db');
    this.db = stored || db.emptyDb();
    if (!this.db.users) this.db.users = {};
    if (!this.db.games) this.db.games = {};
    if (!this.db.sessions) this.db.sessions = {};
    this.rooms = {};
    const entries = await this.ctx.storage.kv.list({ prefix: 'room:' });
    for (const [, value] of entries) {
      const room = deserializeRoom(value);
      this.rooms[room.id] = room;
    }
    await this.scheduleAlarm();
  }

  async saveDb() {
    await this.ctx.storage.kv.put('db', this.db);
  }

  async saveRoom(room) {
    await this.ctx.storage.kv.put('room:' + room.id, serializeRoom(room));
  }

  async scheduleAlarm() {
    const active = Object.values(this.rooms).some((room) => room.started && !room.over);
    await this.ctx.storage.setAlarm(Date.now() + (active ? 250 : 60000));
  }

  async fetch(request) {
    await this.ready;
    const url = new URL(request.url);
    if ((request.headers.get('Upgrade') || '').toLowerCase() === 'websocket') return this.openSocket();
    if (url.pathname.startsWith('/api/')) return this.handleApi(request, url);
    return new Response('Not found', { status: 404 });
  }

  openSocket() {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ roomId: null, color: null, token: null, user: null });
    return new Response(null, { status: 101, webSocket: client });
  }

  async jsonBody(request) {
    const text = await request.text();
    if (text.length > 500000) throw new Error('Body too large');
    return text ? JSON.parse(text) : {};
  }

  async handleApi(request, url) {
    const send = (status, value) => new Response(JSON.stringify(value), { status, headers: JSON_HEADERS });
    const authUser = () => {
      const match = /^Bearer\s+(\S+)$/.exec(request.headers.get('authorization') || '');
      return match ? db.userFromToken(this.db, match[1]) : null;
    };
    try {
      if (request.method === 'GET' && url.pathname === '/api/health') return send(200, { ok: true });
      if (request.method === 'POST' && url.pathname === '/api/signup') {
        const body = await this.jsonBody(request);
        const result = await db.signup(this.db, body.username, body.password);
        if (result.error) return send(400, result);
        await this.saveDb();
        return send(200, result);
      }
      if (request.method === 'POST' && url.pathname === '/api/login') {
        const body = await this.jsonBody(request);
        const result = await db.login(this.db, body.username, body.password);
        if (result.error) return send(400, result);
        await this.saveDb();
        return send(200, result);
      }
      if (request.method === 'POST' && url.pathname === '/api/logout') {
        const body = await this.jsonBody(request);
        const result = db.logout(this.db, body.token);
        await this.saveDb();
        return send(200, result);
      }
      if (request.method === 'GET' && url.pathname === '/api/me') {
        const user = authUser();
        return user ? send(200, { user: db.publicUser(user) }) : send(401, { error: 'Not logged in' });
      }
      if (request.method === 'POST' && url.pathname === '/api/profile/update') {
        const user = authUser();
        if (!user) return send(401, { error: 'Not logged in' });
        const body = await this.jsonBody(request);
        const result = db.updateProfile(this.db, user, body);
        await this.saveDb();
        return send(200, result);
      }
      if (request.method === 'POST' && url.pathname === '/api/game/bot') {
        const user = authUser();
        if (!user) return send(401, { error: 'Not logged in' });
        const body = await this.jsonBody(request);
        const result = db.recordBotGame(this.db, user.username, {
          level: body.level,
          playerColor: body.playerColor,
          winner: body.winner === undefined ? null : body.winner,
          moves: Array.isArray(body.moves) ? body.moves.map(String) : [],
          reason: typeof body.reason === 'string' ? body.reason.slice(0, 80) : '',
        });
        if (result.error) return send(400, result);
        await this.saveDb();
        return send(200, result);
      }
      const profileMatch = /^\/api\/profile\/([A-Za-z0-9_]{1,16})$/.exec(url.pathname);
      if (request.method === 'GET' && profileMatch) {
        const result = db.profile(this.db, profileMatch[1]);
        return result ? send(200, result) : send(404, { error: 'User not found' });
      }
      return send(404, { error: 'Not found' });
    } catch (error) {
      return send(400, { error: error.message === 'Body too large' ? 'Request too large' : 'Invalid request' });
    }
  }

  attachment(ws) {
    return ws.deserializeAttachment() || {};
  }

  setAttachment(ws, value) {
    ws.serializeAttachment(value);
  }

  sendSocket(ws, message) {
    try { ws.send(JSON.stringify(message)); } catch { /* socket already closed */ }
  }

  sendTo(room, color, message) {
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = this.attachment(ws);
      if (attachment.roomId === room.id && attachment.color === color && !attachment.replaced && ws.readyState === 1) {
        this.sendSocket(ws, message);
      }
    }
  }

  broadcast(room, message) {
    this.sendTo(room, 'w', message);
    this.sendTo(room, 'b', message);
  }

  connectedColors(roomId) {
    const colors = [];
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = this.attachment(ws);
      if (attachment.roomId === roomId && !attachment.replaced && ws.readyState === 1 && (attachment.color === 'w' || attachment.color === 'b')) {
        colors.push(attachment.color);
      }
    }
    return colors;
  }

  opponentConnected(room, color) {
    return this.connectedColors(room.id).includes(color === 'w' ? 'b' : 'w');
  }

  async attach(ws, room, color, username) {
    for (const other of this.ctx.getWebSockets()) {
      if (other === ws) continue;
      const old = this.attachment(other);
      if (old.roomId === room.id && old.color === color) {
        this.setAttachment(other, { ...old, replaced: true });
        try { other.close(1000, 'Replaced'); } catch { /* ignore */ }
      }
    }
    room.users[color] = username || null;
    room.presence[color] = true;
    room.lastActivity = Date.now();
    this.setAttachment(ws, { roomId: room.id, color, token: room.players[color].token, user: username || null });
    await this.saveRoom(room);
  }

  startMessage(room, forColor) {
    return {
      t: 'start',
      id: room.id,
      token: room.players[forColor].token,
      color: forColor,
      tc: room.tc.baseMs / 60000 + '+' + room.tc.incMs / 1000,
      white: room.users.w || 'Guest',
      black: room.users.b || 'Guest',
      moves: movesOf(room.game),
      wms: room.clock.w,
      bms: room.clock.b,
      turn: room.game.turn(),
      over: room.over,
      reason: room.reason,
      winner: room.winner,
      drawOfferBy: room.drawOfferBy === forColor ? null : room.drawOfferBy,
      opponentConnected: this.opponentConnected(room, forColor),
    };
  }

  newRoom(tcString, colorPreference) {
    const tc = parseTc(tcString);
    if (!tc) return null;
    const creatorColor = colorPreference === 'random'
      ? (crypto.getRandomValues(new Uint8Array(1))[0] < 128 ? 'w' : 'b')
      : (colorPreference === 'b' ? 'b' : 'w');
    const room = {
      id: randomId(this.rooms),
      creatorColor,
      game: new Chess(),
      tc,
      users: { w: null, b: null },
      players: { w: { token: crypto.randomUUID() }, b: { token: crypto.randomUUID() } },
      started: false,
      over: false,
      reason: null,
      winner: null,
      clock: { w: tc.baseMs, b: tc.baseMs },
      lastTick: null,
      drawOfferBy: null,
      rematchBy: new Set(),
      presence: { w: false, b: false },
      created: Date.now(),
      lastActivity: Date.now(),
    };
    this.rooms[room.id] = room;
    return room;
  }

  startGame(room) {
    room.started = true;
    room.over = false;
    room.reason = null;
    room.winner = null;
    room.drawOfferBy = null;
    room.rematchBy.clear();
    room.lastTick = Date.now();
    room.clock = { w: room.tc.baseMs, b: room.tc.baseMs };
    room.game = new Chess();
    this.sendTo(room, 'w', this.startMessage(room, 'w'));
    this.sendTo(room, 'b', this.startMessage(room, 'b'));
  }

  async finish(room, reason, winner) {
    if (room.over) return;
    room.over = true;
    room.reason = reason;
    room.winner = winner;
    room.lastTick = null;
    room.drawOfferBy = null;
    let elo = null;
    if (room.started) {
      elo = db.recordFinishedGame(this.db, {
        white: room.users.w,
        black: room.users.b,
        tc: room.tc.baseMs / 60000 + '+' + room.tc.incMs / 1000,
        moves: movesOf(room.game),
        result: winner,
        reason,
      });
      if (elo) await this.saveDb();
    }
    const base = { t: 'gameover', reason, winner };
    this.sendTo(room, 'w', { ...base, elo: elo ? elo.w : null });
    this.sendTo(room, 'b', { ...base, elo: elo ? elo.b : null });
    room.lastActivity = Date.now();
    await this.saveRoom(room);
    await this.scheduleAlarm();
  }

  async handleMove(room, color, message) {
    if (!room.started || room.over) return this.sendTo(room, color, { t: 'error', msg: 'Game is not active.' });
    if (room.game.turn() !== color) return this.sendTo(room, color, { t: 'error', msg: 'Not your turn.' });
    const { from, to, promotion } = message;
    if (typeof from !== 'string' || typeof to !== 'string' || !/^[a-h][1-8]$/.test(from) || !/^[a-h][1-8]$/.test(to)) {
      return this.sendTo(room, color, { t: 'error', msg: 'Malformed move.' });
    }
    if (promotion && !['q', 'r', 'b', 'n'].includes(promotion)) return this.sendTo(room, color, { t: 'error', msg: 'Bad promotion piece.' });
    let move;
    try { move = room.game.move({ from, to, promotion: promotion || undefined }); } catch { move = null; }
    if (!move) return this.sendTo(room, color, { t: 'error', msg: 'Illegal move.' });

    const now = Date.now();
    if (room.lastTick != null) room.clock[color] = Math.max(0, room.clock[color] - (now - room.lastTick));
    room.clock[color] += room.tc.incMs;
    room.lastTick = now;
    room.drawOfferBy = null;
    room.lastActivity = now;
    this.broadcast(room, {
      t: 'move', uci: move.from + move.to + (move.promotion || ''), from: move.from, to: move.to,
      promotion: move.promotion || null, san: move.san, color, wms: room.clock.w, bms: room.clock.b, turn: room.game.turn(),
    });

    if (room.game.isCheckmate()) await this.finish(room, 'checkmate', room.game.turn() === 'w' ? 'b' : 'w');
    else if (room.game.isStalemate()) await this.finish(room, 'stalemate', null);
    else if (room.game.isThreefoldRepetition()) await this.finish(room, 'threefold', null);
    else if (room.game.isInsufficientMaterial()) await this.finish(room, 'insufficient', null);
    else if (room.game.isDrawByFiftyMoves()) await this.finish(room, 'fifty-move', null);
    else if (room.game.isDraw()) await this.finish(room, 'draw', null);
    else {
      await this.saveRoom(room);
      await this.scheduleAlarm();
    }
  }

  async webSocketMessage(ws, raw) {
    await this.ready;
    let message;
    try { message = JSON.parse(String(raw)); } catch { return; }
    const attachment = this.attachment(ws);
    const room = attachment.roomId ? this.rooms[attachment.roomId] : null;
    const send = (value) => this.sendSocket(ws, value);
    const validToken = () => room && message.token === room.players[attachment.color]?.token;

    switch (message.t) {
      case 'create': {
        const created = this.newRoom(message.tc, message.color);
        if (!created) return send({ t: 'error', msg: 'Bad time control.' });
        const username = message.auth ? db.userFromToken(this.db, message.auth)?.username || null : null;
        const color = created.creatorColor;
        await this.attach(ws, created, color, username);
        await this.scheduleAlarm();
        return send({ t: 'created', id: created.id, token: created.players[color].token, color, tc: created.tc.baseMs / 60000 + '+' + created.tc.incMs / 1000 });
      }
      case 'join': {
        const joined = this.rooms[String(message.id || '').toUpperCase()];
        if (!joined) return send({ t: 'error', msg: 'Game not found. Check the code/link.' });
        const connected = this.connectedColors(joined.id);
        const free = ['w', 'b'].find((color) => !connected.includes(color));
        if (!free) return send({ t: 'error', msg: 'This game already has two players.' });
        const username = message.auth ? db.userFromToken(this.db, message.auth)?.username || null : null;
        await this.attach(ws, joined, free, username);
        if (!joined.started) {
          this.startGame(joined);
          await this.saveRoom(joined);
          await this.scheduleAlarm();
        } else {
          send(this.startMessage(joined, free));
          this.sendTo(joined, free === 'w' ? 'b' : 'w', { t: 'peer-back' });
        }
        return;
      }
      case 'rejoin': {
        const rejoined = this.rooms[String(message.id || '').toUpperCase()];
        if (!rejoined) return send({ t: 'error', msg: 'Game not found.' });
        const color = ['w', 'b'].find((c) => rejoined.players[c].token === message.token);
        if (!color) return send({ t: 'error', msg: 'Invalid session.' });
        const username = message.auth ? db.userFromToken(this.db, message.auth)?.username || null : null;
        await this.attach(ws, rejoined, color, username);
        send(this.startMessage(rejoined, color));
        if (!rejoined.over) this.sendTo(rejoined, color === 'w' ? 'b' : 'w', { t: 'peer-back' });
        return;
      }
      case 'move': {
        if (!room || !validToken()) return send({ t: 'error', msg: 'Not in a game.' });
        return this.handleMove(room, attachment.color, message);
      }
      case 'resign': {
        if (!room || !validToken()) return send({ t: 'error', msg: 'Invalid session.' });
        if (!room.started || room.over) return send({ t: 'error', msg: 'Cannot resign now.' });
        return this.finish(room, 'resign', attachment.color === 'w' ? 'b' : 'w');
      }
      case 'abandon': {
        if (!room || !validToken()) return send({ t: 'error', msg: 'Invalid session.' });
        if (!room.started || room.over) return;
        return this.finish(room, 'abandon', attachment.color === 'w' ? 'b' : 'w');
      }
      case 'draw-offer': {
        if (!room || !validToken()) return send({ t: 'error', msg: 'Invalid session.' });
        if (!room.started || room.over) return send({ t: 'error', msg: 'Cannot offer a draw now.' });
        if (room.drawOfferBy && room.drawOfferBy !== attachment.color) return this.finish(room, 'draw-agreed', null);
        room.drawOfferBy = attachment.color;
        this.sendTo(room, attachment.color === 'w' ? 'b' : 'w', { t: 'draw-offer', by: attachment.color });
        this.sendTo(room, attachment.color, { t: 'draw-pending' });
        await this.saveRoom(room);
        return;
      }
      case 'draw-accept': {
        if (!room || !validToken()) return send({ t: 'error', msg: 'Invalid session.' });
        if (!room.drawOfferBy || room.drawOfferBy === attachment.color) return send({ t: 'error', msg: 'No draw to accept.' });
        return this.finish(room, 'draw-agreed', null);
      }
      case 'draw-decline': {
        if (!room || !validToken()) return send({ t: 'error', msg: 'Invalid session.' });
        if (!room.drawOfferBy) return send({ t: 'error', msg: 'No draw offer.' });
        room.drawOfferBy = null;
        this.sendTo(room, attachment.color === 'w' ? 'b' : 'w', { t: 'draw-declined' });
        await this.saveRoom(room);
        return;
      }
      case 'rematch': {
        if (!room || !validToken()) return send({ t: 'error', msg: 'Invalid session.' });
        if (!room.over) return send({ t: 'error', msg: 'Game still running.' });
        const opponent = attachment.color === 'w' ? 'b' : 'w';
        if (!this.opponentConnected(room, attachment.color)) return send({ t: 'error', msg: 'Opponent is not connected.' });
        room.rematchBy.add(attachment.color);
        if (room.rematchBy.has(opponent)) {
          const whitePlayer = room.players.w;
          room.players.w = room.players.b;
          room.players.b = whitePlayer;
          const whiteUser = room.users.w;
          room.users.w = room.users.b;
          room.users.b = whiteUser;
          room.presence = { w: room.presence.b, b: room.presence.w };
          for (const socket of this.ctx.getWebSockets()) {
            const current = this.attachment(socket);
            if (current.roomId !== room.id || current.replaced) continue;
            const newColor = current.color === 'w' ? 'b' : 'w';
            this.setAttachment(socket, { ...current, color: newColor, token: room.players[newColor].token, user: room.users[newColor] });
          }
          this.startGame(room);
          await this.saveRoom(room);
          await this.scheduleAlarm();
        } else {
          this.sendTo(room, opponent, { t: 'rematch-offer', by: attachment.color });
          this.sendTo(room, attachment.color, { t: 'rematch-pending' });
          await this.saveRoom(room);
        }
        return;
      }
      case 'leave': {
        if (room && room.presence[attachment.color]) {
          room.presence[attachment.color] = false;
          if (!room.over) this.sendTo(room, attachment.color === 'w' ? 'b' : 'w', { t: 'peer-left' });
          await this.saveRoom(room);
        }
        this.setAttachment(ws, { roomId: null, color: null, token: null, user: null });
        return;
      }
      case 'ping': return send({ t: 'pong' });
      default: return send({ t: 'error', msg: 'Unknown message.' });
    }
  }

  async webSocketClose(ws) {
    await this.ready;
    const attachment = this.attachment(ws);
    if (attachment.replaced || !attachment.roomId) return;
    const room = this.rooms[attachment.roomId];
    if (!room || !room.presence[attachment.color]) return;
    room.presence[attachment.color] = false;
    room.lastActivity = Date.now();
    if (!room.over) this.sendTo(room, attachment.color === 'w' ? 'b' : 'w', { t: 'peer-left' });
    await this.saveRoom(room);
  }

  async alarm() {
    await this.ready;
    const now = Date.now();
    for (const room of Object.values(this.rooms)) {
      if (room.started && !room.over && room.lastTick != null) {
        const activeColor = room.game.turn();
        room.clock[activeColor] -= now - room.lastTick;
        room.lastTick = now;
        if (room.clock[activeColor] <= 0) {
          room.clock[activeColor] = 0;
          await this.finish(room, 'timeout', activeColor === 'w' ? 'b' : 'w');
        } else {
          this.broadcast(room, { t: 'clock', wms: room.clock.w, bms: room.clock.b, turn: activeColor });
          await this.saveRoom(room);
        }
      }
      const connected = this.connectedColors(room.id);
      for (const color of ['w', 'b']) {
        if (room.presence[color] && !connected.includes(color)) {
          room.presence[color] = false;
          if (!room.over) this.sendTo(room, color === 'w' ? 'b' : 'w', { t: 'peer-left' });
          await this.saveRoom(room);
        }
      }
      if (connected.length === 0 && now - room.lastActivity > 15 * 60000 && (!room.started || room.over)) {
        delete this.rooms[room.id];
        await this.ctx.storage.kv.delete('room:' + room.id);
      }
    }
    await this.scheduleAlarm();
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const isSocket = (request.headers.get('Upgrade') || '').toLowerCase() === 'websocket';
    if (url.pathname.startsWith('/api/') || isSocket) {
      const id = env.NOVA_SERVER.idFromName('novachess');
      return env.NOVA_SERVER.get(id).fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};
