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

  it('does NOT auto-lose when a player empties their bottle early', () => {
    const start = createMatchState({ mode: 'ai', visibility: 'hidden' });
    const r1 = resolveRound(start, BOTTLE_CAPACITY_TENTHS, 100).nextState;
    expect(r1.remaining.p1).toBe(0);
    expect(r1.score).toEqual({ p1: 1, p2: 0 });
    expect(r1.winner).toBeNull();

    // Opponent sweeps remaining rounds with tiny pours
    let s = r1;
    for (let i = 0; i < 5; i++) {
      expect(getMaxPourTenths(s, 'p1')).toBe(0);
      s = resolveRound(s, 0, 20).nextState;
    }
    expect(s.score).toEqual({ p1: 1, p2: 5 });
    expect(s.winner).toBe('p2');
  });

  it('enters 4-4 sudden death and automatically dumps entire remaining bottles', () => {
    let s = createMatchState({ mode: 'ai', visibility: 'hidden' });
    // P1 wins 4 rounds pouring 800 each (spent 3200, left 2710)
    // P2 wins 4 rounds pouring 700 each (spent 2800, left 3110)
    for (let i = 0; i < 4; i++) {
      s = resolveRound(s, 800, 0).nextState;
    }
    for (let i = 0; i < 4; i++) {
      s = resolveRound(s, 0, 700).nextState;
    }
    expect(s.score).toEqual({ p1: 4, p2: 4 });
    expect(isSuddenDeath(s)).toBe(true);
    expect(getMinPourTenths(s, 'p1')).toBe(s.remaining.p1);
    expect(getMinPourTenths(s, 'p2')).toBe(s.remaining.p2);

    // Even if raw inputs are lower, sudden death dumps full remaining bottles
    const { nextState, record } = resolveRound(s, 100, 100);
    expect(record.isSuddenDeath).toBe(true);
    expect(record.p1Pour).toBe(BOTTLE_CAPACITY_TENTHS - 3200);
    expect(record.p2Pour).toBe(BOTTLE_CAPACITY_TENTHS - 2800);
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

  it('treats exact non-zero ties as Push (no point, liquid spent)', () => {
    const start = createMatchState({ mode: 'ai', visibility: 'hidden' });
    const { nextState, record } = resolveRound(start, 1000, 1002);
    expect(record.outcome).toBe('tie_push');
    expect(nextState.score).toEqual({ p1: 0, p2: 0 });
    expect(nextState.remaining.p1).toBe(BOTTLE_CAPACITY_TENTHS - 1000);
    expect(nextState.remaining.p2).toBe(BOTTLE_CAPACITY_TENTHS - 1002);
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
    const s = createMatchState({ mode: 'local', visibility: 'visible' });
    // Both dump full bottle on round 1 -> tie_push -> both at 0 remaining
    const r = resolveRound(s, BOTTLE_CAPACITY_TENTHS, BOTTLE_CAPACITY_TENTHS);
    expect(r.nextState.remaining).toEqual({ p1: 0, p2: 0 });
    expect(r.nextState.winner).toBe('draw');
    expect(GLASS_CAPACITY_TENTHS).toBeGreaterThan(BOTTLE_CAPACITY_TENTHS);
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
    s = resolveRound(s, BOTTLE_CAPACITY_TENTHS, 100).nextState;
    const bid = decideAIPour(s, 'tactician', () => 0.5);
    expect(bid).toBeGreaterThan(0);
    expect(bid).toBeLessThanOrEqual(60); // <= 6.0 mL tiny splash
  });

  it('executes match-point checkmate when holding more liquid than opponent', () => {
    let s = createMatchState({ mode: 'ai', visibility: 'hidden', aiDifficulty: 'shark' });
    // AI wins 4 rounds cheaply, P1 spent heavily
    for (let i = 0; i < 4; i++) {
      s = resolveRound(s, 1100, 1150).nextState;
    }
    // P1 left: 1510, AI left: 1310 -> give AI extra checkmate scenario:
    let s2 = createMatchState({ mode: 'ai', visibility: 'hidden', aiDifficulty: 'shark' });
    s2 = resolveRound(s2, 2500, 0).nextState;
    for (let i = 0; i < 4; i++) {
      s2 = resolveRound(s2, 400, 450).nextState;
    }
    // P1 left = 1810, AI left = 4110, AI has 4 wins!
    const bid = decideAIPour(s2, 'shark', () => 0.5);
    expect(bid).toBeGreaterThan(s2.remaining.p1);
    expect(bid).toBeLessThanOrEqual(s2.remaining.p2);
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
