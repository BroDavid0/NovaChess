import { Chess } from '../vendor/chess.js';
import { sounds } from './sounds.js';
import { online } from './online.js';
import { initAccount, account, openProfile } from './account.js';
import { engine } from './engine.js';
import { analysis } from './analysis.js';
import { initSettings, settings } from './settings.js';

// engine hooks
engine.statusEl = document.getElementById('engine-status');
engine.onReady = () => maybeEngineMove();
engine.onCrash = () => setStatus('Engine crashed — please start a new game.', 'alert');

/* ================= Configuration ================= */
const LEVELS = {
  beginner:     { label: 'Beginner',     elo: '400',  skill: 0,  depth: 2,  blunderChance: 0.35,
                  thinkBase: 700, thinkComplexity: 900, lowTimeBlunder: 0.55, lowTimeDepth: 1 },
  intermediate: { label: 'Intermediate', elo: '1200', skill: 8,  depth: 8,  blunderChance: 0,
                  thinkBase: 450, thinkComplexity: 800, lowTimeBlunder: 0.30, lowTimeDepth: 4 },
  advanced:     { label: 'Advanced',     elo: '2000', skill: 20, depth: 15, blunderChance: 0,
                  thinkBase: 250, thinkComplexity: 700, lowTimeBlunder: 0.15, lowTimeDepth: 8 },
};
const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const FILES = 'abcdefgh';

/* ================= State ================= */
const state = {
  game: new Chess(),
  mode: 'local',           // 'local' (vs computer) | 'online' (vs friend)
  playerColor: 'w',
  level: 'beginner',
  orientation: 'w',
  selected: null,          // square currently selected (click mode)
  legalTargets: [],        // verbose moves from selected square
  drag: null,              // { from, img, moved }
  engineBusy: false,
  gameOver: false,
  pendingPromo: null,      // { from, to }
  premove: null,           // { from, to, promotion } queued while opponent moves
  hintSquares: null,
  // online
  tc: null,                // e.g. '3+2'
  clocks: null,            // { w: ms, b: ms } as last told by the server
  clockSyncAt: 0,          // Date.now() of last server clock update
  // timed play vs the computer
  localTc: null,           // { baseMs, incMs } or null (no clock)
  initialClockMs: null,    // base time, used to detect time trouble
  localClockAt: 0,         // Date.now() of the last local clock tick
  botGen: 0,               // generation guard: invalidates pending bot replies
  opponentConnected: true,
  rematchPending: false,
  abandonedGame: false,    // user left via New Game: don't pop the game-over modal
  botRated: false,         // current vs-computer game already rated server-side
  // drawn shapes (right-click arrows / circle markers)
  arrows: [],              // { from, to, color }
  circles: [],              // { sq, color }
  arrowDrag: null,          // in-progress arrow
  lpTimer: null,            // touch long-press timer
};

/* ================= DOM ================= */
const $ = (id) => document.getElementById(id);
const boardEl = $('board');
const dragLayer = $('drag-layer');
const statusBar = $('status-bar');
const movelistEl = $('movelist');
const engineStatusEl = $('engine-status');

/* ================= Helpers ================= */
function squareName(fileIdx, rankIdx) { return FILES[fileIdx] + (rankIdx + 1); }
function squareCoords(sq) { return { f: FILES.indexOf(sq[0]), r: parseInt(sq[1], 10) - 1 }; }
function pieceImg(piece) { return settings.pieceUrl(piece.color + piece.type.toUpperCase()); }
function pieceFileUrl(p) { return settings.pieceUrl(p); }

// chess.js v1 throws on illegal moves — wrap it
function safeMove(mv) {
  try { return state.game.move(mv); } catch { return null; }
}

function isPromotion(from, to) {
  const piece = state.game.get(from);
  if (!piece || piece.type !== 'p') return false;
  const rank = to[1];
  return (piece.color === 'w' && rank === '8') || (piece.color === 'b' && rank === '1');
}

function canPremove() {
  if (state.gameOver) return false;
  if (state.mode !== 'online' && state.mode !== 'local') return false;
  if (state.game.turn() === state.playerColor) return false;
  if (state.mode === 'online') return online.connected && state.opponentConnected;
  return true; // vs the computer: it is the bot's turn, so a premove can be queued
}

function clearPremove() {
  state.premove = null;
}

// A premove must look legal for our pieces now. It is re-checked after the
// opponent actually moves, so the server remains authoritative.
function premoveTargets(sq) {
  if (!canPremove()) return [];
  const piece = state.game.get(sq);
  if (!piece || piece.color !== state.playerColor) return [];
  const fields = state.game.fen().split(' ');
  if (fields.length < 6) return [];
  fields[1] = state.playerColor;
  fields[3] = '-'; // an en passant premove is not reliable after the reply
  try {
    return new Chess(fields.join(' ')).moves({ square: sq, verbose: true });
  } catch {
    return [];
  }
}

function tryPremove(from, to) {
  if (!canPremove()) return false;
  const piece = state.game.get(from);
  if (!piece || piece.color !== state.playerColor || from === to) return false;
  if (!premoveTargets(from).some((m) => m.to === to)) return false;
  const target = state.game.get(to);
  if (target && target.color === state.playerColor) return false;
  state.premove = { from, to, promotion: isPromotion(from, to) ? 'q' : undefined };
  clearSelection();
  sounds.select();
  renderAll();
  return true;
}

// Play the queued premove once it is our turn again. Returns true if a move was
// played. In online games the server still validates it; here we also make sure
// it is legal in the new position and drop it otherwise.
function runQueuedPremove() {
  if (!state.premove) return false;
  if (state.gameOver || state.game.isGameOver()) { clearPremove(); renderAll(); return false; }
  if (state.game.turn() !== state.playerColor) return false;
  const p = { ...state.premove };
  clearPremove();
  const ok = tryPlayerMove(p.from, p.to, p.promotion);
  if (!ok && !state.gameOver) {
    setStatus('Premove cancelled — it was not legal after the opponent’s move.', 'alert');
    renderAll();
  }
  return ok;
}

