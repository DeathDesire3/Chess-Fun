import { Chess } from './lib/chess.js';

// ---------- DOM ----------
const boardEl = document.getElementById('board');
const statusEl = document.getElementById('status');
const noticeEl = document.getElementById('notice');
const movesEl = document.getElementById('moves');
const colorSel = document.getElementById('color');
const levelSel = document.getElementById('level');
const botSel = document.getElementById('bot');
const botNameEl = document.getElementById('botName');
const botDescEl = document.getElementById('botDesc');

// ---------- Bots ----------
const BOTS = {
  stockfish: {
    name: 'Stockfish',
    desc: 'The classic engine. Plays solid, normal chess.',
  },
  midas: {
    name: 'King Midas 👑',
    desc:
      'Plays all-out attack. Golden Touch: when one of his pawns captures, ' +
      'any piece on the two squares diagonally in front of it turns to gold ' +
      '(his or yours) and is frozen for its next turn.',
  },
};

// ---------- State ----------
const game = new Chess();
let playerColor = 'w';
let orientation = 'w';
let botId = 'stockfish';
let selected = null;      // square the player has clicked, e.g. "e2"
let lastMove = null;      // { from, to }
let engineReady = false;
let thinking = false;
let notice = '';

// Golden Touch: square -> colour of the frozen piece. A frozen piece can't
// move on its owner's next turn; it thaws once that owner has made a move.
let frozen = new Map();
const frozenStack = [];   // snapshot of `frozen` before each move (for Undo)

