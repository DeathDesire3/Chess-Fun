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
    desc: 'The classic engine. Plays solid, normal chess. ' +
      'Abilities: 🧠 Extreme Thinking Boost ×3, ✋ Touch Me Magnus Carlsen ×1.',
  },
  midas: {
    name: 'King Midas 👑',
    desc:
      'Plays all-out attack. Golden Touch (passive): when one of his pawns captures, ' +
      'any piece on the two squares diagonally in front of it turns to gold ' +
      '(his or yours) and is frozen for its next turn. ' +
      'Abilities: 🔒 Gilded Cage ×2 – turns one of your pieces to gold for your next turn; ' +
      '💰 Bribe ×1 – one of your pawns defects to his side.',
  },
  brawler: {
    name: 'The Brawler 🥊',
    desc:
      'The best defence is the best offence. Throws everything at your king, happily ' +
      'sacrificing material to force mistakes – but it is still real chess under the hood. ' +
      'Rage (passive): every point of material he loses makes him wilder; at 9 his King turns ' +
      'into a Berserker King that can also leap like a knight. ' +
      'Abilities: 🗯️ Trash Talk ×3 – clouds part of the board for your next turn; ' +
      '😤 Taunt ×2 – you must capture something this turn (usually his bait); ' +
      '🥊 1-on-1 King Duel ×1 – unlocks after he has sacrificed 3 pieces: a boxing duel between ' +
      'the kings, and the loser skips a turn.',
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

// Special abilities – both sides get the same charges each game.
//  🧠 Extreme Thinking Boost: player sees 3 random moves from Stockfish's top 10
//     (unranked); the bot instead plays one move at full strength.
//  ✋ Touch Me Magnus Carlsen: touch an enemy piece – touch-move! They must move
//     that piece on their next turn (fizzles if it can't move).
const ABILITIES = {
  boost: { icon: '🧠', name: 'Extreme Thinking Boost' },
  touch: { icon: '✋', name: 'Touch Me Magnus Carlsen' },
  cage: { icon: '🔒', name: 'Gilded Cage' },
  bribe: { icon: '💰', name: 'Bribe' },
  trash: { icon: '🗯️', name: 'Trash Talk' },
  taunt: { icon: '😤', name: 'Taunt' },
  duel: { icon: '🥊', name: '1-on-1 King Duel' },
};
const PLAYER_CHARGES = { boost: 3, touch: 1 };
const BOT_CHARGES = {
  stockfish: { boost: 3, touch: 1 },
  midas: { cage: 2, bribe: 1 },
  brawler: { trash: 3, taunt: 2, duel: 1 },
};
const freshCharges = () => ({
  [playerColor]: { ...PLAYER_CHARGES },
  [botColor()]: { ...BOT_CHARGES[botId] },
});
let charges = { w: {}, b: {} }; // filled in by freshCharges() at start / New game
let fog = null;           // 🗯️ Trash Talk: squares hidden from the player this turn
let taunted = null;       // 😤 Taunt: colour that must capture this turn (if it can)

// 🔥 The Brawler's passive: Rage grows with every point of material he loses.
// 3+ fired up, 6+ seeing red, 9+ BERSERKER KING (his king can also leap like a knight).
const PTS = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const RAGE_STAGES = [
  { at: 0, name: 'Calm' },
  { at: 3, name: 'Fired up' },
  { at: 6, name: 'Seeing red' },
  { at: 9, name: 'BERSERK' },
];
let rage = 0;
let berserk = false;
let sacrifices = 0;      // pieces he deliberately gave up (🥊 King Duel unlocks at 3)
let pendingSac = null;   // { sq, piece }: piece he just hung – counts if you take it next move
let stunned = null;      // colour that skips its next turn (lost the King Duel)
let busyText = '';
let forced = null;        // { sq, color }: that side must move the piece on sq next turn
let boostHints = null;    // moves (lan) shown to the player by Extreme Thinking Boost
let touchMode = false;    // player is choosing an enemy piece to touch
let abilityBusy = false;  // player's Thinking Boost search is running
let lastBotEval = 0;      // bot's last evaluation (its point of view), for using Boost
let turnSnap = null;      // state at the start of the player's turn (so Undo refunds abilities)

function markPlayerTurn() {
  turnSnap = game.turn() === playerColor ? snapshot() : null;
}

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
  const all = game.moves({ verbose: true }).filter((m) => isMoveAllowed(m));
  let moves = all;
  // ✋ Touch-move curse: only the touched piece may move (if it can)
  if (forced && forced.color === game.turn() && all.some((m) => m.from === forced.sq)) {
    moves = all.filter((m) => m.from === forced.sq);
  }
  // 😤 Taunt: must capture if any capture is available
  if (taunted === game.turn() && moves.some((m) => m.captured)) {
    moves = moves.filter((m) => m.captured);
  }
  return opts.square ? moves.filter((m) => m.from === opts.square) : moves;
}

// Square of the piece `color` is forced to move right now, or null
function forcedPieceFor(color) {
  if (!forced || forced.color !== color || game.turn() !== color) return null;
  const all = game.moves({ verbose: true }).filter((m) => isMoveAllowed(m));
  return all.some((m) => m.from === forced.sq) ? forced.sq : null;
}

// A curse that can't be obeyed (piece captured / vanished / stuck) fizzles
function checkForcedFizzle(color) {
  if (forced && forced.color === color && game.turn() === color && !forcedPieceFor(color)) {
    addNotice(`✋ The touch-move curse on ${color === playerColor ? 'you' : botShortName()} fizzled – that piece can't move.`);
    forced = null;
  }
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
  if (legalMoves().length === 0 && berserkLeaps().length === 0) return game.inCheck() ? 'checkmate' : 'stalemate';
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
    charges: structuredClone(charges),
    forced,
    fog: fog ? [...fog] : null,
    taunted,
    rage,
    berserk,
    sacrifices,
    pendingSac,
    stunned,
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
  charges = structuredClone(snap.charges);
  forced = snap.forced;
  fog = snap.fog ? new Set(snap.fog) : null;
  taunted = snap.taunted;
  rage = snap.rage;
  berserk = snap.berserk;
  sacrifices = snap.sacrifices;
  pendingSac = snap.pendingSac;
  stunned = snap.stunned;
  boostHints = null;
}