/* ================= Board rendering ================= */
function renderBoard() {
  boardEl.innerHTML = '';
  const lastMove = lastVerboseMove();
  const inCheck = state.game.isCheck();
  let checkSquare = null;
  if (inCheck) {
    const color = state.game.turn();
    for (const row of state.game.board()) {
      for (const p of row) {
        if (p && p.type === 'k' && p.color === color) checkSquare = p.square;
      }
    }
  }

  const whiteAtBottom = state.orientation === 'w';
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const f = whiteAtBottom ? col : 7 - col;
      const r = whiteAtBottom ? 7 - row : row;
      const sq = squareName(f, r);
      const el = document.createElement('div');
      el.className = 'square ' + ((f + r) % 2 === 0 ? 'light' : 'dark');
      el.dataset.square = sq;

      if (col === 0) {
        const c = document.createElement('span');
        c.className = 'coord rank';
        c.textContent = r + 1;
        el.appendChild(c);
      }
      if (row === 7) {
        const c = document.createElement('span');
        c.className = 'coord file';
        c.textContent = FILES[f];
        el.appendChild(c);
      }

      if (lastMove && (lastMove.from === sq || lastMove.to === sq)) el.classList.add('last-move');
      if (state.selected === sq) el.classList.add('selected');
      if (checkSquare === sq) el.classList.add('in-check');
      if (state.hintSquares && (state.hintSquares.from === sq || state.hintSquares.to === sq)) {
        el.classList.add(sq === state.hintSquares.from ? 'hint-from' : 'hint-to');
      }

      // legal move dots
      for (const m of state.legalTargets) {
        if (m.to === sq) {
          const dot = document.createElement('div');
          dot.className = 'dot' + (m.captured ? ' capture' : '');
          el.appendChild(dot);
          break;
        }
      }

      const piece = state.game.get(sq);
      if (piece) {
        const img = document.createElement('img');
        img.src = pieceImg(piece);
        img.className = 'piece';
        img.draggable = false;
        img.alt = piece.color + piece.type;
        el.appendChild(img);
      }
      boardEl.appendChild(el);
    }
  }
}

function lastVerboseMove() {
  const h = state.game.history({ verbose: true });
  return h.length ? h[h.length - 1] : null;
}

/* ================= Drawn arrows & markers (right-click / long-press) ================= */
// chess.com-style arrows: solid block arrows with a big head, tip at the target center
const ARROW_COLORS = { yellow: '#f5c518', red: '#e02828', green: '#43a047', blue: '#2970d9', premove: '#f5c518' };

function arrowColor(e) {
  if (e.ctrlKey || e.metaKey) return 'red';
  if (e.shiftKey) return 'green';
  if (e.altKey) return 'blue';
  return 'yellow';
}

function clearShapes() {
  if (!state.arrows.length && !state.circles.length) return;
  state.arrows = [];
  state.circles = [];
  renderArrows();
}

function renderArrows() {
  const svg = document.getElementById('arrow-layer');
  if (!svg) return;
  const white = state.orientation === 'w';
  const center = (sq) => {
    const { f, r } = squareCoords(sq);
    const col = white ? f : 7 - f;
    const row = white ? 7 - r : r;
    return [col + 0.5, row + 0.5];
  };
  let html = '';
  for (const c of state.circles) {
    const [x, y] = center(c.sq);
    html += `<circle cx="${x}" cy="${y}" r="0.36" fill="none" stroke="${ARROW_COLORS[c.color]}" stroke-width="0.13" opacity="0.85"/>`;
  }
  const drawArrow = (a, live) => {
    const [x1, y1] = center(a.from);
    const [x2, y2] = center(a.to);
    const dx = x2 - x1, dy = y2 - y1;
    const color = ARROW_COLORS[a.color];
    const op = live ? 0.55 : 0.85;
    const head = 0.28;   // arrowhead half-width
    const headLen = 0.5; // arrowhead length, tip on the target center

    // chess.com-style L arrow for knight moves: long leg first, then the turn
    const adx = Math.abs(dx), ady = Math.abs(dy);
    if ((adx === 1 && ady === 2) || (adx === 2 && ady === 1)) {
      const ex = ady > adx ? x1 : x2; // elbow: end of the long leg
      const ey = ady > adx ? y2 : y1;
      const ddx = x2 - ex, ddy = y2 - ey;
      const len2 = Math.hypot(ddx, ddy) || 1;
      const ux = ddx / len2, uy = ddy / len2;
      const px = -uy, py = ux;
      const bx = x2 - ux * headLen, by = y2 - uy * headLen;
      html += `<path d="M ${x1} ${y1} L ${ex} ${ey} L ${bx} ${by}" fill="none" stroke="${color}" stroke-width="0.18" stroke-linejoin="miter" opacity="${op}"/>`;
      html += `<polygon points="${x2},${y2} ${bx + px * head},${by + py * head} ${bx - px * head},${by - py * head}" fill="${color}" opacity="${op}"/>`;
      return;
    }

    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const px = -uy, py = ux;
    // chess.com proportions: thin shaft, wide triangular head, tip on the target center
    const shaft = 0.09;    // shaft half-width (in squares)
    const bx = x2 - ux * headLen, by = y2 - uy * headLen;
    const pts = [
      [x1 + px * shaft, y1 + py * shaft],
      [bx + px * shaft, by + py * shaft],
      [bx + px * head, by + py * head],
      [x2, y2],
      [bx - px * head, by - py * head],
      [bx - px * shaft, by - py * shaft],
      [x1 - px * shaft, y1 - py * shaft],
    ];
    html += `<polygon points="${pts.map((p) => p.join(',')).join(' ')}" fill="${color}" opacity="${op}"/>`;
  };
  for (const a of state.arrows) drawArrow(a, false);
  if (state.premove) drawArrow({ ...state.premove, color: 'premove' }, false);
  if (state.arrowDrag && state.arrowDrag.from !== state.arrowDrag.to) drawArrow(state.arrowDrag, true);
  svg.innerHTML = html;
}

function commitShape() {
  const d = state.arrowDrag;
  state.arrowDrag = null;
  if (!d) return;
  if (d.from === d.to) {
    // toggle a circle marker
    const i = state.circles.findIndex((c) => c.sq === d.from && c.color === d.color);
    if (i >= 0) state.circles.splice(i, 1);
    else state.circles.push({ sq: d.from, color: d.color });
  } else {
    const i = state.arrows.findIndex((a) => a.from === d.from && a.to === d.to && a.color === d.color);
    if (i >= 0) state.arrows.splice(i, 1); // drawing the same arrow again erases it
    else state.arrows.push({ from: d.from, to: d.to, color: d.color });
  }
  renderArrows();
  sounds.select();
}

/* ================= Move list / captured / status ================= */
function renderMovelist() {
  // in analysis mode show the whole game, with the current move highlighted
  if (state.mode === 'analysis' && analysis.active && analysis.sans && analysis.sans.length) {
    // chess.com-style classification badge per reviewed move
    const badge = (idx) => {
      const c = analysis.review && analysis.review.classes[idx];
      if (!c) return '';
      const m = analysis.CLS[c];
      if (!m) return '';
      return `<span class="cls-badge" data-icon="${m.icon}" style="color:${m.color};border-color:${m.color}" title="${m.label}">${m.sym}</span>`;
    };
    let html = '<table>';
    for (let i = 0; i < analysis.sans.length; i += 2) {
      const num = i / 2 + 1;
      const w = analysis.sans[i];
      const b = analysis.sans[i + 1] || '';
      const wCur = analysis.ply === i + 1 ? ' current' : '';
      const bCur = analysis.ply === i + 2 ? ' current' : '';
      const wB = badge(i), bB = b ? badge(i + 1) : '';
      html += `<tr><td class="num">${num}.</td><td class="move${wCur}" data-ply="${i + 1}">${w}${wB}</td><td class="move${bCur}" data-ply="${i + 2}">${b}${bB}</td></tr>`;
    }
    html += '</table>';
    movelistEl.innerHTML = html;
    const cell = movelistEl.querySelector(`td.move[data-ply="${analysis.ply}"]`);
    if (cell) cell.scrollIntoView({ block: 'nearest' });
    return;
  }
  const history = state.game.history();
  if (!history.length) {
    movelistEl.innerHTML = '<div class="movelist-empty">No moves yet</div>';
    return;
  }
  let html = '<table>';
  for (let i = 0; i < history.length; i += 2) {
    const num = i / 2 + 1;
    const w = history[i];
    const b = history[i + 1] || '';
    const wCur = i === history.length - 1 ? ' current' : '';
    const bCur = i + 1 === history.length - 1 ? ' current' : '';
    html += `<tr><td class="num">${num}.</td><td class="move${wCur}" data-ply="${i + 1}">${w}</td><td class="move${bCur}" data-ply="${i + 2}">${b}</td></tr>`;
  }
  html += '</table>';
  movelistEl.innerHTML = html;
  movelistEl.scrollTop = movelistEl.scrollHeight;
}

