# Chess Fun

A basic chess game in plain JavaScript where you play against the Stockfish engine. No build step — it's a static site, so it runs straight from GitHub Pages.

## Play locally

Browsers block Web Workers from `file://`, so serve the folder:

```bash
python3 -m http.server 8000
# then open http://localhost:8000
```

## Host on GitHub Pages

1. Push to `main`.
2. On GitHub: **Settings → Pages → Build and deployment**.
3. Source: **Deploy from a branch**, Branch: **main**, folder **/ (root)** → Save.
4. After a minute the game is live at `https://deathdesire3.github.io/Chess-Fun/`.

## How it works

- `lib/chess.js` – [chess.js](https://github.com/jhlywa/chess.js) handles the rules (legal moves, check, mate, draws).
- `lib/stockfish.js` – [stockfish.js](https://github.com/nmrugg/stockfish.js) (Stockfish 10 compiled to JS), run in a Web Worker and talked to over UCI.
- `main.js` – board rendering, click-to-move, and the bot loop.

Bot strength uses Stockfish's `Skill Level` option (0–20) plus a short think time.

## Bots

- **Stockfish** – normal chess engine, strength set by *Bot level*.
- **King Midas 👑** – plays all-out attack: he takes Stockfish's top 6 candidate moves and re-ranks them with big bonuses for captures, checks, pushing pieces toward your king and pawn storms (lower levels = shallower search + sloppier picks).
  - **Golden Touch (passive):** when one of his pawns captures, any piece on the two squares diagonally *in front* of that pawn turns to gold – his own pieces too. White pawns touch upward, Black pawns downward:

    ```
    [y][ ][y]      y = turned to gold
    [ ][x][ ]      x = Midas's pawn after capturing (shown for a White pawn)
    ```
  - A gold piece can't move (or castle) on its owner's next turn, then thaws. It can still be captured and still gives check.
  - If gold pieces leave a side with no legal moves: in check = checkmate, otherwise draw.

**King Midas's abilities** (instead of Boost/Touch):

- **🔒 Gilded Cage ×2** – turns one of your pieces to gold for your next turn. He searches your position and picks the piece whose moves you need most (only if it costs you ≥ ~1 pawn, and never one that would leave you with no moves at all).
- **💰 Bribe ×1** – later in the game, one of your pawns on your 3rd–5th rank defects to his side. He tests each candidate with Stockfish and bribes the one that hurts you most.

### The Brawler 🥊

*The best defence is the best offence.* Stockfish gives him its top 8 moves; he re-ranks them for violence – checks, attacks on the squares around your king, threats on your pieces, forcing moves that leave you few replies, pawn storms – and punishes retreats. He'll accept a move up to a "sacrifice margin" worse than the best (≈2.6 pawns at level 1, ≈1.4 at max), so he gambles material but still plays real chess.

- **🔥 Rage (passive)** – every point of material he loses (p=1, N/B=3, R=5, Q=9) fills his Rage meter for good. **3+: Fired up**, **6+: Seeing red** – each stage makes him more aggressive and widens his sacrifice margin. **9+: 🪓 BERSERKER KING** – his King glows red and can **also leap like a knight**. It can never leap onto a square you attack, and can't capture your King that way. Stockfish doesn't know about leaping kings, so the game checks each leap's landing square itself and has Stockfish evaluate the position after each leap.
- **🗯️ Trash Talk ×3** – a line of trash talk and a **4×4 block of the board is clouded** for your next turn, placed where his attack is (around your king / his pieces / your threatened pieces).
- **😤 Taunt ×2** – **you must capture something this turn**. He only uses it when every capture you have is clearly worse than your best move – i.e. his bait is poisoned.
- **🥊 1-on-1 King Duel ×1** – locked until he has **sacrificed 3 pieces**. A sacrifice (pawns included) is when he moves a piece where you can take it – undefended, or attacked by something cheaper – giving up more than it captures, *and you take it on your very next move*. Fair trades, pieces he just loses later, and blackjack losses don't count. Once unlocked he calls your King into the ring: a boxing duel, **first to 2 rounds**. Each round you both pick 👊 Jab, 🥊 Hook or 🛡️ Block (Jab beats Hook, Hook beats Block, Block beats Jab; same pick = clash, go again). Before each round he trash-talks a **tell** that's honest 70% of the time. **The loser skips their next turn** (stunned) – unless their king is in check, then they shake it off.

### How Stockfish copes with gold

Stockfish only knows normal chess, so the game works around it:

1. **Gold pieces on the bot's turn** – the engine is given a `searchmoves` list of only the legal non-gold moves, so it never tries to move a frozen piece.
2. **Golden Touch captures** – for each of Midas's pawn captures (up to 4), the game sets up the position *after* the capture with the touched pieces frozen, then asks Stockfish for the opponent's best reply using only their non-gold pieces. That score replaces Stockfish's normal (gold-blind) evaluation, so Midas really sees things like "your queen is frozen and can't escape".

Limit: it's one reply deep. Further ahead, Stockfish assumes gold pieces can move.

## Controls

- Click a piece, then click a highlighted square to move. When a pawn reaches the last rank, pick Queen, Rook, Bishop or Knight.
- Pick an **Opponent**, **Play as** White or Black, pick a **Bot level**, **Undo**, **Flip board**.

## Abilities

You always get these (see the **Abilities** panel). **Stockfish** gets the same set; King Midas and The Brawler have their own abilities instead (below).

- **🧠 Extreme Thinking Boost ×3** – full-strength Stockfish scans the top 10 moves and shows you **3 of them at random** as purple arrows, all the same colour – you never learn which one is best (or if the best is even among them). Lasts for that turn.
  *Stockfish's version:* it plays one move at full strength with a long, deep think. It uses it when it's in check or losing, and occasionally at random.
- **✋ Touch Me Magnus Carlsen ×1** – touch-move! Touch one of your opponent's pieces: on their next turn **they must move that piece**. If it's captured, vanishes, is gold, or simply has no legal move, the curse fizzles.
  *Stockfish's version:* after its move it runs one search of *your* position, works out which of your pieces would hurt you most to be forced to move, and only uses it when that costs you at least ~2 pawns. Not in the opening.

Using an ability doesn't use up your move. Undo rewinds to the start of your turn, so it also refunds abilities used that turn.

## Blackjack Tile 🃏

A green **♠21** tile can appear on a random empty square (toggle it with the *Blackjack tile* checkbox):

- After every move there's a **10%** chance it appears. Once one has appeared in a game, the chance drops to **0.5%** per move. Only one tile is on the board at a time.
- The piece that steps on it may **challenge an enemy piece within 2 squares** (the 5×5 area around the tile) – or skip. The tile is used up either way.
- The duel is head-to-head blackjack, **first to 3 hands**. The challenger acts first in odd rounds, the defender in even rounds; the one acting second sees the first player's total (the first player only sees one of their cards until then). Bust loses the hand, ties are replayed.
- **The losing piece vanishes** from the board.
- **Kings don't gamble** (they can't challenge or be challenged), and a piece that's shielding its own king from check can't take the bet.
- The bots: King Midas always gambles on the most valuable target (and likes moving onto the tile); Stockfish only challenges pieces worth at least as much as its own.

## Piece sets

Pick under **Pieces** (remembered in your browser):

- **Unicode** – the original text glyphs.
- **Classic (pixel)** – ivory & walnut, gold accents.
- **Fantasy (pixel)** – frost-white with sapphire vs obsidian with ruby: helmeted pawns, flag towers, wizard bishops, dragon-horse knights.

The pixel sets are 16×16 sprites made with Aseprite (`assets/pieces/<set>/<colour><PIECE>.png`, plus a sprite sheet per set). To tweak them, edit the text grids in `tools/pieces/designs.py` (outline and shading are generated automatically) and rebuild with `tools/pieces/build_pieces.lua` in Aseprite.

## Licenses

chess.js is BSD-2-Clause (`lib/CHESSJS-LICENSE.txt`). Stockfish is GPLv3 (`lib/STOCKFISH-LICENSE.txt`).
