/**
 * Commit-reveal bookkeeping rules shared by 1v1 online and Party mode.
 *
 * A commit is binding: once a player's hash for a round is recorded, a
 * different hash for that same round must never replace it. Otherwise a
 * player could wait to see an opponent's reveal, re-commit to a better pour,
 * and reveal that instead.
 */

export type CommitDecision =
  /** No prior commit for this round — record it. */
  | 'accept'
  /** Same hash already recorded (a retransmit) — nothing to do. */
  | 'duplicate'
  /** Conflicting re-commit or commit after reveals were requested — drop it. */
  | 'reject';

export function decideCommit(params: {
  existingHash: string | undefined;
  incomingHash: string;
  /** True once reveals have been requested/sent for this round. */
  revealsLocked: boolean;
}): CommitDecision {
  const { existingHash, incomingHash, revealsLocked } = params;
  if (existingHash !== undefined) {
    return existingHash === incomingHash ? 'duplicate' : 'reject';
  }
  return revealsLocked ? 'reject' : 'accept';
}

/** Whether a 1v1 message claiming `claimedRole` really comes from the peer slot. */
export function isPeerRole(
  mySlot: 'p1' | 'p2',
  claimedRole: unknown,
): boolean {
  const peerSlot = mySlot === 'p1' ? 'p2' : 'p1';
  return claimedRole === peerSlot;
}