// Play a move and apply the Golden Touch rule. Returns the chess.js move.
function doMove(input) {
  // For the player's move, save the state from the start of their turn, so
  // Undo also takes back abilities used this turn
  const snap = game.turn() === playerColor && turnSnap && turnSnap.fen === game.fen() ? turnSnap : snapshot();
  turnSnap = null;
  const move = input.leap ? berserkLeap(input.from, input.to) : game.move(input);
  if (!move) return null;
  history.push(snap);
  sanList.push(move.san);
  if (move.color === playerColor) { notice = ''; boostHints = null; fog = null; }
  if (forced && forced.color === move.color) forced = null; // curse obeyed
  if (taunted === move.color) taunted = null;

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

  if (botId === 'brawler') trackSacrifice(move);
  lastMove = { from: move.from, to: move.to };
  return move;
}

// 🩸 A sacrifice: he moves a piece where you can take it (undefended, or attacked
// by something cheaper), giving up more than he captures – and you take it next move.
function trackSacrifice(move) {
  const me = botColor();
  if (move.color === me) {
    pendingSac = null;
    if (move.piece === 'k' || move.flags === 'z') return;
    const net = VALUE[move.piece] - (move.captured ? VALUE[move.captured] : 0);
    if (net < 100) return;
    const attackers = game.attackers(move.to, playerColor);
    if (!attackers.length) return;
    const defended = game.isAttacked(move.to, me);
    const cheapest = Math.min(...attackers.map((sq) => VALUE[game.get(sq).type] || 0));
    if (!defended || cheapest < VALUE[move.piece]) pendingSac = { sq: move.to, piece: move.piece };
  } else {
    if (pendingSac && move.to === pendingSac.sq && move.captured) {
      sacrifices++;
      addNotice(`🩸 Sacrifice! The Brawler threw away his ${NAMES[pendingSac.piece]} (${Math.min(sacrifices, 3)}/3 for the King Duel).`);
      if (sacrifices === 3) addNotice('🥊 The Brawler has unlocked 1-on-1 King Duel!');
    }
    pendingSac = null;
  }
}

// 😵 The King Duel loser skips a turn – unless its king is in check
function applyStun() {
  if (!stunned || stunned !== game.turn() || gameOverState()) return false;
  const you = stunned === playerColor;
  stunned = null;
  if (game.inCheck()) {
    addNotice(`😵 ${you ? 'You shake' : 'The Brawler shakes'} off the stun – the king is in check.`);
    return false;
  }
  const parts = game.fen().split(' ');
  const wasBlack = parts[1] === 'b';
  parts[1] = wasBlack ? 'w' : 'b';
  parts[3] = '-';
  if (wasBlack) parts[5] = String(Number(parts[5]) + 1);
  game.load(parts.join(' '));
  sanList.push('😵');
  lastMove = null;
  recordPosition();
  addNotice(`😵 ${you ? 'You are stunned and skip your turn!' : 'The Brawler is stunned and skips his turn!'}`);
  return true;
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
  thinkingText = {
    stockfish: 'Stockfish is thinking…',
    midas: 'King Midas is plotting…',
    brawler: 'The Brawler is cracking his knuckles…',
  }[botId];
  render();

  const token = searchToken;
  checkForcedFizzle(botColor());
  const cursed = forcedPieceFor(botColor());
  const allowed = legalMoves();
  const restricted = allowed.length < game.moves().length; // gold / touch-move / taunt
  const boosted = botId === 'stockfish' && botMaybeBoost();
  const think = { stockfish: stockfishThink, midas: midasThink, brawler: brawlerThink }[botId];
  const uci = await think(game.fen(), allowed, token, { boosted, restricted });
  if (token !== searchToken) return; // New game / Undo happened meanwhile

  const move = !uci ? null
    : uci.startsWith('leap:')
      ? doMove({ leap: true, from: uci.slice(5, 7), to: uci.slice(7, 9) })
      : doMove({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || 'q' });
  if (move && move.flags === 'z') addNotice(`🪓 The Berserker King leaps to ${move.to}${move.captured ? ` and smashes your ${NAMES[move.captured]}` : ''}!`);
  if (move && boosted) addNotice(`🧠 ${botShortName()} used Extreme Thinking Boost and played ${move.san}.`);
  if (move && cursed) addNotice(`✋ Touch-move! ${botShortName()} had to move its ${NAMES[move.piece]}.`);
  thinkingText = `${botShortName()} is sizing up the board…`;
  render();
  if (!move) { thinking = false; return render(); }
  // `thinking` stays on until it's really your turn (blocks clicks meanwhile)
  if (!(await afterMove(move))) return; // Blackjack Tile + tile spawning

  // Each bot's own abilities (used after its move, aimed at your coming turn)
  if (botId === 'stockfish') await botMaybeTouch(token);
  else if (botId === 'midas') await midasAbilities(token);
  else await brawlerAbilities(token);
  if (token !== searchToken) return;
  thinking = false;
  markPlayerTurn();
  render();
  if (applyStun()) { render(); maybeEngineMove(); } // you lost the King Duel
}

const botShortName = () => BOTS[botId].name.replace(/\s*\p{Extended_Pictographic}+\s*$/u, '');

