import { describe, expect, it } from 'vitest';
import {
  ANTI_STALL_MIN_POUR_TENTHS,
  BOTTLE_CAPACITY_TENTHS,
  GLASS_CAPACITY_TENTHS,
  createMatchState,
  getMaxPourTenths,
  getMinPourTenths,
  isAntiStallActive,
  isSuddenDeath,
  resolveRound,
} from '../rules';
import { isConcedingMatch } from '../rules';
import { decideAIPour } from '../ai';
import {
  computeCommitHash,
  generateSalt,
  verifyReveal,
} from '../commitReveal';

describe('POUR OFF core game rules', () => {
  it('awards 1 point to the higher pour and permanently spends both pours', () => {
    const start = createMatchState({ mode: 'ai', visibility: 'hidden' });
    const { nextState, record } = resolveRound(start, 1200, 950);

    expect(record.outcome).toBe('p1');
    expect(record.marginTenths).toBe(250);
    expect(record.isCloseCall).toBe(true); // <= 25.0 mL
    expect(nextState.score).toEqual({ p1: 1, p2: 0 });
    expect(nextState.remaining.p1).toBe(BOTTLE_CAPACITY_TENTHS - 1200);
    expect(nextState.remaining.p2).toBe(BOTTLE_CAPACITY_TENTHS - 950);
    expect(nextState.roundNumber).toBe(2);
    expect(nextState.winner).toBeNull();
  });

  it('ends the match immediately at 5 wins with leftover liquid worthless', () => {
    let state = createMatchState({ mode: 'ai', visibility: 'hidden' });
    for (let i = 0; i < 5; i++) {
      state = resolveRound(state, 500, 100).nextState;
    }
    expect(state.score).toEqual({ p1: 5, p2: 0 });
    expect(state.winner).toBe('p1');
    expect(state.remaining.p2).toBe(BOTTLE_CAPACITY_TENTHS - 500);
    expect(() => resolveRound(state, 100, 100)).toThrow();
  });

  it('caps normal-round pours at 300 mL (half of 600 mL bottle) with zero overflow', () => {
    const start = createMatchState({ mode: 'ai', visibility: 'hidden' });
    expect(BOTTLE_CAPACITY_TENTHS).toBe(6000);
    expect(GLASS_CAPACITY_TENTHS).toBe(3000);
    expect(getMaxPourTenths(start, 'p1')).toBe(3000);

    const { nextState, record } = resolveRound(start, 4500, 1000);
    expect(record.p1Pour).toBe(3000);
    expect(nextState.remaining.p1).toBe(3000);
    expect(nextState.remaining.p2).toBe(5000);
  });

  it('does NOT auto-lose when a player empties their 600 mL bottle early across two 300 mL pours', () => {
    const start = createMatchState({ mode: 'ai', visibility: 'hidden' });
    const r1 = resolveRound(start, 3000, 100).nextState;
    const r2 = resolveRound(r1, 3000, 100).nextState;
    expect(r2.remaining.p1).toBe(0);
    expect(r2.score).toEqual({ p1: 2, p2: 0 });
    expect(r2.winner).toBeNull();

    // The next round is P1's concession: P2 wins it, then claims the rest.
    expect(getMaxPourTenths(r2, 'p1')).toBe(0);
    const s = resolveRound(r2, 0, 20).nextState;
    expect(s.score).toEqual({ p1: 2, p2: 5 });
    expect(s.winner).toBe('p2');
  });

  it('enters 4-4 sudden death and compares full remaining bottles even when > 300 mL', () => {
    let s = createMatchState({ mode: 'ai', visibility: 'hidden' });
    // P1 wins 4 rounds pouring 600 each (spent 2400, left 3600 = 360.0 mL > 300 mL glass!)
    // P2 wins 4 rounds pouring 500 each (spent 2000, left 4000 = 400.0 mL > 300 mL glass!)
    for (let i = 0; i < 4; i++) {
      s = resolveRound(s, 600, 0).nextState;
    }
    for (let i = 0; i < 4; i++) {
      s = resolveRound(s, 0, 500).nextState;
    }
    expect(s.score).toEqual({ p1: 4, p2: 4 });
    expect(isSuddenDeath(s)).toBe(true);
    expect(getMinPourTenths(s, 'p1')).toBe(3600);
    expect(getMaxPourTenths(s, 'p1')).toBe(3600);
    expect(getMinPourTenths(s, 'p2')).toBe(4000);
    expect(getMaxPourTenths(s, 'p2')).toBe(4000);

    // Even if raw inputs are lower, sudden death dumps full remaining bottles
    const { nextState, record } = resolveRound(s, 100, 100);
    expect(record.isSuddenDeath).toBe(true);
    expect(record.p1Pour).toBe(3600);
    expect(record.p2Pour).toBe(4000);
    expect(nextState.remaining).toEqual({ p1: 0, p2: 0 });
    expect(nextState.winner).toBe('p2');
    expect(nextState.score).toEqual({ p1: 4, p2: 5 });
  });

  it('handles exact 4-4 deadlock draw when both have identical remaining liquid', () => {
    let s = createMatchState({ mode: 'ai', visibility: 'hidden' });
    for (let i = 0; i < 4; i++) {
      s = resolveRound(s, 500, 0).nextState;
      s = resolveRound(s, 0, 500).nextState;
    }
    expect(isSuddenDeath(s)).toBe(true);
    const { nextState, record } = resolveRound(s, 0, 0);
    expect(record.outcome).toBe('tie_push');
    expect(nextState.winner).toBe('draw');
  });

  it('only ties when pours match to the exact 0.1 mL (10.1 vs 10.2 is NOT a tie)', () => {
    const start = createMatchState({ mode: 'ai', visibility: 'hidden' });

    // 10.1 mL vs 10.2 mL -> P2 wins by +0.1 mL!
    const closeWin = resolveRound(start, 101, 102);
    expect(closeWin.record.outcome).toBe('p2');
    expect(closeWin.record.marginTenths).toBe(1);
    expect(closeWin.nextState.score).toEqual({ p1: 0, p2: 1 });

    // 10.2 mL vs 10.2 mL -> Exact tie Push (no point, liquid spent)
    const exactTie = resolveRound(start, 102, 102);
    expect(exactTie.record.outcome).toBe('tie_push');
    expect(exactTie.nextState.score).toEqual({ p1: 0, p2: 0 });
    expect(exactTie.nextState.remaining.p1).toBe(BOTTLE_CAPACITY_TENTHS - 102);
    expect(exactTie.nextState.remaining.p2).toBe(BOTTLE_CAPACITY_TENTHS - 102);
  });

  it('handles 0-0 standoffs and enforces anti-stall rule after 2 consecutive standoffs', () => {
    let s = createMatchState({ mode: 'ai', visibility: 'hidden' });
    s = resolveRound(s, 0, 0).nextState;
    expect(s.consecutiveZeroStandoffs).toBe(1);
    expect(isAntiStallActive(s)).toBe(false);

    s = resolveRound(s, 0, 0).nextState;
    expect(s.consecutiveZeroStandoffs).toBe(2);
    expect(isAntiStallActive(s)).toBe(true);
    expect(getMinPourTenths(s, 'p1')).toBe(ANTI_STALL_MIN_POUR_TENTHS);

    // Next round clamps 0 up to minimum 1.0 mL
    const { nextState, record } = resolveRound(s, 0, 200);
    expect(record.p1Pour).toBe(ANTI_STALL_MIN_POUR_TENTHS);
    expect(nextState.consecutiveZeroStandoffs).toBe(0);
    expect(nextState.score).toEqual({ p1: 0, p2: 1 });
  });

  it('resolves double-depletion cleanly without infinite loop', () => {
    let s = createMatchState({ mode: 'local', visibility: 'visible' });
    // Both dump 300 mL twice -> two tie_push rounds -> both at 0 remaining
    s = resolveRound(s, 3000, 3000).nextState;
    const r = resolveRound(s, 3000, 3000);
    expect(r.nextState.remaining).toEqual({ p1: 0, p2: 0 });
    expect(r.nextState.winner).toBe('draw');
    expect(BOTTLE_CAPACITY_TENTHS).toBe(GLASS_CAPACITY_TENTHS * 2);
  });
});