function renderCaptured() {
  const initial = { p: 8, n: 2, b: 2, r: 2, q: 1 };
  const count = { w: { ...initial }, b: { ...initial } };
  for (const row of state.game.board()) {
    for (const p of row) {
      if (p && p.type !== 'k') count[p.color][p.type]--;
    }
  }
  // Pieces captured BY white = missing black pieces; captured BY black = missing white pieces.
  const capturedByWhite = []; // black pieces white took
  const capturedByBlack = []; // white pieces black took
  for (const t of ['q', 'r', 'b', 'n', 'p']) {
    for (let i = 0; i < count.b[t]; i++) capturedByWhite.push('b' + t.toUpperCase());
    for (let i = 0; i < count.w[t]; i++) capturedByBlack.push('w' + t.toUpperCase());
  }
  const val = (list) => list.reduce((s, p) => s + PIECE_VALUES[p[1].toLowerCase()], 0);
  const diff = val(capturedByWhite) - val(capturedByBlack); // positive = white ahead

  const topIsEngine = state.orientation === 'b'; // engine shown on top when player is black
  const topList = topIsEngine ? capturedByWhite : capturedByBlack;
  const botList = topIsEngine ? capturedByBlack : capturedByWhite;
  const topDiff = topIsEngine ? diff : -diff;

  $('captured-top').innerHTML = capturedHtml(topList, topDiff);
  $('captured-bottom').innerHTML = capturedHtml(botList, -topDiff);
}

function capturedHtml(list, diff) {
  let html = list.map((p) => `<img src="${pieceFileUrl(p)}" alt="${p}">`).join('');
  if (diff > 0) html += `<span class="material">+${diff}</span>`;
  return html;
}

function setStatus(text, cls = '') {
  statusBar.textContent = text;
  statusBar.className = 'status-bar' + (cls ? ' ' + cls : '');
}

function updateStatus() {
  const g = state.game;

  if (state.mode === 'analysis' && analysis.active) {
    setStatus(`Analysis — move ${analysis.ply}/${analysis.uci.length}`);
    return;
  }

  if (state.mode === 'online') {
    if (g.isCheckmate()) {
      const winner = g.turn() === 'w' ? 'b' : 'w';
      setStatus(winner === state.playerColor ? 'Checkmate — you win! 🏆' : 'Checkmate — opponent wins.', winner === state.playerColor ? 'good' : 'alert');
    } else if (g.isStalemate()) setStatus('Stalemate — draw.', 'good');
    else if (g.isDraw()) setStatus('Draw.', 'good');
    else if (g.isCheck()) {
      setStatus(g.turn() === state.playerColor ? 'Check! Your king is under attack.' : 'Check! Opponent is in check.', 'alert');
    } else if (!state.opponentConnected) {
      setStatus('Opponent disconnected — waiting for them to reconnect…');
    } else if (g.turn() === state.playerColor) {
      setStatus('Your move.');
    } else if (state.premove) {
      setStatus(`Premove queued: ${state.premove.from} → ${state.premove.to} — waiting for opponent…`);
    } else {
      setStatus("Opponent's move…");
    }
    return;
  }

  if (g.isCheckmate()) {
    const winner = g.turn() === 'w' ? 'b' : 'w';
    setStatus(winner === state.playerColor ? 'Checkmate — you win! 🏆' : 'Checkmate — computer wins.', winner === state.playerColor ? 'good' : 'alert');
  } else if (g.isStalemate()) {
    setStatus('Stalemate — draw.', 'good');
  } else if (g.isThreefoldRepetition()) {
    setStatus('Draw — threefold repetition.', 'good');
  } else if (g.isInsufficientMaterial()) {
    setStatus('Draw — insufficient material.', 'good');
  } else if (g.isDrawByFiftyMoves()) {
    setStatus('Draw — fifty-move rule.', 'good');
  } else if (g.isDraw()) {
    setStatus('Draw.', 'good');
  } else if (g.isCheck()) {
    setStatus(g.turn() === state.playerColor ? 'Check! Your king is under attack.' : 'Check! Computer is in check.', 'alert');
  } else if (state.premove) {
    setStatus(`Premove queued: ${state.premove.from} → ${state.premove.to} — waiting for the computer…`);
  } else if (state.engineBusy) {
    setStatus('Computer is thinking…');
  } else {
    setStatus(g.turn() === state.playerColor ? 'Your move.' : "Computer's move…");
  }
}

function renderSettingsSummary() {
  const myName = account.user ? account.user.username : 'You';
  if (state.mode === 'online') {
    $('settings-summary').textContent =
      `Online game · ${myName}: ${state.playerColor === 'w' ? 'White' : 'Black'} · Time control: ${state.tc}`;
    $('name-top').textContent = state.orientation === 'w' ? (state.opponentName || 'Friend') : myName;
    $('name-bottom').textContent = state.orientation === 'w' ? myName : (state.opponentName || 'Friend');
    $('elo-top').textContent = state.orientation === 'w' ? state.tc : '';
    $('elo-bottom').textContent = state.orientation === 'w' ? '' : state.tc;
  } else {
    const lv = LEVELS[state.level];
    const botName = `Stockfish · ${lv.label}`;
    const tcLabel = state.localTc
      ? ` · Time control: ${setupLocalTc.replace('+0', ' min').replace('+', ' + ')}`
      : ' · No clock';
    $('settings-summary').textContent =
      `${myName}: ${state.playerColor === 'w' ? 'White' : 'Black'} · Level: ${lv.label} (${lv.elo} ELO)${tcLabel}`;
    $('name-top').textContent = state.orientation === 'w' ? botName : myName;
    $('name-bottom').textContent = state.orientation === 'w' ? myName : botName;
    $('elo-top').textContent = state.orientation === 'w' ? lv.elo + ' ELO' : '';
    $('elo-bottom').textContent = state.orientation === 'w' ? '' : lv.elo + ' ELO';
  }
}

