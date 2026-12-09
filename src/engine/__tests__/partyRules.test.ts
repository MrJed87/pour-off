import { describe, expect, it } from 'vitest';
import { FLAVOR_LIST } from '../types';
import { GLASS_CAPACITY_TENTHS } from '../rules';
import {
  createPartyMatchState,
  decidePartyBotPour,
  getAlivePartyPlayers,
  getPartyMaxPourTenths,
  getPartyMinPourTenths,
  getRaceConfigForPlayerCount,
  isPartyAntiStallActive,
  resolveEliminationFinal,
  resolvePartyRound,
} from '../partyRules';
import type { PartyPlayer } from '../partyTypes';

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

describe('POUR OFF Race Format (3–5 players)', () => {
  it('scales bottle size & win target accurately for 3, 4, and 5 players and enforces 3–5 bounds', () => {
    expect(getRaceConfigForPlayerCount(3)).toEqual({
      bottleCapacityTenths: 4800,
      targetWins: 4,
      maxRounds: 10,
    });
    expect(getRaceConfigForPlayerCount(4)).toEqual({
      bottleCapacityTenths: 3600,
      targetWins: 3,
      maxRounds: 9,
    });
    expect(getRaceConfigForPlayerCount(5)).toEqual({
      bottleCapacityTenths: 3600,
      targetWins: 3,
      maxRounds: 11,
    });

    const three = createPartyMatchState({
      roomCode: 'RACE3',
      players: makePlayers(3),
      settings: { format: 'race', visibility: 'hidden', roundTimerSec: 30 },
    });
    expect(three.bottleCapacityTenths).toBe(4800);
    expect(three.targetWins).toBe(4);
    expect(three.remaining.p1).toBe(4800);

    const five = createPartyMatchState({
      roomCode: 'RACE5',
      players: makePlayers(5),
      settings: { format: 'race', visibility: 'hidden', roundTimerSec: 30 },
    });
    expect(five.bottleCapacityTenths).toBe(3600);
    expect(five.targetWins).toBe(3);

    expect(() =>
      createPartyMatchState({
        roomCode: 'BAD2',
        players: makePlayers(2),
        settings: { format: 'race', visibility: 'hidden', roundTimerSec: 30 },
      }),
    ).toThrow();
    expect(() =>
      createPartyMatchState({
        roomCode: 'BAD6',
        players: makePlayers(6),
        settings: { format: 'race', visibility: 'hidden', roundTimerSec: 30 },
      }),
    ).toThrow();
  });

  it('caps pours at 300 mL, awards 1 pt to strict highest, and pushes exact 0.1 mL ties', () => {
    const state = createPartyMatchState({
      roomCode: 'RACE4',
      players: makePlayers(4),
      settings: { format: 'race', visibility: 'hidden', roundTimerSec: 30 },
    });

    // 100.2 vs 100.1 -> p2 wins by 0.1 mL
    const edge = resolvePartyRound(state, { p1: 1001, p2: 1002, p3: 500, p4: 0 });
    expect(edge.record.outcome).toBe('winner');
    expect(edge.record.winnerId).toBe('p2');
    expect(edge.nextState.scores.p2).toBe(1);

    // Exact tie at 300 mL cap (clamped from 3500) -> Push, both spend 300 mL
    const tie = resolvePartyRound(state, { p1: 3500, p2: 3000, p3: 200, p4: 0 });
    expect(tie.record.outcome).toBe('tie_push');
    expect(tie.record.entries[0].pour).toBe(GLASS_CAPACITY_TENTHS);
    expect(tie.nextState.remaining.p1).toBe(600); // 3600 - 3000
    expect(tie.nextState.scores.p1).toBe(0);
  });

  it('triggers anti-stall after 2 consecutive 0-0 standoffs and resolves all-empty by points', () => {
    let s = createPartyMatchState({
      roomCode: 'RACE4',
      players: makePlayers(4),
      settings: { format: 'race', visibility: 'hidden', roundTimerSec: 30 },
    });
    const zeros = { p1: 0, p2: 0, p3: 0, p4: 0 };
    s = resolvePartyRound(s, zeros).nextState;
    s = resolvePartyRound(s, zeros).nextState;
    expect(isPartyAntiStallActive(s)).toBe(true);
    expect(getPartyMinPourTenths(s, 'p1')).toBe(10);

    // Everyone spends all 360 mL across 2 rounds (p1 wins round 3, ties round 4) -> p1 wins on points
    let dry = createPartyMatchState({
      roomCode: 'DRY4',
      players: makePlayers(4),
      settings: { format: 'race', visibility: 'hidden', roundTimerSec: 30 },
    });
    dry = resolvePartyRound(dry, { p1: 2000, p2: 1800, p3: 1800, p4: 1800 }).nextState;
    dry = resolvePartyRound(dry, { p1: 1600, p2: 1800, p3: 1800, p4: 1800 }).nextState;
    expect(dry.winnerIds).toEqual(['p1']);
  });
});