describe('AI strategy engine', () => {
  it('dumps 100% in 4-4 sudden death', () => {
    let s = createMatchState({ mode: 'ai', visibility: 'hidden', aiDifficulty: 'shark' });
    for (let i = 0; i < 4; i++) {
      s = resolveRound(s, 600, 0).nextState;
      s = resolveRound(s, 0, 500).nextState;
    }
    expect(decideAIPour(s, 'shark')).toBe(s.remaining.p2);
  });

  it('sweeps with a tiny splash when opponent has 0 mL remaining', () => {
    let s = createMatchState({ mode: 'ai', visibility: 'hidden', aiDifficulty: 'tactician' });
    s = resolveRound(s, 3000, 100).nextState;
    s = resolveRound(s, 3000, 100).nextState;
    const bid = decideAIPour(s, 'tactician', () => 0.5);
    expect(bid).toBeGreaterThan(0);
    expect(bid).toBeLessThanOrEqual(60); // <= 6.0 mL tiny splash
  });

  it('executes match-point checkmate when holding more liquid than opponent', () => {
    let s2 = createMatchState({ mode: 'ai', visibility: 'hidden', aiDifficulty: 'shark' });
    s2 = resolveRound(s2, 2500, 0).nextState;
    for (let i = 0; i < 4; i++) {
      s2 = resolveRound(s2, 400, 450).nextState;
    }
    // P1 left = 1900 (190 mL), AI left = 4200 (420 mL), AI has 4 wins!
    const bid = decideAIPour(s2, 'shark', () => 0.5);
    expect(bid).toBeGreaterThan(s2.remaining.p1);
    expect(bid).toBeLessThanOrEqual(GLASS_CAPACITY_TENTHS);
  });
});