function renderAll() {
  renderBoard();
  renderMovelist();
  renderCaptured();
  updateStatus();
  renderClocks();
  renderArrows();
  const inAnalysis = state.mode === 'analysis';
  $('eval-bar').classList.toggle('hidden', !inAnalysis);
  $('analysis-controls').classList.toggle('hidden', !inAnalysis);
  $('btn-undo').disabled = state.mode !== 'local' || state.engineBusy || !state.game.history().length;
  $('btn-hint').disabled = state.mode !== 'local' || state.engineBusy || state.gameOver || state.game.turn() !== state.playerColor;
}

/* ================= Game flow ================= */
function playMoveSounds(move) {
  if (move.captured) sounds.capture();
  else if (move.flags.includes('k') || move.flags.includes('q')) sounds.castle();
  else sounds.move();
  if (move.promotion) sounds.promote();
}

function afterMove(move) {
  clearSelection();
  clearShapes(); // any move wipes drawn arrows/markers
  playMoveSounds(move);

  if (state.mode === 'online') {
    // the server is authoritative and will send the game-over message
    if (state.game.isCheck()) setTimeout(() => sounds.check(), 60);
    renderAll();
    return;
  }

  // timed play vs the computer: increment goes to whoever just moved
  if (state.localTc && state.clocks) state.clocks[move.color] += state.localTc.incMs;

  state.gameOver = checkGameEnd();
  renderAll();

  if (!state.gameOver && state.premove) {
    // a premove was queued while the computer/opponent was moving
    runQueuedPremove();
    return;
  }
  if (!state.gameOver && state.game.turn() !== state.playerColor) {
    engineMove();
  }
}

function checkGameEnd() {
  if (state.mode === 'online') return false; // server decides; it will message us
  const g = state.game;
  if (g.isCheckmate()) {
    const winner = g.turn() === 'w' ? 'b' : 'w';
    setTimeout(() => {
      sounds[winner === state.playerColor ? 'win' : 'lose']();
      showGameOver(winner === state.playerColor ? 'You win! 🏆' : 'Computer wins', 'Checkmate', winner);
    }, 450);
    return true;
  }
  const drawReasons = [
    [g.isStalemate(), 'Stalemate'],
    [g.isThreefoldRepetition(), 'Threefold repetition'],
    [g.isInsufficientMaterial(), 'Insufficient material'],
    [g.isDrawByFiftyMoves(), 'Fifty-move rule'],
    [g.isDraw(), 'Draw'],
  ];
  for (const [cond, reason] of drawReasons) {
    if (cond) {
      setTimeout(() => { sounds.draw(); showGameOver('Draw', reason, null); }, 450);
      return true;
    }
  }
  if (g.isCheck()) setTimeout(() => sounds.check(), 60);
  return false;
}

function showGameOver(title, reason, winner) {
  $('gameover-title').textContent = title;
  $('gameover-reason').textContent = reason;
  rateBotGame(winner);
  const rmOnline = $('btn-rematch-online');
  rmOnline.classList.toggle('hidden', state.mode !== 'online');
  rmOnline.disabled = false;
  rmOnline.textContent = '🔁 Rematch';
  $('btn-rematch').textContent = 'New Game';
  $('gameover-modal').classList.remove('hidden');
}

// Rate a finished vs-computer game for logged-in players (the server owns
// the Elo; guests get nothing). winner: 'w' | 'b' | null (draw).
async function rateBotGame(winner) {
  if (state.mode !== 'local' || !account.user || state.botRated) return;
  if (winner === undefined) return; // online game-over path
  const moves = uciHistory();
  if (!moves.length) return;
  state.botRated = true;
  const r = await account.req('/api/game/bot', {
    level: state.level,
    playerColor: state.playerColor,
    winner,
    moves,
    reason: $('gameover-reason').textContent,
  });
  if (r.error) return;
  account.user = { ...account.user, ...r.user };
  account.renderHeader();
  const d = r.elo.delta >= 0 ? `+${r.elo.delta}` : String(r.elo.delta);
  $('gameover-reason').textContent += ` · Elo ${r.elo.after} (${d})`;
}

function tryPlayerMove(from, to, promotion) {
  if (state.gameOver) return false;
  if (state.mode === 'online') {
    if (!online.connected || !state.opponentConnected) return false;
    if (state.game.turn() !== state.playerColor) return tryPremove(from, to);
  } else {
    if (state.game.turn() !== state.playerColor) return tryPremove(from, to);
    if (state.engineBusy) return false;
  }
  const piece = state.game.get(from);
  if (!piece || piece.color !== state.playerColor) return false;

  if (isPromotion(from, to) && !promotion) {
    state.pendingPromo = { from, to };
    openPromoModal();
    return true; // modal will complete the move
  }
  if (state.mode === 'online') {
    // validate locally for instant feedback, but the server applies it
    const legal = state.game.moves({ verbose: true }).some((m) => m.from === from && m.to === to);
    if (!legal) return false;
    online.sendMove(from, to, promotion);
    return true;
  }
  const move = safeMove({ from, to, promotion });
  if (!move) return false;
  afterMove(move);
  return true;
}

function engineMove() {
  if (state.mode !== 'local' || state.gameOver || state.engineBusy || engine.busy) return;
  state.engineBusy = true;
  engineStatusEl.textContent = 'engine: thinking';
  engineStatusEl.className = 'engine-status busy';
  renderAll();

  const lv = LEVELS[state.level];
  engine.position(uciHistory());

  // low on time? the bot gets worse — more blunders, shallower search
  const lowTime = botLowTime();
  const blunderChance = lowTime ? lv.lowTimeBlunder : lv.blunderChance;
  const depth = lowTime ? lv.lowTimeDepth : lv.depth;
  const blunder = Math.random() < blunderChance;
  const gen = state.botGen;

  // human-like pause: longer in complicated positions, longer for weaker bots
  const thinkMs = botThinkMs();
  const search = () => {
    // the game/new position may have changed while we were "thinking"
    if (gen !== state.botGen || state.mode !== 'local' || state.gameOver) {
      state.engineBusy = false;
      renderAll();
      return;
    }
    engine.requestBest(blunder ? 1 : depth, (uci) => {
      if (gen !== state.botGen) return; // a new game started; drop this reply
      state.engineBusy = false;
      engineStatusEl.textContent = 'engine: ready';
      engineStatusEl.className = 'engine-status ready';
      if (!uci || state.gameOver) { renderAll(); return; }
      let mv = parseUci(uci);
      if (blunder) {
        // sometimes play a random legal move instead
        const legal = state.game.moves({ verbose: true });
        if (legal.length) mv = legal[Math.floor(Math.random() * legal.length)];
      }
      const move = safeMove({ from: mv.from, to: mv.to, promotion: mv.promotion });
      if (move) afterMove(move);
      else renderAll();
    });
  };
  setTimeout(search, thinkMs);
}

/* ---------- bot "personality": thinking time & time-trouble blunders ---------- */
function parseLocalTc(tc) {
  // "3+2" -> 3 min base + 2 s increment
  const m = /^(\d+)\+(\d+)$/.exec(tc);
  if (!m) return null;
  return { baseMs: parseInt(m[1], 10) * 60000, incMs: parseInt(m[2], 10) * 1000 };
}

