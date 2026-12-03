// Tiny blackjack helpers used by the Blackjack Tile duel.

const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

// A fresh, shuffled 52-card deck. Cards look like { rank: 'Q', suit: '♥' }.
export function newDeck() {
  const deck = [];
  for (const suit of SUITS) for (const rank of RANKS) deck.push({ rank, suit });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

// Best total for a hand: aces count 11 unless that would bust, then 1.
export function handValue(cards) {
  let total = 0;
  let aces = 0;
  for (const c of cards) {
    if (c.rank === 'A') { total += 11; aces++; }
    else if (['J', 'Q', 'K'].includes(c.rank)) total += 10;
    else total += Number(c.rank);
  }
  while (total > 21 && aces > 0) { total -= 10; aces--; }
  return total;
}

export const isRed = (card) => card.suit === '♥' || card.suit === '♦';

// Bot decision. If it acts second it knows the opponent's final total.
export function botShouldHit(total, opponentTotal = null) {
  if (total >= 21) return false;
  if (opponentTotal === null) return total < 17;          // acting first: dealer rule
  if (opponentTotal > 21) return false;                   // they bust: just stand
  return total < opponentTotal || (total === opponentTotal && total < 17);
}
