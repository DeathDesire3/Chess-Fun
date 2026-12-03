import { Chess } from './lib/chess.js';

// ---------- DOM ----------
const boardEl = document.getElementById('board');
const statusEl = document.getElementById('status');
const movesEl = document.getElementById('moves');
const colorSel = document.getElementById('color');
const levelSel = document.getElementById('level');

// ---------- State ----------
const game = new Chess();
let playerColor = 'w';
let orientation = 'w';
let selected = null;      // square the player has clicked, e.g. "e2"
let lastMove = null;      // { from, to }
let engineReady = false;
let thinking = false;

// Solid glyphs for both sides (coloured with CSS). ︎ stops emoji rendering.
const GLYPHS = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const FILES = 'abcdefgh';

// ---------- Stockfish (runs in a Web Worker) ----------
const engine = new Worker('lib/stockfish.js');
// Each "go" produces exactly one "bestmove". We keep a queue of tokens so a
// late reply from an old search (after New game / Undo) is ignored.
let searchToken = 0;
const pendingSearches = [];

engine.onmessage = (e) => {
  const line = typeof e.data === 'string' ? e.data : '';
  if (line === 'uciok') {
    engineReady = true;
    applyLevel();
    engine.postMessage('isready');
  } else if (line === 'readyok') {
    updateStatus();
    maybeEngineMove();
  } else if (line.startsWith('bestmove')) {
    const token = pendingSearches.shift();
    if (token !== searchToken) return; // stale result
    thinking = false;
    const uci = line.split(' ')[1];
    if (uci && uci !== '(none)') {
      const move = game.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci[4] || 'q',
      });
      if (move) lastMove = { from: move.from, to: move.to };
    }
    render();
  }
};
engine.postMessage('uci');

function applyLevel() {
  const skill = Number(levelSel.value);
  engine.postMessage(`setoption name Skill Level value ${skill}`);
}

// Low levels also think for less time so they feel weaker / snappier.
function moveTimeMs() {
  const skill = Number(levelSel.value);
  return 200 + skill * 50; // 200ms .. 1200ms
}

function maybeEngineMove() {
  if (!engineReady || thinking || game.isGameOver()) return;
  if (game.turn() === playerColor) return;
  thinking = true;
  updateStatus();
  pendingSearches.push(searchToken);
  engine.postMessage(`position fen ${game.fen()}`);
  engine.postMessage(`go movetime ${moveTimeMs()}`);
}

function cancelSearch() {
  if (thinking) engine.postMessage('stop');
  searchToken++;
  thinking = false;
}

// ---------- Rendering ----------
function render() {
  boardEl.innerHTML = '';
  const kingInCheck = game.inCheck() ? findKing(game.turn()) : null;
  const hints = selected ? game.moves({ square: selected, verbose: true }) : [];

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

      const hint = hints.find((m) => m.to === sq);
      if (hint) {
        div.classList.add('hint');
        if (hint.captured) div.classList.add('capture');
      }

      const piece = game.get(sq);
      if (piece) {
        const span = document.createElement('span');
        span.className = `piece ${piece.color}`;
        span.textContent = GLYPHS[piece.type] + '︎';
        div.appendChild(span);
      }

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

function findKing(color) {
  for (const row of game.board()) {
    for (const p of row) {
      if (p && p.type === 'k' && p.color === color) return p.square;
    }
  }
  return null;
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
  let text;
  if (!engineReady) {
    text = 'Loading Stockfish…';
  } else if (game.isCheckmate()) {
    text = game.turn() === playerColor ? 'Checkmate – Stockfish wins.' : 'Checkmate – you win! 🎉';
  } else if (game.isStalemate()) {
    text = 'Draw by stalemate.';
  } else if (game.isThreefoldRepetition()) {
    text = 'Draw by threefold repetition.';
  } else if (game.isInsufficientMaterial()) {
    text = 'Draw – insufficient material.';
  } else if (game.isDraw()) {
    text = 'Draw (50-move rule).';
  } else if (game.turn() === playerColor) {
    text = game.inCheck() ? 'Your move – you are in check!' : 'Your move.';
  } else {
    text = 'Stockfish is thinking…';
  }
  statusEl.textContent = text;
}

// ---------- Input ----------
boardEl.addEventListener('click', (e) => {
  const sqEl = e.target.closest('.sq');
  if (!sqEl) return;
  const sq = sqEl.dataset.square;

  if (!engineReady || thinking || game.isGameOver() || game.turn() !== playerColor) return;

  const piece = game.get(sq);

  // Clicking one of your own pieces selects it
  if (piece && piece.color === playerColor) {
    selected = selected === sq ? null : sq;
    render();
    return;
  }

  // Otherwise, try to move the selected piece there
  if (selected) {
    const legal = game.moves({ square: selected, verbose: true }).find((m) => m.to === sq);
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
  const move = game.move({ from, to, promotion });
  if (!move) return;
  lastMove = { from: move.from, to: move.to };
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
    btn.title = { q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' }[type];
    btn.innerHTML = `<span class="piece ${playerColor}">${GLYPHS[type]}︎</span>`;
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

document.getElementById('newGame').addEventListener('click', newGame);
colorSel.addEventListener('change', newGame);
levelSel.addEventListener('change', () => engineReady && applyLevel());

document.getElementById('undo').addEventListener('click', () => {
  hidePromotion();
  cancelSearch();
  // Undo back to the player's turn (usually your move + the bot's reply)
  game.undo();
  if (game.turn() !== playerColor) game.undo();
  const hist = game.history({ verbose: true });
  const prev = hist[hist.length - 1];
  lastMove = prev ? { from: prev.from, to: prev.to } : null;
  selected = null;
  render();
  maybeEngineMove(); // e.g. playing Black and undid back to the start
});

document.getElementById('flip').addEventListener('click', () => {
  orientation = orientation === 'w' ? 'b' : 'w';
  render();
});

function newGame() {
  hidePromotion();
  cancelSearch();
  game.reset();
  playerColor = colorSel.value;
  orientation = playerColor;
  selected = null;
  lastMove = null;
  if (engineReady) engine.postMessage('ucinewgame');
  render();
  maybeEngineMove();
}

render();
