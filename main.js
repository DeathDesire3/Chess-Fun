import { Chess } from './lib/chess.js';
import { newDeck, handValue, isRed, botShouldHit } from './blackjack.js';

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

// Blackjack Tile: a random square; the piece that steps on it may challenge an
// enemy piece within 2 squares to a blackjack duel (first to 3) – loser vanishes.
const bjToggle = document.getElementById('bjToggle');
let tile = null;              // square of the tile, or null
let tileEverAppeared = false; // 10% per move until the first one, then 0.5%
let busy = false;             // a Blackjack challenge / duel is in progress

// The board can change outside normal chess moves (pieces vanish), so we keep
// our own move list, repetition counts and full snapshots for Undo.
let sanList = [];
let positionCounts = new Map();
let history = [];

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

const positionKey = (fen) => fen.split(' ').slice(0, 4).join(' ');

function recordPosition() {
  const k = positionKey(game.fen());
  positionCounts.set(k, (positionCounts.get(k) || 0) + 1);
}

function gameOverState() {
  if (legalMoves().length === 0) return game.inCheck() ? 'checkmate' : 'stalemate';
  if ((positionCounts.get(positionKey(game.fen())) || 0) >= 3) return 'threefold';
  if (game.isInsufficientMaterial()) return 'insufficient';
  if (Number(game.fen().split(' ')[4]) >= 100) return 'fifty';
  return null;
}

function addNotice(msg) {
  notice = notice ? notice + '\n' + msg : msg;
}

function snapshot() {
  return {
    fen: game.fen(),
    frozen: [...frozen],
    tile,
    tileEverAppeared,
    lastMove,
    sanLen: sanList.length,
    positionCounts: new Map(positionCounts),
  };
}

function restore(snap) {
  game.load(snap.fen);
  frozen = new Map(snap.frozen);
  tile = snap.tile;
  tileEverAppeared = snap.tileEverAppeared;
  lastMove = snap.lastMove;
  sanList.length = snap.sanLen;
  positionCounts = snap.positionCounts;
}

// Play a move and apply the Golden Touch rule. Returns the chess.js move.
function doMove(input) {
  const snap = snapshot();
  const move = game.move(input);
  if (!move) return null;
  history.push(snap);
  sanList.push(move.san);
  if (move.color === playerColor) notice = '';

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
    if (touched.length) addNotice(`✨ Golden Touch! Midas turned ${touched.join(' and ')} to gold.`);
  }

  lastMove = { from: move.from, to: move.to };
  return move;
}