function botClock() {
  if (!state.clocks) return null;
  return state.clocks[state.playerColor === 'w' ? 'b' : 'w'];
}

function botLowTime() {
  const bot = botClock();
  if (!bot || !state.initialClockMs) return false;
  return bot / state.initialClockMs < 0.25; // under a quarter of the start time
}

// Rough "how complicated is this position" score (~0 quiet .. 5 wild):
// wide choice, many captures, checks flying around, being in check yourself.
function positionComplexity(g) {
  g = g || state.game;
  const moves = g.moves({ verbose: true });
  let captures = 0, checks = 0;
  for (const m of moves) {
    if (m.captured) captures++;
    g.move(m);
    if (g.inCheck()) checks++;
    g.undo();
  }
  let c = 0;
  c += Math.max(0, moves.length - 20) * 0.06;
  c += captures * 0.25;
  c += checks * 0.6;
  if (g.inCheck()) c += 0.8;
  return c;
}

function botThinkMs() {
  const lv = LEVELS[state.level];
  const complexity = Math.min(3, positionComplexity());
  let ms = lv.thinkBase + Math.round(complexity * lv.thinkComplexity);
  ms = Math.round(ms * (0.8 + Math.random() * 0.5)); // vary it a little
  // never burn more than ~12% of the remaining clock (but still take a moment —
  // a bot down to its last few hundred milliseconds realistically flags)
  const bot = botClock();
  if (bot !== null) ms = Math.min(ms, Math.max(600, Math.round(bot * 0.12)));
  return ms;
}

// side `loser` ran out of time in a timed game vs the computer
function localTimeout(loser) {
  if (state.gameOver) return;
  state.gameOver = true;
  state.botGen = (state.botGen || 0) + 1; // stop any pending bot reply
  const botLost = loser !== state.playerColor;
  setTimeout(() => {
    sounds[botLost ? 'win' : 'lose']();
    showGameOver(botLost ? 'You win! 🏆' : 'Computer wins', botLost ? 'Computer ran out of time' : 'You ran out of time', botLost ? state.playerColor : (state.playerColor === 'w' ? 'b' : 'w'));
  }, 200);
  renderAll();
}

function parseUci(uci) {
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined };
}

function uciHistory() {
  return state.game.history({ verbose: true }).map((m) => m.from + m.to + (m.promotion || ''));
}

function maybeEngineMove() {
  if (!engine.ready || state.mode !== 'local') return;
  if (state.game.turn() !== state.playerColor && !state.gameOver && !state.engineBusy) engineMove();
}

/* ================= Hint ================= */
function requestHint() {
  if (state.engineBusy || state.gameOver || state.game.turn() !== state.playerColor) return;
  $('btn-hint').disabled = true;
  engine.position(uciHistory());
  engine.requestBest(12, (uci) => {
    $('btn-hint').disabled = false;
    if (!uci) return;
    const mv = parseUci(uci);
    state.hintSquares = { from: mv.from, to: mv.to };
    renderBoard();
    sounds.select();
    setTimeout(() => {
      state.hintSquares = null;
      renderBoard();
    }, 2500);
  });
}

/* ================= Undo ================= */
function undo() {
  if (state.mode === 'online' || state.engineBusy) return;
  const g = state.game;
  if (!g.history().length) return;
  // Undo until it's the player's turn again (usually 2 plies vs the computer)
  let undone = 0;
  do {
    g.undo();
    undone++;
  } while (undone < 2 && g.history().length && g.turn() !== state.playerColor);
  state.gameOver = false;
  $('gameover-modal').classList.add('hidden');
  clearSelection();
  sounds.select();
  renderAll();
}

/* ================= Selection (click-to-move) ================= */
function clearSelection() {
  state.selected = null;
  state.legalTargets = [];
}

function selectSquare(sq) {
  state.selected = sq;
  state.legalTargets = canPremove()
    ? premoveTargets(sq)
    : state.game.moves({ square: sq, verbose: true });
  sounds.select();
  renderBoard();
}

/* ================= Pointer interactions (drag + click) ================= */
function squareFromEvent(e) {
  const rect = boardEl.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;
  if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) return null;
  const col = Math.floor((x / rect.width) * 8);
  const row = Math.floor((y / rect.height) * 8);
  const whiteAtBottom = state.orientation === 'w';
  const f = whiteAtBottom ? col : 7 - col;
  const r = whiteAtBottom ? 7 - row : row;
  return squareName(f, r);
}

/* ================= Analysis integration ================= */
analysis.init({
  state,
  renderAll,
  renderBoard,
  setStatus,
  closeModals: () => {
    for (const id of ['setup-modal', 'promo-modal', 'draw-modal', 'gameover-modal', 'home-view', 'profile-view']) {
      $(id).classList.add('hidden');
    }
  },
});

function canInteract() {
  if (state.gameOver || state.mode === 'analysis') return false;
  if (state.mode === 'online') {
    return online.connected && state.opponentConnected &&
      (state.game.turn() === state.playerColor || canPremove());
  }
  return (state.game.turn() === state.playerColor && !state.engineBusy) || canPremove();
}

boardEl.addEventListener('contextmenu', (e) => e.preventDefault());

boardEl.addEventListener('pointerdown', (e) => {
  sounds.unlock();
  const sq = squareFromEvent(e);

  // right button (or touch long-press below): draw arrows / circle markers
  if (e.button === 2) {
    if (sq) state.arrowDrag = { from: sq, to: sq, color: arrowColor(e) };
    return;
  }
  if (e.button !== 0) return;

  // any left click clears drawn shapes and starts a fresh premove if queued
  clearShapes();
  if (state.premove) {
    clearPremove();
    renderArrows();
  }

  // touch: hold ~0.45 s without moving to start drawing an arrow
  if (e.pointerType === 'touch' || e.pointerType === 'pen') {
    clearTimeout(state.lpTimer);
    state.lpTimer = setTimeout(() => {
      if (state.drag && !state.drag.moved) state.drag = null; // cancel pending piece drag
      state.arrowDrag = { from: sq, to: sq, color: 'red', touch: true };
      sounds.select();
    }, 450);
  }

  if (!canInteract()) return;
  if (!sq) return;
  const piece = state.game.get(sq);
  if (!piece || piece.color !== state.playerColor) {
    // maybe a selected piece can move here
    if (state.selected && state.legalTargets.some((m) => m.to === sq)) {
      tryPlayerMove(state.selected, sq);
    } else clearSelection(), renderBoard();
    return;
  }
  // start potential drag + click-select
  state.drag = { from: sq, moved: false, startX: e.clientX, startY: e.clientY, img: null };
  state.selected = sq;
  state.legalTargets = canPremove()
    ? premoveTargets(sq)
    : state.game.moves({ square: sq, verbose: true });
  renderBoard();
  try { boardEl.setPointerCapture(e.pointerId); } catch { /* synthetic or stale pointer */ }
});

