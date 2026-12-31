// NovaChess accounts: persistent JSON store, password hashing (scrypt),
// session tokens, Elo rating and game history. No external dependencies.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

export const START_RATING = 1200;
export const K_RATED = 32;    // both players have accounts
export const K_VS_GUEST = 16;  // only one player has an account; guest assumed 1200
export const AVATAR_COLORS = ['violet', 'green', 'red', 'blue', 'orange', 'pink', 'gray', 'teal'];

let db = null;

/* ---------------- persistence ---------------- */
function load() {
  try {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch {
    db = { users: {}, games: {}, sessions: {} };
  }
  if (!db.users) db.users = {};
  if (!db.games) db.games = {};
  if (!db.sessions) db.sessions = {};
}

function save() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 1));
    fs.renameSync(tmp, DB_FILE);
  } catch (e) {
    console.error('db save failed:', e.message);
  }
}

load();

/* ---------------- users & sessions ---------------- */
export function validUsername(name) {
  return /^[A-Za-z0-9_]{3,16}$/.test(String(name || ''));
}
export function validPassword(pw) {
  return typeof pw === 'string' && pw.length >= 4 && pw.length <= 100;
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function publicUser(u) {
  return {
    username: u.username,
    rating: Math.round(u.rating),
    createdAt: u.createdAt,
    bio: u.bio || '',
    avatarColor: u.avatarColor || 'violet',
    avatar: u.avatar || '',
  };
}

export function publicUserOf(u) { return publicUser(u); }

export function signup(username, password) {
  if (!validUsername(username)) return { error: 'Username must be 3-16 characters (letters, numbers, _).' };
  if (!validPassword(password)) return { error: 'Password must be at least 4 characters.' };
  const key = username.toLowerCase();
  if (db.users[key]) return { error: 'That username is taken.' };
  const salt = crypto.randomBytes(16).toString('hex');
  const user = {
    username,
    salt,
    hash: hashPassword(password, salt),
    rating: START_RATING,
    createdAt: Date.now(),
    games: [],
    bio: '',
    avatarColor: 'violet',
  };
  db.users[key] = user;
  const token = createSession(username);
  save();
  return { token, user: publicUser(user) };
}

export function login(username, password) {
  const key = String(username || '').toLowerCase();
  const user = db.users[key];
  if (!user) return { error: 'Wrong username or password.' };
  const hash = hashPassword(String(password || ''), user.salt);
  if (hash !== user.hash) return { error: 'Wrong username or password.' };
  const token = createSession(user.username);
  save();
  return { token, user: publicUser(user) };
}

function createSession(username) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[token] = { username, createdAt: Date.now() };
  return token;
}

export function logout(token) {
  if (token && db.sessions[token]) {
    delete db.sessions[token];
    save();
  }
  return {};
}

export function userFromToken(token) {
  if (!token || typeof token !== 'string' || token.length > 128) return null;
  const s = db.sessions[token];
  if (!s) return null;
  return db.users[s.username.toLowerCase()] || null;
}

export function getUser(username) {
  return db.users[String(username || '').toLowerCase()] || null;
}

