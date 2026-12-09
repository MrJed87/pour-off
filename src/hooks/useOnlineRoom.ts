import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BottleVisibility,
  FlavorId,
  GameMode,
  MatchState,
  PlayerSlot,
  TransportStatus,
} from '../engine/types';
import { createMatchState } from '../engine/rules';
import { computeCommitHash, generateSalt, verifyReveal } from '../engine/commitReveal';
import {
  NEEDS_SECURE_CONTEXT_MESSAGE,
  loadIdentity,
  readHostPinFromUrl,
  writeHostPinToUrl,
  type Identity,
} from '../engine/envelopeCrypto';
import {
  OnlineRoomClient,
  normalizeRoomCode,
  type RoomWirePayload,
} from '../engine/network';
import {
  hasPeerCommitForRound,
  initialOnlineSync,
  nextOnlineActions,
  onMatchStarted,
  onRoundStarted,
  onVerifyResult,
  recordMyCommit,
  recordPeerCommit,
  recordPeerReveal,
  type OnlineSyncState,
} from '../engine/onlineSync';

export type OnlineRole = 'host' | 'guest';

export interface OnlineRoomDeps {
  /** The current match, read at message time. */
  matchRef: { current: MatchState | null };
  visibility: BottleVisibility;
  p1Flavor: FlavorId;
  p2Flavor: FlavorId;
  setVisibility: (v: BottleVisibility) => void;
  setP1Flavor: (f: FlavorId) => void;
  setP2Flavor: (f: FlavorId) => void;
  setMode: (m: GameMode) => void;
  setSummaryOpen: (open: boolean) => void;
  /** Enter a round in the shared match UI. */
  startRoundUI: (m: MatchState, role: OnlineRole) => void;
  /** Resolve a round with both pours and show the reveal. */
  triggerReveal: (m: MatchState, p1Pour: number, p2Pour: number) => void;
}

const slotFor = (role: OnlineRole): PlayerSlot => (role === 'host' ? 'p1' : 'p2');
const PING_INTERVAL_MS = 5000;
const STALE_AFTER_MS = 20000;
const roundKey = (m: MatchState) => `${m.matchId}:${m.roundNumber}`;

/**
 * 1v1 online play over a RoomTransport: lobby handshake with one seated
 * peer, commit-reveal rounds, next-round and rematch readiness.
 */
