import { describe, expect, it } from 'vitest';
import { createMatchState, resolveRound } from '../rules';
import {
  createPartyMatchState,
  resolveEliminationFinal,
  resolvePartyRound,
} from '../partyRules';
import { FLAVOR_LIST } from '../types';
import type { PartyPlayer } from '../partyTypes';
import {
  isMatchState,
  isPartyMatchState,
  isPartyWirePayload,
  isRoomWirePayload,
} from '../wireSchema';

const HASH = 'a'.repeat(64);
const SALT = 'b'.repeat(32);

function onlineMatch() {
  let m = createMatchState({ mode: 'online', visibility: 'hidden', matchId: 'abc-123' });
  m = resolveRound(m, 120, 80).nextState;
  m = resolveRound(m, 0, 0).nextState;
  return m;
}

function partyPlayers(count: number): PartyPlayer[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `p_${i + 1}`,
    name: `Player ${i + 1}`,
    flavor: FLAVOR_LIST[i].id,
    isHost: i === 0,
    isBot: i > 0,
    connected: true,
  }));
}

function partyMatch(format: 'race' | 'elimination' = 'race') {
  const pm = createPartyMatchState({
    roomCode: 'ABCDE',
    players: partyPlayers(format === 'race' ? 3 : 6),
    settings: { format, visibility: 'hidden', roundTimerSec: 30 },
  });
  const pours: Record<string, number> = {};
  pm.players.forEach((p, i) => (pours[p.id] = 100 + i * 10));
  return resolvePartyRound(pm, pours);
}

describe('1v1 wire validation', () => {
  it('accepts real match states, including played history', () => {
    expect(isMatchState(onlineMatch())).toBe(true);
  });

  it('accepts every well-formed payload type', () => {
    const m = onlineMatch();
    const good = [
      { type: 'JOIN_REQ', guestName: 'Guest', guestFlavor: 'punch' },
      { type: 'GUEST_PROFILE', guestName: 'Guest', guestFlavor: 'lime' },
      {
        type: 'ROOM_STATE', matchId: 'lobby', visibility: 'hidden', p1Flavor: 'glacier',
        p2Flavor: 'punch', p1Name: 'Host', p2Name: 'Guest', guestConnected: true,
        started: true, matchState: m, guestId: 'abcdef123456',
      },
      { type: 'ROOM_FULL', targetId: 'abc', reason: 'full' },
      { type: 'START_MATCH', matchState: m },
      { type: 'COMMIT', matchId: m.matchId, round: 3, role: 'p2', hash: HASH },
      { type: 'REVEAL', matchId: m.matchId, round: 3, role: 'p2', pourUnits: 50, salt: SALT, remainingUnits: 100 },
      { type: 'NEXT_READY', matchId: m.matchId, round: 2, role: 'p1' },
      { type: 'REMATCH_READY', role: 'p1', nextMatchState: m },
      { type: 'PING', role: 'p1' },
      { type: 'LEAVE', role: 'p2' },
    ];
    for (const p of good) expect(isRoomWirePayload(p), p.type).toBe(true);
  });

  it('rejects malformed or out-of-range payloads', () => {
    const m = onlineMatch();
    const bad: unknown[] = [
      null,
      'string',
      { type: 'NOPE' },
      { type: 'JOIN_REQ', guestName: 'x', guestFlavor: 'not-a-flavor' },
      { type: 'COMMIT', matchId: 'm', round: 1, role: 'p3', hash: HASH },
      { type: 'COMMIT', matchId: 'm', round: 1, role: 'p1', hash: 'short' },
      { type: 'REVEAL', matchId: 'm', round: 1, role: 'p1', pourUnits: 1.5, salt: SALT, remainingUnits: 0 },
      { type: 'REVEAL', matchId: 'm', round: 1, role: 'p1', pourUnits: 99999, salt: SALT, remainingUnits: 0 },
      { type: 'REVEAL', matchId: 'm', round: 1, role: 'p1', pourUnits: -1, salt: SALT, remainingUnits: 0 },
      { type: 'START_MATCH', matchState: { ...m, remaining: { p1: 6000, p2: 'lots' } } },
      { type: 'START_MATCH', matchState: { ...m, mode: 'ai' } },
      { type: 'START_MATCH', matchState: { ...m, history: [{ junk: true }] } },
      { type: 'START_MATCH', matchState: { ...m, p1Name: 'x'.repeat(500) } },
      { type: 'LEAVE' },
    ];
    for (const p of bad) expect(isRoomWirePayload(p)).toBe(false);
  });
});

