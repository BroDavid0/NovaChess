// Rules test suite for chess.js (the library the app uses for all rules).
import { Chess } from './vendor/chess.js';

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log('PASS  ' + name); }
  else { failed++; console.log('FAIL  ' + name); }
}
// chess.js v1 throws on illegal moves
function tryMove(g, mv) {
  try { return g.move(mv); } catch { return null; }
}

// --- Basic legal/illegal ---
{
  const g = new Chess();
  check('e2e4 legal at start', tryMove(g, 'e4') !== null);
  check('turn switches to black', g.turn() === 'b');
  const g2 = new Chess();
  check('e2e5 illegal', tryMove(g2, 'e5') === null);
  check('moving opponent piece illegal', tryMove(g2, 'e7e5') === null);
}

// --- Castling kingside & queenside, both colors ---
{
  const g = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  const m = tryMove(g, { from: 'e1', to: 'g1' });
  check('white kingside castle legal', m && m.flags.includes('k'));
  check('rook moved to f1', g.get('f1')?.type === 'r' && g.get('g1')?.type === 'k');
  const g2 = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  const m2 = tryMove(g2, { from: 'e1', to: 'c1' });
  check('white queenside castle legal', m2 && m2.flags.includes('q'));
  check('rook moved to d1', g2.get('d1')?.type === 'r' && g2.get('c1')?.type === 'k');
  const g3 = new Chess('r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1');
  const m3 = tryMove(g3, { from: 'e8', to: 'g8' });
  check('black kingside castle legal', m3 && m3.flags.includes('k'));
  // castling through check illegal
  const g4 = new Chess('r3k2r/8/8/8/8/8/5r2/R3K2R w KQkq - 0 1');
  check('castle through check illegal', tryMove(g4, { from: 'e1', to: 'g1' }) === null);
  // castling rights lost after king move
  const g5 = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  tryMove(g5, { from: 'e1', to: 'e2' }); tryMove(g5, { from: 'e8', to: 'e7' });
  tryMove(g5, { from: 'e2', to: 'e1' });
  check('no castling after king moved', tryMove(g5, { from: 'e1', to: 'g1' }) === null);
}

// --- En passant ---
{
  const g = new Chess();
  tryMove(g, 'e4'); tryMove(g, 'a6'); tryMove(g, 'e5'); tryMove(g, 'd5');
  const m = tryMove(g, { from: 'e5', to: 'd6' });
  check('en passant capture legal', m && m.flags.includes('e'));
  check('captured pawn removed from d5', !g.get('d5') && g.get('d6')?.type === 'p');
}

// --- Promotion ---
{
  const g = new Chess('8/P7/8/8/8/8/k6K/8 w - - 0 1');
  const m = tryMove(g, { from: 'a7', to: 'a8', promotion: 'q' });
  check('promotion to queen legal', m && m.promotion === 'q' && g.get('a8')?.type === 'q');
  const g2 = new Chess('8/P7/8/8/8/8/k6K/8 w - - 0 1');
  check('promotion requires explicit promotion piece', tryMove(g2, { from: 'a7', to: 'a8' }) === null);
  const g3 = new Chess('8/P7/8/8/8/8/k6K/8 w - - 0 1');
  const m3 = tryMove(g3, { from: 'a7', to: 'a8', promotion: 'n' });
  check('promotion to knight works', m3 && g3.get('a8')?.type === 'n');
}

// --- Check / checkmate (fool's mate) ---
{
  const g = new Chess();
  tryMove(g, 'f3'); tryMove(g, 'e5'); tryMove(g, 'g4');
  const m = tryMove(g, 'Qh4#');
  check("fool's mate is checkmate", g.isCheckmate() && m.san === 'Qh4#');
  check('isCheck true on mate', g.isCheck());
  const g2 = new Chess('4k3/8/8/8/8/8/8/R3K3 w - - 0 1');
  tryMove(g2, 'Ra8');
  check('check detected', g2.isCheck());
  check('not checkmate yet', !g2.isCheckmate());
}

// --- Stalemate ---
{
  const g = new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
  check('stalemate detected', g.isStalemate() && g.isDraw() && !g.isCheck());
}

// --- Threefold repetition ---
{
  const g = new Chess();
  const seq = ['Nf3', 'Nf6', 'Ng1', 'Ng8'];
  for (let i = 0; i < 3; i++) for (const s of seq) tryMove(g, s);
  check('threefold repetition detected', g.isThreefoldRepetition() && g.isDraw());
}

// --- Fifty-move rule ---
{
  const g = new Chess('k7/8/8/8/8/8/8/K7 w - - 98 100'); // halfmove clock 98
  tryMove(g, 'Kb1'); tryMove(g, 'Kb8'); // halfmove clock reaches 100
  check('fifty-move rule detected', g.isDrawByFiftyMoves() && g.isDraw());
}

// --- Insufficient material ---
{
  check('K vs K insufficient', new Chess('8/8/8/4k3/8/8/8/4K3 w - - 0 1').isInsufficientMaterial());
  check('K+B vs K insufficient', new Chess('8/8/8/4k3/8/8/8/3BK3 w - - 0 1').isInsufficientMaterial());
  check('K+N vs K insufficient', new Chess('8/8/8/4k3/8/8/8/3NK3 w - - 0 1').isInsufficientMaterial());
  check('K+R vs K is sufficient', !new Chess('8/8/8/4k3/8/8/8/3RK3 w - - 0 1').isInsufficientMaterial());
  check('K+B vs K+B same color insufficient', new Chess('8/8/8/4k3/8/8/6b1/3BK3 w - - 0 1').isInsufficientMaterial());
}

// --- FEN round trip (used to talk to Stockfish) ---
{
  const g = new Chess();
  tryMove(g, 'e4'); tryMove(g, 'e5'); tryMove(g, 'Nf3');
  const fen = g.fen();
  const g2 = new Chess(fen);
  check('FEN round trip preserves position', g2.fen() === fen && g2.turn() === 'b');
}

// --- Undo ---
{
  const g = new Chess();
  tryMove(g, 'e4'); tryMove(g, 'e5');
  g.undo(); g.undo();
  check('undo restores initial position', g.fen() === new Chess().fen() && g.history().length === 0);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
