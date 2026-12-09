import { describe, expect, it } from 'vitest';
import { FLAVOR_LIST } from '../types';
import {
  BOTTLE_CAPACITY_TENTHS,
  GLASS_CAPACITY_TENTHS,
} from '../rules';
import {
  createPartyMatchState,
  decidePartyBotPour,
  getPartyMaxPourTenths,
  getPartyMinPourTenths,
  isPartyAntiStallActive,
  isPartySuddenDeath,
  resolvePartyRound,
} from '../partyRules';
import { MAX_PARTY_PLAYERS, type PartyPlayer } from '../partyTypes';

function makePlayers(count: number): PartyPlayer[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `p${i + 1}`,
    name: `Player ${i + 1}`,
    flavor: FLAVOR_LIST[i % FLAVOR_LIST.length].id,
    isHost: i === 0,
    isBot: i > 0,
    connected: true,
  }));
}

describe('POUR OFF Party Mode (2-10 players)', () => {
  it('supports up to 10 distinct flavors and rejects > 10 players', () => {
    expect(FLAVOR_LIST.length).toBeGreaterThanOrEqual(10);
    expect(MAX_PARTY_PLAYERS).toBe(10);

    const ten = createPartyMatchState({
      roomCode: 'PARTY',
      players: makePlayers(10),
      settings: { targetWins: 3, visibility: 'hidden' },
    });
    expect(ten.players).toHaveLength(10);
    expect(ten.remaining.p10).toBe(BOTTLE_CAPACITY_TENTHS);

    expect(() =>
      createPartyMatchState({
        roomCode: 'PARTY',
        players: makePlayers(11),
        settings: { targetWins: 3, visibility: 'hidden' },
      }),
    ).toThrow();
  });

  it('resolves a 10-player round, enforces 300 mL cap, and depletes all 10 bottles', () => {
    const state = createPartyMatchState({
      roomCode: 'PARTY',
      players: makePlayers(10),
      settings: { targetWins: 3, visibility: 'hidden' },
    });
    const pours: Record<string, number> = {
      p1: 4500, // clamped to 3000 (300.0 mL)
      p2: 2800,
      p3: 1500,
      p4: 1000,
      p5: 500,
      p6: 250,
      p7: 100,
      p8: 50,
      p9: 0,
      p10: 0,
    };

    const { nextState, record } = resolvePartyRound(state, pours);
    expect(record.outcome).toBe('winner');
    expect(record.winnerId).toBe('p1');
    expect(record.entries[0].pour).toBe(GLASS_CAPACITY_TENTHS);
    expect(record.marginTenths).toBe(200);
    expect(record.isCloseCall).toBe(true); // 20.0 mL <= 25.0 mL
    expect(nextState.scores.p1).toBe(1);
    expect(nextState.remaining.p1).toBe(3000);
    expect(nextState.remaining.p2).toBe(3200);
    expect(nextState.remaining.p9).toBe(6000);
  });

  it('treats exact 0.1 mL top ties as Push (all liquid spent), while 0.1 mL edge wins', () => {
    const state = createPartyMatchState({
      roomCode: 'PARTY',
      players: makePlayers(4),
      settings: { targetWins: 3, visibility: 'hidden' },
    });

    // 150.2 mL vs 150.1 mL -> p2 wins by 0.1 mL
    const edge = resolvePartyRound(state, { p1: 1501, p2: 1502, p3: 500, p4: 0 });
    expect(edge.record.outcome).toBe('winner');
    expect(edge.record.winnerId).toBe('p2');
    expect(edge.record.marginTenths).toBe(1);

    // 150.2 mL vs 150.2 mL -> exact tie push, 0 points, liquid spent
    const tie = resolvePartyRound(state, { p1: 1502, p2: 1502, p3: 500, p4: 0 });
    expect(tie.record.outcome).toBe('tie_push');
    expect(tie.record.tiedLeaderIds).toEqual(['p1', 'p2']);
    expect(tie.nextState.scores.p1).toBe(0);
    expect(tie.nextState.scores.p2).toBe(0);
    expect(tie.nextState.remaining.p1).toBe(6000 - 1502);
    expect(tie.nextState.remaining.p3).toBe(6000 - 500);
  });

  it('triggers anti-stall after 2 consecutive all-zero standoffs', () => {
    let s = createPartyMatchState({
      roomCode: 'PARTY',
      players: makePlayers(5),
      settings: { targetWins: 3, visibility: 'hidden' },
    });
    const zeros = { p1: 0, p2: 0, p3: 0, p4: 0, p5: 0 };
    s = resolvePartyRound(s, zeros).nextState;
    expect(isPartyAntiStallActive(s)).toBe(false);
    s = resolvePartyRound(s, zeros).nextState;
    expect(isPartyAntiStallActive(s)).toBe(true);
    expect(getPartyMinPourTenths(s, 'p1')).toBe(10);
  });

  it('handles multi-player Sudden Death when all active contenders reach match point', () => {
    let s = createPartyMatchState({
      roomCode: 'PARTY',
      players: makePlayers(3),
      settings: { targetWins: 3, visibility: 'hidden' },
    });
    // Give each of the 3 players 2 wins (match point)
    s = resolvePartyRound(s, { p1: 400, p2: 0, p3: 0 }).nextState;
    s = resolvePartyRound(s, { p1: 400, p2: 0, p3: 0 }).nextState;
    s = resolvePartyRound(s, { p1: 0, p2: 500, p3: 0 }).nextState;
    s = resolvePartyRound(s, { p1: 0, p2: 500, p3: 0 }).nextState;
    s = resolvePartyRound(s, { p1: 0, p2: 0, p3: 300 }).nextState;
    s = resolvePartyRound(s, { p1: 0, p2: 0, p3: 300 }).nextState;

    expect(isPartySuddenDeath(s)).toBe(true);
    // p3 conserved 5400 (540 mL), p1 has 5200, p2 has 5000
    expect(getPartyMaxPourTenths(s, 'p3')).toBe(5400);
    const final = resolvePartyRound(s, { p1: 100, p2: 100, p3: 100 });
    expect(final.record.isSuddenDeath).toBe(true);
    expect(final.nextState.winnerIds).toEqual(['p3']);
  });

  it('produces valid bot pours across a 10-player match', () => {
    const s = createPartyMatchState({
      roomCode: 'PARTY',
      players: makePlayers(10),
      settings: { targetWins: 3, visibility: 'hidden' },
    });
    for (const p of s.players) {
      const bid = decidePartyBotPour(s, p.id, () => 0.42);
      expect(bid).toBeGreaterThanOrEqual(getPartyMinPourTenths(s, p.id));
      expect(bid).toBeLessThanOrEqual(getPartyMaxPourTenths(s, p.id));
    }
  });
});
