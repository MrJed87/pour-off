/**
 * Runtime validation for everything that arrives over the network.
 *
 * Messages come from a shared public broker, so nothing can be trusted to
 * match its TypeScript type. Each guard checks shape, types and sane bounds;
 * anything that fails is dropped before it reaches game code.
 */
import { BOTTLE_CAPACITY_TENTHS } from './rules';
import { FLAVORS } from './types';
import type {
  FlavorId,
  MatchState,
  PlayerSlot,
  RoundRecord,
} from './types';
import type { RoomWirePayload } from './network';
import type {
  PartyMatchState,
  PartyPlayer,
  PartyRoundRecord,
  PartySettings,
  PartyWirePayload,
} from './partyTypes';
import { MAX_PARTY_PLAYERS } from './partyTypes';

type Obj = Record<string, unknown>;

const MAX_ROUNDS = 200;
const MAX_HISTORY = 200;
const MAX_TENTHS = BOTTLE_CAPACITY_TENTHS;

export const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isStr = (v: unknown, max = 64): v is string =>
  typeof v === 'string' && v.length <= max;
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
export const isId = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const isHash = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const isSalt = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8,128}$/.test(v);
const isFlavor = (v: unknown): v is FlavorId =>
  typeof v === 'string' && Object.prototype.hasOwnProperty.call(FLAVORS, v);
const isSlot = (v: unknown): v is PlayerSlot => v === 'p1' || v === 'p2';
const isVisibility = (v: unknown) => v === 'hidden' || v === 'visible';
const isTenths = (v: unknown): v is number => isInt(v, 0, MAX_TENTHS);
const isRound = (v: unknown): v is number => isInt(v, 0, MAX_ROUNDS);
const isTimestamp = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;
const isOptional = (v: unknown, guard: (x: unknown) => boolean) =>
  v === undefined || guard(v);
const isArrayOf = (v: unknown, max: number, guard: (x: unknown) => boolean) =>
  Array.isArray(v) && v.length <= max && v.every(guard);
const isIdRecord = (
  v: unknown,
  guard: (x: unknown) => boolean,
  max = MAX_PARTY_PLAYERS,
) =>
  isObj(v) &&
  Object.keys(v).length <= max &&
  Object.entries(v).every(([k, x]) => isId(k) && guard(x));
const isSlotPair = (v: unknown, guard: (x: unknown) => boolean) =>
  isObj(v) && guard(v.p1) && guard(v.p2);

// ---------------------------------------------------------------- 1v1 state

function isRoundRecord(v: unknown): v is RoundRecord {
  return (
    isObj(v) &&
    isRound(v.roundNumber) &&
    isTenths(v.p1Pour) &&
    isTenths(v.p2Pour) &&
    isTenths(v.p1RemainingAfter) &&
    isTenths(v.p2RemainingAfter) &&
    (v.outcome === 'p1' ||
      v.outcome === 'p2' ||
      v.outcome === 'tie_push' ||
      v.outcome === 'zero_standoff') &&
    isBool(v.isCloseCall) &&
    isBool(v.isSuddenDeath) &&
    isTenths(v.marginTenths) &&
    isSlotPair(v.scoreAfter, (x) => isInt(x, 0, MAX_ROUNDS))
  );
}

export function isMatchState(v: unknown): v is MatchState {
  return (
    isObj(v) &&
    isId(v.matchId) &&
    v.mode === 'online' &&
    isVisibility(v.visibility) &&
    (v.aiDifficulty === 'rookie' ||
      v.aiDifficulty === 'tactician' ||
      v.aiDifficulty === 'shark') &&
    isStr(v.p1Name) &&
    isStr(v.p2Name) &&
    isFlavor(v.p1Flavor) &&
    isFlavor(v.p2Flavor) &&
    isInt(v.roundNumber, 1, MAX_ROUNDS) &&
    isSlotPair(v.score, (x) => isInt(x, 0, MAX_ROUNDS)) &&
    isSlotPair(v.remaining, isTenths) &&
    isInt(v.consecutiveZeroStandoffs, 0, MAX_ROUNDS) &&
    isArrayOf(v.history, MAX_HISTORY, isRoundRecord) &&
    (v.winner === null ||
      v.winner === 'p1' ||
      v.winner === 'p2' ||
      v.winner === 'draw') &&
    (v.winnerReason === null || isStr(v.winnerReason, 300))
  );
}

