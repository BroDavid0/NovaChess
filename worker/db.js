// Cloudflare-compatible account, session, Elo and history store.
// The Durable Object owns this object and persists it after each mutation.

export const START_RATING = 1200;
export const K_RATED = 32;
export const K_VS_GUEST = 16;
export const AVATAR_COLORS = ['violet', 'green', 'red', 'blue', 'orange', 'pink', 'gray', 'teal'];
export const BOT_LEVELS = {
  beginner: { label: 'Beginner', rating: 400 },
  intermediate: { label: 'Intermediate', rating: 1200 },
  advanced: { label: 'Advanced', rating: 2000 },
};

const encoder = new TextEncoder();
const PBKDF2_ITERATIONS = 100000;

export function emptyDb() {
  return { users: {}, games: {}, sessions: {} };
}

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function randomHex(length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey(
    'raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2',
    salt: encoder.encode(salt),
    iterations: PBKDF2_ITERATIONS,
    hash: 'SHA-256',
  }, key, 256);
  return bytesToHex(new Uint8Array(bits));
}

export function validUsername(name) {
  return /^[A-Za-z0-9_]{3,16}$/.test(String(name || ''));
}

export function validPassword(password) {
  return typeof password === 'string' && password.length >= 4 && password.length <= 100;
}

export function publicUser(user) {
  return {
    username: user.username,
    rating: Math.round(user.rating),
    createdAt: user.createdAt,
    bio: user.bio || '',
    avatarColor: user.avatarColor || 'violet',
    avatar: user.avatar || '',
  };
}

export function getUser(db, username) {
  return db.users[String(username || '').toLowerCase()] || null;
}

function createSession(db, username) {
  const token = randomHex(32);
  db.sessions[token] = { username, createdAt: Date.now() };
  return token;
}

export async function signup(db, username, password) {
  if (!validUsername(username)) return { error: 'Username must be 3-16 characters (letters, numbers, _).' };
  if (!validPassword(password)) return { error: 'Password must be at least 4 characters.' };
  const key = username.toLowerCase();
  if (db.users[key]) return { error: 'That username is taken.' };
  const salt = randomHex(16);
  const user = {
    username,
    salt,
    hash: await hashPassword(password, salt),
    rating: START_RATING,
    createdAt: Date.now(),
    games: [],
    bio: '',
    avatarColor: 'violet',
  };
  db.users[key] = user;
  const token = createSession(db, username);
  return { token, user: publicUser(user) };
}

export async function login(db, username, password) {
  const user = getUser(db, username);
  if (!user) return { error: 'Wrong username or password.' };
  const hash = await hashPassword(String(password || ''), user.salt);
  if (hash !== user.hash) return { error: 'Wrong username or password.' };
  const token = createSession(db, user.username);
  return { token, user: publicUser(user) };
}

export function logout(db, token) {
  if (token && db.sessions[token]) delete db.sessions[token];
  return {};
}

export function userFromToken(db, token) {
  if (!token || typeof token !== 'string' || token.length > 128) return null;
  const session = db.sessions[token];
  return session ? getUser(db, session.username) : null;
}

export function updateProfile(db, user, { bio, avatarColor, avatar }) {
  if (typeof bio === 'string') user.bio = bio.slice(0, 200);
  if (typeof avatarColor === 'string' && AVATAR_COLORS.includes(avatarColor)) user.avatarColor = avatarColor;
  if (avatar === null) user.avatar = '';
  else if (typeof avatar === 'string' && /^data:image\/(png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(avatar) && avatar.length <= 400000) {
    user.avatar = avatar;
  }
  return { user: publicUser(user) };
}

export function expectedScore(ra, rb) {
  return 1 / (1 + 10 ** ((rb - ra) / 400));
}

export function recordFinishedGame(db, { white, black, tc, moves, result, reason }) {
  const wUser = white ? getUser(db, white) : null;
  const bUser = black ? getUser(db, black) : null;
  if (!wUser && !bUser) return null;

  const before = { w: wUser ? wUser.rating : null, b: bUser ? bUser.rating : null };
  const scoreW = result === 'w' ? 1 : result === 'b' ? 0 : 0.5;
  let deltaW = 0;
  let deltaB = 0;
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
    result,
    reason,
    endedAt: Date.now(),
    elo: {
      w: wUser ? { before: Math.round(before.w), after: Math.round(wUser.rating), delta: deltaW } : null,
      b: bUser ? { before: Math.round(before.b), after: Math.round(bUser.rating), delta: deltaB } : null,
    },
  };
  if (wUser) wUser.games.push(id);
  if (bUser) bUser.games.push(id);
  return {
    w: wUser ? { delta: deltaW, rating: Math.round(wUser.rating) } : null,
    b: bUser ? { delta: deltaB, rating: Math.round(bUser.rating) } : null,
  };
}

export function recordBotGame(db, username, { level, playerColor, winner, moves, reason }) {
  const bot = BOT_LEVELS[level];
  const user = getUser(db, username);
  if (!user || !bot || (playerColor !== 'w' && playerColor !== 'b')) return { error: 'Not rated' };
  if (winner !== 'w' && winner !== 'b' && winner !== null) return { error: 'Not rated' };
  if (!Array.isArray(moves) || moves.length > 500 || moves.some((m) => typeof m !== 'string' || m.length > 10)) {
    return { error: 'Not rated' };
  }

  const before = user.rating;
  const score = winner === null ? 0.5 : (winner === playerColor ? 1 : 0);
  const delta = Math.round(K_RATED * (score - expectedScore(before, bot.rating)));
  user.rating = Math.max(100, user.rating + delta);
  const id = crypto.randomUUID();
  const botName = `Stockfish · ${bot.label}`;
  db.games[id] = {
    id,
    white: playerColor === 'w' ? user.username : botName,
    black: playerColor === 'w' ? botName : user.username,
    tc: 'vs Computer',
    moves,
    result: winner,
    reason,
    bot: { level, rating: bot.rating },
    endedAt: Date.now(),
    elo: {
      w: playerColor === 'w' ? { before: Math.round(before), after: Math.round(user.rating), delta } : null,
      b: playerColor === 'b' ? { before: Math.round(before), after: Math.round(user.rating), delta } : null,
    },
  };
  user.games.push(id);
  return { user: publicUser(user), elo: { before: Math.round(before), after: Math.round(user.rating), delta } };
}

export function profile(db, username) {
  const user = getUser(db, username);
  if (!user) return null;
  const games = user.games
    .map((id) => db.games[id])
    .filter(Boolean)
    .sort((a, b) => b.endedAt - a.endedAt)
    .map((game) => ({
      id: game.id,
      white: game.white,
      black: game.black,
      result: game.result,
      reason: game.reason,
      tc: game.tc,
      moves: game.moves,
      endedAt: game.endedAt,
      myElo: game.elo[user.username.toLowerCase() === (game.white || '').toLowerCase() ? 'w' : 'b'],
    }));
  let wins = 0;
  let losses = 0;
  let draws = 0;
  for (const game of games) {
    const iAmWhite = (game.white || '').toLowerCase() === user.username.toLowerCase();
    if (game.result === null) draws++;
    else if (game.result === (iAmWhite ? 'w' : 'b')) wins++;
    else losses++;
  }
  return { user: publicUser(user), record: { wins, losses, draws }, games };
}
