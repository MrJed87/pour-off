import {
  BOTTLE_CAPACITY_TENTHS,
  GLASS_CAPACITY_TENTHS,
  WINS_TO_VICTORY,
  clampPourTenths,
  getMinPourTenths,
  isSuddenDeath,
} from './rules';
import type { AIDifficulty, MatchState } from './types';

function randRange(min: number, max: number, rng: () => number): number {
  return min + rng() * (max - min);
}

/**
 * Estimates Player 1's remaining liquid.
 * - In Visible Bottles mode, AI eyeballs the bottle (realistic visual noise +/- 15 mL).
 * - In Hidden Bottles mode, AI tracks revealed pours with difficulty-dependent precision.
 */
export function estimatePlayerRemaining(
  state: MatchState,
  difficulty: AIDifficulty,
  rng: () => number = Math.random,
): number {
  const exactRemaining = state.remaining.p1;
  if (state.visibility === 'visible') {
    const noise =
      difficulty === 'shark' ? 60 : difficulty === 'tactician' ? 140 : 280;
    return Math.max(
      0,
      Math.min(
        BOTTLE_CAPACITY_TENTHS,
        Math.round(exactRemaining + randRange(-noise, noise, rng)),
      ),
    );
  }
  // Hidden bottles: Shark counts every revealed pour accurately; Rookie forgets ~12%
  if (difficulty === 'shark') return exactRemaining;
  if (difficulty === 'tactician') {
    return Math.max(
      0,
      Math.min(
        BOTTLE_CAPACITY_TENTHS,
        Math.round(exactRemaining + randRange(-120, 120, rng)),
      ),
    );
  }
  return Math.max(
    0,
    Math.min(
      BOTTLE_CAPACITY_TENTHS,
      Math.round(exactRemaining + randRange(-380, 380, rng)),
    ),
  );
}

/**
 * Game-theoretic adaptive AI for POUR OFF (continuous finite-resource all-pay auction).
 * Returns pour amount in tenths of a mL for Player 2 (AI).
 */
