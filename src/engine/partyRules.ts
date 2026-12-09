import {
  ANTI_STALL_MIN_POUR_TENTHS,
  ANTI_STALL_THRESHOLD,
  BOTTLE_CAPACITY_TENTHS,
  CLOSE_CALL_THRESHOLD_TENTHS,
  GLASS_CAPACITY_TENTHS,
  TIE_TOLERANCE_TENTHS,
  createMatchId,
} from './rules';
import {
  MAX_PARTY_PLAYERS,
  type PartyMatchState,
  type PartyPlayer,
  type PartyPlayerRoundEntry,
  type PartyRoundOutcome,
  type PartyRoundRecord,
  type PartySettings,
} from './partyTypes';

export interface CreatePartyMatchOptions {
  roomCode: string;
  players: PartyPlayer[];
  settings: PartySettings;
  matchId?: string;
}

export function createPartyMatchState(
  opts: CreatePartyMatchOptions,
): PartyMatchState {
  if (opts.players.length < 2) {
    throw new Error('Party Mode requires at least 2 players.');
  }
  if (opts.players.length > MAX_PARTY_PLAYERS) {
    throw new Error(`Party Mode supports at most ${MAX_PARTY_PLAYERS} players.`);
  }

  const scores: Record<string, number> = {};
  const remaining: Record<string, number> = {};
  for (const p of opts.players) {
    scores[p.id] = 0;
    remaining[p.id] = BOTTLE_CAPACITY_TENTHS;
  }

  return {
    matchId: opts.matchId ?? createMatchId(),
    roomCode: opts.roomCode,
    settings: opts.settings,
    players: opts.players.map((p) => ({ ...p })),
    roundNumber: 1,
    scores,
    remaining,
    consecutiveZeroStandoffs: 0,
    history: [],
    winnerIds: [],
    winnerReason: null,
  };
}

/**
 * Sudden Death triggers in Party Mode when the match is still live and
 * every active player who still has liquid (at least 2 players) is at match point (targetWins - 1).
 */
export function isPartySuddenDeath(state: PartyMatchState): boolean {
  if (state.winnerIds.length > 0) return false;
  const active = state.players.filter((p) => (state.remaining[p.id] ?? 0) > 0);
  if (active.length < 2) return false;
  return active.every(
    (p) => (state.scores[p.id] ?? 0) === state.settings.targetWins - 1,
  );
}

export function isPartyAntiStallActive(state: PartyMatchState): boolean {
  return (
    !isPartySuddenDeath(state) &&
    state.consecutiveZeroStandoffs >= ANTI_STALL_THRESHOLD
  );
}

export function getPartyMinPourTenths(
  state: PartyMatchState,
  playerId: string,
): number {
  const rem = state.remaining[playerId] ?? 0;
  if (rem <= 0) return 0;
  if (isPartySuddenDeath(state)) return rem;
  if (isPartyAntiStallActive(state)) {
    return Math.min(rem, ANTI_STALL_MIN_POUR_TENTHS);
  }
  return 0;
}

export function getPartyMaxPourTenths(
  state: PartyMatchState,
  playerId: string,
): number {
  const rem = state.remaining[playerId] ?? 0;
  if (isPartySuddenDeath(state)) return rem;
  return Math.min(rem, GLASS_CAPACITY_TENTHS);
}

export function clampPartyPourTenths(
  state: PartyMatchState,
  playerId: string,
  rawTenths: number,
): number {
  const rounded = Math.round(rawTenths);
  const min = getPartyMinPourTenths(state, playerId);
  const max = getPartyMaxPourTenths(state, playerId);
  return Math.max(min, Math.min(max, rounded));
}

