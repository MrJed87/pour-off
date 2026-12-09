import type {
  AIDifficulty,
  BottleVisibility,
  FlavorId,
  GameMode,
  MatchState,
  PlayerSlot,
  RoundOutcome,
  RoundRecord,
} from './types';

/** 600.0 mL bottle in tenths of a mL */
export const BOTTLE_CAPACITY_TENTHS = 6000;
/** 300.0 mL tall straight-sided glass (half the bottle, capped with zero overflow) */
export const GLASS_CAPACITY_TENTHS = 3000;
/** First to 5 wins takes the match */
export const WINS_TO_VICTORY = 5;
/** Within 25.0 mL triggers the dramatic side-by-side glass slide comparison */
export const CLOSE_CALL_THRESHOLD_TENTHS = 250;
/** Ties happen ONLY on an exact 0.1 mL match (e.g. 10.2 vs 10.2) */
export const TIE_TOLERANCE_TENTHS = 0;
/** After 2 consecutive 0-0 standoffs, anti-stall requires >= 1.0 mL if you have liquid */
export const ANTI_STALL_THRESHOLD = 2;
export const ANTI_STALL_MIN_POUR_TENTHS = 10; // 1.0 mL

export function formatMl(tenths: number): string {
  const clamped = Math.max(0, Math.round(tenths));
  return `${(clamped / 10).toFixed(1)} mL`;
}

export function createMatchId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID().slice(0, 12);
  }
  return Math.random().toString(36).slice(2, 14);
}

export interface CreateMatchOptions {
  mode: GameMode;
  visibility: BottleVisibility;
  aiDifficulty?: AIDifficulty;
  p1Name?: string;
  p2Name?: string;
  p1Flavor?: FlavorId;
  p2Flavor?: FlavorId;
  matchId?: string;
}

export function createMatchState(opts: CreateMatchOptions): MatchState {
  const p1Flavor = opts.p1Flavor ?? 'glacier';
  let p2Flavor = opts.p2Flavor ?? 'punch';
  if (p2Flavor === p1Flavor) {
    p2Flavor = p1Flavor === 'glacier' ? 'punch' : 'glacier';
  }
  return {
    matchId: opts.matchId ?? createMatchId(),
    mode: opts.mode,
    visibility: opts.visibility,
    aiDifficulty: opts.aiDifficulty ?? 'tactician',
    p1Name: opts.p1Name ?? (opts.mode === 'local' ? 'Player 1' : 'You'),
    p2Name:
      opts.p2Name ??
      (opts.mode === 'ai'
        ? 'Rival AI'
        : opts.mode === 'local'
          ? 'Player 2'
          : 'Opponent'),
    p1Flavor,
    p2Flavor,
    roundNumber: 1,
    score: { p1: 0, p2: 0 },
    remaining: { p1: BOTTLE_CAPACITY_TENTHS, p2: BOTTLE_CAPACITY_TENTHS },
    consecutiveZeroStandoffs: 0,
    history: [],
    winner: null,
    winnerReason: null,
  };
}

export function isSuddenDeath(state: MatchState): boolean {
  return (
    state.winner === null &&
    state.score.p1 === WINS_TO_VICTORY - 1 &&
    state.score.p2 === WINS_TO_VICTORY - 1
  );
}

export function isAntiStallActive(state: MatchState): boolean {
  return (
    !isSuddenDeath(state) &&
    state.consecutiveZeroStandoffs >= ANTI_STALL_THRESHOLD
  );
}

export function getMinPourTenths(state: MatchState, slot: PlayerSlot): number {
  const rem = state.remaining[slot];
  if (rem <= 0) return 0;
  if (isSuddenDeath(state)) return rem;
  if (isAntiStallActive(state)) {
    return Math.min(rem, ANTI_STALL_MIN_POUR_TENTHS);
  }
  return 0;
}

export function getMaxPourTenths(state: MatchState, slot: PlayerSlot): number {
  if (isSuddenDeath(state)) return state.remaining[slot];
  return Math.min(state.remaining[slot], GLASS_CAPACITY_TENTHS);
}

export function clampPourTenths(
  state: MatchState,
  slot: PlayerSlot,
  rawTenths: number,
): number {
  const rounded = Math.round(rawTenths);
  const min = getMinPourTenths(state, slot);
  const max = getMaxPourTenths(state, slot);
  return Math.max(min, Math.min(max, rounded));
}