describe('POUR OFF Elimination Format (6–10 players)', () => {
  it('enforces 6–10 player bounds and starts everyone with 600 mL bottles', () => {
    expect(() =>
      createPartyMatchState({
        roomCode: 'ELIM5',
        players: makePlayers(5),
        settings: { format: 'elimination', visibility: 'hidden', roundTimerSec: 30 },
      }),
    ).toThrow();
    expect(() =>
      createPartyMatchState({
        roomCode: 'ELIM11',
        players: makePlayers(11),
        settings: { format: 'elimination', visibility: 'hidden', roundTimerSec: 30 },
      }),
    ).toThrow();

    const six = createPartyMatchState({
      roomCode: 'ELIM6',
      players: makePlayers(6),
      settings: { format: 'elimination', visibility: 'hidden', roundTimerSec: 30 },
    });
    expect(six.bottleCapacityTenths).toBe(6000);
    expect(six.targetWins).toBeNull();
    expect(getAlivePartyPlayers(six)).toHaveLength(6);
  });

  it('eliminates single lowest OR all tied lowest, and eliminates nobody if everyone ties', () => {
    let s = createPartyMatchState({
      roomCode: 'ELIM6',
      players: makePlayers(6),
      settings: { format: 'elimination', visibility: 'hidden', roundTimerSec: 30 },
    });

    // Everyone ties at 50 mL -> nobody eliminated!
    const allTie = resolvePartyRound(s, {
      p1: 500, p2: 500, p3: 500, p4: 500, p5: 500, p6: 500,
    });
    expect(allTie.record.outcome).toBe('no_elimination_tie');
    expect(allTie.record.eliminatedIds).toEqual([]);
    expect(getAlivePartyPlayers(allTie.nextState)).toHaveLength(6);
    expect(allTie.nextState.remaining.p1).toBe(5500);

    // 2 players tie for lowest (0 mL) -> BOTH eliminated at once!
    const multiOut = resolvePartyRound(allTie.nextState, {
      p1: 800, p2: 700, p3: 600, p4: 500, p5: 0, p6: 0,
    });
    expect(multiOut.record.outcome).toBe('eliminated');
    expect(multiOut.record.eliminatedIds).toEqual(['p5', 'p6']);
    expect(getAlivePartyPlayers(multiOut.nextState)).toHaveLength(4);
    expect(getPartyMaxPourTenths(multiOut.nextState, 'p5')).toBe(0);
  });

  it('triggers The Final (direct bottle comparison, no pour) when 2 players remain even with >300 mL left', () => {
    let s = createPartyMatchState({
      roomCode: 'ELIM6',
      players: makePlayers(6),
      settings: { format: 'elimination', visibility: 'hidden', roundTimerSec: 30 },
    });
    // Eliminate 4 players in one round (all tied at lowest 0 mL), leaving p1 (450 mL left) and p2 (420 mL left)!
    const cut = resolvePartyRound(s, {
      p1: 1500, p2: 1800, p3: 0, p4: 0, p5: 0, p6: 0,
    });
    expect(cut.nextState.pendingFinalShowdown).toBe(true);
    expect(cut.nextState.winnerIds).toEqual([]);
    expect(getAlivePartyPlayers(cut.nextState).map((p) => p.id)).toEqual(['p1', 'p2']);

    // Resolve The Final: compares bottles directly (450.0 mL vs 420.0 mL — both > 300 mL!)
    const fin = resolveEliminationFinal(cut.nextState);
    expect(fin.record.isFinalBottleShowdown).toBe(true);
    expect(fin.record.outcome).toBe('final_bottle_showdown');
    expect(fin.nextState.winnerIds).toEqual(['p1']);
    expect(fin.nextState.remaining.p1).toBe(4500);
    expect(fin.nextState.remaining.p2).toBe(4200);
    expect(fin.record.marginTenths).toBe(300);
  });

  it('awards instant victory if a round eliminates down to 1 player straight away', () => {
    const s = createPartyMatchState({
      roomCode: 'ELIM6',
      players: makePlayers(6),
      settings: { format: 'elimination', visibility: 'hidden', roundTimerSec: 30 },
    });
    const sweep = resolvePartyRound(s, {
      p1: 1000, p2: 0, p3: 0, p4: 0, p5: 0, p6: 0,
    });
    expect(sweep.nextState.pendingFinalShowdown).toBe(false);
    expect(sweep.nextState.winnerIds).toEqual(['p1']);
  });

  it('produces valid bot pours for both Race and Elimination formats', () => {
    const race = createPartyMatchState({
      roomCode: 'RACE5',
      players: makePlayers(5),
      settings: { format: 'race', visibility: 'hidden', roundTimerSec: 30 },
    });
    for (const p of race.players) {
      const bid = decidePartyBotPour(race, p.id, () => 0.45);
      expect(bid).toBeGreaterThanOrEqual(getPartyMinPourTenths(race, p.id));
      expect(bid).toBeLessThanOrEqual(getPartyMaxPourTenths(race, p.id));
    }

    const elim = createPartyMatchState({
      roomCode: 'ELIM10',
      players: makePlayers(10),
      settings: { format: 'elimination', visibility: 'hidden', roundTimerSec: 30 },
    });
    for (const p of elim.players) {
      const bid = decidePartyBotPour(elim, p.id, () => 0.45);
      expect(bid).toBeGreaterThanOrEqual(getPartyMinPourTenths(elim, p.id));
      expect(bid).toBeLessThanOrEqual(getPartyMaxPourTenths(elim, p.id));
    }
  });
});
