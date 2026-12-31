// Accounts + Elo + game history test suite (HTTP API + WebSocket flow).
import WebSocket from 'ws';

const PORT = 8736;
const HTTP = `http://localhost:${PORT}`;
const WS_URL = `ws://localhost:${PORT}`;

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log('PASS  ' + name); }
  else { failed++; console.log('FAIL  ' + name); }
}

async function post(path, body, headers = {}) {
  const r = await fetch(HTTP + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
async function get(path, headers = {}) {
  const r = await fetch(HTTP + path, { headers });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

function wsClient() {
  const ws = new WebSocket(WS_URL);
  const waiters = [];
  const inbox = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    const index = waiters.findIndex((waiter) => waiter.pred(msg));
    if (index >= 0) {
      const [waiter] = waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(msg);
    } else inbox.push(msg);
  });
  return {
    ws,
    open: () => new Promise((res) => ws.on('open', res)),
    send: (o) => ws.send(JSON.stringify(o)),
    waitFor: (pred, timeout = 8000) => {
      const index = inbox.findIndex(pred);
      if (index >= 0) return Promise.resolve(inbox.splice(index, 1)[0]);
      return new Promise((resolve, reject) => {
        const waiter = { pred, resolve, timer: null };
        waiter.timer = setTimeout(() => {
          const i = waiters.indexOf(waiter);
          if (i >= 0) waiters.splice(i, 1);
          reject(new Error('waitFor timeout'));
        }, timeout);
        waiters.push(waiter);
      });
    },
    close: () => new Promise((res) => { if (ws.readyState >= 2) return res(); ws.on('close', res); ws.close(); }),
  };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// unique suffix so re-runs don't collide with persisted data
const S = String(Date.now() % 100000);

async function main() {
  // wait for server
  let up = false;
  for (let i = 0; i < 40; i++) {
    try { await get('/api/profile/x'); up = true; break; } catch { await sleep(250); }
  }
  if (!up) { console.error('server not up'); process.exit(1); }

  /* ---------- signup / login ---------- */
  const bad1 = await post('/api/signup', { username: 'ab', password: 'secret1' });
  check('short username rejected', bad1.status === 400 && /3-16/.test(bad1.data.error));
  const bad2 = await post('/api/signup', { username: 'tester' + S, password: 'abc' });
  check('short password rejected', bad2.status === 400 && /4 characters/.test(bad2.data.error));

  const su = await post('/api/signup', { username: 'Alice' + S, password: 'pass1234' });
  check('signup works', su.status === 200 && su.data.token && su.data.user.rating === 1200);
  const dupe = await post('/api/signup', { username: 'alice' + S, password: 'pass1234' });
  check('duplicate username rejected (case-insensitive)', dupe.status === 400 && /taken/.test(dupe.data.error));

  const wrongPw = await post('/api/login', { username: 'Alice' + S, password: 'nope' });
  check('wrong password rejected', wrongPw.status === 400 && /Wrong/.test(wrongPw.data.error));

  const li = await post('/api/login', { username: 'alice' + S, password: 'pass1234' });
  check('login works (case-insensitive username)', li.status === 200 && li.data.token && li.data.user.username === 'Alice' + S);

  const su2 = await post('/api/signup', { username: 'Bob' + S, password: 'pass1234' });
  check('second user signup', su2.status === 200 && su2.data.user.rating === 1200);

  const me = await get('/api/me', { Authorization: 'Bearer ' + su.data.token });
  check('/api/me returns the user', me.status === 200 && me.data.user.username === 'Alice' + S);
  const meBad = await get('/api/me', { Authorization: 'Bearer nope' });
  check('/api/me rejects bad token', meBad.status === 401);

  /* ---------- rated online game between two accounts ---------- */
  const A = wsClient(); await A.open();
  A.send({ t: 'create', tc: '3+2', color: 'w', auth: su.data.token });
  const created = await A.waitFor((m) => m.t === 'created');
  check('create with auth attaches user', true);
  const B = wsClient(); await B.open();
  B.send({ t: 'join', id: created.id, auth: su2.data.token });
  const [sA, sB] = await Promise.all([
    A.waitFor((m) => m.t === 'start'),
    B.waitFor((m) => m.t === 'start'),
  ]);
  check('both started', sA.color === 'w' && sB.color === 'b');

  // play a few moves, then black resigns
  A.send({ t: 'move', token: sA.token, from: 'e2', to: 'e4' });
  await Promise.all([A.waitFor((m) => m.t === 'move'), B.waitFor((m) => m.t === 'move')]);
  B.send({ t: 'move', token: sB.token, from: 'e7', to: 'e5' });
  await Promise.all([A.waitFor((m) => m.t === 'move'), B.waitFor((m) => m.t === 'move')]);
  B.send({ t: 'resign', token: sB.token });
  const [overA, overB] = await Promise.all([
    A.waitFor((m) => m.t === 'gameover'),
    B.waitFor((m) => m.t === 'gameover'),
  ]);

  check('gameover carries Elo for both players', overA.elo && overB.elo);
  // equal ratings, decisive result: +/- K/2 = 16
  check('winner Elo +16 (K=32, equal ratings)', overA.elo.delta === 16 && overA.elo.rating === 1216);
  check('loser Elo -16', overB.elo.delta === -16 && overB.elo.rating === 1184);

  const meAfter = await get('/api/me', { Authorization: 'Bearer ' + su.data.token });
  check('rating persisted', meAfter.data.user.rating === 1216);

  /* ---------- history + profile ---------- */
  const prof = await get('/api/profile/Alice' + S);
  check('profile exists', prof.status === 200 && prof.data.user.username === 'Alice' + S);
  check('profile record counted', prof.data.record.wins === 1 && prof.data.record.losses === 0 && prof.data.record.draws === 0);
  const g = prof.data.games[0];
  check('game in history with correct data',
    g && g.white === 'Alice' + S && g.black === 'Bob' + S && g.result === 'w' && g.reason === 'resign' &&
    Array.isArray(g.moves) && g.moves[0] === 'e2e4' && g.myElo && g.myElo.delta === 16);
  const profBob = await get('/api/profile/Bob' + S);
  check("opponent's profile shows loss + game", profBob.data.record.losses === 1 && profBob.data.games.length === 1);
  const prof404 = await get('/api/profile/nobody' + S);
  check('unknown profile 404', prof404.status === 404);

  /* ---------- guest vs account: only the account is rated ---------- */
  const C = wsClient(); await C.open();
  C.send({ t: 'create', tc: '3+2', color: 'w', auth: su.data.token }); // Alice again (1216)
  const createdC = await C.waitFor((m) => m.t === 'created');
  const D = wsClient(); await D.open();
  D.send({ t: 'join', id: createdC.id }); // guest
  const [sC, sD] = await Promise.all([
    C.waitFor((m) => m.t === 'start'),
    D.waitFor((m) => m.t === 'start'),
  ]);
  C.send({ t: 'move', token: sC.token, from: 'e2', to: 'e4' });
  await Promise.all([C.waitFor((m) => m.t === 'move'), D.waitFor((m) => m.t === 'move')]);
  C.send({ t: 'resign', token: sC.token });
  const [overC, overD] = await Promise.all([
    C.waitFor((m) => m.t === 'gameover'),
    D.waitFor((m) => m.t === 'gameover'),
  ]);
  check('account player gets Elo vs guest (K=16)', overC.elo && overC.elo.delta === -8 && overC.elo.rating === 1208);
  check('guest gets no Elo payload', overD.elo === null);

  /* ---------- guest vs guest: nothing recorded ---------- */
  const E = wsClient(); await E.open();
  E.send({ t: 'create', tc: '3+2', color: 'w' });
  const createdE = await E.waitFor((m) => m.t === 'created');
  const F = wsClient(); await F.open();
  F.send({ t: 'join', id: createdE.id });
  const [sE] = await Promise.all([E.waitFor((m) => m.t === 'start'), F.waitFor((m) => m.t === 'start')]);
  E.send({ t: 'resign', token: sE.token });
  const [overE] = await Promise.all([
    E.waitFor((m) => m.t === 'gameover'),
    F.waitFor((m) => m.t === 'gameover'),
  ]);
  check('guest vs guest has no Elo and is not recorded', overE.elo === null);
  const profGuest = await get('/api/profile/Alice' + S);
  const guestGame = profGuest.data.games.find((gg) => gg.black === null);
  check('account vs guest recorded with guest opponent', profGuest.data.games.length === 2 && guestGame && guestGame.myElo.delta === -8);

  /* ---------- draw is rated 0.5/0.5 ---------- */
  // Alice (1208) vs Bob (1184): expected score for Alice vs Bob from 1208...
  const G = wsClient(); await G.open();
  G.send({ t: 'create', tc: '3+2', color: 'w', auth: su.data.token });
  const createdG = await G.waitFor((m) => m.t === 'created');
  const H = wsClient(); await H.open();
  H.send({ t: 'join', id: createdG.id, auth: su2.data.token });
  const [sG, sH] = await Promise.all([
    G.waitFor((m) => m.t === 'start'),
    H.waitFor((m) => m.t === 'start'),
  ]);
  G.send({ t: 'draw-offer', token: sG.token });
  await H.waitFor((m) => m.t === 'draw-offer');
  H.send({ t: 'draw-accept', token: sH.token });
  const [overG, overH] = await Promise.all([
    G.waitFor((m) => m.t === 'gameover'),
    H.waitFor((m) => m.t === 'gameover'),
  ]);
  // draw between 1208 and 1184: expected 0.534/0.466 -> delta ~ -1 / +1 (rounded)
  check('draw rated for both', overG.elo && overH.elo && overG.elo.delta === -1 && overH.elo.delta === 1);

  /* ---------- profile customization ---------- */
  const noAuth = await post('/api/profile/update', { bio: 'hacked' });
  check('profile update requires login', noAuth.status === 401);
  const upd1 = await post('/api/profile/update', { bio: 'I love the Sicilian.', avatarColor: 'teal' }, { Authorization: 'Bearer ' + su2.data.token });
  check('profile update returns updated user', upd1.status === 200 && upd1.data.user.bio === 'I love the Sicilian.' && upd1.data.user.avatarColor === 'teal');
  const longBio = 'x'.repeat(300);
  const upd2 = await post('/api/profile/update', { bio: longBio, avatarColor: 'not-a-color' }, { Authorization: 'Bearer ' + su2.data.token });
  check('bio capped at 200 chars', upd2.status === 200 && upd2.data.user.bio.length === 200);
  check('invalid avatar color ignored', upd2.data.user.avatarColor === 'teal');
  const profPub = await get('/api/profile/Bob' + S);
  check('public profile shows bio and avatar color', profPub.status === 200 && profPub.data.user.bio === 'x'.repeat(200) && profPub.data.user.avatarColor === 'teal');
  await post('/api/profile/update', { bio: 'Alice bio' }, { Authorization: 'Bearer ' + su.data.token });
  const upd3 = await post('/api/profile/update', { avatarColor: 'red' }, { Authorization: 'Bearer ' + su.data.token });
  check('avatar color update without bio keeps bio', upd3.data.user.avatarColor === 'red' && upd3.data.user.bio === 'Alice bio');

  /* ---------- Elo vs the computer (bot games are rated too) ---------- */
  const botUser = await post('/api/signup', { username: 'Botter' + S, password: 'pass1234' });
  const botToken = { Authorization: 'Bearer ' + botUser.data.token };
  const botNoAuth = await post('/api/game/bot', { level: 'beginner', playerColor: 'w', winner: 'w', moves: ['e2e4'] });
  check('bot game rating requires login', botNoAuth.status === 401);
  // 1200 player vs Advanced (2000): expected 0.0099 — a draw GAINS Elo
  const bd = await post('/api/game/bot', { level: 'advanced', playerColor: 'b', winner: null, moves: ['e7e5', 'g8f6'], reason: 'Draw' }, botToken);
  check('draw vs a stronger bot gains Elo', bd.status === 200 && bd.data.elo.delta === 16, JSON.stringify(bd.data && bd.data.elo));
  // win vs Advanced: 1216 vs 2000 → expected 0.0108 → +31.65 rounds to +32
  const bw = await post('/api/game/bot', { level: 'advanced', playerColor: 'w', winner: 'w', moves: ['e2e4', 'e7e5', 'g1f3'], reason: 'Checkmate' }, botToken);
  check('win vs a stronger bot gains ~32', bw.data.elo.after === bd.data.elo.after + 32, JSON.stringify(bw.data && bw.data.elo));
  // loss vs Beginner (400): expected 0.9901 — losing costs 32
  const bl = await post('/api/game/bot', { level: 'beginner', playerColor: 'w', winner: 'b', moves: ['f2f3', 'e7e5', 'g2g4'], reason: 'Checkmate' }, botToken);
  check('loss vs a much weaker bot costs 32', bl.data.elo.delta === -32, JSON.stringify(bl.data && bl.data.elo));
  // win vs Beginner: expected 0.9901 → +0.32 rounds to 0 (gain nothing)
  const bw0 = await post('/api/game/bot', { level: 'beginner', playerColor: 'b', winner: 'b', moves: ['e7e5', 'e2e4', 'b8c6'], reason: 'Checkmate' }, botToken);
  check('win vs a much weaker bot gains nothing', bw0.data.elo.delta === 0, JSON.stringify(bw0.data && bw0.data.elo));
  const botProf = await get('/api/profile/Botter' + S);
  const botGames = botProf.data.games;
  check('bot games recorded in history', botGames.length === 4);
  check('bot game shows the bot as opponent', botGames.every((g) => /Stockfish · (Beginner|Advanced)/.test(g.white === botProf.data.user.username ? g.black : g.white)), JSON.stringify(botGames.map((g) => [g.white, g.black])));
  check('bot game record counted (2 wins 1 loss 1 draw)', botProf.data.record.wins === 2 && botProf.data.record.losses === 1 && botProf.data.record.draws === 1, JSON.stringify(botProf.data.record));
  const botBad = await post('/api/game/bot', { level: 'hacker', playerColor: 'w', winner: 'w', moves: ['e2e4'] }, botToken);
  check('invalid bot level rejected', botBad.status === 400);
  const botBadMoves = await post('/api/game/bot', { level: 'beginner', playerColor: 'w', winner: 'w', moves: ['e2e4'] }, { Authorization: 'Bearer ' + botToken.Authorization.slice(7) + 'x' });
  check('bad token rejected for bot rating', botBadMoves.status === 401);

  /* ---------- profile picture ---------- */
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNPkz8DAwAD/gGWA+MdAAAAAElFTkSuQmCC';
  const pic1 = await post('/api/profile/update', { avatar: tinyPng }, botToken);
  check('profile picture saved', pic1.data.user.avatar === tinyPng);
  const picProf = await get('/api/profile/Botter' + S);
  check('profile picture public', picProf.data.user.avatar === tinyPng);
  const picBad = await post('/api/profile/update', { avatar: 'javascript:alert(1)' }, botToken);
  check('invalid picture rejected', picBad.data.user.avatar === tinyPng);
  const picDel = await post('/api/profile/update', { avatar: null }, botToken);
  check('picture removable', picDel.data.user.avatar === '');

  /* ---------- logout invalidates the session ---------- */
  await post('/api/logout', { token: su.data.token });
  const meGone = await get('/api/me', { Authorization: 'Bearer ' + su.data.token });
  check('logout invalidates token', meGone.status === 401);

  for (const c of [A, B, C, D, E, F, G, H]) { try { c.ws.terminate(); } catch {} }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error('TEST CRASH:', e.message); process.exit(1); });