// 🧠 Bot uses Extreme Thinking Boost when in trouble (or now and then)
function botMaybeBoost() {
  const c = charges[botColor()];
  if (!c.boost) return false;
  const want = game.inCheck() || lastBotEval < -120 || (sanList.length >= 10 && Math.random() < 0.08);
  if (!want) return false;
  c.boost--;
  thinkingText = `🧠 ${botShortName()} activates Extreme Thinking Boost…`;
  render();
  return true;
}

// One search of YOUR position (you to move): scores for your best moves, from
// your point of view. Used by the bots to aim their abilities.
async function analysePlayerReplies(token, label) {
  const allowed = legalMoves();
  if (allowed.length < 2) return null;
  thinkingText = label;
  render();
  const res = await runSearch(game.fen(), withSearchMoves('go depth 8 movetime 500', allowed), {
    multipv: Math.min(24, allowed.length),
    contempt: 0,
  });
  if (token !== searchToken) return null;
  const lines = [...res.pv.values()].filter((l) => allowed.some((m) => m.lan === l.move));
  if (!lines.length) return null;
  return {
    allowed,
    lines,
    pieces: [...new Set(allowed.map((m) => m.from))],
    bestOverall: Math.max(...lines.map((l) => l.score)),
    // moves that didn't make the list are worse than the worst listed one
    floor: Math.min(...lines.map((l) => l.score)) - (lines.length < allowed.length ? 50 : 0),
  };
}

const bestOf = (scores, floor) => (scores.length ? Math.max(...scores) : floor);

// ✋ Stockfish uses Touch Me Magnus Carlsen on the piece you'd least like to be forced to move
async function botMaybeTouch(token) {
  const me = botColor();
  if (!charges[me].touch || forced || game.turn() !== playerColor || gameOverState()) return;
  if (sanList.length < 12) return; // not in the opening
  const a = await analysePlayerReplies(token, `✋ ${botShortName()} is eyeing your pieces…`);
  if (!a) return render();
  let target = null;
  for (const sq of a.pieces) {
    const best = bestOf(a.lines.filter((l) => l.move.slice(0, 2) === sq).map((l) => l.score), a.floor);
    if (!target || best < target.best) target = { sq, best };
  }
  // Only worth it if forcing that piece costs you a lot
  if (target && game.get(target.sq) && a.bestOverall - target.best >= 200) {
    charges[me].touch--;
    forced = { sq: target.sq, color: playerColor };
    addNotice(`✋ ${botShortName()} used Touch Me Magnus Carlsen on your ${NAMES[game.get(target.sq).type]} (${target.sq}). Touch-move – you must move it this turn!`);
  }
  render();
}

// ---------- King Midas's abilities ----------
async function midasAbilities(token) {
  const c = charges[botColor()];
  if (game.turn() !== playerColor || gameOverState() || sanList.length < 8) return;
  if (c.cage && (await midasGildedCage(token))) return;
  if (token !== searchToken) return;
  if (c.bribe && sanList.length >= 16) await midasBribe(token);
}

// 🔒 Gilded Cage: freeze the piece whose moves you need most
async function midasGildedCage(token) {
  const a = await analysePlayerReplies(token, '🔒 King Midas eyes your pieces greedily…');
  if (!a) { render(); return false; }
  let target = null;
  for (const sq of a.pieces) {
    // your best move if this piece were gold
    const without = bestOf(a.lines.filter((l) => l.move.slice(0, 2) !== sq).map((l) => l.score), a.floor);
    const remaining = a.allowed.filter((m) => m.from !== sq).length;
    if (!remaining) continue; // never freeze you into having no moves at all
    const loss = a.bestOverall - without;
    if (!target || loss > target.loss) target = { sq, loss };
  }
  if (!target || target.loss < 120) { render(); return false; }
  charges[botColor()].cage--;
  frozen.set(target.sq, playerColor);
  addNotice(`🔒 Gilded Cage! King Midas turned your ${NAMES[game.get(target.sq).type]} (${target.sq}) to gold – it can't move this turn.`);
  render();
  return true;
}

// 💰 Bribe: one of your pawns (on your 3rd–5th rank) defects to his side
async function midasBribe(token) {
  if (Math.random() > 0.35) return; // he doesn't bribe every chance he gets
  const me = botColor();
  const relRank = (sq) => (playerColor === 'w' ? Number(sq[1]) : 9 - Number(sq[1]));
  const candidates = [];
  for (const row of game.board()) {
    for (const p of row) {
      if (p && p.color === playerColor && p.type === 'p' && relRank(p.square) >= 3 && relRank(p.square) <= 5) {
        candidates.push(p.square);
      }
    }
  }
  if (!candidates.length) return;
  thinkingText = '💰 King Midas counts his gold…';
  render();
  let best = null;
  for (const sq of candidates) {
    const test = new Chess(game.fen());
    test.remove(sq);
    test.put({ type: 'p', color: me }, sq);
    const res = await runSearch(test.fen(), 'go depth 6 movetime 150', { multipv: 1, contempt: 0 });
    if (token !== searchToken) return;
    const line = res.pv.get(1);
    const yours = line ? line.score : test.inCheck() && !test.moves().length ? -30000 : 0;
    if (!best || yours < best.yours) best = { sq, yours };
  }
  if (!best) return render();
  charges[me].bribe--;
  game.remove(best.sq);
  game.put({ type: 'p', color: me }, best.sq);
  frozen.delete(best.sq);
  addNotice(`💰 Bribe! King Midas paid off your pawn on ${best.sq} – it defects to his side.`);
  render();
}

// ---------- The Brawler's abilities ----------
const TRASH_TALK = [
  "You call that a defence? I've seen paper bags with better structure.",
  "Your king's sweating. I can see it from here.",
  "I don't need all my pieces to beat you. Watch.",
  "Keep moving backwards, champ. The wall's coming up.",
  "Every piece I lose is just a free warm-up.",
  "Is your plan to bore me into resigning?",
  "I hit harder than your whole back rank.",
  "Look at the board. Now look at me. I'm the problem.",
  "Bring your queen out. I've got a spot for her.",
  "That's not a fortress, that's a sandcastle.",
];