// Solid glyphs for both sides (coloured with CSS). ︎ stops emoji rendering.
const GLYPHS = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const NAMES = { k: 'King', q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight', p: 'Pawn' };
const VALUE = { p: 100, n: 300, b: 320, r: 500, q: 900, k: 0 };
const FILES = 'abcdefgh';

// Piece sets: 'unicode' text glyphs, or pixel-art PNGs made in Aseprite
// (assets/pieces/<set>/<colour><PIECE>.png, e.g. classic/wK.png)
const pieceSetSel = document.getElementById('pieceSet');
let pieceSet = 'unicode';
try { pieceSet = localStorage.getItem('pieceSet') || 'unicode'; } catch {}
pieceSetSel.value = pieceSet;
if (!pieceSetSel.value) pieceSetSel.value = pieceSet = 'unicode';

function pieceEl(color, type, gold = false) {
  if (pieceSet === 'unicode') {
    const span = document.createElement('span');
    span.className = `piece ${color}` + (gold ? ' gold' : '');
    span.textContent = GLYPHS[type] + '\uFE0E';
    return span;
  }
  const img = document.createElement('img');
  img.className = 'piece pixel' + (gold ? ' gold' : '');
  img.src = `assets/pieces/${pieceSet}/${color}${type.toUpperCase()}.png`;
  img.alt = `${color === 'w' ? 'White' : 'Black'} ${NAMES[type]}`;
  img.draggable = false;
  return img;
}

const botColor = () => (playerColor === 'w' ? 'b' : 'w');

// ---------- Rules helpers (chess.js + Golden Touch) ----------
function isMoveAllowed(m, gold = frozen) {
  if (gold.has(m.from)) return false;
  // Castling also moves the rook, so a gold rook blocks it
  if (m.flags.includes('k') && gold.has('h' + m.from[1])) return false;
  if (m.flags.includes('q') && gold.has('a' + m.from[1])) return false;
  return true;
}

function legalMoves(opts = {}) {
  return game.moves({ ...opts, verbose: true }).filter((m) => isMoveAllowed(m));
}

// The two squares diagonally in front of a pawn standing on `sq`
function forwardDiagonals(sq, color) {
  const f = FILES.indexOf(sq[0]);
  const r = Number(sq[1]) + (color === 'w' ? 1 : -1);
  const out = [];
  if (r < 1 || r > 8) return out;
  for (const df of [-1, 1]) {
    const nf = f + df;
    if (nf >= 0 && nf < 8) out.push(FILES[nf] + r);
  }
  return out;
}

function gameOverState() {
  if (legalMoves().length === 0) return game.inCheck() ? 'checkmate' : 'stalemate';
  if (game.isThreefoldRepetition()) return 'threefold';
  if (game.isInsufficientMaterial()) return 'insufficient';
  if (game.isDraw()) return 'fifty';
  return null;
}

// Play a move and apply the Golden Touch rule. Returns the chess.js move.
function doMove(input) {
  const snapshot = new Map(frozen);
  const move = game.move(input);
  if (!move) return null;
  frozenStack.push(snapshot);

  // A captured gold piece is gone
  frozen.delete(move.to);
  if (move.flags.includes('e')) frozen.delete(move.to[0] + move.from[1]);

  // The mover's gold pieces have now sat out their turn -> thaw
  for (const [sq, c] of [...frozen]) if (c === move.color) frozen.delete(sq);

  // King Midas's pawns: Golden Touch on capture
  if (botId === 'midas' && move.color === botColor() && move.piece === 'p' && move.captured) {
    const touched = [];
    for (const sq of forwardDiagonals(move.to, move.color)) {
      const p = game.get(sq);
      if (p) {
        frozen.set(sq, p.color);
        touched.push(`${p.color === playerColor ? 'your' : 'his own'} ${NAMES[p.type]} on ${sq}`);
      }
    }
    notice = touched.length
      ? `✨ Golden Touch! Midas turned ${touched.join(' and ')} to gold.`
      : '';
  } else if (move.color === playerColor) {
    notice = '';
  }

  lastMove = { from: move.from, to: move.to };
  return move;
}

function undoMove() {
  if (!game.undo()) return false;
  frozen = frozenStack.pop() || new Map();
  return true;
}

// ---------- Stockfish (runs in a Web Worker) ----------
// Stockfish only knows normal chess. We drive it one search at a time:
//  - `searchmoves` keeps it from moving gold pieces at the root, and
//  - for King Midas, every Golden Touch capture is re-checked by setting up the
//    position *after* the capture and asking Stockfish for the opponent's best
//    reply using only their non-gold pieces.
const engine = new Worker('lib/stockfish.js');
let searchToken = 0;            // bumped on New game / Undo to drop stale results
let thinkingText = '';
let engineChain = Promise.resolve(); // serialises searches (engine is idle between them)
let currentJob = null;          // { pv: Map, resolve }

engine.onmessage = (e) => {
  const line = typeof e.data === 'string' ? e.data : '';
  if (line === 'uciok') {
    engineReady = true;
    engine.postMessage('isready');
  } else if (line === 'readyok') {
    render();
    maybeEngineMove();
  } else if (line.startsWith('info') && line.includes(' pv ')) {
    if (currentJob) parseInfo(line, currentJob.pv);
  } else if (line.startsWith('bestmove')) {
    const job = currentJob;
    currentJob = null;
    if (job) job.resolve({ bestmove: line.split(' ')[1], pv: job.pv });
  }
};
engine.postMessage('uci');

// Run one search. `go` must already include any "searchmoves" (always last).
function runSearch(fen, go, { multipv = 1, skill = 20, contempt = 24 } = {}) {
  const run = () =>
    new Promise((resolve) => {
      currentJob = { pv: new Map(), resolve };
      engine.postMessage(`setoption name Skill Level value ${skill}`);
      engine.postMessage(`setoption name MultiPV value ${multipv}`);
      engine.postMessage(`setoption name Contempt value ${contempt}`);
      engine.postMessage(`position fen ${fen}`);
      engine.postMessage(go);
    });
  const p = engineChain.then(run);
  engineChain = p.catch(() => {});
  return p;
}

function parseInfo(line, pvMap) {
  const mpv = /\bmultipv (\d+)/.exec(line);
  const sc = /\bscore (cp|mate) (-?\d+)/.exec(line);
  const pv = /\bpv (\S+)/.exec(line);
  if (!sc || !pv) return;
  let score = Number(sc[2]);
  if (sc[1] === 'mate') score = score > 0 ? 30000 - score * 10 : -30000 - score * 10;
  pvMap.set(mpv ? Number(mpv[1]) : 1, { move: pv[1], score });
}

const withSearchMoves = (go, moves) => go + ' searchmoves ' + moves.map((m) => m.lan).join(' ');

// Low levels also think for less time so they feel weaker / snappier.
function moveTimeMs() {
  return 200 + Number(levelSel.value) * 50; // 200ms .. 1200ms
}

async function maybeEngineMove() {
  if (!engineReady || thinking || gameOverState()) return;
  if (game.turn() === playerColor) return;
  thinking = true;
  thinkingText = botId === 'midas' ? 'King Midas is plotting…' : 'Stockfish is thinking…';
  render();

  const token = searchToken;
  const allowed = legalMoves();
  const uci = botId === 'midas'
    ? await midasThink(game.fen(), allowed, token)
    : await stockfishThink(game.fen(), allowed);
  if (token !== searchToken) return; // New game / Undo happened meanwhile

  thinking = false;
  if (uci) doMove({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || 'q' });
  render();
}

function cancelSearch() {
  if (thinking) engine.postMessage('stop');
  searchToken++;
  thinking = false;
}

async function stockfishThink(fen, allowed) {
  let go = `go movetime ${moveTimeMs()}`;
  if (frozen.size > 0) go = withSearchMoves(go, allowed);
  const { bestmove } = await runSearch(fen, go, { skill: Number(levelSel.value) });
  if (allowed.some((m) => m.lan === bestmove)) return bestmove;
  return allowed.length ? allowed[Math.floor(Math.random() * allowed.length)].lan : null;
}

// Squares a Midas pawn capture would turn to gold, in position `board` after the move
function goldSquaresAfter(board, m) {
  return forwardDiagonals(m.to, m.color).filter((sq) => board.get(sq));
}

async function midasThink(fen, allowed, token) {
  if (allowed.length === 0) return null;
  const skill = Number(levelSel.value);
  const depth = 3 + Math.round(skill / 3);
  const time = moveTimeMs();

  // 1) Normal search: Stockfish's top 6 candidate moves (gold pieces excluded)
  let go = `go depth ${depth} movetime ${time}`;
  if (frozen.size > 0) go = withSearchMoves(go, allowed);
  const first = await runSearch(fen, go, { multipv: 6, contempt: 100 });
  if (token !== searchToken) return null;

  const byLan = new Map(allowed.map((m) => [m.lan, m]));
  const scores = new Map();
  for (const { move, score } of first.pv.values()) if (byLan.has(move)) scores.set(move, score);

  // 2) Golden Touch check: replace Stockfish's guess with a real evaluation
  const golden = allowed
    .map((m) => {
      if (m.piece !== 'p' || !m.captured) return null;
      const after = new Chess(fen);
      after.move(m.lan);
      const gold = goldSquaresAfter(after, m);
      const enemyGold = gold.filter((sq) => after.get(sq).color !== m.color).length;
      return gold.length ? { m, after, gold, enemyGold } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.enemyGold - a.enemyGold)
    .slice(0, 4); // keep thinking time sane

  const verified = new Set();
  for (const g of golden) {
    thinkingText = '✨ King Midas eyes a golden capture…';
    updateStatus();
    const goldSet = new Set(g.gold);
    const replies = g.after.moves({ verbose: true }).filter((r) => isMoveAllowed(r, goldSet));
    let score;
    if (replies.length === 0) {
      score = g.after.inCheck() ? 29000 : 0; // frozen into checkmate / no moves
    } else {
      const goV = withSearchMoves(`go depth ${depth} movetime ${Math.round(time * 0.6)}`, replies);
      const res = await runSearch(g.after.fen(), goV, { multipv: 1, contempt: 0 });
      if (token !== searchToken) return null;
      const best = res.pv.get(1);
      if (!best) continue;
      score = -best.score; // opponent's view -> Midas's view
    }
    scores.set(g.m.lan, score);
    verified.add(g.m.lan);
  }

  // 3) Pick the most aggressive good move
  const noise = (20 - skill) * 8; // weaker levels = sloppier
  let best = null;
  for (const [lan, score] of scores) {
    const m = byLan.get(lan);
    const total = score + aggressionBonus(m, verified.has(lan)) + (Math.random() - 0.5) * noise;
    if (!best || total > best.total) best = { lan, total };
  }
  if (best) return best.lan;
  if (byLan.has(first.bestmove)) return first.bestmove;
  return allowed[Math.floor(Math.random() * allowed.length)].lan;
}

function chebyshev(a, b) {
  return Math.max(
    Math.abs(FILES.indexOf(a[0]) - FILES.indexOf(b[0])),
    Math.abs(Number(a[1]) - Number(b[1]))
  );
}

function findKing(color) {
  for (const row of game.board()) {
    for (const p of row) if (p && p.type === 'k' && p.color === color) return p.square;
  }
  return null;
}

// Centipawn bonus that makes King Midas prefer attacking moves.
// `verified` = this Golden Touch capture was already evaluated properly, so the
// bonus is just flavour; otherwise it also has to stand in for the evaluation.
function aggressionBonus(m, verified = false) {
  let b = 0;
  const enemy = m.color === 'w' ? 'b' : 'w';

  if (m.captured) b += 40 + VALUE[m.captured] * 0.05;
  if (m.san.includes('+')) b += 45;

  // Golden Touch captures are his favourite thing in the world
  if (m.piece === 'p' && m.captured) {
    b += verified ? 30 : 50;
    for (const sq of forwardDiagonals(m.to, m.color)) {
      const p = game.get(sq);
      if (!p) continue;
      if (verified) b += p.color === enemy ? 10 : 0;
      else b += p.color === enemy ? 40 + VALUE[p.type] * 0.08 : -20;
    }
  }

  // March pieces toward the enemy king
  const king = findKing(enemy);
  if (king && m.piece !== 'k') b += (chebyshev(m.from, king) - chebyshev(m.to, king)) * 12;

  // Pawn storms
  if (m.piece === 'p' && !m.captured) b += 8;
  return b;
}

// ---------- Rendering ----------
function render() {
  boardEl.innerHTML = '';
  const kingInCheck = game.inCheck() ? findKing(game.turn()) : null;
  const hints = selected ? legalMoves({ square: selected }) : [];

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const fileIdx = orientation === 'w' ? col : 7 - col;
      const rank = orientation === 'w' ? 8 - row : row + 1;
      const sq = FILES[fileIdx] + rank;

      const div = document.createElement('div');
      div.className = 'sq ' + ((fileIdx + rank) % 2 === 0 ? 'light' : 'dark');
      div.dataset.square = sq;

      if (lastMove && (sq === lastMove.from || sq === lastMove.to)) div.classList.add('last');
      if (sq === selected) div.classList.add('selected');
      if (sq === kingInCheck) div.classList.add('check');
      if (frozen.has(sq)) div.classList.add('golden');

      const hint = hints.find((m) => m.to === sq);
      if (hint) {
        div.classList.add('hint');
        if (hint.captured) div.classList.add('capture');
      }

      const piece = game.get(sq);
      if (piece) div.appendChild(pieceEl(piece.color, piece.type, frozen.has(sq)));

      // Coordinates on the edges
      if (row === 7) div.appendChild(coord('file', FILES[fileIdx]));
      if (col === 0) div.appendChild(coord('rank', rank));

      boardEl.appendChild(div);
    }
  }
  renderMoves();
  updateStatus();
}

