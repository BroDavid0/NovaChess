// Server-side integration test: rooms, validation, clocks, resign, draw, rematch.
import WebSocket from 'ws';

const PORT = 8735;
const URL = `ws://localhost:${PORT}`;

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log('PASS  ' + name); }
  else { failed++; console.log('FAIL  ' + name); }
}

// helper: a client that collects messages
function makeClient() {
  const ws = new WebSocket(URL);
  const inbox = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    const index = waiters.findIndex((waiter) => waiter.pred(msg));
    if (index >= 0) {
      const [waiter] = waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(msg);
    } else {
      inbox.push(msg);
    }
  });
  return {
    ws,
    send: (obj) => ws.send(JSON.stringify(obj)),
    // Consume queued messages too, so fast servers cannot win a registration race.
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
    open: () => new Promise((res) => ws.on('open', res)),
    close: () => new Promise((res) => {
      if (ws.readyState >= 2) return res(); // already closing/closed
      ws.on('close', res);
      ws.close();
    }),
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // wait for server to be up
  let up = false;
  for (let i = 0; i < 40; i++) {
    try {
      await new Promise((res, rej) => { const t = new WebSocket(URL); t.on('open', () => { t.close(); res(); }); t.on('error', rej); });
      up = true; break;
    } catch { await sleep(250); }
  }
  if (!up) { console.error('Server did not come up on ' + URL); process.exit(1); }

  /* ---------- basic create/join ---------- */
  const A = makeClient(); await A.open();
  A.send({ t: 'create', tc: '3+2', color: 'w' });
  const created = await A.waitFor((m) => m.t === 'created');
  check('create returns id/token/color', /^[A-Z2-9]{5}$/.test(created.id) && created.color === 'w' && !!created.token);

  const B = makeClient(); await B.open();
  B.send({ t: 'join', id: created.id });
  const [startA, startB] = await Promise.all([
    A.waitFor((m) => m.t === 'start'),
    B.waitFor((m) => m.t === 'start'),
  ]);
  check('both players get start', startA.color === 'w' && startB.color === 'b');
  check('start includes clock times', startA.wms === 180000 && startB.bms === 180000 && startA.tc === '3+2');

  /* ---------- server validates moves ---------- */
  // out of turn (black moves first)
  B.send({ t: 'move', token: startB.token, from: 'e7', to: 'e5' });
  const err1 = await B.waitFor((m) => m.t === 'error');
  check('black cannot move first', /Not your turn/.test(err1.msg));

  // illegal move by white
  A.send({ t: 'move', token: startA.token, from: 'e2', to: 'e5' });
  const err2 = await A.waitFor((m) => m.t === 'error' || m.t === 'move');
  check('illegal move rejected by server', err2.t === 'error' && /Illegal/.test(err2.msg));

  // moving opponent's piece
  A.send({ t: 'move', token: startA.token, from: 'e7', to: 'e5' });
  const err3 = await A.waitFor((m) => m.t === 'error');
  check('cannot move opponent pieces', /Illegal|Not your turn/.test(err3.msg));

  // bad token
  A.send({ t: 'move', token: 'forged', from: 'e2', to: 'e4' });
  const err4 = await A.waitFor((m) => m.t === 'error');
  check('forged token rejected', /Invalid session|Not in a game/.test(err4.msg));

  // valid move broadcast to both
  A.send({ t: 'move', token: startA.token, from: 'e2', to: 'e4' });
  const [mvA, mvB] = await Promise.all([
    A.waitFor((m) => m.t === 'move'),
    B.waitFor((m) => m.t === 'move'),
  ]);
  check('valid move broadcast to both', mvA.san === 'e4' && mvB.san === 'e4' && mvA.turn === 'b');
  check('increment applied to mover', mvA.wms > 180000 - 1000 && mvA.wms <= 182000);

  // black replies
  B.send({ t: 'move', token: startB.token, from: 'e7', to: 'e5' });
  await Promise.all([A.waitFor((m) => m.t === 'move' && m.san === 'e5'), B.waitFor((m) => m.t === 'move' && m.san === 'e5')]);
  check('black move ok', true);

  // clock updates flow
  await Promise.all([
    A.waitFor((m) => m.t === 'clock'),
    B.waitFor((m) => m.t === 'clock'),
  ]);
  check('clock updates broadcast', true);

  /* ---------- draw offer flow ---------- */
  A.send({ t: 'draw-offer', token: startA.token });
  const offer = await B.waitFor((m) => m.t === 'draw-offer');
  check('draw offer reaches opponent', offer.by === 'w');

  B.send({ t: 'draw-decline', token: startB.token });
  const declined = await A.waitFor((m) => m.t === 'draw-declined');
  check('draw decline reaches offerer', !!declined);

  /* ---------- resign flow ---------- */
  B.send({ t: 'resign', token: startB.token });
  const [overA, overB] = await Promise.all([
    A.waitFor((m) => m.t === 'gameover'),
    B.waitFor((m) => m.t === 'gameover'),
  ]);
  check('resign ends game with white winning', overA.reason === 'resign' && overA.winner === 'w' && overB.winner === 'w');

  // moves after game over rejected
  A.send({ t: 'move', token: startA.token, from: 'd2', to: 'd4' });
  const err5 = await A.waitFor((m) => m.t === 'error');
  check('no moves after game over', /not active/i.test(err5.msg));

  /* ---------- rematch (colors swap) ---------- */
  A.send({ t: 'rematch', token: startA.token });
  const offerR = await B.waitFor((m) => m.t === 'rematch-offer');
  check('rematch offer reaches opponent', !!offerR);
  B.send({ t: 'rematch', token: startB.token });
  const [startA2, startB2] = await Promise.all([
    A.waitFor((m) => m.t === 'start'),
    B.waitFor((m) => m.t === 'start'),
  ]);
  check('rematch starts with swapped colors', startA2.color === 'b' && startB2.color === 'w');
  check('rematch resets clocks', startA2.wms === 180000 && startA2.bms === 180000);
  // in the rematch it is white's turn = B
  A.send({ t: 'move', token: startA.token, from: 'e2', to: 'e4' }); // A is black now — must fail
  const err6 = await A.waitFor((m) => m.t === 'error');
  check('old color cannot move after swap', /Not your turn/.test(err6.msg));

  /* ---------- timeout flow ---------- */
  const C = makeClient(); await C.open();
  C.send({ t: 'create', tc: '3s+0', color: 'w' }); // 3-second base for a fast test
  const createdC = await C.waitFor((m) => m.t === 'created');
  const D = makeClient(); await D.open();
  D.send({ t: 'join', id: createdC.id });
  const [startC] = await Promise.all([
    C.waitFor((m) => m.t === 'start'),
    D.waitFor((m) => m.t === 'start'),
  ]);
  check('seconds-based tc accepted (3s+0)', startC.wms === 3000);
  // nobody moves; white (C) should flag after ~3 s
  const overT = await C.waitFor((m) => m.t === 'gameover', 10000);
  check('timeout ends game, black wins', overT.reason === 'timeout' && overT.winner === 'b');

  /* ---------- checkmate detection by server ---------- */
  // new room; both cooperate into fool's mate
  const E = makeClient(); await E.open();
  E.send({ t: 'create', tc: '10+0', color: 'w' });
  const createdE = await E.waitFor((m) => m.t === 'created');
  const F = makeClient(); await F.open();
  F.send({ t: 'join', id: createdE.id });
  const [startE, startF] = await Promise.all([
    E.waitFor((m) => m.t === 'start'),
    F.waitFor((m) => m.t === 'start'),
  ]);
  const seq = [['e2', 'e4'], ['e7', 'e5'], ['f1', 'f4'], ['a7', 'a6'], ['g1', 'h3'], ['d8', 'h4']];
  const movesForMate = [
    ['w', 'f2', 'f3'], ['b', 'e7', 'e5'], ['w', 'g2', 'g4'], ['b', 'd8', 'h4'],
  ];
  for (const [color, from, to] of movesForMate) {
    const cli = color === 'w' ? E : F;
    const tok = color === 'w' ? startE.token : startF.token;
    cli.send({ t: 'move', token: tok, from, to });
    await Promise.all([
      E.waitFor((m) => m.t === 'move' || m.t === 'gameover'),
      F.waitFor((m) => m.t === 'move' || m.t === 'gameover'),
    ]);
  }
  const mateOver = await E.waitFor((m) => m.t === 'gameover');
  check('server detects checkmate (fool\'s mate)', mateOver.reason === 'checkmate' && mateOver.winner === 'b');

  /* ---------- join errors ---------- */
  const G = makeClient(); await G.open();
  G.send({ t: 'join', id: 'ZZZZZ' });
  const errJoin = await G.waitFor((m) => m.t === 'error');
  check('join with bad id fails', /not found/i.test(errJoin.msg));

  // third player cannot join a full game
  G.send({ t: 'join', id: createdE.id });
  const errFull = await G.waitFor((m) => m.t === 'error');
  check('third player rejected', /two players/i.test(errFull.msg));

  /* ---------- reconnect flow ---------- */
  const H = makeClient(); await H.open();
  H.send({ t: 'create', tc: '10+0', color: 'b' });
  const createdH = await H.waitFor((m) => m.t === 'created');
  check('create as black works', createdH.color === 'b');
  const I = makeClient(); await I.open();
  I.send({ t: 'join', id: createdH.id });
  const [startH0, startI0] = await Promise.all([
    H.waitFor((m) => m.t === 'start'),
    I.waitFor((m) => m.t === 'start'),
  ]);
  check('joiner receives own token', !!startI0.token && startI0.color === 'w');

  // I (white) makes a move
  I.send({ t: 'move', token: startI0.token, from: 'e2', to: 'e4' });
  await Promise.all([H.waitFor((m) => m.t === 'move'), I.waitFor((m) => m.t === 'move')]);
  check('move before disconnect ok', true);

  // H disconnects; I gets peer-left. Listen before closing because Cloudflare
  // can deliver the close notification immediately.
  const leftPromise = I.waitFor((m) => m.t === 'peer-left');
  await H.close();
  const leftMsg = await leftPromise;
  check('peer-left notified to opponent', !!leftMsg);

  // moves by I while H is away still work (clock keeps running)
  // (skip — it is I's opponent's turn)

  // H reconnects with its token
  const H2 = makeClient(); await H2.open();
  const syncPromise = H2.waitFor((m) => m.t === 'start');
  const backPromise = I.waitFor((m) => m.t === 'peer-back');
  H2.send({ t: 'rejoin', id: createdH.id, token: createdH.token });
  const [syncH, backMsg] = await Promise.all([syncPromise, backPromise]);
  check('rejoin restores game state (moves replayed)', syncH.color === 'b' && syncH.moves.length === 1 && syncH.moves[0] === 'e2e4');
  check('peer-back notified to opponent', !!backMsg);

  /* ---------- abandon (New Game during a running game) ---------- */
  const K = makeClient(); await K.open();
  K.send({ t: 'create', tc: '10+0', color: 'w' });
  const createdK = await K.waitFor((m) => m.t === 'created');
  const L = makeClient(); await L.open();
  L.send({ t: 'join', id: createdK.id });
  const [startK, startL] = await Promise.all([
    K.waitFor((m) => m.t === 'start'),
    L.waitFor((m) => m.t === 'start'),
  ]);
  K.send({ t: 'abandon', token: startK.token });
  const [overK, overL] = await Promise.all([
    K.waitFor((m) => m.t === 'gameover'),
    L.waitFor((m) => m.t === 'gameover'),
  ]);
  check('abandon ends game, opponent wins', overK.reason === 'abandon' && overK.winner === 'b' && overL.winner === 'b');
  // abandoning an already-finished game is a no-op (no error, no message)
  K.send({ t: 'abandon', token: startK.token });
  const spurious = await K.waitFor((m) => m.t === 'error' || m.t === 'gameover', 1500).then((m) => m).catch(() => null);
  check('abandon after game over is ignored', spurious === null);
  // abandon with a bad token is rejected
  L.send({ t: 'abandon', token: 'forged' });
  const errAb = await L.waitFor((m) => m.t === 'error');
  check('abandon with forged token rejected', /Invalid session/.test(errAb.msg));

  /* ---------- bad time control ---------- */
  const J = makeClient(); await J.open();
  J.send({ t: 'create', tc: 'nonsense', color: 'w' });
  const errTc = await J.waitFor((m) => m.t === 'error');
  check('bad time control rejected', /time control/i.test(errTc.msg));

  // cleanup: terminate immediately so a close handshake cannot hold the test open
  for (const c of [A, B, C, D, E, F, G, H, H2, I, J, K, L]) { try { c.ws.terminate(); } catch {} }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error('TEST CRASH:', e.message); process.exit(1); });
