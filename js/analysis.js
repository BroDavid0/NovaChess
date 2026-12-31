// Game analysis: replay a finished game move by move with a Stockfish
// evaluation bar and best-move suggestions. Reuses the main board.
// On open, a chess.com-style "game review" runs over every position and
// classifies each move (Brilliant, Great, Best, Excellent, Good, Book,
// Inaccuracy, Mistake, Blunder, Forced) plus an accuracy % per side.
import { Chess } from '../vendor/chess.js';
import { engine } from './engine.js';
import { sounds } from './sounds.js';

const $ = (id) => document.getElementById(id);

const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

// Classification metadata: label, badge symbol and chess.com-like colors.
export const CLS = {
  brilliant:   { label: 'Brilliant',    sym: '!!', color: '#26c2a3', icon: '💎' },
  great:       { label: 'Great find',  sym: '!',  color: '#5aab3c', icon: '🔥' },
  best:        { label: 'Best move',   sym: '★',  color: '#96bc4b', icon: '⭐' },
  excellent:   { label: 'Excellent',   sym: '✓',  color: '#96bc4b', icon: '✅' },
  good:        { label: 'Good',        sym: '✓',  color: '#b6bd2f', icon: '👍' },
  book:        { label: 'Book move',   sym: '📖', color: '#a88865', icon: '📖' },
  inaccuracy:  { label: 'Inaccuracy',  sym: '?!', color: '#f7c631', icon: '🤔' },
  mistake:     { label: 'Mistake',     sym: '?',  color: '#e8913a', icon: '😬' },
  blunder:     { label: 'Blunder',     sym: '??', color: '#fa412d', icon: '💀' },
  forced:      { label: 'Forced',      sym: '→',  color: '#9aa3b2', icon: '🎯' },
};

// small opening book (uci prefixes): moves matching these are "Book"
const BOOK_LINES = [
  'e2e4 e7e5 g1f3 b8c6 f1b5 a7a6', 'e2e4 e7e5 g1f3 b8c6 f1c4', 'e2e4 e7e5 g1f3 b8c6',
  'e2e4 e7e5 g1f3 g8f6 d2d3', 'e2e4 e7e5 g1f3', 'e2e4 e7e5 f1c4',
  'e2e4 c7c5 g1f3 d7d6', 'e2e4 c7c5', 'e2e4 c7c6 d2d4', 'e2e4 c7c6',
  'e2e4 e7e6 d2d4 d7d5', 'e2e4 e7e6', 'e2e4 d7d5', 'e2e4 g7g6 d2d4 f8g7',
  'e2e4 g7g6', 'e2e4',
  'd2d4 d7d5 c2c4 e7e6', 'd2d4 d7d5 c2c4 c7c6', 'd2d4 d7d5 c2c4',
  'd2d4 g8f6 c2c4 e7e6', 'd2d4 g8f6 c2c4 g7g6', 'd2d4 g8f6 c2c4 g8f6',
  'd2d4 g8f6 g1f3', 'd2d4 f7f5 g2g3', 'd2d4 d7d5 g1f3', 'd2d4 d7d5', 'd2d4 g8f6', 'd2d4',
  'g1f3 d7d5 d2d4', 'g1f3 g8f6 c2c4 e7e6', 'g1f3 g8f6 c2c4 g7g6', 'g1f3 g8f6 c2c4',
  'g1f3 d7d5 g2g3 g8f6', 'g1f3 d7d5', 'g1f3 g8f6', 'g1f3',
  'c2c4 e7e5 g1f3', 'c2c4 e7e5', 'c2c4 g8f6 d2d4', 'c2c4', 'b2b4',
];