function coord(kind, text) {
  const s = document.createElement('span');
  s.className = `coord ${kind}`;
  s.textContent = text;
  return s;
}

function renderMoves() {
  const history = game.history();
  movesEl.innerHTML = '';
  for (let i = 0; i < history.length; i += 2) {
    const li = document.createElement('li');
    li.innerHTML = `<span>${history[i]}</span><span>${history[i + 1] || ''}</span>`;
    movesEl.appendChild(li);
  }
  movesEl.scrollTop = movesEl.scrollHeight;
}

function updateStatus() {
  const bot = BOTS[botId].name;
  const over = engineReady ? gameOverState() : null;
  let text;
  if (!engineReady) {
    text = 'Loading Stockfish…';
  } else if (over === 'checkmate') {
    text = game.turn() === playerColor ? `Checkmate – ${bot} wins.` : 'Checkmate – you win! 🎉';
  } else if (over === 'stalemate') {
    text = game.moves().length
      ? `Draw – ${game.turn() === playerColor ? 'you are' : bot + ' is'} frozen solid with no moves.`
      : 'Draw by stalemate.';
  } else if (over === 'threefold') {
    text = 'Draw by threefold repetition.';
  } else if (over === 'insufficient') {
    text = 'Draw – insufficient material.';
  } else if (over === 'fifty') {
    text = 'Draw (50-move rule).';
  } else if (game.turn() === playerColor) {
    text = game.inCheck() ? 'Your move – you are in check!' : 'Your move.';
  } else {
    text = thinkingText;
  }
  statusEl.textContent = text;
  noticeEl.textContent = notice;
  noticeEl.hidden = !notice;
}

