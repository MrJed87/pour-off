import {
  ANTI_STALL_MIN_POUR_TENTHS,
  ANTI_STALL_THRESHOLD,
  BOTTLE_CAPACITY_TENTHS,
  CLOSE_CALL_THRESHOLD_TENTHS,
  GLASS_CAPACITY_TENTHS,
  TIE_TOLERANCE_TENTHS,
  createMatchId,
  formatMl,
} from './rules';
import {
  ELIM_MAX_PLAYERS,
  ELIM_MIN_PLAYERS,
  RACE_MAX_PLAYERS,
  RACE_MIN_PLAYERS,
  type PartyFormat,
  type PartyMatchState,
  type PartyPlayer,
  type PartyPlayerRoundEntry,
  type PartyRoundOutcome,
  type PartyRoundRecord,
  type PartySettings,
} from './partyTypes';

export interface RaceConfig {
  bottleCapacityTenths: number;
  targetWins: number;
  maxRounds: number;
}

/**
 * Exact balanced Race format scaling (3–5 players):
 * - 3 players: 480 mL bottle, First to 4 wins (max 10 rounds)
 * - 4 players: 360 mL bottle, First to 3 wins (max 9 rounds)
 * - 5 players: 360 mL bottle, First to 3 wins (max 11 rounds)
 * Maintains the 40% ratio: liquid = 0.4 * W * 300 mL = 120 mL * W.
 */
export function getRaceConfigForPlayerCount(count: number): RaceConfig {
  if (count <= 3) {
    return { bottleCapacityTenths: 4800, targetWins: 4, maxRounds: 10 };
  }
  if (count === 4) {
    return { bottleCapacityTenths: 3600, targetWins: 3, maxRounds: 9 };
  }
  return { bottleCapacityTenths: 3600, targetWins: 3, maxRounds: 11 };
}

export function getFormatPlayerLimits(format: PartyFormat): {
  min: number;
  max: number;
} {
  return format === 'race'
    ? { min: RACE_MIN_PLAYERS, max: RACE_MAX_PLAYERS }
    : { min: ELIM_MIN_PLAYERS, max: ELIM_MAX_PLAYERS };
}

export interface CreatePartyMatchOptions {
  roomCode: string;
  players: PartyPlayer[];
  settings: PartySettings;
  matchId?: string;
}

export function createPartyMatchState(
  opts: CreatePartyMatchOptions,
): PartyMatchState {
  const { format } = opts.settings;
  const limits = getFormatPlayerLimits(format);
  if (opts.players.length < limits.min || opts.players.length > limits.max) {
    throw new Error(
      `${format === 'race' ? 'Race' : 'Elimination'} format requires ${limits.min}–${limits.max} players.`,
    );
  }

  let bottleCapacityTenths = BOTTLE_CAPACITY_TENTHS; // 600 mL for Elimination
  let targetWins: number | null = null;
  if (format === 'race') {
    const cfg = getRaceConfigForPlayerCount(opts.players.length);
    bottleCapacityTenths = cfg.bottleCapacityTenths;
    targetWins = cfg.targetWins;
  }

  const scores: Record<string, number> = {};
  const remaining: Record<string, number> = {};
  for (const p of opts.players) {
    scores[p.id] = 0;
    remaining[p.id] = bottleCapacityTenths;
  }

  return {
    matchId: opts.matchId ?? createMatchId(),
    roomCode: opts.roomCode,
    format,
    settings: opts.settings,
    bottleCapacityTenths,
    targetWins,
    players: opts.players.map((p) => ({ ...p })),
    roundNumber: 1,
    scores,
    remaining,
    eliminatedIds: [],
    eliminatedRound: {},
    pendingFinalShowdown: false,
    consecutiveZeroStandoffs: 0,
    history: [],
    winnerIds: [],
    winnerReason: null,
  };
}

export function isPlayerEliminated(
  state: PartyMatchState,
  playerId: string,
): boolean {
  return state.eliminatedIds.includes(playerId);
}