function undoMove() {
  if (!history.length) return false;
  restore(history.pop());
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
  if (!engineReady || thinking || busy || gameOverState()) return;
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
  const move = uci && doMove({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || 'q' });
  render();
  if (move) await afterMove(move); // Blackjack Tile + tile spawning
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

  // He loves a gamble: stepping on the Blackjack Tile next to juicy targets
  if (tile && m.to === tile && m.piece !== 'k') {
    const best = Math.max(0, ...bjTargets(m.to, m.color).map((sq) => VALUE[game.get(sq).type]));
    if (best) b += 20 + best * 0.25;
  }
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
      if (sq === tile) div.classList.add('bj-tile');
      if (pickMode) {
        if (chebyshev(sq, pickMode.from) <= 2) div.classList.add('bj-range');
        if (pickMode.targets.has(sq)) div.classList.add('bj-target');
      }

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
  movesEl.innerHTML = '';
  for (let i = 0; i < sanList.length; i += 2) {
    const li = document.createElement('li');
    for (const san of [sanList[i], sanList[i + 1] || '']) {
      const span = document.createElement('span');
      span.textContent = san;
      li.appendChild(span);
    }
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
  } else if (busy) {
    text = '🃏 Blackjack!';
  } else if (game.turn() === playerColor) {
    text = game.inCheck() ? 'Your move – you are in check!' : 'Your move.';
  } else {
    text = thinkingText;
  }
  statusEl.textContent = text;
  document.getElementById('undo').disabled = busy;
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

  // Choosing who to challenge from the Blackjack Tile
  if (pickMode) {
    if (pickMode.targets.has(sq)) finishPick(sq);
    return;
  }

  if (!engineReady || thinking || busy || gameOverState() || game.turn() !== playerColor) return;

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

async function makePlayerMove(from, to, promotion) {
  const move = doMove({ from, to, promotion });
  if (!move) return;
  selected = null;
  render();
  if (!(await afterMove(move))) return;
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


// ---------- Blackjack Tile ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sideName = (color) => (color === playerColor ? 'Your' : BOTS[botId].name.replace(' 👑', '') + "'s");
const pieceName = (sq) => {
  const p = game.get(sq);
  return `${sideName(p.color)} ${NAMES[p.type]} (${sq})`;
};

// Enemy pieces (not kings) within the 5x5 square centred on `sq`
function bjTargets(sq, color) {
  const out = [];
  for (const row of game.board()) {
    for (const p of row) {
      if (p && p.color !== color && p.type !== 'k' && chebyshev(p.square, sq) <= 2) out.push(p.square);
    }
  }
  return out;
}

// Would losing this piece leave its own king in check while it's the
// opponent's turn? (That would be an illegal position, so no gamble.)
function vanishingExposesKing(sq) {
  const p = game.get(sq);
  const test = new Chess(game.fen());
  test.remove(sq);
  const king = (() => {
    for (const row of test.board()) for (const q of row) if (q && q.type === 'k' && q.color === p.color) return q.square;
  })();
  return king && test.isAttacked(king, p.color === 'w' ? 'b' : 'w');
}

function maybeSpawnTile() {
  if (!bjToggle.checked || tile) return;
  if (Math.random() >= (tileEverAppeared ? 0.005 : 0.1)) return;
  const empty = [];
  for (const f of FILES) for (let r = 1; r <= 8; r++) if (!game.get(f + r)) empty.push(f + r);
  if (!empty.length) return;
  tile = empty[Math.floor(Math.random() * empty.length)];
  tileEverAppeared = true;
  addNotice(`🃏 A Blackjack Tile appeared on ${tile}!`);
}

// Runs after every move (player's or bot's). Returns false if the game was
// reset meanwhile.
async function afterMove(move) {
  const token = searchToken;
  if (tile && move.to === tile) {
    tile = null;
    busy = true;
    render();
    try {
      await blackjackTile(move.to, token);
    } finally {
      if (token === searchToken) busy = false;
    }
    if (token !== searchToken) return false;
  }
  maybeSpawnTile();
  recordPosition();
  render();
  return true;
}

async function blackjackTile(sq, token) {
  const piece = game.get(sq);
  const who = pieceName(sq);
  if (piece.type === 'k') {
    addNotice(`🃏 ${who} stepped on the Blackjack Tile – kings don't gamble.`);
    return;
  }
  if (vanishingExposesKing(sq)) {
    addNotice(`🃏 ${who} can't gamble – it's shielding its king.`);
    return;
  }
  const targets = bjTargets(sq, piece.color);
  if (!targets.length) {
    addNotice(`🃏 ${who} hit the Blackjack Tile, but there's no one in range to challenge.`);
    return;
  }

  const target = piece.color === playerColor
    ? await pickTarget(sq, targets)
    : botPickTarget(sq, targets);
  if (token !== searchToken) return;
  if (!target) {
    addNotice(`🃏 ${who} walked past the Blackjack Tile without a challenge.`);
    return;
  }

  const challenger = { sq, piece, name: pieceName(sq) };
  const defender = { sq: target, piece: game.get(target), name: pieceName(target) };
  const result = await playDuel(challenger, defender, token);
  if (!result || token !== searchToken) return;

  const loser = result.winner === 'challenger' ? defender : challenger;
  const winner = loser === defender ? challenger : defender;
  game.remove(loser.sq);
  frozen.delete(loser.sq);
  sanList[sanList.length - 1] += ' 🃏';
  addNotice(`🃏 ${winner.name} beat ${loser.name} ${result.score} at blackjack – the ${NAMES[loser.piece.type]} vanished!`);
}

function botPickTarget(sq, targets) {
  const mine = VALUE[game.get(sq).type];
  const ranked = targets
    .map((t) => ({ t, v: VALUE[game.get(t).type] + Math.random() }))
    .sort((a, b) => b.v - a.v);
  const best = ranked[0];
  // King Midas always gambles; Stockfish only bets on targets worth as much as itself
  if (botId === 'midas' || best.v >= mine) return best.t;
  return null;
}

// --- choosing a target (player) ---
const bjPickEl = document.getElementById('bjPick');
let pickMode = null; // { from, targets: Set, resolve }

function pickTarget(from, targets) {
  return new Promise((resolve) => {
    pickMode = { from, targets: new Set(targets), resolve };
    bjPickEl.hidden = false;
    render();
  });
}

function finishPick(sq) {
  if (!pickMode) return;
  const { resolve } = pickMode;
  pickMode = null;
  bjPickEl.hidden = true;
  render();
  resolve(sq);
}
document.getElementById('bjSkip').addEventListener('click', () => finishPick(null));

// --- the duel ---
const bjEl = document.getElementById('bj');
const bjUI = {
  title: document.getElementById('bjTitle'),
  score: document.getElementById('bjScore'),
  themLabel: document.getElementById('bjThemLabel'),
  themCards: document.getElementById('bjThemCards'),
  youLabel: document.getElementById('bjYouLabel'),
  youCards: document.getElementById('bjYouCards'),
  msg: document.getElementById('bjMsg'),
  hit: document.getElementById('bjHit'),
  stand: document.getElementById('bjStand'),
  next: document.getElementById('bjNext'),
};
let bjWaiting = null; // resolve() of the button the player is waiting on

function showButtons(...btns) {
  for (const b of [bjUI.hit, bjUI.stand, bjUI.next]) b.hidden = !btns.includes(b);
}

function waitForButton(...btns) {
  return new Promise((resolve) => {
    bjWaiting = resolve;
    showButtons(...btns);
  });
}
for (const [btn, value] of [[bjUI.hit, 'hit'], [bjUI.stand, 'stand'], [bjUI.next, 'next']]) {
  btn.addEventListener('click', () => {
    const r = bjWaiting;
    bjWaiting = null;
    if (r) r(value);
  });
}

function abortBlackjack() {
  busy = false;
  if (pickMode) finishPick(null);
  bjEl.hidden = true;
  if (bjWaiting) { const r = bjWaiting; bjWaiting = null; r('abort'); }
}

function cardEl(card, hidden = false) {
  const d = document.createElement('div');
  if (hidden) { d.className = 'card back'; return d; }
  d.className = 'card' + (isRed(card) ? ' red' : '');
  d.innerHTML = `<span>${card.rank}</span><span>${card.suit}</span>`;
  return d;
}

function drawDuel(duel) {
  const { you, them, hands, hideThemHole, score } = duel;
  bjUI.score.textContent = `You ${score.you} – ${score.them} ${BOTS[botId].name.replace(' 👑', '')}   (first to 3)`;
  for (const [side, labelEl, cardsEl, hideHole] of [
    ['them', bjUI.themLabel, bjUI.themCards, hideThemHole],
    ['you', bjUI.youLabel, bjUI.youCards, false],
  ]) {
    const who = side === 'you' ? you : them;
    labelEl.innerHTML = '';
    const icon = document.createElement('span');
    icon.className = 'bj-piece';
    icon.appendChild(pieceEl(who.piece.color, who.piece.type));
    labelEl.appendChild(icon);
    const total = hideHole ? '?' : handValue(hands[side]);
    labelEl.appendChild(document.createTextNode(` ${who.name} – ${total}`));
    // Only newly dealt cards get the deal animation
    const prev = Number(cardsEl.dataset.count || 0) <= hands[side].length ? Number(cardsEl.dataset.count || 0) : 0;
    cardsEl.innerHTML = '';
    hands[side].forEach((c, i) => {
      const el = cardEl(c, hideHole && i === 1);
      if (i >= prev) el.classList.add('deal');
      cardsEl.appendChild(el);
    });
    cardsEl.dataset.count = hands[side].length;
  }
}

// Plays the duel. Returns { winner: 'challenger'|'defender', score: '3–1' } or null if aborted.
async function playDuel(challenger, defender, token) {
  const youAreChallenger = challenger.piece.color === playerColor;
  const you = youAreChallenger ? challenger : defender;
  const them = youAreChallenger ? defender : challenger;
  const score = { you: 0, them: 0 };
  const aborted = () => token !== searchToken;

  bjUI.title.textContent = `🃏 ${challenger.name} challenges ${defender.name}!`;
  bjEl.hidden = false;

  for (let round = 1; score.you < 3 && score.them < 3; round++) {
    const deck = newDeck();
    const hands = { you: [deck.pop(), deck.pop()], them: [deck.pop(), deck.pop()] };
    // Challenger acts first in odd rounds, defender in even rounds
    const first = (round % 2 === 1) === youAreChallenger ? 'you' : 'them';
    const second = first === 'you' ? 'them' : 'you';
    const duel = { you, them, hands, score, hideThemHole: first === 'you' };
    bjUI.youCards.dataset.count = 0;
    bjUI.themCards.dataset.count = 0;
    const say = (m) => { bjUI.msg.textContent = m; };

    const takeTurn = async (side, opponentTotal) => {
      if (side === 'you') {
        while (handValue(hands.you) < 21) {
          say(`Round ${round}: your turn – hit or stand?`);
          drawDuel(duel);
          const choice = await waitForButton(bjUI.hit, bjUI.stand);
          if (choice === 'abort' || aborted()) return false;
          if (choice === 'stand') break;
          hands.you.push(deck.pop());
        }
      } else {
        duel.hideThemHole = false;
        say(`Round ${round}: ${them.name} is playing…`);
        drawDuel(duel);
        showButtons(); // nothing to click while the bot plays
        await sleep(700);
        while (botShouldHit(handValue(hands.them), opponentTotal)) {
          hands.them.push(deck.pop());
          drawDuel(duel);
          await sleep(650);
          if (aborted()) return false;
        }
      }
      drawDuel(duel);
      return true;
    };

    if (!(await takeTurn(first, null))) return null;
    const firstTotal = handValue(hands[first]);
    if (firstTotal <= 21) {
      if (!(await takeTurn(second, firstTotal))) return null;
    }
    duel.hideThemHole = false;

    const y = handValue(hands.you);
    const t = handValue(hands.them);
    let result;
    if (y > 21) { score.them++; result = `You bust with ${y}!`; }
    else if (t > 21) { score.you++; result = `${them.name} busts with ${t}!`; }
    else if (y > t) { score.you++; result = `You win the round, ${y} vs ${t}.`; }
    else if (t > y) { score.them++; result = `${them.name} wins the round, ${t} vs ${y}.`; }
    else result = `Push – ${y} each. Replay!`;
    drawDuel(duel);

    const over = score.you >= 3 || score.them >= 3;
    if (over) {
      const youWon = score.you >= 3;
      const loser = youWon ? them : you;
      result += youWon
        ? ` You win the duel! ${loser.name} vanishes.`
        : ` You lose the duel… ${loser.name} vanishes.`;
    }
    say(result);
    bjUI.next.textContent = over ? 'Continue' : 'Next round';
    const choice = await waitForButton(bjUI.next);
    if (choice === 'abort' || aborted()) return null;
  }

  bjEl.hidden = true;
  const youWon = score.you >= 3;
  const winner = youWon === youAreChallenger ? 'challenger' : 'defender';
  const hi = Math.max(score.you, score.them);
  const lo = Math.min(score.you, score.them);
  return { winner, score: `${hi}–${lo}` };
}

// ---------- Buttons ----------
document.getElementById('newGame').addEventListener('click', newGame);
colorSel.addEventListener('change', newGame);
botSel.addEventListener('change', newGame);

const undoBtn = document.getElementById('undo');
undoBtn.addEventListener('click', () => {
  if (busy) return; // finish the blackjack duel first
  hidePromotion();
  cancelSearch();
  // Undo back to the player's turn (usually your move + the bot's reply)
  undoMove();
  if (game.turn() !== playerColor) undoMove();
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
  abortBlackjack();
  game.reset();
  frozen = new Map();
  history = [];
  sanList = [];
  positionCounts = new Map();
  recordPosition();
  tile = null;
  tileEverAppeared = false;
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

bjToggle.addEventListener('change', () => {
  try { localStorage.setItem('bjTile', bjToggle.checked ? '1' : '0'); } catch {}
  if (!bjToggle.checked && tile) { tile = null; render(); }
});
try { bjToggle.checked = localStorage.getItem('bjTile') !== '0'; } catch {}

recordPosition();
renderBotCard();
render();