describe('Party wire validation', () => {
  it('accepts real Race and Elimination states and records', () => {
    const race = partyMatch('race');
    expect(isPartyMatchState(race.nextState)).toBe(true);
    expect(
      isPartyWirePayload({
        type: 'PARTY_ROUND_RESOLVED', matchId: race.nextState.matchId, round: 1,
        nextState: race.nextState, record: race.record,
      }),
    ).toBe(true);

    const elim = partyMatch('elimination');
    expect(isPartyMatchState(elim.nextState)).toBe(true);
  });

  it('accepts an Elimination final-bottle record', () => {
    const pm = createPartyMatchState({
      roomCode: 'ABCDE',
      players: partyPlayers(6),
      settings: { format: 'elimination', visibility: 'hidden', roundTimerSec: 0 },
    });
    const final = resolveEliminationFinal({
      ...pm,
      eliminatedIds: pm.players.slice(2).map((p) => p.id),
      pendingFinalShowdown: true,
    });
    expect(
      isPartyWirePayload({
        type: 'PARTY_RUN_FINAL', matchId: pm.matchId,
        nextState: final.nextState, record: final.record,
      }),
    ).toBe(true);
  });

  it('accepts lobby and round messages', () => {
    const { nextState } = partyMatch();
    const good = [
      { type: 'PARTY_JOIN_REQ', playerId: 'p_x', name: 'Ann', flavor: 'grape' },
      { type: 'PARTY_UPDATE_PROFILE', playerId: 'p_x', name: 'Ann', flavor: 'mint' },
      {
        type: 'PARTY_ROSTER', roomCode: 'ABCDE', players: nextState.players,
        settings: nextState.settings, started: true, matchState: nextState,
      },
      { type: 'PARTY_ROOM_FULL', targetPlayerId: 'p_x', reason: 'full' },
      { type: 'PARTY_START_MATCH', matchState: nextState, roundStartedAt: Date.now() },
      { type: 'PARTY_COMMIT', matchId: 'm', round: 2, playerId: 'p_x', hash: HASH },
      { type: 'PARTY_LOCK_STATUS', matchId: 'm', round: 2, lockedIds: ['p_x', 'bot_1_2'] },
      { type: 'PARTY_REQUEST_REVEAL', matchId: 'm', round: 2, lockedIds: [] },
      { type: 'PARTY_REVEAL_SUBMIT', matchId: 'm', round: 2, playerId: 'p_x', pourUnits: 10, salt: SALT },
      { type: 'PARTY_NEXT_ROUND', matchId: 'm', roundNumber: 2, roundStartedAt: Date.now() },
      { type: 'PARTY_LEAVE', playerId: 'p_x' },
    ];
    for (const p of good) expect(isPartyWirePayload(p), p.type).toBe(true);
  });

  it('rejects malformed party messages', () => {
    const { nextState } = partyMatch();
    const bad: unknown[] = [
      { type: 'PARTY_JOIN_REQ', playerId: 'bad id with spaces', name: 'A', flavor: 'grape' },
      { type: 'PARTY_ROSTER', roomCode: 'ABCDE', players: new Array(50).fill(nextState.players[0]), settings: nextState.settings, started: false },
      { type: 'PARTY_ROSTER', roomCode: 'ABCDE', players: [], settings: { ...nextState.settings, roundTimerSec: 5 }, started: false },
      { type: 'PARTY_START_MATCH', matchState: { ...nextState, scores: { p_1: 'x' } } },
      { type: 'PARTY_REVEAL_SUBMIT', matchId: 'm', round: 2, playerId: 'p_x', pourUnits: NaN, salt: SALT },
      { type: 'PARTY_NEXT_ROUND', matchId: 'm', roundNumber: 2, roundStartedAt: Infinity },
    ];
    for (const p of bad) expect(isPartyWirePayload(p)).toBe(false);
  });
});