boardEl.addEventListener('pointermove', (e) => {
  // in-progress arrow drawing (right button held, or touch after long-press)
  if (state.arrowDrag) {
    const sq = squareFromEvent(e);
    if (sq) state.arrowDrag.to = sq;
    renderArrows();
    if (!state.arrowDrag.touch) return; // right-button drag: not a piece drag
  }
  const d = state.drag;
  if (!d) return;
  const dist = Math.hypot(e.clientX - d.startX, e.clientY - d.startY);
  if (!d.moved && dist > 6) {
    clearTimeout(state.lpTimer); // finger moved: no long-press arrow
    d.moved = true;
    const piece = state.game.get(d.from);
    if (piece) {
      const img = document.createElement('img');
      img.src = pieceImg(piece);
      img.className = 'drag-piece';
      dragLayer.appendChild(img);
      d.img = img;
      const srcEl = boardEl.querySelector(`[data-square="${d.from}"]`);
      if (srcEl) srcEl.classList.add('drag-source');
    }
  }
  if (d.moved && d.img) {
    d.img.style.left = e.clientX + 'px';
    d.img.style.top = e.clientY + 'px';
  }
});

boardEl.addEventListener('pointerup', (e) => {
  clearTimeout(state.lpTimer);
  // finish arrow / marker drawing
  if (state.arrowDrag && (e.button === 2 || state.arrowDrag.touch)) {
    if (state.arrowDrag.touch) {
      // touch: update the target square to where the finger lifted
      const sq = squareFromEvent(e);
      if (sq) state.arrowDrag.to = sq;
    }
    commitShape();
    return;
  }
  const d = state.drag;
  if (!d) return;
  state.drag = null;
  if (d.img) d.img.remove();
  const srcEl = boardEl.querySelector(`[data-square="${d.from}"]`);
  if (srcEl) srcEl.classList.remove('drag-source');

  const target = squareFromEvent(e);
  if (d.moved) {
    // drag & drop
    if (target && target !== d.from) {
      const wasSelected = state.selected === d.from;
      const ok = tryPlayerMove(d.from, target);
      if (!ok && wasSelected) { clearSelection(); renderBoard(); }
    } else {
      renderBoard(); // snapped back; keep selection
    }
  } else {
    // click (no drag): move to a legal target, reselect another own piece, or deselect
    if (target && target !== d.from) {
      if (state.legalTargets.some((m) => m.to === target)) {
        tryPlayerMove(d.from, target);
      } else {
        const p = state.game.get(target);
        if (p && p.color === state.playerColor) selectSquare(target);
        else { clearSelection(); renderBoard(); }
      }
    }
    // clicking the same square again keeps it selected
  }
});

boardEl.addEventListener('pointercancel', () => {
  clearTimeout(state.lpTimer);
  state.arrowDrag = null;
  renderArrows();
  const d = state.drag;
  state.drag = null;
  if (d && d.img) d.img.remove();
  renderBoard();
});

/* ================= Promotion modal ================= */
function openPromoModal() {
  const color = state.playerColor;
  const box = $('promo-choices');
  box.innerHTML = '';
  for (const t of ['q', 'r', 'b', 'n']) {
    const btn = document.createElement('button');
    btn.innerHTML = `<img src="${settings.pieceUrl(color + t.toUpperCase())}" alt="${t}">`;
    btn.addEventListener('click', () => {
      $('promo-modal').classList.add('hidden');
      const { from, to } = state.pendingPromo;
      state.pendingPromo = null;
      if (state.mode === 'online') {
        online.sendMove(from, to, t);
        return;
      }
      const move = safeMove({ from, to, promotion: t });
      if (move) afterMove(move);
    });
    box.appendChild(btn);
  }
  $('promo-modal').classList.remove('hidden');
}

/* ================= New game / setup ================= */
let setupColor = 'white';
let setupLevel = 'beginner';
let setupTc = '3+2';
let setupLocalTc = 'none';
let setupColorOnline = 'w';

function bindSeg(id, setter) {
  const seg = $(id);
  seg.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      seg.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('selected'));
      btn.classList.add('selected');
      setter(btn.dataset.value);
    });
  });
}

function startNewGame() {
  // leaving any online room before starting a computer game
  abandonOnlineGameIfRunning();
  if (online.inRoom) online.leave();
  analysis.forceClose();
  const color = setupColor === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : (setupColor === 'white' ? 'w' : 'b');
  state.mode = 'local';
  state.game = new Chess();
  state.playerColor = color;
  state.orientation = color;
  state.level = setupLevel;
  state.gameOver = false;
  state.engineBusy = false;
  state.botGen = (state.botGen || 0) + 1; // cancel any pending bot reply
  state.localTc = setupLocalTc === 'none' ? null : parseLocalTc(setupLocalTc);
  state.clocks = state.localTc ? { w: state.localTc.baseMs, b: state.localTc.baseMs } : null;
  state.initialClockMs = state.localTc ? state.localTc.baseMs : null;
  state.localClockAt = Date.now();
  state.opponentConnected = true;
  state.rematchPending = false;
  state.abandonedGame = false;
  state.botRated = false;
  clearSelection();
  clearPremove();
  clearShapes();
  state.hintSquares = null;
  document.body.classList.remove('mode-online');
  $('btn-draw').classList.add('hidden');
  $('btn-resign').classList.add('hidden');
  $('gameover-modal').classList.add('hidden');
  $('promo-modal').classList.add('hidden');
  $('draw-modal').classList.add('hidden');
  engineStatusEl.textContent = 'engine: loading…';
  engineStatusEl.className = 'engine-status';
  engine.reset();
  engine.setLevel(setupLevel);
  renderSettingsSummary();
  renderAll();
  setStatus(color === 'w' ? 'Your move.' : 'Computer starts…');
  maybeEngineMove();
}

