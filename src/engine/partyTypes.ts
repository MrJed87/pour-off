import type { BottleVisibility, FlavorId } from './types';

export const MAX_PARTY_PLAYERS = 10;

export interface PartyPlayer {
  id: string;
  name: string;
  flavor: FlavorId;
  isHost: boolean;
  isBot: boolean;
  connected: boolean;
}

export interface PartySettings {
  targetWins: 3 | 4 | 5;
  visibility: BottleVisibility;
}

export interface PartyPlayerRoundEntry {
  playerId: string;
  pour: number; // tenths of mL
  remainingAfter: number;
  rank: number; // 1 = highest pour (ties share rank)
}

export type PartyRoundOutcome = 'winner' | 'tie_push' | 'zero_standoff';

export interface PartyRoundRecord {
  roundNumber: number;
  entries: PartyPlayerRoundEntry[];
  outcome: PartyRoundOutcome;
  winnerId: string | null;
  tiedLeaderIds: string[];
  isCloseCall: boolean;
  isSuddenDeath: boolean;
  marginTenths: number;
  scoresAfter: Record<string, number>;
}

export interface PartyMatchState {
  matchId: string;
  roomCode: string;
  settings: PartySettings;
  players: PartyPlayer[];
  roundNumber: number;
  scores: Record<string, number>;
  remaining: Record<string, number>;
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
      type: 'PARTY_NEXT_ROUND';
      matchId: string;
      roundNumber: number;
    }
  | {
      type: 'PARTY_LEAVE';
      playerId: string;
    };