export function resolvePartyRound(
  state: PartyMatchState,
  rawPoursById: Record<string, number>,
): { nextState: PartyMatchState; record: PartyRoundRecord } {
  if (state.winnerIds.length > 0) {
    throw new Error('Cannot resolve a party round after the match has ended.');
  }

  const suddenDeath = isPartySuddenDeath(state);
  const nextRemaining: Record<string, number> = {};
  const rawEntries: Array<{
    playerId: string;
    pour: number;
    remainingAfter: number;
  }> = [];

  for (const p of state.players) {
    const rem = state.remaining[p.id] ?? 0;
    const pour = suddenDeath
      ? rem
      : clampPartyPourTenths(state, p.id, rawPoursById[p.id] ?? 0);
    const remainingAfter = Math.max(0, rem - pour);
    nextRemaining[p.id] = remainingAfter;
    rawEntries.push({ playerId: p.id, pour, remainingAfter });
  }

  // Sort descending by pour amount to assign ranks
  const sorted = [...rawEntries].sort((a, b) => b.pour - a.pour);
  const entries: PartyPlayerRoundEntry[] = sorted.map((item, idx) => {
    let rank = idx + 1;
    if (idx > 0 && sorted[idx - 1].pour - item.pour <= TIE_TOLERANCE_TENTHS) {
      // Share rank with preceding tied entry
      rank = idx;
    }
    return { ...item, rank };
  });
  // Normalize shared ranks for 3+-way ties
  for (let i = 1; i < entries.length; i++) {
    if (entries[i - 1].pour - entries[i].pour <= TIE_TOLERANCE_TENTHS) {
      entries[i].rank = entries[i - 1].rank;
    } else {
      entries[i].rank = i + 1;
    }
  }

  const topPour = entries[0]?.pour ?? 0;
  const secondPour = entries[1]?.pour ?? 0;
  const leaders = entries
    .filter((e) => topPour - e.pour <= TIE_TOLERANCE_TENTHS)
    .map((e) => e.playerId);

  const nextScores: Record<string, number> = { ...state.scores };
  let outcome: PartyRoundOutcome;
  let winnerId: string | null = null;
  let tiedLeaderIds: string[] = [];
  let consecutiveZeroStandoffs = state.consecutiveZeroStandoffs;

  if (topPour === 0) {
    outcome = 'zero_standoff';
    consecutiveZeroStandoffs += 1;
  } else if (leaders.length === 1) {
    outcome = 'winner';
    winnerId = leaders[0];
    nextScores[winnerId] = (nextScores[winnerId] ?? 0) + 1;
    consecutiveZeroStandoffs = 0;
  } else {
    outcome = 'tie_push';
    tiedLeaderIds = leaders;
    consecutiveZeroStandoffs = 0;
  }

  const marginTenths = Math.max(0, topPour - secondPour);
  const isCloseCall =
    outcome !== 'zero_standoff' && marginTenths <= CLOSE_CALL_THRESHOLD_TENTHS;

  const record: PartyRoundRecord = {
    roundNumber: state.roundNumber,
    entries,
    outcome,
    winnerId,
    tiedLeaderIds,
    isCloseCall,
    isSuddenDeath: suddenDeath,
    marginTenths,
    scoresAfter: nextScores,
  };

  let winnerIds: string[] = [];
  let winnerReason: string | null = null;
  const nameOf = (id: string) =>
    state.players.find((p) => p.id === id)?.name ?? 'Player';

  if (winnerId && nextScores[winnerId] >= state.settings.targetWins) {
    winnerIds = [winnerId];
    winnerReason = suddenDeath
      ? `${nameOf(winnerId)} conserved the most liquid in Sudden Death!`
      : `${nameOf(winnerId)} reached ${state.settings.targetWins} wins first!`;
  } else if (suddenDeath && (outcome === 'tie_push' || outcome === 'zero_standoff')) {
    winnerIds = tiedLeaderIds.length > 0 ? tiedLeaderIds : state.players.map((p) => p.id);
    winnerReason = 'Official Sudden Death Deadlock Draw — identical liquid remaining!';
  } else {
    const anyLiquidLeft = state.players.some((p) => (nextRemaining[p.id] ?? 0) > 0);
    if (!anyLiquidLeft) {
      const maxScore = Math.max(...state.players.map((p) => nextScores[p.id] ?? 0));
      winnerIds = state.players
        .filter((p) => (nextScores[p.id] ?? 0) === maxScore)
        .map((p) => p.id);
      winnerReason =
        winnerIds.length === 1
          ? `All bottles ran dry — ${nameOf(winnerIds[0])} wins with ${maxScore} points!`
          : `All bottles ran dry — ${winnerIds.map(nameOf).join(' & ')} tie with ${maxScore} points!`;
    }
  }

  const nextState: PartyMatchState = {
    ...state,
    roundNumber: winnerIds.length === 0 ? state.roundNumber + 1 : state.roundNumber,
    scores: nextScores,
    remaining: nextRemaining,
    consecutiveZeroStandoffs,
    history: [...state.history, record],
    winnerIds,
    winnerReason,
  };

  return { nextState, record };
}