async function brawlerAbilities(token) {
  const c = charges[botColor()];
  if (game.turn() !== playerColor || gameOverState() || sanList.length < 8) return;
  if (c.duel && sacrifices >= 3 && !game.inCheck() && (lastBotEval < 100 || Math.random() < 0.5)) {
    await brawlerKingDuel(token);
    return;
  }
  if (c.taunt && (await brawlerTaunt(token))) return;
  if (token !== searchToken) return;
  if (c.trash) brawlerTrashTalk();
}

// 😤 Taunt: you must capture – used when every capture you have is a bad one
async function brawlerTaunt(token) {
  const legal = legalMoves();
  const caps = legal.filter((m) => m.captured);
  if (!caps.length || caps.length === legal.length) return false;
  const a = await analysePlayerReplies(token, '😤 The Brawler sizes you up…');
  if (!a) { render(); return false; }
  const capSet = new Set(caps.map((m) => m.lan));
  const bestCapture = bestOf(a.lines.filter((l) => capSet.has(l.move)).map((l) => l.score), a.floor);
  if (a.bestOverall - bestCapture < 150) { render(); return false; }
  charges[botColor()].taunt--;
  taunted = playerColor;
  addNotice("😤 Taunt! The Brawler: \"Come on, take it. I dare you.\" – you must capture something this turn.");
  render();
  return true;
}

// 🗯️ Trash Talk: cloud a 4x4 block of the board around his attack
function brawlerTrashTalk() {
  const want = game.inCheck() ? 0.7 : 0.3;
  if (Math.random() > want) return;
  const me = botColor();
  const myKing = findKing(playerColor);
  let best = null;
  for (let f0 = 0; f0 <= 4; f0++) {
    for (let r0 = 1; r0 <= 5; r0++) {
      let score = Math.random() * 0.5;
      for (let df = 0; df < 4; df++) {
        for (let dr = 0; dr < 4; dr++) {
          const sq = FILES[f0 + df] + (r0 + dr);
          const p = game.get(sq);
          if (sq === myKing) score += 3;
          if (p && p.color === me) score += 2;
          if (p && p.color === playerColor && game.isAttacked(sq, me)) score += 1.5;
        }
      }
      if (!best || score > best.score) best = { f0, r0, score };
    }
  }
  fog = new Set();
  for (let df = 0; df < 4; df++) for (let dr = 0; dr < 4; dr++) fog.add(FILES[best.f0 + df] + (best.r0 + dr));
  charges[me].trash--;
  const line = TRASH_TALK[Math.floor(Math.random() * TRASH_TALK.length)];
  addNotice(`🗯️ Trash Talk! The Brawler: "${line}" – part of the board is clouded this turn.`);
  render();
}

function cancelSearch() {
  if (thinking) engine.postMessage('stop');
  searchToken++;
  thinking = false;
}

async function stockfishThink(fen, allowed, token, { boosted = false, restricted = false } = {}) {
  let go = boosted ? 'go depth 14 movetime 3000' : `go movetime ${moveTimeMs()}`;
  if (restricted) go = withSearchMoves(go, allowed);
  const { bestmove, pv } = await runSearch(fen, go, { skill: boosted ? 20 : Number(levelSel.value) });
  if (pv.get(1)) lastBotEval = pv.get(1).score;
  if (allowed.some((m) => m.lan === bestmove)) return bestmove;
  return allowed.length ? allowed[Math.floor(Math.random() * allowed.length)].lan : null;
}

// Squares a Midas pawn capture would turn to gold, in position `board` after the move
function goldSquaresAfter(board, m) {
  return forwardDiagonals(m.to, m.color).filter((sq) => board.get(sq));
}