export function getAlivePartyPlayers(state: PartyMatchState): PartyPlayer[] {
  if (state.format !== 'elimination') return state.players;
  const elimSet = new Set(state.eliminatedIds);
  return state.players.filter((p) => !elimSet.has(p.id));
}

export function isPartyAntiStallActive(state: PartyMatchState): boolean {
  return (
    state.winnerIds.length === 0 &&
    !state.pendingFinalShowdown &&
    state.consecutiveZeroStandoffs >= ANTI_STALL_THRESHOLD
  );
}

export function getPartyMinPourTenths(
  state: PartyMatchState,
  playerId: string,
): number {
  if (isPlayerEliminated(state, playerId) || state.pendingFinalShowdown) {
    return 0;
  }
  const rem = state.remaining[playerId] ?? 0;
  if (rem <= 0) return 0;
  if (isPartyAntiStallActive(state)) {
    return Math.min(rem, ANTI_STALL_MIN_POUR_TENTHS);
  }
  return 0;
}

export function getPartyMaxPourTenths(
  state: PartyMatchState,
  playerId: string,
): number {
  if (isPlayerEliminated(state, playerId) || state.pendingFinalShowdown) {
    return 0;
  }
  const rem = state.remaining[playerId] ?? 0;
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

function buildRankedEntries(
  players: PartyPlayer[],
  state: PartyMatchState,
  rawPoursById: Record<string, number>,
): {
  entries: PartyPlayerRoundEntry[];
  nextRemaining: Record<string, number>;
} {
  const nextRemaining: Record<string, number> = { ...state.remaining };
  const rawEntries: Array<{
    playerId: string;
    pour: number;
    remainingAfter: number;
  }> = [];

  for (const p of players) {
    const rem = state.remaining[p.id] ?? 0;
    const pour = clampPartyPourTenths(state, p.id, rawPoursById[p.id] ?? 0);
    const remainingAfter = Math.max(0, rem - pour);
    nextRemaining[p.id] = remainingAfter;
    rawEntries.push({ playerId: p.id, pour, remainingAfter });
  }

  const sorted = [...rawEntries].sort((a, b) => b.pour - a.pour);
  const entries: PartyPlayerRoundEntry[] = sorted.map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));
  for (let i = 1; i < entries.length; i++) {
    if (entries[i - 1].pour - entries[i].pour <= TIE_TOLERANCE_TENTHS) {
      entries[i].rank = entries[i - 1].rank;
    } else {
      entries[i].rank = i + 1;
    }
  }

  return { entries, nextRemaining };
}

