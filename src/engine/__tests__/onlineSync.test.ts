import { describe, expect, it } from 'vitest';
import { createMatchState, resolveRound } from '../rules';
import {
  initialOnlineSync,
  nextOnlineActions,
  onRoundStarted,
  onVerifyResult,
  recordMyCommit,
  recordPeerCommit,
  recordPeerReveal,
} from '../onlineSync';

const H1 = '1'.repeat(64);
const H2 = '2'.repeat(64);

function match() {
  return createMatchState({ mode: 'online', visibility: 'hidden', matchId: 'm-1' });
}

describe('onlineSync (host = p1)', () => {
  it('sends our reveal only once both commits exist, exactly once', () => {
    const m = match();
    let s = recordMyCommit(initialOnlineSync(), { round: 1, pourUnits: 120, salt: 'aa', hash: H1 });
    let step = nextOnlineActions(s, m, 'p1');
    expect(step.reveal).toBeUndefined();

    s = recordPeerCommit(step.state, m, 'p1', { matchId: 'm-1', round: 1, role: 'p2', hash: H2 }).state;
    step = nextOnlineActions(s, m, 'p1');
    expect(step.reveal).toEqual({ round: 1, pourUnits: 120, salt: 'aa', remainingUnits: 6000 - 120 });
    expect(nextOnlineActions(step.state, m, 'p1').reveal).toBeUndefined();
  });

  it('rejects a conflicting re-commit and commits claiming our own role', () => {
    const m = match();
    let s = recordPeerCommit(initialOnlineSync(), m, 'p1', { matchId: 'm-1', round: 1, role: 'p2', hash: H1 }).state;
    const again = recordPeerCommit(s, m, 'p1', { matchId: 'm-1', round: 1, role: 'p2', hash: H2 });
    expect(again.accepted).toBe(false);
    expect(again.state.peerCommit?.hash).toBe(H1);

    const dup = recordPeerCommit(s, m, 'p1', { matchId: 'm-1', round: 1, role: 'p2', hash: H1 });
    expect(dup.accepted).toBe(true);

    s = initialOnlineSync();
    expect(recordPeerCommit(s, m, 'p1', { matchId: 'm-1', round: 1, role: 'p1', hash: H1 }).accepted).toBe(false);
    expect(recordPeerCommit(s, m, 'p1', { matchId: 'other', round: 1, role: 'p2', hash: H1 }).accepted).toBe(false);
    expect(recordPeerCommit(s, m, 'p1', { matchId: 'm-1', round: 5, role: 'p2', hash: H1 }).accepted).toBe(false);
  });

  it('verifies once, resolves with both pours, and ignores a second verify', () => {
    const m = match();
    let s = recordMyCommit(initialOnlineSync(), { round: 1, pourUnits: 120, salt: 'aa', hash: H1 });
    s = recordPeerCommit(s, m, 'p1', { matchId: 'm-1', round: 1, role: 'p2', hash: H2 }).state;
    s = recordPeerReveal(s, m, 'p1', { matchId: 'm-1', round: 1, role: 'p2', pourUnits: 90, salt: 'bb' });

    const step = nextOnlineActions(s, m, 'p1');
    expect(step.verify).toMatchObject({ round: 1, pourUnits: 90, salt: 'bb', expectedHash: H2 });
    // A concurrent call must not start a second verification.
    expect(nextOnlineActions(step.state, m, 'p1').verify).toBeUndefined();

    const done = onVerifyResult(step.state, m, 'p1', 1, true);
    expect(done.resolve).toEqual({ p1Pour: 120, p2Pour: 90 });
    expect(nextOnlineActions(done.state, m, 'p1').verify).toBeUndefined();
  });

  it('a failed verification drops the reveal and reports failure', () => {
    const m = match();
    let s = recordMyCommit(initialOnlineSync(), { round: 1, pourUnits: 1, salt: 'aa', hash: H1 });
    s = recordPeerCommit(s, m, 'p1', { matchId: 'm-1', round: 1, role: 'p2', hash: H2 }).state;
    s = recordPeerReveal(s, m, 'p1', { matchId: 'm-1', round: 1, role: 'p2', pourUnits: 9, salt: 'bb' });
    const step = nextOnlineActions(s, m, 'p1');
    const res = onVerifyResult(step.state, m, 'p1', 1, false);
    expect(res.failed).toBe(true);
    expect(res.resolve).toBeUndefined();
    expect(res.state.peerReveal).toBeUndefined();
  });

  it('keeps an early peer commit for the round we are entering', () => {
    const m1 = match();
    const m2 = resolveRound(m1, 10, 20).nextState; // now round 2
    let s = recordPeerCommit(initialOnlineSync(), m1, 'p1', {
      matchId: 'm-1', round: 2, role: 'p2', hash: H1,
    }).state;
    s = onRoundStarted(s, m2);
    expect(s.peerCommit?.round).toBe(2);

    // ...but a stale commit from an older round is dropped.
    const m3 = resolveRound(m2, 10, 20).nextState;
    expect(onRoundStarted(s, m3).peerCommit).toBeUndefined();
  });
});
