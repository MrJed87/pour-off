import type { BottleVisibility, FlavorId } from './types';

export type PartyFormat = 'race' | 'elimination';

export const RACE_MIN_PLAYERS = 3;
export const RACE_MAX_PLAYERS = 5;
export const ELIM_MIN_PLAYERS = 6;
export const ELIM_MAX_PLAYERS = 10;
export const MAX_PARTY_PLAYERS = ELIM_MAX_PLAYERS;
export const DEFAULT_ROUND_TIMER_SEC = 30;

export interface PartyPlayer {
  id: string;
  name: string;
  flavor: FlavorId;
  isHost: boolean;
  isBot: boolean;
  connected: boolean;
}

export interface PartySettings {
  format: PartyFormat;
  visibility: BottleVisibility;
  roundTimerSec: 0 | 30;
}

export interface PartyPlayerRoundEntry {
  playerId: string;
  pour: number; // tenths of mL
  remainingAfter: number;
  rank: number; // 1 = highest pour (ties share rank)
}

export type PartyRoundOutcome =
  | 'winner'
  | 'tie_push'
  | 'zero_standoff'
  | 'eliminated'
  | 'no_elimination_tie'
  | 'final_bottle_showdown';

export interface PartyRoundRecord {
  roundNumber: number;
  entries: PartyPlayerRoundEntry[];
  outcome: PartyRoundOutcome;
  winnerId: string | null;
  tiedLeaderIds: string[];
  eliminatedIds: string[];
  isCloseCall: boolean;
  isSuddenDeath: boolean;
  isFinalBottleShowdown: boolean;
  finalBottles?: Array<{ playerId: string; remaining: number }>;
  marginTenths: number;
  scoresAfter: Record<string, number>;
}

export interface PartyMatchState {
  matchId: string;
  roomCode: string;
  format: PartyFormat;
  settings: PartySettings;
  bottleCapacityTenths: number;
  targetWins: number | null; // 4 for 3P Race, 3 for 4-5P Race, null for Elimination
  players: PartyPlayer[];
  roundNumber: number;
  scores: Record<string, number>;
  remaining: Record<string, number>;
  eliminatedIds: string[];
  eliminatedRound: Record<string, number>;
  pendingFinalShowdown: boolean;
  consecutiveZeroStandoffs: number;
  history: PartyRoundRecord[];
  winnerIds: string[];
  winnerReason: string | null;
}

export type PartyWirePayload =
  | {
      type: 'PARTY_JOIN_REQ';
      playerId: string;
      name: string;
      flavor: FlavorId;
    }
  | {
      type: 'PARTY_ROSTER';
      roomCode: string;
      players: PartyPlayer[];
      settings: PartySettings;
      started: boolean;
      matchState?: PartyMatchState;
    }
  | {
      type: 'PARTY_ROOM_FULL';
      targetPlayerId: string;
      reason: string;
    }
  | {
      type: 'PARTY_UPDATE_PROFILE';
      playerId: string;
      name: string;
      flavor: FlavorId;
    }
  | {
      type: 'PARTY_START_MATCH';
      matchState: PartyMatchState;
      roundStartedAt?: number;
    }
  | {
      type: 'PARTY_COMMIT';
      matchId: string;
      round: number;
      playerId: string;
      hash: string;
    }
  | {
      type: 'PARTY_LOCK_STATUS';
      matchId: string;
      round: number;
      lockedIds: string[];
    }
  | {
      type: 'PARTY_REQUEST_REVEAL';
      matchId: string;
      round: number;
      lockedIds: string[];
    }
  | {
      type: 'PARTY_REVEAL_SUBMIT';
      matchId: string;
      round: number;
      playerId: string;
      pourUnits: number;
      salt: string;
    }
  | {
      type: 'PARTY_ROUND_RESOLVED';
      matchId: string;
      round: number;
      nextState: PartyMatchState;
      record: PartyRoundRecord;
    }
  | {
      type: 'PARTY_RUN_FINAL';
      matchId: string;
      nextState: PartyMatchState;
      record: PartyRoundRecord;
    }
  | {
      type: 'PARTY_NEXT_ROUND';
      matchId: string;
      roundNumber: number;
      roundStartedAt?: number;
    }
  | {
      type: 'PARTY_LEAVE';
      playerId: string;
    }
  | {
      /** Host heartbeat; also lets guests estimate the host's clock. */
      type: 'PARTY_PING';
    };