function renderBotCard() {
  botNameEl.textContent = BOTS[botId].name;
  botDescEl.textContent = BOTS[botId].desc;
}

// ---------- Input ----------
boardEl.addEventListener('click', (e) => {
  const sqEl = e.target.closest('.sq');
  if (!sqEl) return;
  const sq = sqEl.dataset.square;

  if (!engineReady || thinking || gameOverState() || game.turn() !== playerColor) return;

  const piece = game.get(sq);

  // Clicking one of your own pieces selects it (unless it's gold)
  if (piece && piece.color === playerColor) {
    if (frozen.has(sq)) {
      selected = null;
      notice = `Your ${NAMES[piece.type]} on ${sq} is solid gold – it can't move this turn.`;
    } else {
      selected = selected === sq ? null : sq;
    }
    render();
    return;
  }

  // Otherwise, try to move the selected piece there
  if (selected) {
    const legal = legalMoves({ square: selected }).find((m) => m.to === sq);
    if (legal) {
      if (legal.promotion) {
        showPromotion(selected, sq);
      } else {
        makePlayerMove(selected, sq);
      }
      return;
    }
    selected = null;
    render();
  }
});

function makePlayerMove(from, to, promotion) {
  const move = doMove({ from, to, promotion });
  if (!move) return;
  selected = null;
  render();
  maybeEngineMove();
}