function randRange(min: number, max: number, rng: () => number): number {
  return min + rng() * (max - min);
}

/**
 * Multi-player adaptive Party Mode bot AI (scales cleanly from 2 to 10 players).
 */
export function decidePartyBotPour(
  state: PartyMatchState,
  botId: string,
  rng: () => number = Math.random,
): number {
  const rem = state.remaining[botId] ?? 0;
  const minPour = getPartyMinPourTenths(state, botId);
  if (rem <= 0) return 0;
  if (isPartySuddenDeath(state)) return rem;

  const opponents = state.players.filter((p) => p.id !== botId);
  const maxOppRem = Math.max(0, ...opponents.map((p) => state.remaining[p.id] ?? 0));

  // Sweep cleanly if every opponent is dry
  if (maxOppRem === 0) {
    return clampPartyPourTenths(
      state,
      botId,
      Math.max(minPour, Math.round(randRange(20, 50, rng))),
    );
  }

  const myWins = state.scores[botId] ?? 0;
  const winsNeeded = Math.max(1, state.settings.targetWins - myWins);
  const oppAtMatchPoint = opponents.some(
    (p) => (state.scores[p.id] ?? 0) >= state.settings.targetWins - 1 && (state.remaining[p.id] ?? 0) > 0,
  );
  const n = state.players.length;

  // Match point aggression
  if (winsNeeded === 1) {
    const cap = Math.min(rem, GLASS_CAPACITY_TENTHS);
    if (rem > Math.min(maxOppRem, GLASS_CAPACITY_TENTHS) && maxOppRem < GLASS_CAPACITY_TENTHS) {
      return clampPartyPourTenths(
        state,
        botId,
        Math.min(cap, maxOppRem + Math.round(randRange(60, 180, rng))),
      );
    }
    return clampPartyPourTenths(state, botId, Math.round(cap * randRange(0.75, 1.0, rng)));
  }

  // Strategic concede rate scales up with player count so 600 mL stretches across 6-10 players
  let concedeProb = n >= 7 ? 0.48 : n >= 4 ? 0.36 : 0.22;
  if (oppAtMatchPoint) concedeProb *= 0.45;
  if (rng() < concedeProb) {
    if (minPour > 0) {
      return clampPartyPourTenths(state, botId, minPour + Math.round(randRange(0, 15, rng)));
    }
    return clampPartyPourTenths(
      state,
      botId,
      rng() < 0.65 ? 0 : Math.round(randRange(15, 45, rng)),
    );
  }

  // Competitive spike bid calibrated to player count and remaining budget
  const budgetPerWin = rem / winsNeeded;
  const crowdBoost = 1 + Math.min(0.45, (n - 2) * 0.055);
  const rawBid = budgetPerWin * crowdBoost * randRange(0.72, 1.28, rng);
  return clampPartyPourTenths(state, botId, Math.round(rawBid));
}
