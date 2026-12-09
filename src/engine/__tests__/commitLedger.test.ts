import { describe, expect, it } from 'vitest';
import { decideCommit, isPeerRole } from '../commitLedger';
import { computeCommitHash, verifyReveal } from '../commitReveal';

describe('decideCommit', () => {
  it('accepts the first commit for a round', () => {
    expect(
      decideCommit({ existingHash: undefined, incomingHash: 'a', revealsLocked: false }),
    ).toBe('accept');
  });

  it('treats an identical re-send as a duplicate', () => {
    expect(
      decideCommit({ existingHash: 'a', incomingHash: 'a', revealsLocked: true }),
    ).toBe('duplicate');
  });

  it('rejects a conflicting re-commit for the same round', () => {
    expect(
      decideCommit({ existingHash: 'a', incomingHash: 'b', revealsLocked: false }),
    ).toBe('reject');
  });

  it('rejects a first commit that arrives after reveals were requested', () => {
    expect(
      decideCommit({ existingHash: undefined, incomingHash: 'a', revealsLocked: true }),
    ).toBe('reject');
  });
});

describe('isPeerRole', () => {
  it('only accepts the opposite slot', () => {
    expect(isPeerRole('p1', 'p2')).toBe(true);
    expect(isPeerRole('p2', 'p1')).toBe(true);
    expect(isPeerRole('p1', 'p1')).toBe(false);
    expect(isPeerRole('p2', 'p2')).toBe(false);
    expect(isPeerRole('p1', 'host')).toBe(false);
  });
});

describe('re-commit cheat scenario', () => {
  it('a cheater cannot swap in a new commit after seeing the honest reveal', async () => {
    const base = { roomCode: 'ABCDE', matchId: 'm1', round: 3, role: 'p2' };
    // Cheater commits 100 (10.0 mL) honestly first.
    const original = await computeCommitHash({ ...base, pourUnits: 100, salt: 's1' });
    // After seeing the opponent reveal 500, cheater tries to commit 501.
    const swapped = await computeCommitHash({ ...base, pourUnits: 501, salt: 's2' });

    const decision = decideCommit({
      existingHash: original,
      incomingHash: swapped,
      revealsLocked: true,
    });
    expect(decision).toBe('reject');

    // The ledger keeps `original`, so revealing 501 fails verification.
    const ok = await verifyReveal({
      ...base,
      pourUnits: 501,
      salt: 's2',
      expectedHash: original,
      maxAllowedUnits: 3000,
    });
    expect(ok).toBe(false);
  });
});