async function midasThink(fen, allowed, token, { boosted = false, restricted = false } = {}) {
  if (allowed.length === 0) return null;
  const skill = boosted ? 20 : Number(levelSel.value);
  const depth = boosted ? 14 : 3 + Math.round(skill / 3);
  const time = boosted ? 3000 : moveTimeMs();

  // 1) Normal search: Stockfish's top 6 candidate moves (gold / touch-move respected)
  let go = `go depth ${depth} movetime ${time}`;
  if (restricted) go = withSearchMoves(go, allowed);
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
      const goV = withSearchMoves(`go depth ${depth} movetime ${Math.min(1200, Math.round(time * 0.6))}`, replies);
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
  if (scores.size) lastBotEval = Math.max(...scores.values());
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


// ---------- The Brawler: all-out attack ----------
// Stockfish gives its top 8 moves; he re-ranks them for violence and will
// accept being somewhat worse (a "sacrifice margin") if the move is aggressive.
async function brawlerThink(fen, allowed, token, { restricted = false } = {}) {
  if (allowed.length === 0) {
    const l = berserkLeaps()[0];
    return l ? `leap:${l.from}${l.to}` : null;
  }
  const skill = Number(levelSel.value);
  const depth = 4 + Math.round(skill / 3);
  let go = `go depth ${depth} movetime ${moveTimeMs()}`;
  if (restricted) go = withSearchMoves(go, allowed);
  const res = await runSearch(fen, go, { multipv: 8, contempt: 100 });
  if (token !== searchToken) return null;

  const byLan = new Map(allowed.map((m) => [m.lan, m]));
  const lines = [...res.pv.values()].filter((l) => byLan.has(l.move));
  if (!lines.length) return byLan.has(res.bestmove) ? res.bestmove : allowed[0].lan;
  const top = Math.max(...lines.map((l) => l.score));
  lastBotEval = top;
  // How much worse than the best move he's willing to go for an attack;
  // Rage makes him wilder.
  const stage = rageStage();
  const sacMargin = 260 - skill * 6 + stage * 40; // 260cp at level 1 .. 140cp at max (+rage)
  const fury = 1 + stage * 0.25;
  const noise = (20 - skill) * 6;

  let best = null;
  for (const { move, score } of lines) {
    if (score < top - sacMargin && score < 25000) continue;
    const m = byLan.get(move);
    const total = score + brawlBonus(fen, m) * fury + (Math.random() - 0.5) * noise;
    if (!best || total > best.total) best = { lan: move, total };
  }

  // 🪓 Berserker King: also consider knight-leaps with the king
  const leaps = berserkLeaps()
    .sort((a, b) => (b.captured ? VALUE[b.captured] : 0) - (a.captured ? VALUE[a.captured] : 0))
    .slice(0, 4);
  if (leaps.length) {
    thinkingText = '🪓 The Berserker King is looking for something to smash…';
    updateStatus();
  }
  for (const l of leaps) {
    const r = await runSearch(l.fen, 'go depth 6 movetime 200', { multipv: 1, contempt: 0 });
    if (token !== searchToken) return null;
    const yours = r.pv.get(1);
    if (!yours) continue;
    const score = -yours.score; // your view -> his view
    if (score < top - sacMargin) continue;
    const bonus = (40 + (l.captured ? 30 + VALUE[l.captured] * 0.05 : 0)) * fury;
    const total = score + bonus + (Math.random() - 0.5) * noise;
    if (!best || total > best.total) best = { lan: `leap:${l.from}${l.to}`, total };
  }
  return best ? best.lan : lines[0].move;
}

function brawlBonus(fen, m) {
  const me = m.color;
  const enemy = me === 'w' ? 'b' : 'w';
  const before = new Chess(fen);
  const after = new Chess(fen);
  after.move(m.lan);
  const kingSq = (board, color) => {
    for (const row of board.board()) for (const p of row) if (p && p.type === 'k' && p.color === color) return p.square;
    return null;
  };
  const eKing = kingSq(after, enemy);
  let b = 0;

  if (after.inCheck()) b += 70;                                  // checks!
  if (m.captured) b += 30 + VALUE[m.captured] * 0.05;            // trades are fine by him

  // Pressure on the squares around your king
  if (eKing) {
    const zone = [];
    const f = FILES.indexOf(eKing[0]);
    const r = Number(eKing[1]);
    for (let df = -1; df <= 1; df++) {
      for (let dr = -1; dr <= 1; dr++) {
        const nf = f + df;
        const nr = r + dr;
        if (nf >= 0 && nf < 8 && nr >= 1 && nr <= 8) zone.push(FILES[nf] + nr);
      }
    }
    const pressure = (board) => zone.filter((sq) => board.isAttacked(sq, me)).length;
    b += (pressure(after) - pressure(before)) * 15;

    // March toward the king; retreating is for cowards
    if (m.piece !== 'k') {
      const step = chebyshev(m.from, eKing) - chebyshev(m.to, eKing);
      b += step > 0 ? step * 10 : step * 15;
    }
    // Pawn storm near your king
    if (m.piece === 'p' && Math.abs(FILES.indexOf(m.from[0]) - f) <= 2) b += 15;
  }

  // Threats: your valuable pieces now under attack
  for (const row of after.board()) {
    for (const p of row) {
      if (p && p.color === enemy && p.type !== 'p' && p.type !== 'k' && after.isAttacked(p.square, me)) b += 8;
    }
  }

  // Forcing: the fewer replies you have, the more likely you go wrong
  const replies = after.moves().length;
  b += Math.max(0, 20 - replies) * 4;

  // Fearless: leaving a piece hanging for the attack doesn't bother him
  if (!m.captured && m.piece !== 'p' && after.isAttacked(m.to, enemy)) b += 15;
  return b;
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

      const fogged = fog && fog.has(sq) && game.turn() === playerColor;
      if (fogged) div.classList.add('fog');
      if (!fogged && lastMove && (sq === lastMove.from || sq === lastMove.to)) div.classList.add('last');
      if (sq === selected) div.classList.add('selected');
      if (sq === kingInCheck) div.classList.add('check');
      if (frozen.has(sq)) div.classList.add('golden');
      if (sq === tile) div.classList.add('bj-tile');
      if (forced && sq === forced.sq && game.get(sq)?.color === forced.color) div.classList.add('touched');
      if (touchMode && touchTargets().includes(sq)) div.classList.add('touch-target');
      if (pickMode) {
        if (chebyshev(sq, pickMode.from) <= 2) div.classList.add('bj-range');
        if (pickMode.targets.has(sq)) div.classList.add('bj-target');
      }

      const hint = !fogged && hints.find((m) => m.to === sq);
      if (hint) {
        div.classList.add('hint');
        if (hint.captured) div.classList.add('capture');
      }

      const piece = game.get(sq);
      if (piece) div.appendChild(pieceEl(piece.color, piece.type, frozen.has(sq)));
      if (berserk && piece && piece.type === 'k' && piece.color === botColor()) div.classList.add('berserk');

      // Coordinates on the edges
      if (row === 7) div.appendChild(coord('file', FILES[fileIdx]));
      if (col === 0) div.appendChild(coord('rank', rank));

      boardEl.appendChild(div);
    }
  }
  drawArrows();
  renderMoves();
  updateStatus();
}