export function getLocalFirstPourer(state: MatchState): PlayerSlot {
  // Alternate who pours first each round in local pass-and-play
  return state.roundNumber % 2 === 1 ? 'p1' : 'p2';
}

export function resolveRound(
  state: MatchState,
  rawP1Pour: number,
  rawP2Pour: number,
): { nextState: MatchState; record: RoundRecord } {
  if (state.winner !== null) {
    throw new Error('Cannot resolve a round after the match has ended.');
  }

  const suddenDeath = isSuddenDeath(state);
  const p1Pour = suddenDeath
    ? state.remaining.p1
    : clampPourTenths(state, 'p1', rawP1Pour);
  const p2Pour = suddenDeath
    ? state.remaining.p2
    : clampPourTenths(state, 'p2', rawP2Pour);

  const p1RemainingAfter = Math.max(0, state.remaining.p1 - p1Pour);
  const p2RemainingAfter = Math.max(0, state.remaining.p2 - p2Pour);

  const diff = Math.abs(p1Pour - p2Pour);
  let outcome: RoundOutcome;
  let p1Score = state.score.p1;
  let p2Score = state.score.p2;
  let consecutiveZeroStandoffs = state.consecutiveZeroStandoffs;

  if (p1Pour === 0 && p2Pour === 0) {
    outcome = 'zero_standoff';
    consecutiveZeroStandoffs += 1;
  } else if (diff <= TIE_TOLERANCE_TENTHS) {
    outcome = 'tie_push';
    consecutiveZeroStandoffs = 0;
  } else if (p1Pour > p2Pour) {
    outcome = 'p1';
    p1Score += 1;
    consecutiveZeroStandoffs = 0;
  } else {
    outcome = 'p2';
    p2Score += 1;
    consecutiveZeroStandoffs = 0;
  }

  const isCloseCall =
    !(p1Pour === 0 && p2Pour === 0) && diff <= CLOSE_CALL_THRESHOLD_TENTHS;

  const record: RoundRecord = {
    roundNumber: state.roundNumber,
    p1Pour,
    p2Pour,
    p1RemainingAfter,
    p2RemainingAfter,
    outcome,
    isCloseCall,
    isSuddenDeath: suddenDeath,
    marginTenths: diff,
    scoreAfter: { p1: p1Score, p2: p2Score },
  };

  let winner: MatchState['winner'] = null;
  let winnerReason: string | null = null;

  if (p1Score >= WINS_TO_VICTORY) {
    winner = 'p1';
    winnerReason = suddenDeath
      ? `${state.p1Name} conserved more liquid in the 4–4 Sudden Death!`
      : `${state.p1Name} reached 5 wins first!`;
  } else if (p2Score >= WINS_TO_VICTORY) {
    winner = 'p2';
    winnerReason = suddenDeath
      ? `${state.p2Name} conserved more liquid in the 4–4 Sudden Death!`
      : `${state.p2Name} reached 5 wins first!`;
  } else if (suddenDeath && (outcome === 'tie_push' || outcome === 'zero_standoff')) {
    winner = 'draw';
    winnerReason = 'Official 4–4 Deadlock Draw — identical liquid remaining!';
  } else if (p1RemainingAfter === 0 && p2RemainingAfter === 0) {
    // Both bottles completely dry before either hits 5 wins
    if (p1Score > p2Score) {
      winner = 'p1';
      winnerReason = `Both bottles ran dry — ${state.p1Name} wins on points (${p1Score}–${p2Score})!`;
    } else if (p2Score > p1Score) {
      winner = 'p2';
      winnerReason = `Both bottles ran dry — ${state.p2Name} wins on points (${p2Score}–${p1Score})!`;
    } else {
      winner = 'draw';
      winnerReason = `Both bottles ran dry in a ${p1Score}–${p2Score} deadlock draw!`;
    }
  }

  const nextState: MatchState = {
    ...state,
    roundNumber: winner === null ? state.roundNumber + 1 : state.roundNumber,
    score: { p1: p1Score, p2: p2Score },
    remaining: { p1: p1RemainingAfter, p2: p2RemainingAfter },
    consecutiveZeroStandoffs,
    history: [...state.history, record],
    winner,
    winnerReason,
  };

  return { nextState, record };
}