// ---------- Promotion picker ----------
const promoEl = document.getElementById('promo');
const promoChoicesEl = document.getElementById('promoChoices');
let pendingPromotion = null; // { from, to }

function showPromotion(from, to) {
  pendingPromotion = { from, to };
  promoChoicesEl.innerHTML = '';
  for (const type of ['q', 'r', 'b', 'n']) {
    const btn = document.createElement('button');
    btn.title = NAMES[type];
    btn.appendChild(pieceEl(playerColor, type));
    btn.addEventListener('click', () => {
      const { from, to } = pendingPromotion;
      hidePromotion();
      makePlayerMove(from, to, type);
    });
    promoChoicesEl.appendChild(btn);
  }
  promoEl.hidden = false;
}

function hidePromotion() {
  pendingPromotion = null;
  promoEl.hidden = true;
}

document.getElementById('promoCancel').addEventListener('click', () => {
  hidePromotion();
  selected = null;
  render();
});

// ---------- Buttons ----------
document.getElementById('newGame').addEventListener('click', newGame);
colorSel.addEventListener('change', newGame);
botSel.addEventListener('change', newGame);

document.getElementById('undo').addEventListener('click', () => {
  hidePromotion();
  cancelSearch();
  // Undo back to the player's turn (usually your move + the bot's reply)
  undoMove();
  if (game.turn() !== playerColor) undoMove();
  const hist = game.history({ verbose: true });
  const prev = hist[hist.length - 1];
  lastMove = prev ? { from: prev.from, to: prev.to } : null;
  selected = null;
  notice = '';
  render();
  maybeEngineMove(); // e.g. playing Black and undid back to the start
});

pieceSetSel.addEventListener('change', () => {
  pieceSet = pieceSetSel.value;
  try { localStorage.setItem('pieceSet', pieceSet); } catch {}
  render();
});

document.getElementById('flip').addEventListener('click', () => {
  orientation = orientation === 'w' ? 'b' : 'w';
  render();
});

function newGame() {
  hidePromotion();
  cancelSearch();
  game.reset();
  frozen = new Map();
  frozenStack.length = 0;
  playerColor = colorSel.value;
  botId = botSel.value;
  orientation = playerColor;
  selected = null;
  lastMove = null;
  notice = '';
  renderBotCard();
  if (engineReady) engineChain = engineChain.then(() => engine.postMessage('ucinewgame'));
  render();
  maybeEngineMove();
}

renderBotCard();
render();