export function resolvePartyRound(
  state: PartyMatchState,
  rawPoursById: Record<string, number>,
): { nextState: PartyMatchState; record: PartyRoundRecord } {
  if (state.winnerIds.length > 0) {
    throw new Error('Cannot resolve a party round after the match has ended.');
  }
  if (state.pendingFinalShowdown) {
    throw new Error('Elimination Final must be resolved via resolveEliminationFinal.');
  }

  const nameOf = (id: string) =>
    state.players.find((p) => p.id === id)?.name ?? 'Player';

  // ==================== RACE FORMAT (3–5 PLAYERS) ====================
  if (state.format === 'race') {
    const { entries, nextRemaining } = buildRankedEntries(
      state.players,
      state,
      rawPoursById,
    );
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
      eliminatedIds: [],
      isCloseCall,
      isSuddenDeath: false,
      isFinalBottleShowdown: false,
      marginTenths,
      scoresAfter: nextScores,
    };

    const targetWins = state.targetWins ?? 3;
    let winnerIds: string[] = [];
    let winnerReason: string | null = null;

    if (winnerId && nextScores[winnerId] >= targetWins) {
      winnerIds = [winnerId];
      winnerReason = `${nameOf(winnerId)} reached ${targetWins} wins first!`;
    } else {
      const anyLiquidLeft = state.players.some(
        (p) => (nextRemaining[p.id] ?? 0) > 0,
      );
      if (!anyLiquidLeft) {
        const maxScore = Math.max(
          ...state.players.map((p) => nextScores[p.id] ?? 0),
        );
        winnerIds = state.players
          .filter((p) => (nextScores[p.id] ?? 0) === maxScore)
          .map((p) => p.id);
        winnerReason =
          winnerIds.length === 1
            ? `All bottles ran dry — ${nameOf(winnerIds[0])} wins with ${maxScore} points!`
            : `All bottles ran dry — ${winnerIds.map(nameOf).join(' & ')} draw with ${maxScore} points!`;
      }
    }

    const nextState: PartyMatchState = {
      ...state,
      roundNumber:
        winnerIds.length === 0 ? state.roundNumber + 1 : state.roundNumber,
      scores: nextScores,
      remaining: nextRemaining,
      consecutiveZeroStandoffs,
      history: [...state.history, record],
      winnerIds,
      winnerReason,
    };
    return { nextState, record };
  }

  // ==================== ELIMINATION FORMAT (6–10 PLAYERS) ====================
  const alivePlayers = getAlivePartyPlayers(state);
  const { entries, nextRemaining } = buildRankedEntries(
    alivePlayers,
    state,
    rawPoursById,
  );

  const minPour = entries[entries.length - 1]?.pour ?? 0;
  const lowestIds = entries
    .filter((e) => e.pour - minPour <= TIE_TOLERANCE_TENTHS)
    .map((e) => e.playerId);

  const allTied = lowestIds.length === alivePlayers.length;
  const nextEliminatedIds = [...state.eliminatedIds];
  const nextEliminatedRound = { ...state.eliminatedRound };
  let eliminatedThisRound: string[] = [];
  let outcome: PartyRoundOutcome;
  let consecutiveZeroStandoffs = state.consecutiveZeroStandoffs;

  if (allTied) {
    // Rule: If a tie would eliminate every remaining player, nobody is eliminated!
    outcome = 'no_elimination_tie';
    if (minPour === 0) {
      consecutiveZeroStandoffs += 1;
    } else {
      consecutiveZeroStandoffs = 0;
    }
  } else {
    outcome = 'eliminated';
    eliminatedThisRound = lowestIds;
    consecutiveZeroStandoffs = 0;
    for (const id of lowestIds) {
      nextEliminatedIds.push(id);
      nextEliminatedRound[id] = state.roundNumber;
    }
  }

  // Compute cut-line margin (gap between lowest eliminated and lowest safe player)
  const safeEntries = entries.filter(
    (e) => !eliminatedThisRound.includes(e.playerId),
  );
  const lowestSafePour = safeEntries[safeEntries.length - 1]?.pour ?? minPour;
  const cutMarginTenths = allTied ? 0 : Math.max(0, lowestSafePour - minPour);
  const isCloseCall =
    !allTied && cutMarginTenths <= CLOSE_CALL_THRESHOLD_TENTHS;

  const survivors = alivePlayers.filter(
    (p) => !eliminatedThisRound.includes(p.id),
  );

  let winnerIds: string[] = [];
  let winnerReason: string | null = null;
  let pendingFinalShowdown = false;

  if (survivors.length === 1) {
    // Rule: If a round leaves only one player, that player wins straight away!
    winnerIds = [survivors[0].id];
    winnerReason = `${nameOf(survivors[0].id)} is the last player standing!`;
  } else if (survivors.length === 2) {
    // Rule: When two players remain, no last pour — compare bottles directly!
    pendingFinalShowdown = true;
  } else {
    // If all 3+ survivors simultaneously ran dry on a no-elimination tie, draw among survivors
    const anyLiquidLeft = survivors.some((p) => (nextRemaining[p.id] ?? 0) > 0);
    if (!anyLiquidLeft) {
      winnerIds = survivors.map((p) => p.id);
      winnerReason = `All remaining bottles ran dry — ${winnerIds.map(nameOf).join(', ')} share the draw!`;
    }
  }

  const record: PartyRoundRecord = {
    roundNumber: state.roundNumber,
    entries,
    outcome,
    winnerId: winnerIds.length === 1 ? winnerIds[0] : null,
    tiedLeaderIds: allTied ? lowestIds : [],
    eliminatedIds: eliminatedThisRound,
    isCloseCall,
    isSuddenDeath: false,
    isFinalBottleShowdown: false,
    marginTenths: cutMarginTenths,
    scoresAfter: { ...state.scores },
  };

  const nextState: PartyMatchState = {
    ...state,
    roundNumber:
      winnerIds.length === 0 && !pendingFinalShowdown
        ? state.roundNumber + 1
        : state.roundNumber,
    remaining: nextRemaining,
    eliminatedIds: nextEliminatedIds,
    eliminatedRound: nextEliminatedRound,
    pendingFinalShowdown,
    consecutiveZeroStandoffs,
    history: [...state.history, record],
    winnerIds,
    winnerReason,
  };

  return { nextState, record };
}

