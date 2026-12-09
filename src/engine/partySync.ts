/**
 * Pure Party-mode round bookkeeping for the host: collecting commits,
 * requesting reveals, collecting verified reveals and deciding when a round
 * can resolve. The React hook does the I/O; this module makes the decisions.
 */
import { decideCommit } from './commitLedger';
import { getAlivePartyPlayers, isPlayerEliminated } from './partyRules';
import type { MyCommit } from './onlineSync';
import type { PartyMatchState } from './partyTypes';

export interface PartyRoundSync {
  myCommit?: MyCommit;
  commitsByPlayer: Record<string, string>;
  revealsByPlayer: Record<string, number>;
  expectedRevealIds: string[];
  revealRequestedForRound: number;
  resolvedRound: number;
}

export function initialPartySync(): PartyRoundSync {
  return {
    myCommit: undefined,
    commitsByPlayer: {},
    revealsByPlayer: {},
    expectedRevealIds: [],
    revealRequestedForRound: -1,
    resolvedRound: -1,
  };
}

/** Bots are always "locked"; humans once their commit is in. */
export function partyLockedIds(s: PartyRoundSync, pm: PartyMatchState): string[] {
  const botIds = getAlivePartyPlayers(pm)
    .filter((p) => p.isBot)
    .map((p) => p.id);
  return [...botIds, ...Object.keys(s.commitsByPlayer)];
}

/** Host: record a player's commit (first-wins, nothing after reveal request). */
export function recordPartyCommit(
  s: PartyRoundSync,
  pm: PartyMatchState,
  playerId: string,
  hash: string,
): { state: PartyRoundSync; accepted: boolean } {
  if (isPlayerEliminated(pm, playerId)) return { state: s, accepted: false };
  const decision = decideCommit({
    existingHash: s.commitsByPlayer[playerId],
    incomingHash: hash,
    revealsLocked: s.revealRequestedForRound === pm.roundNumber,
  });
  if (decision === 'reject') return { state: s, accepted: false };
  if (decision === 'duplicate') return { state: s, accepted: true };
  return {
    state: { ...s, commitsByPlayer: { ...s.commitsByPlayer, [playerId]: hash } },
    accepted: true,
  };
}

/**
 * Host: decide whether to ask everyone to reveal now. Without `force` that
 * waits for every alive human; with `force` (timer / host button) it goes
 * with whoever has committed. The host's own pour is filled in directly.
 */
export function planRevealRequest(
  s: PartyRoundSync,
  pm: PartyMatchState,
  hostId: string | null,
  force: boolean,
): { state: PartyRoundSync; lockedIds?: string[] } {
  if (s.revealRequestedForRound === pm.roundNumber) return { state: s };
  const alive = getAlivePartyPlayers(pm);
  const aliveHumanIds = alive.filter((p) => !p.isBot).map((p) => p.id);
  const committed = aliveHumanIds.filter((id) => s.commitsByPlayer[id] !== undefined);
  if (!force && committed.length < aliveHumanIds.length) return { state: s };

  const revealsByPlayer = { ...s.revealsByPlayer };
  if (
    hostId &&
    s.myCommit &&
    s.myCommit.round === pm.roundNumber &&
    committed.includes(hostId)
  ) {
    revealsByPlayer[hostId] = s.myCommit.pourUnits;
  }
  const botIds = alive.filter((p) => p.isBot).map((p) => p.id);
  return {
    state: {
      ...s,
      revealRequestedForRound: pm.roundNumber,
      expectedRevealIds: committed,
      revealsByPlayer,
    },
    lockedIds: [...botIds, ...committed],
  };
}

export function recordVerifiedReveal(
  s: PartyRoundSync,
  playerId: string,
  pourUnits: number,
): PartyRoundSync {
  if (!s.expectedRevealIds.includes(playerId)) return s;
  return { ...s, revealsByPlayer: { ...s.revealsByPlayer, [playerId]: pourUnits } };
}

/**
 * Host: once every expected reveal is in, claim the round and return every
 * alive player's pour (bots via `botPour`, missing humans pour 0).
 */
export function takeResolvablePours(
  s: PartyRoundSync,
  pm: PartyMatchState,
  botPour: (botId: string) => number,
  /** Reveal deadline passed: resolve anyway, missing reveals pour 0. */
  force = false,
): { state: PartyRoundSync; poursById?: Record<string, number>; missingIds?: string[] } {
  if (s.resolvedRound === pm.roundNumber) return { state: s };
  if (s.revealRequestedForRound !== pm.roundNumber) return { state: s };
  const missingIds = s.expectedRevealIds.filter((id) => s.revealsByPlayer[id] === undefined);
  if (missingIds.length > 0 && !force) return { state: s };

  const poursById: Record<string, number> = {};
  for (const p of getAlivePartyPlayers(pm)) {
    poursById[p.id] = p.isBot ? botPour(p.id) : (s.revealsByPlayer[p.id] ?? 0);
  }
  return { state: { ...s, resolvedRound: pm.roundNumber }, poursById, missingIds };
}