/* ================= Clocks (online) ================= */
function formatClock(ms) {
  ms = Math.max(0, ms);
  const s = Math.ceil(ms / 1000);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function renderClocks() {
  const show = state.clocks && (state.mode === 'online' || state.mode === 'local');
  $('clock-top').classList.toggle('hidden', !show);
  $('clock-bottom').classList.toggle('hidden', !show);
  if (!show) return;
  const topColor = state.orientation === 'w' ? 'b' : 'w';
  const bottomColor = topColor === 'w' ? 'b' : 'w';
  const turn = state.game.turn();
  for (const [elId, color] of [['clock-top', topColor], ['clock-bottom', bottomColor]]) {
    const el = $(elId);
    el.textContent = formatClock(state.clocks[color]);
    el.classList.toggle('active', !state.gameOver && turn === color);
    el.classList.toggle('low', state.clocks[color] < 30000);
  }
}

// smooth local countdown between server syncs / between ticks vs the computer
setInterval(() => {
  if (state.mode === 'online' && state.clocks && !state.gameOver) {
    const turn = state.game.turn();
    const drift = Date.now() - state.clockSyncAt;
    if (drift > 0) state.clocks[turn] = Math.max(0, state.clocks[turn] - drift);
  } else if (state.mode === 'local' && state.clocks && !state.gameOver) {
    const turn = state.game.turn();
    const now = Date.now();
    const drift = now - state.localClockAt;
    if (drift > 0) {
      state.clocks[turn] = Math.max(0, state.clocks[turn] - drift);
      state.localClockAt = now;
      if (state.clocks[turn] === 0) localTimeout(turn);
    }
  }
  renderClocks();
}, 250);

/* ================= Online game ================= */
const END_REASONS = {
  checkmate: 'Checkmate',
  resign: 'Resignation',
  abandon: 'Opponent left the game',
  timeout: 'Time out',
  'draw-agreed': 'Draw by agreement',
  stalemate: 'Stalemate',
  threefold: 'Threefold repetition',
  insufficient: 'Insufficient material',
  'fifty-move': 'Fifty-move rule',
  draw: 'Draw',
};

// Leaving a running online game (New Game button) loses it by abandonment.
// Called before opening the setup dialog or starting another game.
function abandonOnlineGameIfRunning() {
  if (state.mode === 'online' && online.inRoom && !state.gameOver) {
    state.abandonedGame = true;
    online.abandon();
  }
}

function enterOnlineGame(msg) {
  analysis.forceClose();
  state.mode = 'online';
  state.game = new Chess();
  for (const uci of msg.moves || []) {
    const mv = { from: uci.slice(0, 2), to: uci.slice(2, 4) };
    if (uci[4]) mv.promotion = uci[4];
    safeMove(mv);
  }
  state.playerColor = msg.color;
  state.orientation = msg.color;
  state.tc = msg.tc;
  state.opponentName = msg.color === 'w' ? (msg.black || 'Guest') : (msg.white || 'Guest');
  state.clocks = { w: msg.wms, b: msg.bms };
  state.clockSyncAt = Date.now();
  state.gameOver = !!msg.over;
  state.opponentConnected = msg.opponentConnected !== false;
  state.rematchPending = false;
  state.abandonedGame = false;
  state.engineBusy = false;
  clearSelection();
  clearPremove();
  clearShapes();
  state.hintSquares = null;
  document.body.classList.add('mode-online');
  $('btn-draw').classList.remove('hidden');
  $('btn-resign').classList.remove('hidden');
  $('setup-modal').classList.add('hidden');
  $('promo-modal').classList.add('hidden');
  $('draw-modal').classList.add('hidden');
  $('gameover-modal').classList.add('hidden');
  $('online-waiting').classList.add('hidden');
  $('online-join').classList.add('hidden');
  renderSettingsSummary();
  renderAll();
  if (msg.over && msg.reason) {
    showGameOverFromServer(msg.reason, msg.winner);
  } else {
    setStatus(msg.color === state.game.turn() ? 'Your move.' : "Opponent's move…");
  }
}

function showGameOverFromServer(reason, winner, elo) {
  const iWin = winner === state.playerColor;
  state.gameOver = true;
  clearPremove();
  clearSelection();
  renderAll();

  // Elo outcome for logged-in players
  let eloText = '';
  if (elo && account.user) {
    account.user.rating = elo.rating;
    account.renderHeader();
    const d = elo.delta >= 0 ? `+${elo.delta}` : String(elo.delta);
    eloText = ` · Elo ${elo.rating} (${d})`;
  }

  if (state.abandonedGame) {
    // user left via New Game: no modal, just reflect the loss in the status bar
    state.abandonedGame = false;
    setStatus('You left the game — counted as a loss.' + eloText, 'alert');
    return;
  }
  const title = winner ? (iWin ? 'You win! 🏆' : 'You lose') : 'Draw';
  showGameOver(title, (END_REASONS[reason] || reason) + eloText);
  sounds[winner ? (iWin ? 'win' : 'lose') : 'draw']();
}

function handleOnlineMove(msg) {
  const move = safeMove({ from: msg.from, to: msg.to, promotion: msg.promotion || undefined });
  if (!move) return; // out of sync — server clock messages will correct us
  const premove = state.premove ? { ...state.premove } : null;
  state.clocks = { w: msg.wms, b: msg.bms };
  state.clockSyncAt = Date.now();
  afterMove(move);

  if (!premove) return;
  clearPremove();
  if (!state.gameOver && !state.game.isGameOver() && state.game.turn() === state.playerColor) {
    tryPlayerMove(premove.from, premove.to, premove.promotion);
  }
  renderAll();
}

function openSetupModal(tab = 'computer') {
  $('setup-modal').classList.remove('hidden');
  switchTab(tab);
}

function switchTab(tab) {
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('selected', b.dataset.tab === tab));
  $('tab-computer').classList.toggle('hidden', tab !== 'computer');
  $('tab-online').classList.toggle('hidden', tab !== 'online');
}

function joinOnlineGame(rawCode) {
  const id = String(rawCode || '').trim().toUpperCase();
  if (!/^[A-Z2-9]{5}$/.test(id)) {
    setStatus('Enter a valid 5-character game code.', 'alert');
    return false;
  }
  sounds.unlock();
  abandonOnlineGameIfRunning();
  online.leave();
  openSetupModal('online');
  $('online-waiting').classList.add('hidden');
  $('online-join').classList.remove('hidden');
  $('online-join').querySelector('.waiting-title').textContent = 'Joining game ' + id + '…';
  online.connect();
  online.join(id);
  return true;
}

function maybeAutoJoin() {
  const hashMatch = /#g=([A-Z2-9]{5})/i.exec(location.hash);
  const params = new URLSearchParams(location.search);
  const id = String(hashMatch ? hashMatch[1] : (params.get('g') || params.get('game') || '')).toUpperCase();
  if (!/^[A-Z2-9]{5}$/.test(id)) return false;
  history.replaceState(null, '', location.pathname);
  return joinOnlineGame(id);
}

online.setHandlers({
  onCreated: (msg) => {
    const link = `${location.origin}${location.pathname}#g=${msg.id}`;
    $('game-link').value = link;
    $('game-code').textContent = msg.id;
    $('online-waiting').classList.remove('hidden');
    setStatus(`Game created! Waiting for your friend… (code: ${msg.id})`);
  },
  onStart: (msg) => enterOnlineGame(msg),
  onMove: (msg) => handleOnlineMove(msg),
  onClock: (msg) => {
    state.clocks = { w: msg.wms, b: msg.bms };
    state.clockSyncAt = Date.now();
    renderClocks();
  },
  onGameOver: (msg) => {
    $('draw-modal').classList.add('hidden');
    showGameOverFromServer(msg.reason, msg.winner, msg.elo);
  },
  onDrawOffer: () => {
    if (!state.gameOver) {
      $('draw-modal').classList.remove('hidden');
      sounds.select();
    }
  },
  onDrawPending: () => setStatus('Draw offered — waiting for opponent…'),
  onDrawDeclined: () => setStatus('Draw declined.'),
  onRematchOffer: () => {
    const btn = $('btn-rematch-online');
    btn.disabled = false;
    btn.textContent = '✅ Accept Rematch';
    setStatus('Opponent wants a rematch!');
  },
  onRematchPending: () => {
    state.rematchPending = true;
    const btn = $('btn-rematch-online');
    btn.disabled = true;
    btn.textContent = '⏳ Waiting for opponent…';
  },
  onPeerLeft: () => {
    state.opponentConnected = false;
    clearPremove();
    renderAll();
  },
  onPeerBack: () => {
    state.opponentConnected = true;
    renderAll();
  },
  onClose: () => {
    if (state.mode === 'online') {
      clearPremove();
      setStatus('Connection lost — reconnecting…', 'alert');
    }
  },
  onError: (msg) => {
    const joinBox = $('online-join');
    if (!joinBox.classList.contains('hidden')) {
      joinBox.querySelector('.waiting-title').textContent = '⚠ ' + msg.msg;
    } else {
      setStatus(msg.msg, 'alert');
    }
  },
});

