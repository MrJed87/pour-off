import { describe, expect, it } from 'vitest';
import { createPartyMatchState } from '../partyRules';
import {
  initialPartySync,
  partyLockedIds,
  planRevealRequest,
  recordPartyCommit,
  recordVerifiedReveal,
  takeResolvablePours,
} from '../partySync';
import { FLAVOR_LIST } from '../types';
import type { PartyPlayer } from '../partyTypes';
import type { PartyRoundSync } from '../partySync';

const H = (n: number) => String(n).repeat(64).slice(0, 64);

function pm() {
  const players: PartyPlayer[] = [
    { id: 'host', name: 'H', flavor: FLAVOR_LIST[0].id, isHost: true, isBot: false, connected: true },
    { id: 'g1', name: 'A', flavor: FLAVOR_LIST[1].id, isHost: false, isBot: false, connected: true },
    { id: 'bot', name: 'B', flavor: FLAVOR_LIST[2].id, isHost: false, isBot: true, connected: true },
  ];
  return createPartyMatchState({
    roomCode: 'ABCDE',
    players,
    settings: { format: 'race', visibility: 'hidden', roundTimerSec: 30 },
  });
}

describe('partySync (host)', () => {
  it('waits for every human before requesting reveals, then resolves with bot pours', () => {
    const m = pm();
    let s: PartyRoundSync = { ...initialPartySync(), myCommit: { round: 1, pourUnits: 50, salt: 'aa', hash: H(1) } };
    s = recordPartyCommit(s, m, 'host', H(1)).state;
    expect(partyLockedIds(s, m)).toEqual(['bot', 'host']);
    expect(planRevealRequest(s, m, 'host', false).lockedIds).toBeUndefined();

    s = recordPartyCommit(s, m, 'g1', H(2)).state;
    const plan = planRevealRequest(s, m, 'host', false);
    expect(plan.lockedIds).toEqual(['bot', 'host', 'g1']);
    s = plan.state;
    expect(s.revealsByPlayer.host).toBe(50); // host's own pour filled in

    expect(takeResolvablePours(s, m, () => 7).poursById).toBeUndefined();
    s = recordVerifiedReveal(s, 'g1', 80);
    const taken = takeResolvablePours(s, m, () => 7);
    expect(taken.poursById).toEqual({ host: 50, g1: 80, bot: 7 });
    // Resolves only once.
    expect(takeResolvablePours(taken.state, m, () => 7).poursById).toBeUndefined();
  });

  it('rejects re-commits and commits after reveals were requested', () => {
    const m = pm();
    let s = recordPartyCommit(initialPartySync(), m, 'host', H(1)).state;
    expect(recordPartyCommit(s, m, 'host', H(2)).accepted).toBe(false);

    s = planRevealRequest(s, m, 'host', true).state; // forced: g1 not committed
    expect(s.expectedRevealIds).toEqual(['host']);
    expect(recordPartyCommit(s, m, 'g1', H(3)).accepted).toBe(false);
    // A reveal from someone who wasn't expected is ignored.
    expect(recordVerifiedReveal(s, 'g1', 999).revealsByPlayer.g1).toBeUndefined();
  });

  it('a forced reveal counts missing humans as 0 mL', () => {
    const m = pm();
    let s: PartyRoundSync = { ...initialPartySync(), myCommit: { round: 1, pourUnits: 40, salt: 'aa', hash: H(1) } };
    s = recordPartyCommit(s, m, 'host', H(1)).state;
    s = planRevealRequest(s, m, 'host', true).state;
    expect(takeResolvablePours(s, m, () => 5).poursById).toEqual({ host: 40, g1: 0, bot: 5 });
  });

  it('resolves on the reveal deadline with missing reveals as 0 mL', () => {
    const m = pm();
    let s: PartyRoundSync = initialPartySync();
    s = recordPartyCommit(s, m, 'host', H(1)).state;
    s = recordPartyCommit(s, m, 'g1', H(2)).state;
    s = planRevealRequest(s, m, 'host', false).state;
    s = recordVerifiedReveal(s, 'host', 40);

    expect(takeResolvablePours(s, m, () => 7).poursById).toBeUndefined();
    const forced = takeResolvablePours(s, m, () => 7, true);
    expect(forced.poursById).toEqual({ host: 40, g1: 0, bot: 7 });
    expect(forced.missingIds).toEqual(['g1']);
    // Only resolves once.
    expect(takeResolvablePours(forced.state, m, () => 7, true).poursById).toBeUndefined();
  });
});

