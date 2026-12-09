/**
 * Pure 1v1 online round protocol (commit → reveal → verify → resolve).
 *
 * The React hook owns I/O (sending, hashing, timers); this module owns the
 * decisions, so they can be unit-tested without a network or a DOM.
 */
import { decideCommit, isPeerRole } from './commitLedger';
import { getMaxPourTenths } from './rules';
import type { MatchState, PlayerSlot } from './types';

export interface MyCommit {
  round: number;
  pourUnits: number;
  salt: string;
  hash: string;
}

interface PeerCommit {
  matchId: string;
  round: number;
  hash: string;
}

interface PeerReveal {
  matchId: string;
  round: number;
  pourUnits: number;
  salt: string;
}

export interface OnlineSyncState {
  myCommit?: MyCommit;
  peerCommit?: PeerCommit;
  peerReveal?: PeerReveal;
  revealSentForRound: number;
  resolvedRound: number;
  /** Round whose peer reveal is being verified (async). */
  resolvingRound: number;
  myNextReadyRound: number;
  peerNextReadyRound: number;
  myRematchReady: boolean;
  peerRematchReady: boolean;
}

export function initialOnlineSync(): OnlineSyncState {
  return {
    revealSentForRound: -1,
    resolvedRound: -1,
    resolvingRound: -1,
    myNextReadyRound: -1,
    peerNextReadyRound: -1,
    myRematchReady: false,
    peerRematchReady: false,
  };
}

/** A brand-new match (start or rematch): clear everything round-related. */
export function onMatchStarted(): OnlineSyncState {
  return initialOnlineSync();
}

const isFor = (
  entry: { matchId: string; round: number } | undefined,
  match: MatchState,
) =>
  entry !== undefined &&
  entry.matchId === match.matchId &&
  entry.round === match.roundNumber;

/**
 * Entering `match.roundNumber`. A fast peer may already have committed (or
 * revealed) for this round, so those are kept rather than discarded.
 */
export function onRoundStarted(
  s: OnlineSyncState,
  match: MatchState,
): OnlineSyncState {
  return {
    ...s,
    myCommit: undefined,
    peerCommit: isFor(s.peerCommit, match) ? s.peerCommit : undefined,
    peerReveal: isFor(s.peerReveal, match) ? s.peerReveal : undefined,
    revealSentForRound: -1,
    resolvingRound: -1,
  };
}

export function hasPeerCommitForRound(s: OnlineSyncState, match: MatchState) {
  return isFor(s.peerCommit, match);
}

export function recordMyCommit(s: OnlineSyncState, commit: MyCommit): OnlineSyncState {
  return { ...s, myCommit: commit };
}

export function recordPeerCommit(
  s: OnlineSyncState,
  match: MatchState,
  mySlot: PlayerSlot,
  msg: { matchId: string; round: number; role: unknown; hash: string },
): { state: OnlineSyncState; accepted: boolean } {
  if (msg.matchId !== match.matchId || !isPeerRole(mySlot, msg.role)) {
    return { state: s, accepted: false };
  }
  // Only the current round, or the next one if the peer is ahead of us.
  if (msg.round !== match.roundNumber && msg.round !== match.roundNumber + 1) {
    return { state: s, accepted: false };
  }
  const existing =
    s.peerCommit &&
    s.peerCommit.matchId === msg.matchId &&
    s.peerCommit.round === msg.round
      ? s.peerCommit.hash
      : undefined;
  const decision = decideCommit({
    existingHash: existing,
    incomingHash: msg.hash,
    revealsLocked:
      msg.round === match.roundNumber &&
      (s.revealSentForRound === msg.round || s.resolvedRound === msg.round),
  });
  if (decision === 'reject') return { state: s, accepted: false };
  if (decision === 'duplicate') return { state: s, accepted: true };
  return {
    state: {
      ...s,
      peerCommit: { matchId: msg.matchId, round: msg.round, hash: msg.hash },
    },
    accepted: true,
  };
}

export function recordPeerReveal(
  s: OnlineSyncState,
  match: MatchState,
  mySlot: PlayerSlot,
  msg: { matchId: string; round: number; role: unknown; pourUnits: number; salt: string },
): OnlineSyncState {
  if (msg.matchId !== match.matchId || !isPeerRole(mySlot, msg.role)) return s;
  if (msg.round !== match.roundNumber && msg.round !== match.roundNumber + 1) return s;
  return {
    ...s,
    peerReveal: {
      matchId: msg.matchId,
      round: msg.round,
      pourUnits: msg.pourUnits,
      salt: msg.salt,
    },
  };
}

export interface RevealToSend {
  round: number;
  pourUnits: number;
  salt: string;
  remainingUnits: number;
}

export interface VerifyRequest {
  round: number;
  pourUnits: number;
  salt: string;
  expectedHash: string;
  maxAllowedUnits: number;
}

/**
 * What to do next given the current state. Claims the reveal/verification
 * for this round in the returned state so it is never done twice.
 */
export function nextOnlineActions(
  s: OnlineSyncState,
  match: MatchState,
  mySlot: PlayerSlot,
): { state: OnlineSyncState; reveal?: RevealToSend; verify?: VerifyRequest } {
  const round = match.roundNumber;
  const peerSlot: PlayerSlot = mySlot === 'p1' ? 'p2' : 'p1';
  const mine = s.myCommit && s.myCommit.round === round ? s.myCommit : undefined;
  const peerCommitted = isFor(s.peerCommit, match);
  let state = s;
  let reveal: RevealToSend | undefined;
  let verify: VerifyRequest | undefined;

  if (mine && peerCommitted && state.revealSentForRound !== round) {
    state = { ...state, revealSentForRound: round };
    reveal = {
      round,
      pourUnits: mine.pourUnits,
      salt: mine.salt,
      remainingUnits: Math.max(0, match.remaining[mySlot] - mine.pourUnits),
    };
  }

  if (
    mine &&
    peerCommitted &&
    isFor(state.peerReveal, match) &&
    state.resolvedRound !== round &&
    state.resolvingRound !== round
  ) {
    const pr = state.peerReveal!;
    state = { ...state, resolvingRound: round };
    verify = {
      round,
      pourUnits: pr.pourUnits,
      salt: pr.salt,
      expectedHash: state.peerCommit!.hash,
      maxAllowedUnits: getMaxPourTenths(match, peerSlot),
    };
  }

  return { state, reveal, verify };
}

/**
 * Result of verifying the peer's reveal for `round`. On success returns the
 * pours to resolve; on failure drops the bad reveal.
 */
export function onVerifyResult(
  s: OnlineSyncState,
  match: MatchState,
  mySlot: PlayerSlot,
  round: number,
  ok: boolean,
): { state: OnlineSyncState; resolve?: { p1Pour: number; p2Pour: number }; failed?: true } {
  // Stale result (round/match moved on while hashing) — ignore.
  if (s.resolvingRound !== round || match.roundNumber !== round) {
    return { state: s };
  }
  if (!ok || !s.myCommit || !s.peerReveal) {
    return {
      state: { ...s, resolvingRound: -1, peerReveal: undefined },
      failed: true,
    };
  }
  const mine = s.myCommit.pourUnits;
  const theirs = s.peerReveal.pourUnits;
  return {
    state: { ...s, resolvingRound: -1, resolvedRound: round },
    resolve: {
      p1Pour: mySlot === 'p1' ? mine : theirs,
      p2Pour: mySlot === 'p2' ? mine : theirs,
    },
  };
}