function bindUI() {
  bindSeg('seg-color', (v) => (setupColor = v));
  bindSeg('seg-level', (v) => (setupLevel = v));
  bindSeg('seg-tc-local', (v) => (setupLocalTc = v));
  bindSeg('seg-tc', (v) => (setupTc = v));
  bindSeg('seg-color-online', (v) => (setupColorOnline = v));

  // setup tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('btn-start').addEventListener('click', () => {
    $('setup-modal').classList.add('hidden');
    sounds.unlock();
    startNewGame();
  });

  // online: create / join
  $('btn-create').addEventListener('click', () => {
    sounds.unlock();
    abandonOnlineGameIfRunning(); // leaving a running game loses it
    online.leave();
    $('online-waiting').classList.add('hidden');
    online.connect();
    online.createGame(setupTc, setupColorOnline);
  });
  $('btn-join-code').addEventListener('click', () => joinOnlineGame($('join-code').value));
  $('join-code').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') joinOnlineGame(e.target.value);
  });
  $('btn-copy-link').addEventListener('click', async () => {
    const input = $('game-link');
    input.select();
    let copied = false;
    try {
      await navigator.clipboard.writeText(input.value);
      copied = true;
    } catch {
      try { copied = document.execCommand('copy'); } catch { copied = false; }
    }
    $('btn-copy-link').textContent = copied ? '✅' : '⚠';
    setStatus(copied ? 'Game link copied — send it to your friend.' : 'Select the link and copy it manually.');
    setTimeout(() => ($('btn-copy-link').textContent = '📋'), 1400);
  });
  $('btn-cancel-wait').addEventListener('click', () => {
    online.leave();
    $('online-waiting').classList.add('hidden');
  });

  // online: in-game actions
  $('btn-resign').addEventListener('click', () => {
    if (state.gameOver) return;
    if (window.confirm('Resign the game?')) online.resign();
  });
  $('btn-draw').addEventListener('click', () => {
    if (state.gameOver) return;
    online.drawOffer();
    setStatus('Draw offered — waiting for opponent…');
  });
  $('btn-draw-accept').addEventListener('click', () => {
    $('draw-modal').classList.add('hidden');
    online.drawAccept();
  });
  $('btn-draw-decline').addEventListener('click', () => {
    $('draw-modal').classList.add('hidden');
    online.drawDecline();
  });
  $('btn-rematch-online').addEventListener('click', () => {
    online.rematch();
    $('btn-rematch-online').disabled = true;
    $('btn-rematch-online').textContent = '⏳ Waiting for opponent…';
  });

  $('btn-newgame').addEventListener('click', () => {
    abandonOnlineGameIfRunning(); // New Game while playing online = loss by abandonment
    openSetupModal(state.mode === 'online' ? 'online' : 'computer');
  });
  $('btn-newgame-top').addEventListener('click', () => {
    abandonOnlineGameIfRunning();
    openSetupModal(state.mode === 'online' ? 'online' : 'computer');
  });
  $('btn-setup-close').addEventListener('click', () => $('setup-modal').classList.add('hidden'));
  $('btn-rematch').addEventListener('click', () => {
    $('gameover-modal').classList.add('hidden');
    openSetupModal(state.mode === 'online' ? 'online' : 'computer');
  });
  $('btn-undo').addEventListener('click', undo);
  $('btn-hint').addEventListener('click', requestHint);

  // analysis
  $('an-first').addEventListener('click', () => analysis.first());
  $('an-prev').addEventListener('click', () => analysis.prev());
  $('an-next').addEventListener('click', () => analysis.next());
  $('an-last').addEventListener('click', () => analysis.last());
  $('an-close').addEventListener('click', () => analysis.close());
  $('btn-analyze').addEventListener('click', () => {
    const uci = uciHistory(); // the finished game is still in state.game
    analysis.open(uci, state.orientation);
  });
  movelistEl.addEventListener('click', (e) => {
    if (state.mode !== 'analysis') return;
    const td = e.target.closest('td.move');
    if (td && td.dataset.ply) analysis.goTo(parseInt(td.dataset.ply, 10));
  });

  // front page
  document.querySelector('.brand').addEventListener('click', showHome);
  $('btn-home-close').addEventListener('click', hideHome);
  $('btn-home-computer').addEventListener('click', () => { hideHome(); openSetupModal('computer'); });
  $('btn-home-online').addEventListener('click', () => { hideHome(); openSetupModal('online'); });

  document.addEventListener('pointerdown', () => sounds.unlock(), { once: true });
}

/* ================= Front page ================= */
function renderHomeAccount() {
  const el = $('home-account-buttons');
  if (!el) return;
  if (account.user) {
    const b = document.createElement('button');
    b.className = 'btn';
    b.textContent = `👤 ${account.user.username} · ${Math.round(account.user.rating)} — View profile`;
    b.addEventListener('click', () => openProfile(account.user.username));
    el.innerHTML = '';
    el.appendChild(b);
  } else {
    el.innerHTML = '<button id="home-login" class="btn">Log in</button><button id="home-signup" class="btn btn-primary">Sign up</button>';
    $('home-login').addEventListener('click', () => account.openAuthModal('login'));
    $('home-signup').addEventListener('click', () => account.openAuthModal('signup'));
  }
}

function showHome() {
  renderHomeAccount();
  $('home-view').classList.remove('hidden');
}

function hideHome() {
  $('home-view').classList.add('hidden');
}

/* ================= Boot ================= */
initSettings();
// re-render the board when the piece set / board theme changes
document.addEventListener('novachess:appearance-changed', () => {
  renderBoard();
  renderCaptured();
});
engineStatusEl.textContent = 'engine: idle';
engineStatusEl.className = 'engine-status';
initAccount();
// keep the ws auth token in sync with the logged-in account (null = guest)
online.authToken = account.token;
account.onChange = () => {
  online.authToken = account.token;
  renderHomeAccount();
};
bindUI();
renderSettingsSummary();
renderAll();
setStatus('Welcome to NovaChess — pick a game mode to begin.');
if (!maybeAutoJoin()) showHome();
// if the hash appears after load (e.g. user pastes a join link in the same tab)
window.addEventListener('hashchange', () => {
  if (!online.inRoom && location.hash) maybeAutoJoin();
});

// Test hook (used by automated tests; harmless in production)
window.__nova = { state, engine, online, analysis, tryPlayerMove, renderAll, startNewGame, showHome, hideHome,
  debug: { positionComplexity, botThinkMs, botLowTime, parseLocalTc } };