describe('Cryptographic commit-reveal verification', () => {
  it('verifies untampered reveal and rejects tampered pour or out-of-bounds pour', async () => {
    const salt = generateSalt();
    const hash = await computeCommitHash({
      roomCode: 'K7M9P',
      matchId: 'match-1',
      round: 3,
      role: 'p1',
      pourUnits: 1450,
      salt,
    });

    const valid = await verifyReveal({
      roomCode: 'K7M9P',
      matchId: 'match-1',
      round: 3,
      role: 'p1',
      pourUnits: 1450,
      salt,
      expectedHash: hash,
      maxAllowedUnits: 3000,
    });
    expect(valid).toBe(true);

    const tampered = await verifyReveal({
      roomCode: 'K7M9P',
      matchId: 'match-1',
      round: 3,
      role: 'p1',
      pourUnits: 1451,
      salt,
      expectedHash: hash,
      maxAllowedUnits: 3000,
    });
    expect(tampered).toBe(false);

    const overBottle = await verifyReveal({
      roomCode: 'K7M9P',
      matchId: 'match-1',
      round: 3,
      role: 'p1',
      pourUnits: 1450,
      salt,
      expectedHash: hash,
      maxAllowedUnits: 1000,
    });
    expect(overBottle).toBe(false);
  });
});

describe('empty-bottle concession', () => {
  const play = (pours: Array<[number, number]>) => {
    let state = createMatchState({ mode: 'local', visibility: 'hidden' });
    for (const [a, b] of pours) state = resolveRound(state, a, b).nextState;
    return state;
  };

  it('awards the opponent every point they can afford at 2.5 mL a point', () => {
    // P1 pours 300, 300 (empty); P2 pours 100, 100, then 100 blind.
    const before = play([[3000, 1000], [3000, 1000]]);
    expect(isConcedingMatch(before, 'p1')).toBe(true);
    expect(isConcedingMatch(before, 'p2')).toBe(false);
    const end = resolveRound(before, 0, 1000).nextState;
    expect(end.score).toEqual({ p1: 2, p2: 5 });
    expect(end.winner).toBe('p2');
    expect(end.remaining.p2).toBe(3000 - 4 * 25);
    expect(end.history).toHaveLength(3);
  });

  it('goes to points when the opponent overspent', () => {
    // P2 pours 200, 200, 199: 1 mL left, not enough for one 2.5 mL point.
    const end = play([[3000, 2000], [3000, 2000], [0, 1990]]);
    expect(end.score).toEqual({ p1: 2, p2: 1 });
    expect(end.winner).toBe('p1');
    expect(end.winnerReason).toContain('wins on points (2–1)');
  });

  it('claims part of the way and can end level', () => {
    // P2 has 20 mL, pours 15 blind (wins it), then 5.0 mL claims 2: 1 + 2 = 3.
    const partial = play([[3000, 2900], [3000, 2900], [0, 150]]);
    expect(partial.score).toEqual({ p1: 2, p2: 3 });
    expect(partial.winner).toBe('p2');

    // P2 keeps exactly 5.0 mL and pours 0 in the blind round: 0 + 2 → 2–2 draw.
    const level = play([[3000, 2975], [3000, 2975], [0, 0]]);
    expect(level.score).toEqual({ p1: 2, p2: 2 });
    expect(level.winner).toBe('draw');
  });

  it('works the same when player 2 is the one who ran dry', () => {
    const end = play([[1000, 3000], [1000, 3000], [1000, 0]]);
    expect(end.score).toEqual({ p1: 5, p2: 2 });
    expect(end.winner).toBe('p1');
  });
});