// profile customization (own profile only)
export function updateProfile(user, { bio, avatarColor, avatar }) {
  if (typeof bio === 'string') user.bio = bio.slice(0, 200);
  if (typeof avatarColor === 'string' && AVATAR_COLORS.includes(avatarColor)) user.avatarColor = avatarColor;
  if (avatar === null) user.avatar = '';
  else if (typeof avatar === 'string' && /^data:image\/(png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(avatar) && avatar.length <= 400000) {
    user.avatar = avatar;
  }
  save();
  return { user: publicUser(user) };
}

/* ---------------- Elo ---------------- */
export function expectedScore(ra, rb) {
  return 1 / (1 + 10 ** ((rb - ra) / 400));
}

// Update ratings + persist a finished game. Returns per-color Elo outcome.
// whiteUser/blackUser are usernames or null (guest). winner: 'w' | 'b' | null (draw).
export function recordFinishedGame({ white, black, tc, moves, result, reason }) {
  const wUser = white ? getUser(white) : null;
  const bUser = black ? getUser(black) : null;
  if (!wUser && !bUser) return null; // guests only: nothing to record

  const before = {
    w: wUser ? wUser.rating : null,
    b: bUser ? bUser.rating : null,
  };
  const scoreW = result === 'w' ? 1 : result === 'b' ? 0 : 0.5;

  let deltaW = 0, deltaB = 0;
  if (wUser && bUser) {
    deltaW = K_RATED * (scoreW - expectedScore(before.w, before.b));
    deltaB = -deltaW;
  } else if (wUser) {
    deltaW = K_VS_GUEST * (scoreW - expectedScore(before.w, START_RATING));
  } else {
    deltaB = K_VS_GUEST * ((1 - scoreW) - expectedScore(before.b, START_RATING));
  }
  deltaW = Math.round(deltaW);
  deltaB = Math.round(deltaB);

  if (wUser) wUser.rating = Math.max(100, wUser.rating + deltaW);
  if (bUser) bUser.rating = Math.max(100, bUser.rating + deltaB);

  const id = crypto.randomUUID();
  db.games[id] = {
    id,
    white: wUser ? wUser.username : null,
    black: bUser ? bUser.username : null,
    tc,
    moves,
    result,       // 'w' | 'b' | null
    reason,       // 'checkmate' | 'resign' | ...
    endedAt: Date.now(),
    elo: {
      w: wUser ? { before: Math.round(before.w), after: Math.round(wUser.rating), delta: deltaW } : null,
      b: bUser ? { before: Math.round(before.b), after: Math.round(bUser.rating), delta: deltaB } : null,
    },
  };
  if (wUser) wUser.games.push(id);
  if (bUser) bUser.games.push(id);
  save();

  return {
    w: wUser ? { delta: deltaW, rating: Math.round(wUser.rating) } : null,
    b: bUser ? { delta: deltaB, rating: Math.round(bUser.rating) } : null,
  };
}

/* ---------------- Elo vs the computer ---------------- */
export const BOT_LEVELS = {
  beginner:     { label: 'Beginner',     rating: 400 },
  intermediate: { label: 'Intermediate', rating: 1200 },
  advanced:     { label: 'Advanced',     rating: 2000 },
};

// Rate a finished vs-computer game for a logged-in player.
// playerColor: 'w' | 'b'; winner: 'w' | 'b' | null (draw), in color space.
export function recordBotGame(username, { level, playerColor, winner, moves, reason }) {
  const bot = BOT_LEVELS[level];
  const u = getUser(username);
  if (!u || !bot || (playerColor !== 'w' && playerColor !== 'b')) return { error: 'Not rated' };
  if (winner !== 'w' && winner !== 'b' && winner !== null) return { error: 'Not rated' };
  if (!Array.isArray(moves) || moves.length > 500 || moves.some((m) => typeof m !== 'string' || m.length > 10)) {
    return { error: 'Not rated' };
  }

  const before = u.rating;
  const score = winner === null ? 0.5 : (winner === playerColor ? 1 : 0);
  const delta = Math.round(K_RATED * (score - expectedScore(before, bot.rating)));
  u.rating = Math.max(100, u.rating + delta);

  const id = crypto.randomUUID();
  const botName = `Stockfish · ${bot.label}`;
  db.games[id] = {
    id,
    white: playerColor === 'w' ? u.username : botName,
    black: playerColor === 'w' ? botName : u.username,
    tc: 'vs Computer',
    moves,
    result: winner, // 'w' | 'b' | null
    reason,
    bot: { level, rating: bot.rating },
    endedAt: Date.now(),
    elo: {
      w: playerColor === 'w' ? { before: Math.round(before), after: Math.round(u.rating), delta } : null,
      b: playerColor === 'b' ? { before: Math.round(before), after: Math.round(u.rating), delta } : null,
    },
  };
  u.games.push(id);
  save();
  return {
    user: publicUser(u),
    elo: { before: Math.round(before), after: Math.round(u.rating), delta },
  };
}

/* ---------------- profile ---------------- */
export function profile(username) {
  const u = getUser(username);
  if (!u) return null;
  const games = u.games
    .map((id) => db.games[id])
    .filter(Boolean)
    .sort((a, b) => b.endedAt - a.endedAt)
    .map((g) => ({
      id: g.id,
      white: g.white,
      black: g.black,
      result: g.result,
      reason: g.reason,
      tc: g.tc,
      moves: g.moves,
      endedAt: g.endedAt,
      myElo: g.elo[u.username.toLowerCase() === (g.white || '').toLowerCase() ? 'w' : 'b'],
    }));
  let wins = 0, losses = 0, draws = 0;
  for (const g of games) {
    const iAmWhite = (g.white || '').toLowerCase() === u.username.toLowerCase();
    if (g.result === null) draws++;
    else if (g.result === (iAmWhite ? 'w' : 'b')) wins++;
    else losses++;
  }
  return {
    user: publicUser(u),
    record: { wins, losses, draws },
    games,
  };
}