/**
 * Elimination Format — THE FINAL (2 players remaining):
 * No last pour. Both players put their bottles side by side and whoever
 * has more liquid left wins the match (even if > 300 mL). Equal = Draw.
 */
export function resolveEliminationFinal(
  state: PartyMatchState,
): { nextState: PartyMatchState; record: PartyRoundRecord } {
  if (state.format !== 'elimination' || !state.pendingFinalShowdown) {
    throw new Error('Match is not awaiting an Elimination Final bottle showdown.');
  }
  const finalists = getAlivePartyPlayers(state);
  if (finalists.length !== 2) {
    throw new Error(`Expected 2 finalists, found ${finalists.length}.`);
  }

  const [a, b] = finalists;
  const remA = state.remaining[a.id] ?? 0;
  const remB = state.remaining[b.id] ?? 0;
  const sortedBottles = [
    { playerId: a.id, remaining: remA },
    { playerId: b.id, remaining: remB },
  ].sort((x, y) => y.remaining - x.remaining);

  const marginTenths = Math.abs(remA - remB);
  const isCloseCall = marginTenths <= CLOSE_CALL_THRESHOLD_TENTHS;
  const isTie = marginTenths <= TIE_TOLERANCE_TENTHS;
  const nameOf = (id: string) =>
    state.players.find((p) => p.id === id)?.name ?? 'Player';

  let winnerIds: string[];
  let winnerReason: string;
  let winnerId: string | null = null;
  let eliminatedIds: string[] = [];

  if (isTie) {
    winnerIds = [a.id, b.id];
    winnerReason = `Official Final Draw — both finalists had ${formatMl(remA)} left!`;
  } else {
    winnerId = sortedBottles[0].playerId;
    const runnerUpId = sortedBottles[1].playerId;
    winnerIds = [winnerId];
    eliminatedIds = [runnerUpId];
    winnerReason = `${nameOf(winnerId)} won The Final Bottle Showdown (${formatMl(sortedBottles[0].remaining)} vs ${formatMl(sortedBottles[1].remaining)})!`;
  }

  const nextEliminatedIds = isTie
    ? [...state.eliminatedIds]
    : [...state.eliminatedIds, eliminatedIds[0]];
  const nextEliminatedRound = { ...state.eliminatedRound };
  if (!isTie && eliminatedIds[0]) {
    nextEliminatedRound[eliminatedIds[0]] = state.roundNumber + 1;
  }

  const record: PartyRoundRecord = {
    roundNumber: state.roundNumber + 1,
    entries: sortedBottles.map((fb, idx) => ({
      playerId: fb.playerId,
      pour: fb.remaining,
      remainingAfter: fb.remaining,
      rank: isTie ? 1 : idx + 1,
    })),
    outcome: 'final_bottle_showdown',
    winnerId,
    tiedLeaderIds: isTie ? [a.id, b.id] : [],
    eliminatedIds,
    isCloseCall,
    isSuddenDeath: true,
    isFinalBottleShowdown: true,
    finalBottles: sortedBottles,
    marginTenths,
    scoresAfter: { ...state.scores },
  };

  const nextState: PartyMatchState = {
    ...state,
    roundNumber: state.roundNumber + 1,
    eliminatedIds: nextEliminatedIds,
    eliminatedRound: nextEliminatedRound,
    pendingFinalShowdown: false,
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
 * Format-aware bot AI:
 * - Race (3–5P): calibrated to 360/480 mL bottles & First to 3/4 targets.
 * - Elimination (6–10P): survival + Final bottle-conservation strategy!
 */
export function decidePartyBotPour(
  state: PartyMatchState,
  botId: string,
  rng: () => number = Math.random,
): number {
  if (isPlayerEliminated(state, botId) || state.pendingFinalShowdown) return 0;
  const rem = state.remaining[botId] ?? 0;
  const minPour = getPartyMinPourTenths(state, botId);
  if (rem <= 0) return 0;

  if (state.format === 'elimination') {
    const alive = getAlivePartyPlayers(state);
    const rivals = alive.filter((p) => p.id !== botId);
    const minRivalRem = Math.min(
      ...rivals.map((p) => state.remaining[p.id] ?? 0),
    );

    // If a rival is already completely dry (0 mL), pour a tiny safe amount to save for The Final!
    if (minRivalRem === 0 && rng() < 0.85) {
      return clampPartyPourTenths(
        state,
        botId,
        Math.max(minPour, Math.round(randRange(120, 340, rng))),
      );
    }

    // Rounds remaining until Final (when 2 players remain)
    const roundsBeforeFinal = Math.max(1, alive.length - 2);
    // Keep ~35% of remaining bottle as Final reserve; spend prudently to clear the bottom
    const survivalBudget = rem / (roundsBeforeFinal + 1.6);
    const pressureBoost = alive.length <= 4 ? 1.25 : 1.0;

    let rawBid: number;
    const roll = rng();
    if (roll < 0.14) {
      // Bold low-ball conservation gamble
      rawBid = survivalBudget * randRange(0.35, 0.65, rng);
    } else if (roll < 0.78) {
      // Safe mid-pack survival pour
      rawBid = survivalBudget * pressureBoost * randRange(0.75, 1.22, rng);
    } else {
      // Safety spike when paranoid about elimination
      rawBid = survivalBudget * pressureBoost * randRange(1.25, 1.65, rng);
    }
    return clampPartyPourTenths(state, botId, Math.round(rawBid));
  }

  // Race format (3–5 players, 360–480 mL bottle)
  const targetWins = state.targetWins ?? 3;
  const opponents = state.players.filter((p) => p.id !== botId);
  const maxOppRem = Math.max(
    0,
    ...opponents.map((p) => state.remaining[p.id] ?? 0),
  );
  if (maxOppRem === 0) {
    return clampPartyPourTenths(
      state,
      botId,
      Math.max(minPour, Math.round(randRange(20, 50, rng))),
    );
  }

  const myWins = state.scores[botId] ?? 0;
  const winsNeeded = Math.max(1, targetWins - myWins);
  const oppAtMatchPoint = opponents.some(
    (p) =>
      (state.scores[p.id] ?? 0) >= targetWins - 1 &&
      (state.remaining[p.id] ?? 0) > 0,
  );

  if (winsNeeded === 1) {
    const cap = Math.min(rem, GLASS_CAPACITY_TENTHS);
    if (rem > Math.min(maxOppRem, GLASS_CAPACITY_TENTHS) && maxOppRem < GLASS_CAPACITY_TENTHS) {
      return clampPartyPourTenths(
        state,
        botId,
        Math.min(cap, maxOppRem + Math.round(randRange(50, 140, rng))),
      );
    }
    return clampPartyPourTenths(
      state,
      botId,
      Math.round(cap * randRange(0.78, 1.0, rng)),
    );
  }

  let concedeProb = state.players.length >= 4 ? 0.34 : 0.24;
  if (oppAtMatchPoint) concedeProb *= 0.45;
  if (rng() < concedeProb) {
    if (minPour > 0) {
      return clampPartyPourTenths(
        state,
        botId,
        minPour + Math.round(randRange(0, 15, rng)),
      );
    }
    return clampPartyPourTenths(
      state,
      botId,
      rng() < 0.65 ? 0 : Math.round(randRange(15, 40, rng)),
    );
  }

  const budgetPerWin = rem / winsNeeded;
  const rawBid = budgetPerWin * randRange(0.82, 1.38, rng);
  return clampPartyPourTenths(state, botId, Math.round(rawBid));
}