// 🧠 Thinking Boost arrows (all the same colour – no ranking given away)
const arrowsEl = document.getElementById('arrows');
function drawArrows() {
  if (!boostHints || game.turn() !== playerColor) { arrowsEl.innerHTML = ''; return; }
  const pos = (sq) => {
    const f = FILES.indexOf(sq[0]);
    const r = Number(sq[1]);
    return orientation === 'w' ? [f + 0.5, 8 - r + 0.5] : [7 - f + 0.5, r - 1 + 0.5];
  };
  let svg = '<defs><marker id="ah" viewBox="0 0 10 10" refX="3" refY="5" markerWidth="3" ' +
    'markerHeight="3" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#a855f7"/></marker></defs>';
  for (const lan of boostHints) {
    const [x1, y1] = pos(lan.slice(0, 2));
    const [x2, y2] = pos(lan.slice(2, 4));
    const len = Math.hypot(x2 - x1, y2 - y1);
    const k = (len - 0.35) / len;
    svg += `<line x1="${x1}" y1="${y1}" x2="${x1 + (x2 - x1) * k}" y2="${y1 + (y2 - y1) * k}" ` +
      'stroke="#a855f7" stroke-width="0.15" stroke-linecap="round" opacity="0.85" marker-end="url(#ah)"/>';
  }
  arrowsEl.innerHTML = svg;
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
    text = busyText || '🃏 Blackjack!';
  } else if (abilityBusy) {
    text = '🧠 Extreme Thinking… scanning the top 10 moves';
  } else if (thinking) {
    text = thinkingText;
  } else if (game.turn() === playerColor && forcedPieceFor(playerColor)) {
    const sq = forcedPieceFor(playerColor);
    text = `Your move – touch-move! You must move your ${NAMES[game.get(sq).type]} (${sq}).`;
  } else if (game.turn() === playerColor && taunted === playerColor && legalMoves().some((m) => m.captured)) {
    text = 'Your move – taunted! You must capture something.';
  } else if (game.turn() === playerColor) {
    text = game.inCheck() ? 'Your move – you are in check!' : 'Your move.';
  } else {
    text = thinkingText;
  }
  statusEl.textContent = text;
  document.getElementById('undo').disabled = busy;
  renderAbilities();
  renderRage();
  noticeEl.textContent = notice;
  noticeEl.hidden = !notice;
}

function renderBotCard() {
  botNameEl.textContent = BOTS[botId].name;
  botDescEl.textContent = BOTS[botId].desc;
}

function renderRage() {
  const el = document.getElementById('rage');
  el.hidden = botId !== 'brawler';
  if (el.hidden) return;
  const pct = Math.min(100, (rage / 9) * 100);
  el.classList.toggle('is-berserk', berserk);
  el.querySelector('.rage-fill').style.width = pct + '%';
  el.querySelector('.rage-text').textContent = (berserk
    ? '🪓 BERSERKER KING – his King can leap like a knight'
    : `🔥 Rage ${rage}/9 – ${RAGE_STAGES[rageStage()].name}`) +
    `   ·   🩸 Sacrifices ${sacrifices}` + (sacrifices < 3 ? '/3' : ' – 🥊 King Duel unlocked');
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

  // Choosing an enemy piece for Touch Me Magnus Carlsen
  if (touchMode) {
    if (touchTargets().includes(sq)) finishTouch(sq);
    return;
  }

  if (!engineReady || thinking || busy || abilityBusy || gameOverState() || game.turn() !== playerColor) return;

  const piece = game.get(sq);
  const mustMove = forcedPieceFor(playerColor);

  // Clicking one of your own pieces selects it (unless it's gold / touch-move says no)
  if (piece && piece.color === playerColor) {
    if (mustMove && sq !== mustMove) {
      selected = null;
      notice = `✋ Touch-move! You have to move your ${NAMES[game.get(mustMove).type]} on ${mustMove}.`;
    } else if (frozen.has(sq)) {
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
  if (applyStun()) { markPlayerTurn(); render(); return; } // he lost the King Duel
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
const sideName = (color) => (color === playerColor ? 'Your' : botShortName() + "'s");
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
    busyText = '🃏 Blackjack!';
    render();
    try {
      await blackjackTile(move.to, token);
    } finally {
      if (token === searchToken) busy = false;
    }
    if (token !== searchToken) return false;
  }
  maybeSpawnTile();
  updateRage();
  recordPosition();
  render();
  return true;
}

// ---------- 🔥 Rage / 🪓 Berserker King (The Brawler's passive) ----------
function material(color) {
  let n = 0;
  for (const row of game.board()) for (const p of row) if (p && p.color === color) n += PTS[p.type];
  return n;
}

const rageStage = () => RAGE_STAGES.filter((st) => rage >= st.at).length - 1; // 0..3

function updateRage() {
  if (botId !== 'brawler') return;
  const lost = Math.max(0, 39 - material(botColor()));
  const before = rageStage();
  rage = Math.max(rage, lost);
  const stage = rageStage();
  if (stage > before && stage < 3) {
    addNotice(`🔥 The Brawler is ${RAGE_STAGES[stage].name.toLowerCase()}! (Rage ${rage}/9)`);
  }
  if (!berserk && rage >= 9) {
    berserk = true;
    addNotice('🪓 BERSERKER KING! The Brawler has lost so much he has gone berserk – his King can now also leap like a knight (never onto a square you attack, and never to capture your King).');
  }
}

// Knight-leaps available to the Berserker King right now
function berserkLeaps() {
  const me = botColor();
  if (!berserk || game.turn() !== me) return [];
  const from = findKing(me);
  if (!from || frozen.has(from)) return [];
  if (forced && forced.color === me && forcedPieceFor(me) && forced.sq !== from) return [];
  if (taunted === me) return [];
  const f = FILES.indexOf(from[0]);
  const r = Number(from[1]);
  const out = [];
  for (const [df, dr] of [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]]) {
    const nf = f + df;
    const nr = r + dr;
    if (nf < 0 || nf > 7 || nr < 1 || nr > 8) continue;
    const to = FILES[nf] + nr;
    const target = game.get(to);
    if (target && (target.color === me || target.type === 'k')) continue;
    // must not land on a square you attack (checked with the king already moved)
    const test = new Chess(game.fen());
    test.remove(from);
    if (target) test.remove(to);
    test.put({ type: 'k', color: me }, to);
    if (test.isAttacked(to, playerColor)) continue;
    out.push({ from, to, captured: target ? target.type : null, fen: leapFen(test) });
  }
  return out;
}