// opening names by uci move prefix — the deepest fully-played line wins
const OPENINGS = [
  ['e2e4', "King's Pawn Opening"],
  ['e2e4 e7e5', 'Open Game'],
  ['e2e4 e7e5 g1f3', "King's Knight Opening"],
  ['e2e4 e7e5 g1f3 b8c6 f1b5 a7a6', 'Ruy Lopez — Morphy Defense'],
  ['e2e4 e7e5 g1f3 b8c6 f1b5', 'Ruy Lopez'],
  ['e2e4 e7e5 g1f3 b8c6 f1b5 f7f5', 'Ruy Lopez — Schliemann'],
  ['e2e4 e7e5 g1f3 b8c6 f1c4 b2b4', 'Evans Gambit'],
  ['e2e4 e7e5 g1f3 b8c6 f1c4 f7f5', 'Italian Gambit'],
  ['e2e4 e7e5 g1f3 b8c6 f1c4', 'Italian Game'],
  ['e2e4 e7e5 g1f3 b8c6 d2d4', 'Scotch Game'],
  ['e2e4 e7e5 g1f3 b8c6 c2c3', 'Ponziani Opening'],
  ['e2e4 e7e5 g1f3 g8f6', 'Petrov Defense'],
  ['e2e4 e7e5 g1f3 d7d6', 'Philidor Defense'],
  ['e2e4 e7e5 f1c4', "Bishop's Opening"],
  ['e2e4 e7e5 f2f4', "King's Gambit"],
  ['e2e4 e7e5 b1c3', 'Vienna Game'],
  ['e2e4 e7e5 d2d4', 'Center Game'],
  ['e2e4 c7c5', 'Sicilian Defense'],
  ['e2e4 c7c5 g1f3 d7d6 d2d4 c5d4 f3d4 g8f6 b1c3 a7a6', 'Sicilian Defense — Najdorf Variation'],
  ['e2e4 c7c5 g1f3 d7d6 d2d4 c5d4 f3d4 g8f6 b1c3 g7g6', 'Sicilian Defense — Dragon Variation'],
  ['e2e4 c7c5 g1f3 d7d6 d2d4 c5d4 f3d4', 'Sicilian Defense — Open'],
  ['e2e4 c7c5 g1f3 b8c6 d2d4 c5d4 f3d4 g8f6 b1c3 e7e5', 'Sicilian Defense — Sveshnikov'],
  ['e2e4 c7c5 g1f3 e7e6', 'Sicilian Defense — Taimanov Variation'],
  ['e2e4 c7c5 g1f3 b8c6', 'Sicilian Defense — Old Sicilian'],
  ['e2e4 c7c5 b1c3', 'Sicilian Defense — Closed'],
  ['e2e4 c7c6', 'Caro-Kann Defense'],
  ['e2e4 c7c6 d2d4 d7d5', 'Caro-Kann Defense — Main Line'],
  ['e2e4 e7e6', 'French Defense'],
  ['e2e4 e7e6 d2d4 d7d5', 'French Defense — Main Line'],
  ['e2e4 d7d5', 'Scandinavian Defense'],
  ['e2e4 g7g6', 'Modern Defense'],
  ['e2e4 d7f6', 'Nimzowitsch Defense'],
  ['d2d4', "Queen's Pawn Opening"],
  ['d2d4 d7d5', 'Closed Game'],
  ['d2d4 d7d5 c2c4 d5c4', "Queen's Gambit Accepted"],
  ['d2d4 d7d5 c2c4 e7e6', "Queen's Gambit Declined"],
  ['d2d4 d7d5 c2c4 c7c6', 'Slav Defense'],
  ['d2d4 d7d5 c2c4', "Queen's Gambit"],
  ['d2d4 g8f6', 'Indian Game'],
  ['d2d4 g8f6 c2c4 e7e6 b1c3 f8b4', 'Nimzo-Indian Defense'],
  ['d2d4 g8f6 c2c4 e7e6 g1f3 b7b6', "Queen's Indian Defense"],
  ['d2d4 g8f6 c2c4 e7e6', 'Indian Game — East Indian'],
  ['d2d4 g8f6 c2c4 g7g6 b1c3 d7d6', "King's Indian Defense"],
  ['d2d4 g8f6 c2c4 g7g6 g1f3 f8g7', "King's Indian Defense"],
  ['d2d4 g8f6 c2c4 g7g6', "King's Indian Defense"],
  ['d2d4 g8f6 c2c4 c7c5', 'Benoni Defense'],
  ['d2d4 g8f6 c2c4', 'Indian Game'],
  ['d2d4 f7f5', 'Dutch Defense'],
  ['g1f3', 'Réti Opening'],
  ['g1f3 d7d5', 'Réti Opening'],
  ['g1f3 g8f6', 'Réti Opening — Symmetrical'],
  ['c2c4', 'English Opening'],
  ['c2c4 e7e5', 'English Opening — Reversed Sicilian'],
  ['c2c4 g8f6', 'English Opening'],
  ['b2b4', 'Polish Opening'],
].map(([p, n]) => [p.split(' '), n]);

