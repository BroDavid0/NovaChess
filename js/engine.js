// Stockfish engine wrapper (Web Worker). Shared by vs-computer play and analysis.
// UCI output lines: bestmove is dispatched to the pending callback together
// with the last "info" line (evaluation score + principal variation).

export const engine = {
  worker: null,
  ready: false,
  pending: null,      // callback waiting for a bestmove
  lastInfo: null,     // { cp, mate, pv } from the most recent info line (best line)
  lastInfo2: null,    // same, for the 2nd best line (MultiPV 2)
  errorCount: 0,
  onReady: null,      // hook (app.js): engine became ready
  onCrash: null,      // hook (app.js): engine failed repeatedly

  statusEl: null,

  init() {
    this.worker = new Worker('vendor/engine-worker.js');
    this.worker.onmessage = (e) => this.onLine(e.data);
    this.worker.onerror = (e) => {
      console.error('Engine worker error:', e.message);
      this.setStatus('engine: error', '');
      // Recover: recreate the worker; if it keeps erroring, give up gracefully
      this.errorCount += 1;
      if (this.errorCount <= 2) {
        this.reset();
      } else {
        this.ready = false;
        this.pending = null;
        this.onCrash?.();
      }
    };
    this.send('uci');
  },

  setStatus(text, cls) {
    if (!this.statusEl) return;
    this.statusEl.textContent = text;
    this.statusEl.className = 'engine-status' + (cls ? ' ' + cls : '');
  },

  onLine(line) {
    if (line === 'uciok') {
      this.send('setoption name Threads value 1');
      this.send('setoption name Hash value 64');
      this.send('isready');
    } else if (line === 'readyok') {
      const first = !this.ready;
      this.ready = true;
      this.setStatus('engine: ready', 'ready');
      if (first) this.onReady?.();
    } else if (line.startsWith('info ') && line.includes(' pv ')) {
      // remember the latest evaluation (score is from the side-to-move's view)
      const cp = /score cp (-?\d+)/.exec(line);
      const mate = /score mate (-?\d+)/.exec(line);
      const pv = / pv (.+)$/.exec(line);
      const info = {
        cp: cp ? parseInt(cp[1], 10) : null,
        mate: mate ? parseInt(mate[1], 10) : null,
        pv: pv ? pv[1].trim().split(' ') : null,
      };
      const mpv = / multipv (\d+)/.exec(line);
      if (mpv && parseInt(mpv[1], 10) === 2) this.lastInfo2 = info;
      else this.lastInfo = info; // no multipv token = the best line
    } else if (line.startsWith('bestmove')) {
      const cb = this.pending;
      this.pending = null;
      const uci = line.split(' ')[1];
      const info = this.lastInfo;
      const info2 = this.lastInfo2;
      this.lastInfo = null;
      this.lastInfo2 = null;
      if (cb) cb(uci && uci !== '(none)' ? uci : null, info, info2);
    }
  },

  // options sent before the worker exists are no-ops (UCI defaults apply:
  // Skill Level 20, MultiPV 1 — both what callers expect in that case)
  send(cmd) { if (this.worker) this.worker.postMessage(cmd); },

  setLevel(levelKey) {
    const skills = { beginner: 0, intermediate: 8, advanced: 20 };
    this.setSkill(skills[levelKey] ?? 20);
    this.send('ucinewgame');
    this.send('isready');
  },

  // raw UCI skill (0-20); analysis uses 20 so evaluations are not distorted
  setSkill(n) {
    this.send(`setoption name Skill Level value ${n}`);
  },

  // Full reset: kill and recreate the worker so no stale search state can crash it
  reset() {
    if (this.worker) this.worker.terminate();
    this.ready = false;
    this.pending = null;
    this.lastInfo = null;
    this.setStatus('engine: loading…', '');
    this.init();
  },

  get busy() { return !!this.pending; },

  position(moves) {
    // Always rebuild from startpos + full move list — applying moves on top of a
    // FEN that already includes them is invalid and can crash the wasm build.
    if (moves && moves.length) this.send(`position startpos moves ${moves.join(' ')}`);
    else this.send('position startpos');
  },

  // set an exact position (used by the analysis view, which may start from a loaded FEN)
  positionFen(fen) {
    this.send(`position fen ${fen}`);
  },

  // Ask for a move; cb receives (uci, info, info2) where uci is like "e2e4"/"e7e8q"
  // info/info2 are the best and 2nd-best line ({ cp, mate, pv }); info2 is only
  // filled when MultiPV 2 is active.
  requestBest(depth, cb) {
    this.pending = cb;
    this.lastInfo = null;
    this.lastInfo2 = null;
    this.send(`go depth ${depth}`);
  },

  // Ask Stockfish for the 2 best lines (used by the game review)
  setMultiPV(n) {
    this.send(`setoption name MultiPV value ${n}`);
  },

  // Stop any running search immediately, firing its callback with no result.
  stopSearch() {
    if (this.pending) {
      const cb = this.pending;
      this.pending = null;
      this.lastInfo = null;
      this.lastInfo2 = null;
      try { cb(null, null, null); } catch { /* ignore */ }
      this.send('stop');
    }
  },

  // Analysis request: stop any running search first, then analyze a position.
  // Sending position/go while the engine is searching can crash the wasm build.
  analyzePosition(fen, depth, cb) {
    const start = () => {
      this.positionFen(fen);
      this.requestBest(depth, cb);
    };
    if (this.pending) {
      // replace the pending callback: when the running search stops, start fresh
      this.pending = () => start();
      this.send('stop');
    } else {
      start();
    }
  },

  // Make sure the engine is running and ready, then call cb (once)
  ensureReady(cb) {
    if (this.ready) { cb(); return; }
    const prev = this.onReady;
    this.onReady = () => { this.onReady = prev; prev?.(); cb(); };
    if (!this.worker) this.init();
    else if (this.worker.readyState !== 1) this.init();
  },
};