// FEN after a leap: board from `test`, your turn next, no en passant
function leapFen(test) {
  const [board, , castling] = test.fen().split(' ');
  const [, turn, , , half, full] = game.fen().split(' ');
  return [board, turn === 'w' ? 'b' : 'w', castling, '-', half, turn === 'b' ? Number(full) + 1 : full].join(' ');
}

// Apply a Berserker leap; returns a chess.js-like move object
function berserkLeap(from, to) {
  const leap = berserkLeaps().find((l) => l.from === from && l.to === to);
  if (!leap) return null;
  const color = game.turn();
  const parts = leap.fen.split(' ');
  if (leap.captured) parts[4] = '0';
  else parts[4] = String(Number(parts[4]) + 1);
  game.load(parts.join(' '));
  return {
    color,
    from,
    to,
    piece: 'k',
    captured: leap.captured || undefined,
    flags: 'z',
    san: `K${leap.captured ? 'x' : ''}${to}🪓`,
    lan: `${from}${to}`,
  };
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
  if (botId !== 'stockfish' || best.v >= mine) return best.t; // Midas & the Brawler always gamble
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
  duelEl.hidden = true;
  if (duelWaiting) { const r = duelWaiting; duelWaiting = null; r('abort'); }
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
  bjUI.score.textContent = `You ${score.you} – ${score.them} ${botShortName()}   (first to 3)`;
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


// ---------- Special abilities (player side) ----------
const abBoost = document.getElementById('abBoost');
const abTouch = document.getElementById('abTouch');
const touchPickEl = document.getElementById('touchPick');

function canUseAbility() {
  return engineReady && !thinking && !busy && !abilityBusy && !touchMode && !pickMode &&
    game.turn() === playerColor && !gameOverState();
}

function renderAbilities() {
  const mine = charges[playerColor];
  const bot = charges[botColor()];
  document.getElementById('abBoostN').textContent = `×${mine.boost}`;
  document.getElementById('abTouchN').textContent = `×${mine.touch}`;
  const ok = canUseAbility();
  abBoost.disabled = !ok || !mine.boost || !!boostHints;
  abTouch.disabled = !ok || !mine.touch || !!(forced && forced.color === botColor());
  document.getElementById('abBot').textContent = `${botShortName()} has: ` +
    Object.entries(bot).map(([id, n]) => `${ABILITIES[id].icon} ${ABILITIES[id].name} ×${n}` +
      (id === 'duel' && n && sacrifices < 3 ? ` (locked – ${sacrifices}/3 sacrifices)` : '')).join(' · ');
}

// 🧠 Extreme Thinking Boost: 3 random moves out of Stockfish's top 10, unranked
abBoost.addEventListener('click', async () => {
  if (!canUseAbility() || !charges[playerColor].boost || boostHints) return;
  const allowed = legalMoves();
  if (!allowed.length) return;
  const token = searchToken;
  charges[playerColor].boost--;
  selected = null;
  abilityBusy = true;
  render();
  const res = await runSearch(game.fen(), withSearchMoves('go depth 12 movetime 1500', allowed), {
    multipv: Math.min(10, allowed.length),
    contempt: 0,
  });
  if (token !== searchToken) return;
  abilityBusy = false;
  const top = [...res.pv.values()].map((l) => l.move).filter((lan) => allowed.some((m) => m.lan === lan));
  for (let i = top.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [top[i], top[j]] = [top[j], top[i]];
  }
  boostHints = top.slice(0, 3);
  const sans = boostHints.map((lan) => allowed.find((m) => m.lan === lan).san);
  addNotice(`🧠 Extreme Thinking Boost: ${sans.join(', ')} are among the top ${Math.min(10, allowed.length)} moves (in no particular order).`);
  render();
});

// ✋ Touch Me Magnus Carlsen: pick an enemy piece; it must move next turn
function touchTargets() {
  const out = [];
  for (const row of game.board()) {
    for (const p of row) {
      // gold pieces will still be frozen on their next turn, so they're no use
      if (p && p.color === botColor() && !frozen.has(p.square)) out.push(p.square);
    }
  }
  return out;
}

abTouch.addEventListener('click', () => {
  if (!canUseAbility() || !charges[playerColor].touch) return;
  selected = null;
  touchMode = true;
  touchPickEl.hidden = false;
  render();
});

function finishTouch(sq) {
  touchMode = false;
  touchPickEl.hidden = true;
  if (sq) {
    charges[playerColor].touch--;
    forced = { sq, color: botColor() };
    addNotice(`✋ Touch Me Magnus Carlsen! You touched ${botShortName()}'s ${NAMES[game.get(sq).type]} (${sq}) – touch-move, it must move that piece next turn.`);
  }
  render();
}
document.getElementById('touchCancel').addEventListener('click', () => finishTouch(null));


// ---------- 🥊 1-on-1 King Duel (The Brawler) ----------
const DUEL_MOVES = { jab: '👊 Jab', hook: '🥊 Hook', block: '🛡️ Block' };
const DUEL_BEATS = { jab: 'hook', hook: 'block', block: 'jab' }; // key beats value
const DUEL_TELLS = {
  hook: ["I'm gonna knock that crown clean off!", 'Big swing coming, champ.', 'This one goes all the way to the back rank.'],
  jab: ['Quick hands, quick hands…', "You won't even see this one.", 'Pop, pop. Faster than you think.'],
  block: ['Go on, take a swing. I can take it.', "I'll just stand here. Your move, tough guy.", 'Hit me. See what happens.'],
};
const duelEl = document.getElementById('duel');
const duelUI = {
  score: document.getElementById('duelScore'),
  himIcon: document.getElementById('duelHimIcon'),
  youIcon: document.getElementById('duelYouIcon'),
  himMove: document.getElementById('duelHimMove'),
  youMove: document.getElementById('duelYouMove'),
  tell: document.getElementById('duelTell'),
  msg: document.getElementById('duelMsg'),
  picks: document.getElementById('duelPicks'),
  next: document.getElementById('duelNext'),
};
let duelWaiting = null;
duelUI.picks.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-move]');
  if (btn && duelWaiting) { const r = duelWaiting; duelWaiting = null; r(btn.dataset.move); }
});
duelUI.next.addEventListener('click', () => {
  if (duelWaiting) { const r = duelWaiting; duelWaiting = null; r('next'); }
});
const waitDuel = () => new Promise((resolve) => { duelWaiting = resolve; });