export function useOnlineRoom(deps: OnlineRoomDeps) {
  const depsRef = useRef(deps);
  depsRef.current = deps;

  const [onlineRole, setOnlineRole] = useState<OnlineRole | null>(null);
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [transportStatus, setTransportStatus] = useState<TransportStatus>('idle');
  const [peerConnected, setPeerConnected] = useState(false);
  const [opponentLocked, setOpponentLocked] = useState(false);
  const [waitingNextOnline, setWaitingNextOnline] = useState(false);
  const [waitingRematchOnline, setWaitingRematchOnline] = useState(false);
  const [onlineError, setOnlineError] = useState<string | null>(null);
  /** The opponent's reveal failed verification; the match can't continue. */
  const [revealFailed, setRevealFailed] = useState(false);
  /** Seated peer has been silent for STALE_AFTER_MS. */
  const [peerStale, setPeerStale] = useState(false);
  const peerLastHeardRef = useRef(0);
  /** Round currently in play (guards against restarting it on re-delivery). */
  const activeRoundRef = useRef<string | null>(null);

  const roomClientRef = useRef<OnlineRoomClient | null>(null);
  /** senderId of the one peer we accept 1v1 messages from (host<->guest). */
  const onlinePeerIdRef = useRef<string | null>(null);
  /** Guest: host id from the invite link's #h= pin, if any. */
  const hostPinRef = useRef<string | null>(null);
  /** Bumped on every connect/leave so a late identity load is ignored. */
  const connectGenRef = useRef(0);
  const syncRef = useRef<OnlineSyncState>(initialOnlineSync());
  const onlineRoleRef = useRef(onlineRole);
  onlineRoleRef.current = onlineRole;
  // Latest flavors, readable from message handlers without re-subscribing.
  const flavorsRef = useRef({ p1: deps.p1Flavor, p2: deps.p2Flavor });
  flavorsRef.current = { p1: deps.p1Flavor, p2: deps.p2Flavor };

  const sendHostRoomState = useCallback(
    (started: boolean, currentMatch?: MatchState) => {
      const client = roomClientRef.current;
      if (!client || onlineRoleRef.current !== 'host') return;
      client.send({
        type: 'ROOM_STATE',
        matchId: currentMatch?.matchId ?? 'lobby',
        visibility: depsRef.current.visibility,
        p1Flavor: flavorsRef.current.p1,
        p2Flavor: flavorsRef.current.p2,
        p1Name: 'Host',
        p2Name: 'Guest',
        guestConnected: true,
        started,
        matchState: currentMatch,
        guestId: onlinePeerIdRef.current ?? '',
      });
    },
    [],
  );

  /** Run whatever the protocol says is due: send reveal, verify, resolve. */
  const advanceRound = useCallback(async () => {
    const m = depsRef.current.matchRef.current;
    const client = roomClientRef.current;
    const role = onlineRoleRef.current;
    if (!m || !client || !role) return;
    const mySlot = slotFor(role);

    const next = nextOnlineActions(syncRef.current, m, mySlot);
    syncRef.current = next.state;
    if (next.reveal) {
      client.sendSticky('reveal', {
        type: 'REVEAL',
        matchId: m.matchId,
        role: mySlot,
        ...next.reveal,
      });
    }
    if (!next.verify) return;

    const ok = await verifyReveal({
      roomCode: client.roomCode,
      matchId: m.matchId,
      role: mySlot === 'p1' ? 'p2' : 'p1',
      ...next.verify,
    });
    const current = depsRef.current.matchRef.current;
    if (current !== m) return; // state moved on while hashing
    const result = onVerifyResult(syncRef.current, m, mySlot, next.verify.round, ok);
    syncRef.current = result.state;
    if (result.failed) {
      setRevealFailed(true);
      return;
    }
    if (result.resolve) {
      depsRef.current.triggerReveal(m, result.resolve.p1Pour, result.resolve.p2Pour);
    }
  }, []);

  /** App calls this whenever a 1v1 round begins (any mode). */
  const onOnlineRoundStarted = useCallback((nextMatch: MatchState) => {
    syncRef.current = onRoundStarted(syncRef.current, nextMatch);
    activeRoundRef.current = roundKey(nextMatch);
    // Entering a new round means the peer already has our previous
    // commit and reveal (they couldn't have resolved otherwise).
    roomClientRef.current?.clearSticky('commit');
    roomClientRef.current?.clearSticky('reveal');
    setWaitingNextOnline(false);
    setOpponentLocked(hasPeerCommitForRound(syncRef.current, nextMatch));
  }, []);

  const beginNewMatch = useCallback(() => {
    syncRef.current = onMatchStarted();
    setRevealFailed(false);
    const client = roomClientRef.current;
    client?.clearSticky('nextReady');
    client?.clearSticky('rematch');
    setWaitingRematchOnline(false);
    depsRef.current.setSummaryOpen(false);
  }, []);

  const connectOnlineRoom = useCallback(
    (code: string, role: OnlineRole) => {
      roomClientRef.current?.destroy();
      const clean = normalizeRoomCode(code);
      setRoomCode(clean);
      setOnlineRole(role);
      onlineRoleRef.current = role;
      setPeerConnected(false);
      setOnlineError(null);
      onlinePeerIdRef.current = null;
      syncRef.current = initialOnlineSync();
      activeRoundRef.current = null;
      setRevealFailed(false);
      setPeerStale(false);
      setTransportStatus('connecting');
      depsRef.current.setMode('online');

      // Only trust a pin that came with a link to this same room.
      const urlRoom = new URLSearchParams(window.location.search).get('room');
      hostPinRef.current =
        role === 'guest' && urlRoom && normalizeRoomCode(urlRoom) === clean
          ? readHostPinFromUrl()
          : null;

      try {
        const u = new URL(window.location.href);
        u.searchParams.set('room', clean);
        u.hash = hostPinRef.current ? `h=${hostPinRef.current}` : '';
        window.history.replaceState({}, '', u.toString());
      } catch {
        // ignore history error
      }

      const gen = ++connectGenRef.current;
      void loadIdentity().then(
        (identity) => {
          if (gen === connectGenRef.current) startClient(identity);
        },
        () => {
          if (gen !== connectGenRef.current) return;
          setOnlineError(NEEDS_SECURE_CONTEXT_MESSAGE);
          setTransportStatus('error');
        },
      );

      function startClient(identity: Identity) {
        if (role === 'host') writeHostPinToUrl(identity.senderId);
        const client = new OnlineRoomClient(clean, identity, {
          onStatusChange: (status) => setTransportStatus(status),
          onMessage: (payload: RoomWirePayload, senderId: string) => {
            const d = depsRef.current;
            // ---- Sender binding: one seated peer per room ----
            if (role === 'host') {
              if (payload.type === 'JOIN_REQ') {
                if (onlinePeerIdRef.current === null) {
                  onlinePeerIdRef.current = senderId;
                } else if (onlinePeerIdRef.current !== senderId) {
                  client.send({
                    type: 'ROOM_FULL',
                    targetId: senderId,
                    reason: 'This room already has two players.',
                  });
                  return;
                }
              } else if (senderId !== onlinePeerIdRef.current) {
                return;
              }
              if (
                payload.type === 'ROOM_STATE' ||
                payload.type === 'START_MATCH' ||
                payload.type === 'ROOM_FULL'
              ) {
                return;
              }
            } else {
              const pin = hostPinRef.current;
              if (pin && senderId !== pin) return; // not the host our link names
              if (payload.type === 'ROOM_FULL') {
                if (payload.targetId === client.senderId && !onlinePeerIdRef.current) {
                  setOnlineError(payload.reason);
                }
                return;
              }
              if (payload.type === 'ROOM_STATE') {
                if (payload.guestId && payload.guestId !== client.senderId) return;
                if (onlinePeerIdRef.current === null) {
                  onlinePeerIdRef.current = senderId;
                  setOnlineError(null);
                }
              }
              if (senderId !== onlinePeerIdRef.current) return;
              if (payload.type === 'JOIN_REQ' || payload.type === 'GUEST_PROFILE') return;
            }

            peerLastHeardRef.current = Date.now();
            setPeerStale(false);
            const m = d.matchRef.current;
            const mySlot = slotFor(role);

            switch (payload.type) {
              case 'PING':
                return;
              case 'JOIN_REQ':
              case 'GUEST_PROFILE': {
                if (payload.type === 'JOIN_REQ') setPeerConnected(true);
                if (payload.guestFlavor !== flavorsRef.current.p1) {
                  d.setP2Flavor(payload.guestFlavor);
                  flavorsRef.current = { ...flavorsRef.current, p2: payload.guestFlavor };
                }
                if (payload.type === 'JOIN_REQ') {
                  sendHostRoomState(Boolean(m), m ?? undefined);
                } else if (!m) {
                  sendHostRoomState(false);
                }
                return;
              }
              case 'ROOM_STATE': {
                setPeerConnected(true);
                d.setVisibility(payload.visibility);
                d.setP1Flavor(payload.p1Flavor);
                d.setP2Flavor(payload.p2Flavor);
                if (payload.started && payload.matchState && !m) {
                  d.startRoundUI(payload.matchState, 'guest');
                }
                return;
              }
              case 'START_MATCH': {
                if (m?.matchId === payload.matchState.matchId) return;
                beginNewMatch();
                d.startRoundUI(payload.matchState, 'guest');
                return;
              }
              case 'COMMIT': {
                if (!m) return;
                const res = recordPeerCommit(syncRef.current, m, mySlot, payload);
                if (!res.accepted) return;
                syncRef.current = res.state;
                // Host's match-start message and our ready signal have clearly arrived.
                client.clearSticky('start');
                if (payload.round === m.roundNumber) {
                  setOpponentLocked(true);
                  client.clearSticky('nextReady');
                }
                void advanceRound();
                return;
              }
              case 'REVEAL': {
                if (!m) return;
                syncRef.current = recordPeerReveal(syncRef.current, m, mySlot, payload);
                void advanceRound();
                return;
              }
              case 'NEXT_READY': {
                if (!m || payload.matchId !== m.matchId) return;
                syncRef.current = { ...syncRef.current, peerNextReadyRound: payload.round };
                if (
                  activeRoundRef.current === roundKey(m) &&
                  m.roundNumber > payload.round
                ) {
                  // We already moved on (e.g. rejoined into the next round), so
                  // the peer is waiting on a ready signal we never sent.
                  client.send({
                    type: 'NEXT_READY',
                    matchId: m.matchId,
                    round: payload.round,
                    role: mySlot,
                  });
                  return;
                }
                if (
                  syncRef.current.myNextReadyRound === payload.round &&
                  activeRoundRef.current !== roundKey(m)
                ) {
                  d.startRoundUI(m, role);
                }
                return;
              }
              case 'REMATCH_READY': {
                syncRef.current = { ...syncRef.current, peerRematchReady: true };
                if (payload.nextMatchState && role === 'guest') {
                  if (m?.matchId === payload.nextMatchState.matchId) return;
                  beginNewMatch();
                  d.startRoundUI(payload.nextMatchState, 'guest');
                } else if (role === 'host' && syncRef.current.myRematchReady && m) {
                  const nextM = createMatchState({
                    mode: 'online',
                    visibility: m.visibility,
                    p1Flavor: m.p1Flavor,
                    p2Flavor: m.p2Flavor,
                    p1Name: 'Host',
                    p2Name: 'Guest',
                  });
                  beginNewMatch();
                  client.sendSticky('start', {
                    type: 'REMATCH_READY',
                    role: 'p1',
                    nextMatchState: nextM,
                  });
                  d.startRoundUI(nextM, 'host');
                }
                return;
              }
              case 'LEAVE': {
                setPeerConnected(false);
                if (role === 'host' && !m) {
                  // Free the seat so someone else can join the lobby.
                  onlinePeerIdRef.current = null;
                }
                return;
              }
              default:
                return;
            }
          },
        });

        roomClientRef.current = client;
      }
    },
    [advanceRound, beginNewMatch, sendHostRoomState],
  );

  // Guest: keep asking to join until the host answers.
  useEffect(() => {
    if (onlineRole !== 'guest' || !roomCode || peerConnected || onlineError) return;
    const sendJoin = () => {
      roomClientRef.current?.send({
        type: 'JOIN_REQ',
        guestName: 'Guest',
        guestFlavor: flavorsRef.current.p2,
      });
    };
    sendJoin();
    const id = window.setInterval(sendJoin, 1200);
    return () => window.clearInterval(id);
  }, [onlineRole, roomCode, peerConnected, onlineError, transportStatus]);

  // Host: push lobby setting changes to the guest.
  const { visibility, p1Flavor, p2Flavor } = deps;
  const inMatch = deps.matchRef.current !== null;
  useEffect(() => {
    if (onlineRole === 'host' && peerConnected && !inMatch) {
      sendHostRoomState(false);
    }
  }, [onlineRole, peerConnected, inMatch, visibility, p1Flavor, p2Flavor, sendHostRoomState]);

  const handleGuestFlavorChange = useCallback((f: FlavorId) => {
    depsRef.current.setP2Flavor(f);
    flavorsRef.current = { ...flavorsRef.current, p2: f };
    if (onlineRoleRef.current === 'guest' && roomClientRef.current) {
      roomClientRef.current.send({ type: 'GUEST_PROFILE', guestName: 'Guest', guestFlavor: f });
    }
  }, []);

  /** Leave quietly (no UI reset) — used when switching to Party mode. */
  const destroyOnlineClient = useCallback(() => {
    connectGenRef.current++;
    roomClientRef.current?.destroy();
    roomClientRef.current = null;
  }, []);

  const handleLeaveRoom = useCallback(() => {
    connectGenRef.current++;
    const role = onlineRoleRef.current;
    if (roomClientRef.current && role) {
      roomClientRef.current.send({ type: 'LEAVE', role: slotFor(role) });
      roomClientRef.current.destroy();
      roomClientRef.current = null;
    }
    setRoomCode(null);
    setOnlineRole(null);
    onlineRoleRef.current = null;
    setPeerConnected(false);
    setOnlineError(null);
    setRevealFailed(false);
    setPeerStale(false);
    onlinePeerIdRef.current = null;
    activeRoundRef.current = null;
    setTransportStatus('idle');
    try {
      const u = new URL(window.location.href);
      u.searchParams.delete('room');
      window.history.replaceState({}, '', u.toString());
    } catch {
      // ignore
    }
  }, []);

  const handleStartOnlineMatch = useCallback(() => {
    const client = roomClientRef.current;
    if (onlineRoleRef.current !== 'host' || !peerConnected || !client) return;
    const d = depsRef.current;
    const m = createMatchState({
      mode: 'online',
      visibility: d.visibility,
      p1Flavor: flavorsRef.current.p1,
      p2Flavor: flavorsRef.current.p2,
      p1Name: 'Host',
      p2Name: 'Guest',
    });
    beginNewMatch();
    client.sendSticky('start', { type: 'START_MATCH', matchState: m });
    d.startRoundUI(m, 'host');
  }, [beginNewMatch, peerConnected]);

  /** Commit our pour for the current round (hash only goes on the wire). */
  const lockInOnline = useCallback(
    async (m: MatchState, poured: number): Promise<void> => {
      const client = roomClientRef.current;
      const role = onlineRoleRef.current;
      if (!client || !role) return;
      const mySlot = slotFor(role);
      const salt = generateSalt();
      const hash = await computeCommitHash({
        roomCode: client.roomCode,
        matchId: m.matchId,
        round: m.roundNumber,
        role: mySlot,
        pourUnits: poured,
        salt,
      });
      if (depsRef.current.matchRef.current !== m) return;
      syncRef.current = recordMyCommit(syncRef.current, {
        round: m.roundNumber,
        pourUnits: poured,
        salt,
        hash,
      });
      client.sendSticky('commit', {
        type: 'COMMIT',
        matchId: m.matchId,
        round: m.roundNumber,
        role: mySlot,
        hash,
      });
      await advanceRound();
    },
    [advanceRound],
  );

  /** Mark ourselves ready for the next round; starts it once both are. */
  const nextRoundOnline = useCallback((m: MatchState, completedRound: number) => {
    const client = roomClientRef.current;
    const role = onlineRoleRef.current;
    if (!client || !role) return;
    syncRef.current = { ...syncRef.current, myNextReadyRound: completedRound };
    client.sendSticky('nextReady', {
      type: 'NEXT_READY',
      matchId: m.matchId,
      round: completedRound,
      role: slotFor(role),
    });
    if (syncRef.current.peerNextReadyRound === completedRound) {
      depsRef.current.startRoundUI(m, role);
    } else {
      setWaitingNextOnline(true);
    }
  }, []);

  const rematchOnline = useCallback(
    (m: MatchState) => {
      const client = roomClientRef.current;
      const role = onlineRoleRef.current;
      if (!client || !role) return;
      syncRef.current = { ...syncRef.current, myRematchReady: true };
      if (role === 'host' && syncRef.current.peerRematchReady) {
        const nextM = createMatchState({
          mode: 'online',
          visibility: m.visibility,
          p1Flavor: m.p1Flavor,
          p2Flavor: m.p2Flavor,
          p1Name: m.p1Name,
          p2Name: m.p2Name,
        });
        beginNewMatch();
        client.sendSticky('start', { type: 'REMATCH_READY', role: 'p1', nextMatchState: nextM });
        depsRef.current.startRoundUI(nextM, 'host');
      } else {
        setWaitingRematchOnline(true);
        client.sendSticky('rematch', { type: 'REMATCH_READY', role: slotFor(role) });
      }
    },
    [beginNewMatch],
  );

  // Heartbeat: ping the seated peer and flag them if they go silent.
  useEffect(() => {
    if (!roomCode || !onlineRole || !peerConnected) return;
    peerLastHeardRef.current = Date.now();
    const id = window.setInterval(() => {
      const role = onlineRoleRef.current;
      if (!role || !roomClientRef.current) return;
      roomClientRef.current.send({ type: 'PING', role: slotFor(role) });
      setPeerStale(Date.now() - peerLastHeardRef.current > STALE_AFTER_MS);
    }, PING_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [roomCode, onlineRole, peerConnected]);

  // Tear down on unmount.
  useEffect(() => () => roomClientRef.current?.destroy(), []);

  return {
    onlineRole,
    onlineRoleRef,
    roomCode,
    transportStatus,
    peerConnected,
    opponentLocked,
    waitingNextOnline,
    waitingRematchOnline,
    onlineError,
    revealFailed,
    peerStale,
    connectOnlineRoom,
    handleLeaveRoom,
    destroyOnlineClient,
    handleStartOnlineMatch,
    handleGuestFlavorChange,
    onOnlineRoundStarted,
    lockInOnline,
    nextRoundOnline,
    rematchOnline,
  };
}