export function decideAIPour(
  state: MatchState,
  difficulty: AIDifficulty = state.aiDifficulty,
  rng: () => number = Math.random,
): number {
  const aiRem = state.remaining.p2;
  const minPour = getMinPourTenths(state, 'p2');

  if (aiRem <= 0) return 0;
  if (isSuddenDeath(state)) return aiRem;

  const aiWinsNeeded = WINS_TO_VICTORY - state.score.p2;
  const p1WinsNeeded = WINS_TO_VICTORY - state.score.p1;
  const estP1Rem = estimatePlayerRemaining(state, difficulty, rng);

  // 1. If opponent is dry (0 mL left), sweep cleanly with a tiny splash!
  if (state.remaining.p1 === 0 && (difficulty !== 'rookie' || rng() < 0.75)) {
    const splash = Math.max(minPour, Math.round(randRange(25, 55, rng)));
    return clampPourTenths(state, 'p2', splash);
  }

  // 2. Match-point checkmate: AI needs 1 win and can beat opponent's max possible pour!
  const estP1MaxBid = Math.min(estP1Rem, GLASS_CAPACITY_TENTHS);
  if (aiWinsNeeded === 1) {
    if (aiRem > estP1MaxBid + 20 && estP1MaxBid < GLASS_CAPACITY_TENTHS) {
      // Pour slightly above estimated opponent max pour
      const checkmate =
        difficulty === 'rookie'
          ? Math.min(aiRem, GLASS_CAPACITY_TENTHS)
          : Math.min(aiRem, GLASS_CAPACITY_TENTHS, estP1MaxBid + Math.round(randRange(80, 220, rng)));
      return clampPourTenths(state, 'p2', checkmate);
    }
    // If behind on liquid at match point: either go max glass or throw a sneaky bluff concede if P1 isn't at match point
    if (p1WinsNeeded > 1 && difficulty !== 'rookie' && rng() < 0.25) {
      return clampPourTenths(
        state,
        'p2',
        minPour > 0 ? minPour : rng() < 0.5 ? 0 : Math.round(randRange(18, 45, rng)),
      );
    }
    return clampPourTenths(state, 'p2', Math.min(aiRem, GLASS_CAPACITY_TENTHS));
  }

  // 3. Opponent is at match point (4 wins) — AI MUST defend or lose immediately!
  if (p1WinsNeeded === 1) {
    // Budget across remaining rounds AI must win, biasing heavily toward surviving right now
    const survivalTarget = Math.min(
      aiRem,
      Math.max(
        Math.round(aiRem / aiWinsNeeded * randRange(1.05, 1.35, rng)),
        Math.round(estP1Rem * randRange(0.75, 1.05, rng)),
      ),
    );
    // Keep a reserve if AI still needs >= 2 wins and opponent isn't almost empty
    const reserve =
      aiWinsNeeded > 1 ? Math.round((aiWinsNeeded - 1) * 140) : 0;
    const bid = Math.max(minPour, Math.min(aiRem - Math.min(reserve, aiRem * 0.4), survivalTarget));
    return clampPourTenths(state, 'p2', bid);
  }

  // 4. Analyze player's recent pour style
  const nonZeroP1Pours = state.history
    .map((h) => h.p1Pour)
    .filter((p) => p > 50);
  const avgP1Pour =
    nonZeroP1Pours.length > 0
      ? nonZeroP1Pours.reduce((a, b) => a + b, 0) / nonZeroP1Pours.length
      : 1050; // ~105 mL baseline

  // Base fair budget per win needed
  const baseUnit = aiRem / aiWinsNeeded;
  const liquidAdvantage = aiRem - estP1Rem;

  // 5. Strategic Concede (0 mL or cheeky 2–6 mL bluff splash)
  let concedeProb = 0.14;
  if (difficulty === 'rookie') concedeProb = 0.08;
  if (difficulty === 'tactician') concedeProb = liquidAdvantage < -300 ? 0.34 : 0.2;
  if (difficulty === 'shark') {
    concedeProb = liquidAdvantage < -200 ? 0.42 : liquidAdvantage > 500 ? 0.12 : 0.24;
  }
  // Don't concede twice in a row unless desperate
  const lastRecord = state.history[state.history.length - 1];
  if (lastRecord && lastRecord.p2Pour < 80) {
    concedeProb *= 0.25;
  }

  if (rng() < concedeProb) {
    if (minPour > 0) {
      return clampPourTenths(state, 'p2', minPour + Math.round(randRange(0, 15, rng)));
    }
    // 55% pure 0 mL concede, 45% cheeky tiny splash like the YouTube videos!
    const splash = rng() < 0.55 ? 0 : Math.round(randRange(15, 55, rng));
    return clampPourTenths(state, 'p2', splash);
  }

  // 6. Active competitive bid (mix of value bids & occasional shock bids)
  let rawBid: number;
  const roll = rng();

  if (difficulty === 'rookie') {
    rawBid = baseUnit * randRange(0.7, 1.35, rng);
  } else if (difficulty === 'tactician') {
    if (roll < 0.55) {
      // Smart counter-bid just above player's observed average
      rawBid = Math.min(
        baseUnit * 1.35,
        avgP1Pour * randRange(1.06, 1.24, rng),
      );
    } else if (roll < 0.82) {
      // Disciplined value bid
      rawBid = baseUnit * randRange(0.82, 1.15, rng);
    } else {
      // Heavy shock pour to steal a pivotal round
      rawBid = baseUnit * randRange(1.25, 1.55, rng);
    }
  } else {
    // Shark: adaptive counter-bidding + tight resource conservation
    if (roll < 0.6) {
      const target = avgP1Pour + randRange(90, 260, rng);
      rawBid = Math.min(baseUnit * 1.42, Math.max(baseUnit * 0.72, target));
    } else if (roll < 0.85) {
      // Lean value bid
      rawBid = baseUnit * randRange(0.78, 1.08, rng);
    } else {
      // High-pressure knockout pour
      rawBid = baseUnit * randRange(1.3, 1.62, rng);
    }
  }

  // Never needlessly pour more than opponent's max possible normal-round pour + small margin
  if (difficulty !== 'rookie') {
    const cap = Math.min(
      GLASS_CAPACITY_TENTHS,
      estP1MaxBid + Math.round(randRange(120, 280, rng)),
    );
    rawBid = Math.min(rawBid, cap);
  }

  // Keep enough liquid to avoid accidentally draining dry when needing multiple wins
  const safeMax = Math.max(minPour, aiRem - (aiWinsNeeded - 1) * 90);
  const finalBid = Math.min(safeMax, Math.max(minPour, Math.round(rawBid)));

  return clampPourTenths(state, 'p2', finalBid);
}