async function brawlerKingDuel(token) {
  charges[botColor()].duel--;
  busy = true;
  busyText = '🥊 King Duel!';
  addNotice('🥊 The Brawler steps into the ring: "Just you and me, King. No pieces. No excuses."');
  render();
  const winner = await playKingDuel(token);
  if (token !== searchToken) return;
  busy = false;
  if (!winner) return render();
  if (winner === 'you') {
    stunned = botColor();
    addNotice('🥊 You won the King Duel! The Brawler is stunned and will skip his next turn.');
  } else {
    stunned = playerColor;
    addNotice('🥊 The Brawler won the King Duel – your King is stunned and you skip this turn!');
  }
  render();
}

async function playKingDuel(token) {
  const score = { you: 0, him: 0 };
  duelUI.himIcon.replaceChildren(pieceEl(botColor(), 'k'));
  duelUI.youIcon.replaceChildren(pieceEl(playerColor, 'k'));
  duelEl.hidden = false;
  const aborted = () => token !== searchToken;
  for (let round = 1; score.you < 2 && score.him < 2; round++) {
    duelUI.score.textContent = `You ${score.you} – ${score.him} The Brawler   (first to 2)`;
    // He loves the big swing; his tell is honest 70% of the time
    const r = Math.random();
    const his = r < 0.45 ? 'hook' : r < 0.75 ? 'jab' : 'block';
    const others = Object.keys(DUEL_MOVES).filter((m) => m !== his);
    const told = Math.random() < 0.7 ? his : others[Math.floor(Math.random() * 2)];
    const lines = DUEL_TELLS[told];
    duelUI.tell.textContent = `🗯️ Round ${round}: "${lines[Math.floor(Math.random() * lines.length)]}"`;
    duelUI.himMove.textContent = '❔';
    duelUI.youMove.textContent = '❔';
    duelUI.msg.textContent = 'Pick your move:';
    duelUI.picks.hidden = false;
    duelUI.next.hidden = true;

    const yours = await waitDuel();
    if (yours === 'abort' || aborted()) return null;
    duelUI.picks.hidden = true;
    duelUI.youMove.textContent = DUEL_MOVES[yours];
    duelUI.himMove.textContent = DUEL_MOVES[his];
    let msg;
    if (yours === his) msg = `Clash! Both throw a ${DUEL_MOVES[his]}. Go again!`;
    else if (DUEL_BEATS[yours] === his) { score.you++; msg = `Your ${DUEL_MOVES[yours]} beats his ${DUEL_MOVES[his]}!`; }
    else { score.him++; msg = `His ${DUEL_MOVES[his]} beats your ${DUEL_MOVES[yours]}!`; }
    const over = score.you >= 2 || score.him >= 2;
    if (over) msg += score.you >= 2 ? ' 🏆 You win the duel!' : ' 💥 He wins the duel!';
    duelUI.msg.textContent = msg;
    duelUI.score.textContent = `You ${score.you} – ${score.him} The Brawler   (first to 2)`;
    duelUI.next.textContent = over ? 'Continue' : 'Next round';
    duelUI.next.hidden = false;
    const n = await waitDuel();
    if (n === 'abort' || aborted()) return null;
  }
  duelEl.hidden = true;
  return score.you >= 2 ? 'you' : 'him';
}

// ---------- Buttons ----------
document.getElementById('newGame').addEventListener('click', newGame);
colorSel.addEventListener('change', newGame);
botSel.addEventListener('change', newGame);

const undoBtn = document.getElementById('undo');
undoBtn.addEventListener('click', () => {
  if (busy) return; // finish the blackjack duel first
  hidePromotion();
  if (touchMode) finishTouch(null);
  abilityBusy = false;
  cancelSearch();
  // Undo back to the player's turn (usually your move + the bot's reply)
  undoMove();
  while (game.turn() !== playerColor && history.length) undoMove();
  markPlayerTurn();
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
  forced = null;
  fog = null;
  taunted = null;
  rage = 0;
  berserk = false;
  sacrifices = 0;
  pendingSac = null;
  stunned = null;
  boostHints = null;
  abilityBusy = false;
  lastBotEval = 0;
  if (touchMode) finishTouch(null);
  playerColor = colorSel.value;
  botId = botSel.value;
  charges = freshCharges();
  orientation = playerColor;
  selected = null;
  lastMove = null;
  notice = '';
  renderBotCard();
  if (engineReady) engineChain = engineChain.then(() => engine.postMessage('ucinewgame'));
  markPlayerTurn();
  render();
  maybeEngineMove();
}

bjToggle.addEventListener('change', () => {
  try { localStorage.setItem('bjTile', bjToggle.checked ? '1' : '0'); } catch {}
  if (!bjToggle.checked && tile) { tile = null; render(); }
});
try { bjToggle.checked = localStorage.getItem('bjTile') !== '0'; } catch {}

charges = freshCharges();
recordPosition();
markPlayerTurn();
renderBotCard();
render();