export function isRoomWirePayload(v: unknown): v is RoomWirePayload {
  if (!isObj(v)) return false;
  switch (v.type) {
    case 'JOIN_REQ':
    case 'GUEST_PROFILE':
      return isStr(v.guestName) && isFlavor(v.guestFlavor);
    case 'ROOM_STATE':
      return (
        isId(v.matchId) &&
        isVisibility(v.visibility) &&
        isFlavor(v.p1Flavor) &&
        isFlavor(v.p2Flavor) &&
        isStr(v.p1Name) &&
        isStr(v.p2Name) &&
        isBool(v.guestConnected) &&
        isBool(v.started) &&
        isOptional(v.matchState, isMatchState) &&
        (v.guestId === '' || isId(v.guestId))
      );
    case 'ROOM_FULL':
      return isId(v.targetId) && isStr(v.reason, 200);
    case 'START_MATCH':
      return isMatchState(v.matchState);
    case 'COMMIT':
      return isId(v.matchId) && isRound(v.round) && isSlot(v.role) && isHash(v.hash);
    case 'REVEAL':
      return (
        isId(v.matchId) &&
        isRound(v.round) &&
        isSlot(v.role) &&
        isTenths(v.pourUnits) &&
        isSalt(v.salt) &&
        isTenths(v.remainingUnits)
      );
    case 'NEXT_READY':
      return isId(v.matchId) && isRound(v.round) && isSlot(v.role);
    case 'REMATCH_READY':
      return isSlot(v.role) && isOptional(v.nextMatchState, isMatchState);
    case 'PING':
    case 'LEAVE':
      return isSlot(v.role);
    default:
      return false;
  }
}

// -------------------------------------------------------------- Party state

function isPartyPlayer(v: unknown): v is PartyPlayer {
  return (
    isObj(v) &&
    isId(v.id) &&
    isStr(v.name) &&
    isFlavor(v.flavor) &&
    isBool(v.isHost) &&
    isBool(v.isBot) &&
    isBool(v.connected)
  );
}

function isPartySettings(v: unknown): v is PartySettings {
  return (
    isObj(v) &&
    (v.format === 'race' || v.format === 'elimination') &&
    isVisibility(v.visibility) &&
    (v.roundTimerSec === 0 || v.roundTimerSec === 30)
  );
}

const isPlayerList = (v: unknown) =>
  isArrayOf(v, MAX_PARTY_PLAYERS, isPartyPlayer);
const isIdList = (v: unknown) => isArrayOf(v, MAX_PARTY_PLAYERS, isId);

function isPartyRoundRecord(v: unknown): v is PartyRoundRecord {
  return (
    isObj(v) &&
    isRound(v.roundNumber) &&
    isArrayOf(
      v.entries,
      MAX_PARTY_PLAYERS,
      (e) =>
        isObj(e) &&
        isId(e.playerId) &&
        isTenths(e.pour) &&
        isTenths(e.remainingAfter) &&
        isInt(e.rank, 0, MAX_PARTY_PLAYERS),
    ) &&
    (v.outcome === 'winner' ||
      v.outcome === 'tie_push' ||
      v.outcome === 'zero_standoff' ||
      v.outcome === 'eliminated' ||
      v.outcome === 'no_elimination_tie' ||
      v.outcome === 'final_bottle_showdown') &&
    (v.winnerId === null || isId(v.winnerId)) &&
    isIdList(v.tiedLeaderIds) &&
    isIdList(v.eliminatedIds) &&
    isBool(v.isCloseCall) &&
    isBool(v.isSuddenDeath) &&
    isBool(v.isFinalBottleShowdown) &&
    isOptional(v.finalBottles, (fb) =>
      isArrayOf(
        fb,
        MAX_PARTY_PLAYERS,
        (b) => isObj(b) && isId(b.playerId) && isTenths(b.remaining),
      ),
    ) &&
    isTenths(v.marginTenths) &&
    isIdRecord(v.scoresAfter, (x) => isInt(x, 0, MAX_ROUNDS))
  );
}