const REVIEW_DEPTH = 10;

export const analysis = {
  active: false,
  uci: [],        // full game as uci strings
  ply: 0,         // current position (0 = start, uci.length = final)
  view: null,     // Chess instance at the current ply
  prevGame: null, // finished game to restore on close
  prevMode: 'local',
  prevGameOver: false,
  evalToken: 0,  // discards stale evaluations
  hooks: {},      // { state, renderAll, renderBoard, setStatus, closeModals }
  sans: [],
  // game review
  review: null,   // { token, running, done, positions[], classes[], accuracy: {w, b} }
  reviewToken: 0,

  init(hooks) { this.hooks = hooks; },

  open(uci, orientation) {
    const { state, closeModals } = this.hooks;
    // a previous review may still be running on the engine — stop it
    this.abortReview();
    // analyze at full strength, whatever level the game was played at
    engine.setSkill(20);
    this.prevGame = state.game;
    this.prevMode = state.mode;
    this.prevGameOver = state.gameOver;
    this.uci = [...uci];
    this.ply = this.uci.length;
    this.view = this.buildView(this.ply);
    // full SAN move list for the move list panel
    const full = this.buildView(this.uci.length);
    this.sans = full.history();
    state.mode = 'analysis';
    state.game = this.view;
    state.orientation = orientation || 'w';
    state.selected = null;
    state.legalTargets = [];
    state.hintSquares = null;
    state.premove = null;
    state.engineBusy = false;
    this.active = true;
    state.arrows = [];
    state.circles = [];
    state.arrowDrag = null;
    document.body.classList.add('mode-analysis');
    closeModals();
    this.hideSticker();
    this.render();
    this.updateEval();
    this.startReview();
    sounds.select();
  },

  close() {
    const { state } = this.hooks;
    if (!this.active) return;
    this.active = false;
    this.evalToken++;
    this.abortReview();
    this.restoreEngine();
    state.mode = this.prevMode;
    state.game = this.prevGame;
    state.gameOver = this.prevGameOver;
    state.hintSquares = null;
    state.selected = null;
    state.legalTargets = [];
    document.body.classList.remove('mode-analysis');
    $('an-summary').classList.add('hidden');
    this.hideSticker();
    this.hooks.renderAll();
  },

  // stop analysis without restoring anything (a new game is taking over the board)
  forceClose() {
    if (!this.active) return;
    this.active = false;
    this.evalToken++;
    this.abortReview();
    this.restoreEngine();
    document.body.classList.remove('mode-analysis');
    $('an-summary').classList.add('hidden');
    this.hideSticker();
  },

  // put the engine back to the strength of whatever game we return to
  restoreEngine() {
    const level = this.hooks.state.level;
    engine.setSkill(({ beginner: 0, intermediate: 8, advanced: 20 })[level] ?? 20);
  },

  buildView(ply) {
    const g = new Chess();
    for (let i = 0; i < ply; i++) {
      const u = this.uci[i];
      try { g.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined }); } catch { break; }
    }
    return g;
  },

  goTo(ply) {
    ply = Math.max(0, Math.min(this.uci.length, ply));
    if (ply === this.ply) return;
    const forward = ply > this.ply;
    this.ply = ply;
    this.view = this.buildView(ply);
    const { state } = this.hooks;
    state.game = this.view;
    state.selected = null;
    state.legalTargets = [];
    state.hintSquares = null;
    state.arrows = [];
    state.circles = [];
    if (forward) sounds.move();
    else sounds.select();
    this.render();
    this.updateEval();
  },

  first() { this.goTo(0); },
  prev() { this.goTo(this.ply - 1); },
  next() { this.goTo(this.ply + 1); },
  last() { this.goTo(this.uci.length); },

  hideSticker() {
    const el = $('review-sticker');
    if (el) el.classList.add('hidden');
  },

  updateSticker() {
    const el = $('review-sticker');
    if (!el) return;
    const r = this.review;
    const cls = this.active && r && r.done && this.ply ? r.classes[this.ply - 1] : null;
    const uci = this.ply ? this.uci[this.ply - 1] : null;
    if (!cls || !uci) { el.classList.add('hidden'); return; }
    const meta = CLS[cls];
    if (!meta) { el.classList.add('hidden'); return; }
    const files = 'abcdefgh';
    const to = uci.slice(2, 4);
    const f = files.indexOf(to[0]);
    const rank = parseInt(to[1], 10) - 1;
    if (f < 0 || rank < 0) { el.classList.add('hidden'); return; }
    const white = this.hooks.state.orientation === 'w';
    const col = white ? f : 7 - f;
    const row = white ? 7 - rank : rank;
    el.style.left = ((col + 0.5) / 8 * 100) + '%';
    el.style.top = ((row + 0.5) / 8 * 100) + '%';
    el.style.color = meta.color;
    el.innerHTML = `<span class="sticker-icon">${meta.icon}</span><span class="sticker-label">${meta.label}</span>`;
    el.classList.remove('hidden');
  },

  render() {
    const h = this.hooks;
    h.renderAll();
    const opening = this.openingAt(this.ply);
    h.setStatus(`Analysis — move ${this.ply}/${this.uci.length}` + (this.uci.length && this.ply === this.uci.length ? ' (end)' : '') + (opening ? ` · ${opening}` : ''));
    $('an-first').disabled = this.ply === 0;
    $('an-prev').disabled = this.ply === 0;
    $('an-next').disabled = this.ply === this.uci.length;
    $('an-last').disabled = this.ply === this.uci.length;
    this.updateSticker();
  },

  /* ================= game review (chess.com style) ================= */

  abortReview() {
    if (this.review) this.reviewToken++;
    if (this.review && this.review.running) {
      this.review.running = false;
      this.review.aborted = true;
      engine.stopSearch();
      engine.setMultiPV(1);
    }
    this.review = null;
  },

  startReview() {
    const token = ++this.reviewToken;
    this.review = {
      token, running: true, done: false, aborted: false,
      positions: new Array(this.uci.length + 1).fill(null),
      classes: new Array(this.uci.length).fill(null),
      accuracy: null,
    };
    const n = this.uci.length;
    // MultiPV 2 once the worker is up (it may not exist yet on pages that
    // never started a local game); this callback runs before step(0)'s
    engine.ensureReady(() => {
      if (this.review && this.review.token === token && !this.review.aborted) engine.setMultiPV(2);
    });
    const step = (i) => {
      const r = this.review;
      if (!this.active || !r || r.token !== token || r.aborted) return;
      if (i > n) { this.finishReview(); return; }
      const g = this.buildView(i);
      if (g.isCheckmate()) {
        r.positions[i] = { bestUci: null, gameOver: 'checkmate', cp: null, mate: -100 };
        step(i + 1);
        return;
      }
      if (g.isDraw()) {
        r.positions[i] = { bestUci: null, gameOver: 'draw', cp: 0, mate: null };
        step(i + 1);
        return;
      }
      if (g.moves().length === 0) { // stalemate is covered by isDraw; safety net
        r.positions[i] = { bestUci: null, gameOver: 'draw', cp: 0, mate: null };
        step(i + 1);
        return;
      }
      const fen = g.fen();
      engine.ensureReady(() => {
        if (!this.active || !this.review || this.review.token !== token || this.review.aborted) return;
        engine.analyzePosition(fen, REVIEW_DEPTH, (bestUci, info, info2) => {
          const rr = this.review;
          if (!this.active || !rr || rr.token !== token || rr.aborted) return;
          rr.positions[i] = {
            bestUci,
            cp: info ? info.cp : null,
            mate: info ? info.mate : null,
            bestUci2: info2 ? info2.pv && info2.pv[0] : null,
            cp2: info2 ? info2.cp : null,
            mate2: info2 ? info2.mate : null,
          };
          this.renderReviewProgress(i + 1, n + 1);
          if (this.ply === i) this.updateEval(); // user is sitting on this position
          step(i + 1);
        });
      });
    };
    this.renderReviewProgress(0, n + 1);
    step(0);
  },

  renderReviewProgress(done, total) {
    const el = $('an-summary');
    if (!el || !this.review) return;
    el.classList.remove('hidden');
    const pct = Math.round((done / total) * 100);
    el.innerHTML = `
      <div class="review-progress">
        <div class="review-progress-label">🔎 Reviewing game… ${done}/${total}</div>
        <div class="review-bar"><div class="review-bar-fill" style="width:${pct}%"></div></div>
      </div>`;
  },

  finishReview() {
    const r = this.review;
    if (!r || r.aborted) return;
    r.running = false;
    engine.setMultiPV(1);
    // classify every move
    for (let i = 0; i < this.uci.length; i++) {
      r.classes[i] = this.classifyMove(i);
    }
    r.accuracy = {
      w: this.accuracyFor('w'),
      b: this.accuracyFor('b'),
    };
    r.done = true;
    this.renderSummary();
    this.updateEval();
    this.updateSticker();
    this.hooks.renderAll();
  },

  // eval of a stored position from the side-to-move's perspective, in pawns
  posEval(pos) {
    if (!pos) return null;
    if (pos.gameOver === 'checkmate') return -100; // side to move is mated
    if (pos.gameOver === 'draw') return 0;
    if (pos.mate != null) return pos.mate > 0 ? 100 : -100;
    if (pos.cp != null) return pos.cp / 100;
    return null;
  },

  secondEval(pos) {
    if (!pos || pos.cp2 == null) return null;
    if (pos.mate2 != null) return pos.mate2 > 0 ? 100 : -100;
    return pos.cp2 / 100;
  },

  // rough sacrifice check: the move gives up material that can be taken back
  isSacrifice(gBefore, uciMove) {
    const g = new Chess(gBefore.fen());
    let mv;
    try {
      mv = g.move({ from: uciMove.slice(0, 2), to: uciMove.slice(2, 4), promotion: uciMove[4] || undefined });
    } catch { return false; }
    if (!mv) return false;
    const movedVal = PIECE_VALUES[mv.promotion || mv.piece] || 0;
    const capturedVal = mv.captured ? PIECE_VALUES[mv.captured] || 0 : 0;
    if (movedVal - capturedVal < 1) return false; // nothing meaningful given up
    // can the opponent win material back on the destination square?
    const opp = g.moves({ verbose: true }).filter((m) => m.to === mv.to && m.captured);
    return opp.some((m) => (PIECE_VALUES[mv.promotion || mv.piece] || 0) - (PIECE_VALUES[m.captured] || 0) >= 1);
  },

  isBookMove(plyIdx) {
    const played = this.uci.slice(0, plyIdx + 1).join(' ');
    return BOOK_LINES.some((line) => line.startsWith(played));
  },

  // name of the deepest opening line fully played up to `ply` moves
  openingAt(ply) {
    let best = null;
    let bestLen = 0;
    for (const [line, name] of OPENINGS) {
      if (line.length > ply || line.length <= bestLen) continue;
      let ok = true;
      for (let j = 0; j < line.length; j++) {
        if (this.uci[j] !== line[j]) { ok = false; break; }
      }
      if (ok) { best = name; bestLen = line.length; }
    }
    return best;
  },

  classifyMove(i) {
    const r = this.review;
    const before = r.positions[i];
    const after = r.positions[i + 1];
    if (!before || !after) return null;
    const played = this.uci[i];
    const bestEval = this.posEval(before);         // mover's view
    const playedEval = -(this.posEval(after) ?? 0); // after is opponent's view
    if (bestEval == null || this.posEval(after) == null) return null;
    const loss = Math.max(0, bestEval - playedEval);

    // forced: only one legal move in the position
    const gBefore = this.buildView(i);
    if (gBefore.moves().length === 1) return 'forced';

    // openings straight out of the book
    if (this.isBookMove(i)) return 'book';

    const isBest = before.bestUci && played.slice(0, 4) === before.bestUci.slice(0, 4)
      && (played[4] || '') === (before.bestUci[4] || '');

    if (isBest) {
      // a winning sacrifice that is still the best move → brilliant
      if (this.isSacrifice(gBefore, played) && playedEval >= 0.5) return 'brilliant';
      // delivering mate is simply the best move (no "only move" gap nonsense)
      if (playedEval >= 100) return 'best';
      // the only move that keeps the game: big gap to the 2nd best
      const second = this.secondEval(before);
      if (second != null && bestEval - second >= 1 && playedEval >= -0.5) return 'great';
      return 'best';
    }
    if (loss < 0.35) return 'excellent';
    if (loss < 0.5) return 'good';
    if (loss < 1.0) return 'inaccuracy';
    if (loss < 2.0) return 'mistake';
    return 'blunder';
  },

  // chess.com-style accuracy from win% lost per move
  accuracyFor(color) {
    const r = this.review;
    const accs = [];
    for (let i = 0; i < this.uci.length; i++) {
      if (i % 2 !== (color === 'w' ? 0 : 1)) continue;
      const before = r.positions[i];
      const after = r.positions[i + 1];
      if (!before || !after) continue;
      const mover = color;
      const evalBefore = this.posEval(before);                    // mover's view
      const evalPlayed = -(this.posEval(after) ?? 0);             // mover's view
      if (evalBefore == null || this.posEval(after) == null) continue;
      // win% from the mover's own point of view (symmetric formula)
      const winPct = (ev) => {
        if (ev >= 100) return 100;
        if (ev <= -100) return 0;
        return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * ev * 100)) - 1);
      };
      const wBefore = winPct(evalBefore);
      const wAfter = winPct(evalPlayed);
      const acc = Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * Math.max(0, wBefore - wAfter)) - 3.1669));
      accs.push(acc);
    }
    if (!accs.length) return null;
    return Math.round(accs.reduce((a, b) => a + b, 0) / accs.length);
  },

  renderSummary() {
    const el = $('an-summary');
    if (!el || !this.review) return;
    const r = this.review;
    el.classList.remove('hidden');
    const counts = (color) => {
      const order = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'inaccuracy', 'mistake', 'blunder', 'forced'];
      return order.map((k) => {
        const n = r.classes.filter((c, i) => c === k && i % 2 === (color === 'w' ? 0 : 1)).length;
        if (!n) return '';
        const m = CLS[k];
        return `<span class="review-count" title="${m.label}"><span class="review-sticker-mini" style="--mini-color:${m.color}">${m.icon}</span><b style="color:${m.color}">${m.sym}</b> ${n}</span>`;
      }).join('');
    };
    const acc = (x) => (x == null ? '–' : x + '%');
    const opening = this.openingAt(this.uci.length);
    el.innerHTML = `
      <div class="review-done">
        ${opening ? `<div class="review-opening">📖 ${opening}</div>` : ''}
        <div class="review-side">
          <span class="review-dot white"></span>
          <span class="review-name">White</span>
          <b class="review-acc">${acc(r.accuracy.w)}</b>
          <span class="review-counts">${counts('w')}</span>
        </div>
        <div class="review-side">
          <span class="review-dot black"></span>
          <span class="review-name">Black</span>
          <b class="review-acc">${acc(r.accuracy.b)}</b>
          <span class="review-counts">${counts('b')}</span>
        </div>
      </div>`;
  },

  /* ================= current-position eval ================= */

  updateEval() {
    const token = ++this.evalToken;
    $('an-eval').textContent = '…';
    $('an-best').textContent = '';
    this.renderVerdict();
    const { state } = this.hooks;
    state.hintSquares = null;

    // terminal positions need no engine (and no review wait)
    if (this.view.isCheckmate() || this.view.isDraw()) {
      this.showEval(this.view.isCheckmate() ? { mate: this.view.turn() === 'w' ? -1 : 1 } : { cp: 0 }, null);
      return;
    }

    // during/after a game review use the review's stored evaluations
    const r = this.review;
    if (r && !r.aborted && r.positions[this.ply]) {
      this.showEvalFromReview();
      return;
    }
    if (r && r.running && !r.aborted) {
      $('an-eval').textContent = '…reviewing';
      return;
    }

    // analyze the exact position (works even for games that started from a loaded FEN)
    const fen = this.view.fen();
    engine.ensureReady(() => {
      if (token !== this.evalToken || !this.active) return;
      engine.analyzePosition(fen, 12, (bestUci, info) => {
        if (token !== this.evalToken || !this.active) return;
        // engine score is from the side-to-move's perspective
        let whiteScore = null;
        if (info) {
          const turn = this.view.turn();
          if (info.mate != null) {
            const whiteMates = (info.mate > 0) === (turn === 'w');
            whiteScore = { mate: whiteMates ? Math.abs(info.mate) : -Math.abs(info.mate) };
          } else if (info.cp != null) {
            whiteScore = { cp: turn === 'w' ? info.cp : -info.cp };
          }
        }
        this.showEval(whiteScore, bestUci);
      });
    });
  },

  showEvalFromReview() {
    const pos = this.review.positions[this.ply];
    let whiteScore = null;
    if (pos.gameOver === 'draw') whiteScore = { cp: 0 };
    else if (pos.gameOver === 'checkmate') whiteScore = { mate: this.view.turn() === 'w' ? -1 : 1 };
    else if (pos.mate != null) {
      const whiteMates = (pos.mate > 0) === (this.view.turn() === 'w');
      whiteScore = { mate: whiteMates ? Math.abs(pos.mate) : -Math.abs(pos.mate) };
    } else if (pos.cp != null) {
      whiteScore = { cp: this.view.turn() === 'w' ? pos.cp : -pos.cp };
    }
    this.showEval(whiteScore, pos.bestUci);
  },

  // chess.com-style verdict line for the move that led to the current position
  renderVerdict() {
    const el = $('an-verdict');
    if (!el) return;
    const r = this.review;
    el.textContent = '';
    el.className = 'an-verdict';
    if (!r || !r.done || !this.ply) return;
    const cls = r.classes[this.ply - 1];
    if (!cls) return;
    const meta = CLS[cls];
    let best = '';
    if (cls !== 'book' && cls !== 'forced' && cls !== 'best' && cls !== 'brilliant' && cls !== 'great') {
      const pos = r.positions[this.ply - 1];
      if (pos && pos.bestUci) {
        try {
          const clone = this.buildView(this.ply - 1);
          const m = clone.move({ from: pos.bestUci.slice(0, 2), to: pos.bestUci.slice(2, 4), promotion: pos.bestUci[4] || undefined });
          if (m) best = ` — best was ${m.san}`;
        } catch { /* ignore */ }
      }
    }
    el.innerHTML = `<span class="verdict-sticker" data-icon="${meta.icon}" aria-hidden="true"></span><span>${meta.label}${best}</span>`;
    el.style.color = meta.color;
    this.updateSticker();
  },

  showEval(score, bestUci) {
    const { state } = this.hooks;
    let text = '–';
    let whiteShare = 0.5;
    if (score) {
      if (score.mate !== undefined) {
        whiteShare = score.mate > 0 ? 1 : 0;
        text = (score.mate > 0 ? 'M' : '−M') + Math.abs(score.mate);
      } else {
        const cp = Math.max(-1500, Math.min(1500, score.cp));
        whiteShare = 1 / (1 + 10 ** (-cp / 400));
        text = (cp >= 0 ? '+' : '') + (cp / 100).toFixed(2);
      }
    }
    $('an-eval').textContent = text;
    $('eval-fill').style.height = (whiteShare * 100).toFixed(1) + '%';
    this.renderVerdict();

    if (this.view.isCheckmate()) {
      state.hintSquares = null;
      $('an-best').textContent = 'Checkmate';
    } else if (this.view.isDraw()) {
      state.hintSquares = null;
      $('an-best').textContent = 'Draw';
    } else if (bestUci) {
      const from = bestUci.slice(0, 2), to = bestUci.slice(2, 4);
      state.hintSquares = { from, to };
      try {
        const clone = new Chess(this.view.fen());
        const m = clone.move({ from, to, promotion: bestUci[4] || undefined });
        $('an-best').textContent = 'Best: ' + (m ? m.san : '');
      } catch { $('an-best').textContent = ''; }
    } else {
      state.hintSquares = null;
      $('an-best').textContent = '';
    }
    this.hooks.renderBoard();
  },
};

// expose the classification metadata to the app (move-list badges)
analysis.CLS = CLS;