export function isPartyMatchState(v: unknown): v is PartyMatchState {
  return (
    isObj(v) &&
    isId(v.matchId) &&
    isId(v.roomCode) &&
    (v.format === 'race' || v.format === 'elimination') &&
    isPartySettings(v.settings) &&
    isTenths(v.bottleCapacityTenths) &&
    (v.targetWins === null || isInt(v.targetWins, 1, MAX_ROUNDS)) &&
    isPlayerList(v.players) &&
    isInt(v.roundNumber, 1, MAX_ROUNDS) &&
    isIdRecord(v.scores, (x) => isInt(x, 0, MAX_ROUNDS)) &&
    isIdRecord(v.remaining, isTenths) &&
    isIdList(v.eliminatedIds) &&
    isIdRecord(v.eliminatedRound, isRound) &&
    isBool(v.pendingFinalShowdown) &&
    isInt(v.consecutiveZeroStandoffs, 0, MAX_ROUNDS) &&
    isArrayOf(v.history, MAX_HISTORY, isPartyRoundRecord) &&
    isIdList(v.winnerIds) &&
    (v.winnerReason === null || isStr(v.winnerReason, 300))
  );
}

export function isPartyWirePayload(v: unknown): v is PartyWirePayload {
  if (!isObj(v)) return false;
  switch (v.type) {
    case 'PARTY_JOIN_REQ':
    case 'PARTY_UPDATE_PROFILE':
      return isId(v.playerId) && isStr(v.name) && isFlavor(v.flavor);
    case 'PARTY_ROSTER':
      return (
        isId(v.roomCode) &&
        isPlayerList(v.players) &&
        isPartySettings(v.settings) &&
        isBool(v.started) &&
        isOptional(v.matchState, isPartyMatchState)
      );
    case 'PARTY_ROOM_FULL':
      return isId(v.targetPlayerId) && isStr(v.reason, 200);
    case 'PARTY_START_MATCH':
      return (
        isPartyMatchState(v.matchState) &&
        isOptional(v.roundStartedAt, isTimestamp)
      );
    case 'PARTY_COMMIT':
      return (
        isId(v.matchId) && isRound(v.round) && isId(v.playerId) && isHash(v.hash)
      );
    case 'PARTY_LOCK_STATUS':
    case 'PARTY_REQUEST_REVEAL':
      return isId(v.matchId) && isRound(v.round) && isIdList(v.lockedIds);
    case 'PARTY_REVEAL_SUBMIT':
      return (
        isId(v.matchId) &&
        isRound(v.round) &&
        isId(v.playerId) &&
        isTenths(v.pourUnits) &&
        isSalt(v.salt)
      );
    case 'PARTY_ROUND_RESOLVED':
      return (
        isId(v.matchId) &&
        isRound(v.round) &&
        isPartyMatchState(v.nextState) &&
        isPartyRoundRecord(v.record)
      );
    case 'PARTY_RUN_FINAL':
      return (
        isId(v.matchId) &&
        isPartyMatchState(v.nextState) &&
        isPartyRoundRecord(v.record)
      );
    case 'PARTY_NEXT_ROUND':
      return (
        isId(v.matchId) &&
        isRound(v.roundNumber) &&
        isOptional(v.roundStartedAt, isTimestamp)
      );
    case 'PARTY_LEAVE':
      return isId(v.playerId);
    case 'PARTY_PING':
      return true;
    default:
      return false;
  }
}
