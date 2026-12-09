import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FLAVORS,
  type AIDifficulty,
  type BottleVisibility,
  type FlavorId,
  type GameMode,
  type MatchState,
  type PlayerSlot,
  type RoundRecord,
  type TransportStatus,
} from './engine/types';
import {
  BOTTLE_CAPACITY_TENTHS,
  GLASS_CAPACITY_TENTHS,
  createMatchState,
  formatMl,
  getLocalFirstPourer,
  getMaxPourTenths,
  getMinPourTenths,
  isAntiStallActive,
  isSuddenDeath,
  resolveRound,
} from './engine/rules';
import { decideAIPour } from './engine/ai';
import {
  computeCommitHash,
  generateSalt,
  verifyReveal,
} from './engine/commitReveal';
import {
  OnlineRoomClient,
  generateRoomCode,
  normalizeRoomCode,
  readRoomCodeFromUrl,
  type RoomWirePayload,
} from './engine/network';
import { soundEngine } from './engine/audio';
import { LobbyScreen } from './components/LobbyScreen';
import { HUD } from './components/HUD';
import { TableCanvas, type StageViewMode } from './components/TableCanvas';
import { ActionBar } from './components/ActionBar';
import { PassOverlay } from './components/PassOverlay';
import { RulesDialog } from './components/RulesDialog';
import { MatchSummaryModal } from './components/MatchSummaryModal';

const POUR_RATE_TENTHS_PER_SEC = 980; // ~98 mL/s full glug stream
const DRIP_AMOUNT_TENTHS = 25; // 2.5 mL precision drip

export function App() {
  // Setup preferences
  const [mode, setMode] = useState<GameMode>('ai');
  const [visibility, setVisibility] = useState<BottleVisibility>('hidden');
  const [aiDifficulty, setAiDifficulty] = useState<AIDifficulty>('tactician');
  const [p1Flavor, setP1Flavor] = useState<FlavorId>('glacier');
  const [p2Flavor, setP2Flavor] = useState<FlavorId>('punch');
  const [muted, setMuted] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);

  // Match state
  const [match, setMatch] = useState<MatchState | null>(null);
  const [viewMode, setViewMode] = useState<StageViewMode>('pouring');
  const [activeSlot, setActiveSlot] = useState<PlayerSlot>('p1');
  const [passCurtainSlot, setPassCurtainSlot] = useState<PlayerSlot | null>(null);
  const [summaryOpen, setSummaryOpen] = useState(false);

  // Live pouring state for active player
  const [glassTenths, setGlassTenths] = useState(0);
  const [bottleTenths, setBottleTenths] = useState(BOTTLE_CAPACITY_TENTHS);
  const [isPouring, setIsPouring] = useState(false);
  const [flowIntensity, setFlowIntensity] = useState(0);
  const [dripPulseCount, setDripPulseCount] = useState(0);

  // Reveal state
  const [revealRecord, setRevealRecord] = useState<RoundRecord | null>(null);
  const [revealSettled, setRevealSettled] = useState(false);

  // Local pass-and-play stored first pour
  const localFirstPourRef = useRef<{ slot: PlayerSlot; amount: number } | null>(
    null,
  );

  // Online multiplayer state
  const [onlineRole, setOnlineRole] = useState<'host' | 'guest' | null>(null);
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [transportStatus, setTransportStatus] =
    useState<TransportStatus>('idle');
  const [peerConnected, setPeerConnected] = useState(false);
  const [opponentLocked, setOpponentLocked] = useState(false);
  const [waitingNextOnline, setWaitingNextOnline] = useState(false);
  const [waitingRematchOnline, setWaitingRematchOnline] = useState(false);

  const roomClientRef = useRef<OnlineRoomClient | null>(null);
  const onlineCommitRef = useRef<{
    myCommit?: { round: number; pourUnits: number; salt: string; hash: string };
    peerCommit?: { round: number; role: PlayerSlot; hash: string };
    peerReveal?: { round: number; role: PlayerSlot; pourUnits: number; salt: string };
    revealedSentForRound: number;
    resolvedRound: number;
    myNextReadyRound: number;
    peerNextReadyRound: number;
    myRematchReady: boolean;
    peerRematchReady: boolean;
  }>({
    revealedSentForRound: -1,
    resolvedRound: -1,
    myNextReadyRound: -1,
    peerNextReadyRound: -1,
    myRematchReady: false,
    peerRematchReady: false,
  });

  // Mutable refs for 60fps pour physics loop
  const isPouringRef = useRef(false);
  const startRoundBottleRef = useRef(BOTTLE_CAPACITY_TENTHS);
  const maxGlassForTurnRef = useRef(GLASS_CAPACITY_TENTHS);
  const glassRef = useRef(0);
  const bottleRef = useRef(BOTTLE_CAPACITY_TENTHS);
  const flowRef = useRef(0);
  const dumpingAllRef = useRef(false);
  const matchRef = useRef<MatchState | null>(null);
  matchRef.current = match;

  const onlineRoleRef = useRef(onlineRole);
  onlineRoleRef.current = onlineRole;
  const visibilityRef = useRef(visibility);
  visibilityRef.current = visibility;
  const p1FlavorRef = useRef(p1Flavor);
  p1FlavorRef.current = p1Flavor;
  const p2FlavorRef = useRef(p2Flavor);
  p2FlavorRef.current = p2Flavor;

  const localSlot: PlayerSlot =
    match?.mode === 'online' && onlineRole === 'guest' ? 'p2' : 'p1';

  const resetPourBuffer = useCallback((rem: number, suddenDeath = false) => {
    isPouringRef.current = false;
    dumpingAllRef.current = false;
    flowRef.current = 0;
    startRoundBottleRef.current = rem;
    maxGlassForTurnRef.current = suddenDeath
      ? rem
      : Math.min(rem, GLASS_CAPACITY_TENTHS);
    glassRef.current = 0;
    bottleRef.current = rem;
    setIsPouring(false);
    setFlowIntensity(0);
    setGlassTenths(0);
    setBottleTenths(rem);
    soundEngine.stopPour();
  }, []);

  const startRoundUI = useCallback(
    (nextMatch: MatchState, roleOverride?: 'host' | 'guest' | null) => {
      setMatch(nextMatch);
      setRevealRecord(null);
      setRevealSettled(false);
      setOpponentLocked(false);
      setWaitingNextOnline(false);
      localFirstPourRef.current = null;
      onlineCommitRef.current.myCommit = undefined;
      onlineCommitRef.current.peerCommit = undefined;
      onlineCommitRef.current.peerReveal = undefined;
      onlineCommitRef.current.revealedSentForRound = -1;

      const suddenDeath = isSuddenDeath(nextMatch);
      if (suddenDeath) {
        soundEngine.playRoundResult('sudden_death');
      }

      if (nextMatch.mode === 'local') {
        const first = getLocalFirstPourer(nextMatch);
        setActiveSlot(first);
        resetPourBuffer(nextMatch.remaining[first], suddenDeath);
        setPassCurtainSlot(first);
        setViewMode('pouring');
      } else {
        const r = roleOverride ?? onlineRoleRef.current;
        const slot: PlayerSlot =
          nextMatch.mode === 'online' && r === 'guest' ? 'p2' : 'p1';
        setActiveSlot(slot);
        resetPourBuffer(nextMatch.remaining[slot], suddenDeath);
        setPassCurtainSlot(null);
        setViewMode('pouring');
      }
    },
    [resetPourBuffer],
  );

  // 60fps tactile pouring loop with inertia tail
  useEffect(() => {
    let raf = 0;
    let last = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;

      const activeDump = dumpingAllRef.current;
      const pouring = isPouringRef.current || activeDump;
      const maxAllowed = activeDump
        ? startRoundBottleRef.current
        : maxGlassForTurnRef.current;
      const roomLeft = Math.max(0, maxAllowed - glassRef.current);

      if (pouring && bottleRef.current > 0 && roomLeft > 0) {
        // Ramp flow smoothly up to 1.0 (faster when dumping all in 4-4)
        const ramp = activeDump ? 9.0 : 4.5;
        flowRef.current = Math.min(1, flowRef.current + dt * ramp);
      } else {
        // Brief inertial stream tail as bottle tilts back upright (~140ms)
        flowRef.current = Math.max(0, flowRef.current - dt * 7.5);
      }

      if (flowRef.current > 0.02 && bottleRef.current > 0 && roomLeft > 0) {
        const speedMult = activeDump ? 2.4 : 1.0;
        const glugMod = 1 + Math.sin(now * 0.024) * 0.12;
        const delta = Math.min(
          roomLeft,
          bottleRef.current,
          POUR_RATE_TENTHS_PER_SEC * speedMult * flowRef.current * glugMod * dt,
        );
        glassRef.current = Math.min(maxAllowed, glassRef.current + delta);
        bottleRef.current = Math.max(0, startRoundBottleRef.current - glassRef.current);

        setBottleTenths(Math.round(bottleRef.current));
        setGlassTenths(Math.round(glassRef.current));
        setFlowIntensity(flowRef.current);

        soundEngine.updatePour(
          true,
          Math.min(1, glassRef.current / GLASS_CAPACITY_TENTHS),
          flowRef.current,
        );

        if (maxAllowed - glassRef.current <= 0.5 || bottleRef.current <= 0.5) {
          glassRef.current = maxAllowed;
          bottleRef.current = Math.max(0, startRoundBottleRef.current - maxAllowed);
          setGlassTenths(Math.round(glassRef.current));
          setBottleTenths(Math.round(bottleRef.current));
          flowRef.current = 0;
          setFlowIntensity(0);
          dumpingAllRef.current = false;
          isPouringRef.current = false;
          setIsPouring(false);
          soundEngine.stopPour();
        }
      } else {
        if (flowRef.current === 0 || roomLeft <= 0) {
          flowRef.current = 0;
          setFlowIntensity(0);
          soundEngine.stopPour();
        }
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      soundEngine.stopPour();
    };
  }, []);

  // Stop pouring if window loses focus
  useEffect(() => {
    const onBlur = () => {
      isPouringRef.current = false;
      setIsPouring(false);
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, []);

  const triggerReveal = useCallback(
    (currentMatch: MatchState, p1Pour: number, p2Pour: number) => {
      const { nextState, record } = resolveRound(currentMatch, p1Pour, p2Pour);
      setMatch(nextState);
      setRevealRecord(record);
      setRevealSettled(false);
      setViewMode('revealing');
      soundEngine.playDividerLift();
      if (record.isCloseCall) {
        setTimeout(() => soundEngine.playCloseCallSlide(), 680);
      }
    },
    [],
  );

  // Check if online commit-reveal pair is complete and verified
  const maybeAdvanceOnlineRound = useCallback(async () => {
    const m = matchRef.current;
    const client = roomClientRef.current;
    const role = onlineRoleRef.current;
    if (!m || !client || !role) return;
    const oc = onlineCommitRef.current;
    const mySlot: PlayerSlot = role === 'host' ? 'p1' : 'p2';
    const peerSlot: PlayerSlot = role === 'host' ? 'p2' : 'p1';

    // Once both commits exist for this round, send our reveal!
    if (
      oc.myCommit &&
      oc.peerCommit &&
      oc.myCommit.round === m.roundNumber &&
      oc.peerCommit.round === m.roundNumber &&
      oc.revealedSentForRound !== m.roundNumber
    ) {
      oc.revealedSentForRound = m.roundNumber;
      client.send({
        type: 'REVEAL',
        matchId: m.matchId,
        round: m.roundNumber,
        role: mySlot,
        pourUnits: oc.myCommit.pourUnits,
        salt: oc.myCommit.salt,
        remainingUnits: Math.max(0, m.remaining[mySlot] - oc.myCommit.pourUnits),
      });
    }

    // Once both our commit and peer's reveal exist, verify cryptographic hash and reveal!
    if (
      oc.myCommit &&
      oc.peerCommit &&
      oc.peerReveal &&
      oc.myCommit.round === m.roundNumber &&
      oc.peerReveal.round === m.roundNumber &&
      oc.resolvedRound !== m.roundNumber
    ) {
      const ok = await verifyReveal({
        roomCode: client.roomCode,
        matchId: m.matchId,
        round: m.roundNumber,
        role: peerSlot,
        pourUnits: oc.peerReveal.pourUnits,
        salt: oc.peerReveal.salt,
        expectedHash: oc.peerCommit.hash,
        maxAllowedUnits: getMaxPourTenths(m, peerSlot),
      });
      if (!ok) {
        // Hash mismatch or tampered pour — clamp safely
        return;
      }
      oc.resolvedRound = m.roundNumber;
      const p1Pour =
        mySlot === 'p1' ? oc.myCommit.pourUnits : oc.peerReveal.pourUnits;
      const p2Pour =
        mySlot === 'p2' ? oc.myCommit.pourUnits : oc.peerReveal.pourUnits;
      triggerReveal(m, p1Pour, p2Pour);
    }
  }, [triggerReveal]);

  // Broadcast host room state helper
  const sendHostRoomState = useCallback(
    (started: boolean, currentMatch?: MatchState) => {
      const client = roomClientRef.current;
      if (!client || onlineRoleRef.current !== 'host') return;
      client.send({
        type: 'ROOM_STATE',
        matchId: currentMatch?.matchId ?? 'lobby',
        visibility: visibilityRef.current,
        p1Flavor: p1FlavorRef.current,
        p2Flavor: p2FlavorRef.current,
        p1Name: 'Host',
        p2Name: 'Guest',
        guestConnected: true,
        started,
        matchState: currentMatch,
      });
    },
    [],
  );

  // Connect to an online room (host or guest)
  const connectOnlineRoom = useCallback(
    (code: string, role: 'host' | 'guest') => {
      roomClientRef.current?.destroy();
      const clean = normalizeRoomCode(code);
      setRoomCode(clean);
      setOnlineRole(role);
      setPeerConnected(false);
      setTransportStatus('connecting');
      setMode('online');

      // Update URL cleanly without reloading
      try {
        const u = new URL(window.location.href);
        u.searchParams.set('room', clean);
        window.history.replaceState({}, '', u.toString());
      } catch {
        // ignore history error
      }

      const client = new OnlineRoomClient(clean, {
        onStatusChange: (status) => {
          setTransportStatus(status);
        },
        onMessage: (payload: RoomWirePayload) => {
          if (payload.type === 'JOIN_REQ' && role === 'host') {
            setPeerConnected(true);
            if (payload.guestFlavor !== p1FlavorRef.current) {
              setP2Flavor(payload.guestFlavor);
              p2FlavorRef.current = payload.guestFlavor;
            }
            sendHostRoomState(Boolean(matchRef.current), matchRef.current ?? undefined);
          } else if (payload.type === 'ROOM_STATE' && role === 'guest') {
            setPeerConnected(true);
            setVisibility(payload.visibility);
            setP1Flavor(payload.p1Flavor);
            setP2Flavor(payload.p2Flavor);
            if (payload.started && payload.matchState && !matchRef.current) {
              startRoundUI(payload.matchState, 'guest');
            }
          } else if (payload.type === 'GUEST_PROFILE' && role === 'host') {
            if (payload.guestFlavor !== p1FlavorRef.current) {
              setP2Flavor(payload.guestFlavor);
              p2FlavorRef.current = payload.guestFlavor;
              sendHostRoomState(false);
            }
          } else if (payload.type === 'START_MATCH' && role === 'guest') {
            setSummaryOpen(false);
            setWaitingRematchOnline(false);
            onlineCommitRef.current.resolvedRound = -1;
            onlineCommitRef.current.myNextReadyRound = -1;
            onlineCommitRef.current.peerNextReadyRound = -1;
            onlineCommitRef.current.myRematchReady = false;
            onlineCommitRef.current.peerRematchReady = false;
            startRoundUI(payload.matchState, 'guest');
          } else if (payload.type === 'COMMIT') {
            const m = matchRef.current;
            if (!m || payload.matchId !== m.matchId) return;
            onlineCommitRef.current.peerCommit = {
              round: payload.round,
              role: payload.role,
              hash: payload.hash,
            };
            if (payload.round === m.roundNumber) {
              setOpponentLocked(true);
            }
            void maybeAdvanceOnlineRound();
          } else if (payload.type === 'REVEAL') {
            const m = matchRef.current;
            if (!m || payload.matchId !== m.matchId) return;
            onlineCommitRef.current.peerReveal = {
              round: payload.round,
              role: payload.role,
              pourUnits: payload.pourUnits,
              salt: payload.salt,
            };
            void maybeAdvanceOnlineRound();
          } else if (payload.type === 'NEXT_READY') {
            const m = matchRef.current;
            if (!m || payload.matchId !== m.matchId) return;
            onlineCommitRef.current.peerNextReadyRound = payload.round;
            if (onlineCommitRef.current.myNextReadyRound === payload.round) {
              startRoundUI(m, role);
            }
          } else if (payload.type === 'REMATCH_READY') {
            onlineCommitRef.current.peerRematchReady = true;
            if (payload.nextMatchState && role === 'guest') {
              setSummaryOpen(false);
              setWaitingRematchOnline(false);
              onlineCommitRef.current.resolvedRound = -1;
              onlineCommitRef.current.myRematchReady = false;
              onlineCommitRef.current.peerRematchReady = false;
              startRoundUI(payload.nextMatchState, 'guest');
            } else if (
              role === 'host' &&
              onlineCommitRef.current.myRematchReady
            ) {
              const nextM = createMatchState({
                mode: 'online',
                visibility: visibilityRef.current,
                p1Flavor: p1FlavorRef.current,
                p2Flavor: p2FlavorRef.current,
                p1Name: 'Host',
                p2Name: 'Guest',
              });
              onlineCommitRef.current.resolvedRound = -1;
              onlineCommitRef.current.myRematchReady = false;
              onlineCommitRef.current.peerRematchReady = false;
              setSummaryOpen(false);
              setWaitingRematchOnline(false);
              roomClientRef.current?.send({
                type: 'REMATCH_READY',
                role: 'p1',
                nextMatchState: nextM,
              });
              startRoundUI(nextM, 'host');
            }
          } else if (payload.type === 'LEAVE') {
            setPeerConnected(false);
          }
        },
      });

      roomClientRef.current = client;
    },
    [maybeAdvanceOnlineRound, sendHostRoomState, startRoundUI],
  );

  // Auto-join if ?room=CODE is present in URL on first load
  useEffect(() => {
    const initialCode = readRoomCodeFromUrl();
    if (initialCode) {
      connectOnlineRoom(initialCode, 'guest');
    }
    return () => {
      roomClientRef.current?.destroy();
    };
  }, [connectOnlineRoom]);

  // Guest periodic JOIN_REQ until connected to host
  useEffect(() => {
    if (onlineRole !== 'guest' || !roomCode || peerConnected) return;
    const sendJoin = () => {
      roomClientRef.current?.send({
        type: 'JOIN_REQ',
        guestName: 'Guest',
        guestFlavor: p2FlavorRef.current,
      });
    };
    sendJoin();
    const id = window.setInterval(sendJoin, 1200);
    return () => window.clearInterval(id);
  }, [onlineRole, roomCode, peerConnected, transportStatus]);

  // Host syncs lobby setting changes immediately
  useEffect(() => {
    if (onlineRole === 'host' && peerConnected && !match) {
      sendHostRoomState(false);
    }
  }, [onlineRole, peerConnected, match, visibility, p1Flavor, p2Flavor, sendHostRoomState]);

  // Guest syncs flavor choice to host
  const handleGuestFlavorChange = (f: FlavorId) => {
    setP2Flavor(f);
    p2FlavorRef.current = f;
    if (onlineRole === 'guest' && roomClientRef.current) {
      roomClientRef.current.send({
        type: 'GUEST_PROFILE',
        guestName: 'Guest',
        guestFlavor: f,
      });
    }
  };

  const handleLeaveRoom = () => {
    if (roomClientRef.current && onlineRole) {
      roomClientRef.current.send({
        type: 'LEAVE',
        role: onlineRole === 'host' ? 'p1' : 'p2',
      });
      roomClientRef.current.destroy();
      roomClientRef.current = null;
    }
    setRoomCode(null);
    setOnlineRole(null);
    setPeerConnected(false);
    setTransportStatus('idle');
    try {
      const u = new URL(window.location.href);
      u.searchParams.delete('room');
      window.history.replaceState({}, '', u.toString());
    } catch {
      // ignore
    }
  };

  const handleStartOffline = () => {
    const m = createMatchState({
      mode,
      visibility,
      aiDifficulty,
      p1Flavor,
      p2Flavor,
      p1Name: mode === 'local' ? 'Player 1' : 'You',
      p2Name:
        mode === 'ai'
          ? `AI (${aiDifficulty.charAt(0).toUpperCase() + aiDifficulty.slice(1)})`
          : 'Player 2',
    });
    setSummaryOpen(false);
    startRoundUI(m);
  };

  const handleStartOnlineMatch = () => {
    if (onlineRole !== 'host' || !peerConnected || !roomClientRef.current) return;
    const m = createMatchState({
      mode: 'online',
      visibility,
      p1Flavor,
      p2Flavor,
      p1Name: 'Host',
      p2Name: 'Guest',
    });
    onlineCommitRef.current.resolvedRound = -1;
    onlineCommitRef.current.myNextReadyRound = -1;
    onlineCommitRef.current.peerNextReadyRound = -1;
    roomClientRef.current.send({ type: 'START_MATCH', matchState: m });
    setSummaryOpen(false);
    startRoundUI(m, 'host');
  };

  const handlePourStart = useCallback(() => {
    if (
      viewMode !== 'pouring' ||
      bottleRef.current <= 0 ||
      glassRef.current >= maxGlassForTurnRef.current
    ) {
      return;
    }
    isPouringRef.current = true;
    setIsPouring(true);
  }, [viewMode]);

  const handlePourEnd = useCallback(() => {
    isPouringRef.current = false;
    setIsPouring(false);
  }, []);

  const handleDrip = useCallback(() => {
    const roomLeft = Math.max(0, maxGlassForTurnRef.current - glassRef.current);
    if (viewMode !== 'pouring' || bottleRef.current <= 0 || roomLeft <= 0) return;
    const amt = Math.min(bottleRef.current, roomLeft, DRIP_AMOUNT_TENTHS);
    glassRef.current = Math.min(maxGlassForTurnRef.current, glassRef.current + amt);
    bottleRef.current = Math.max(0, startRoundBottleRef.current - glassRef.current);
    setBottleTenths(Math.round(bottleRef.current));
    setGlassTenths(Math.round(glassRef.current));
    setDripPulseCount((c) => c + 1);
    soundEngine.playDrip(Math.min(1, glassRef.current / GLASS_CAPACITY_TENTHS));
  }, [viewMode]);

  const handleDumpAll = useCallback(() => {
    if (viewMode !== 'pouring' || bottleRef.current <= 0) return;
    dumpingAllRef.current = true;
    isPouringRef.current = true;
    setIsPouring(true);
  }, [viewMode]);

  const handleLockIn = useCallback(async () => {
    const m = matchRef.current;
    if (!m || viewMode !== 'pouring') return;
    isPouringRef.current = false;
    dumpingAllRef.current = false;
    setIsPouring(false);
    soundEngine.stopPour();
    soundEngine.playLockIn();

    const poured = Math.round(glassRef.current);

    if (m.mode === 'ai') {
      const aiPour = decideAIPour(m, m.aiDifficulty);
      triggerReveal(m, poured, aiPour);
      return;
    }

    if (m.mode === 'local') {
      if (!localFirstPourRef.current) {
        localFirstPourRef.current = { slot: activeSlot, amount: poured };
        const secondSlot: PlayerSlot = activeSlot === 'p1' ? 'p2' : 'p1';
        setActiveSlot(secondSlot);
        resetPourBuffer(m.remaining[secondSlot], isSuddenDeath(m));
        setPassCurtainSlot(secondSlot);
      } else {
        const first = localFirstPourRef.current;
        const p1Pour = first.slot === 'p1' ? first.amount : poured;
        const p2Pour = first.slot === 'p2' ? first.amount : poured;
        localFirstPourRef.current = null;
        triggerReveal(m, p1Pour, p2Pour);
      }
      return;
    }

    if (m.mode === 'online' && roomClientRef.current && onlineRoleRef.current) {
      const mySlot: PlayerSlot = onlineRoleRef.current === 'host' ? 'p1' : 'p2';
      const salt = generateSalt();
      const hash = await computeCommitHash({
        roomCode: roomClientRef.current.roomCode,
        matchId: m.matchId,
        round: m.roundNumber,
        role: mySlot,
        pourUnits: poured,
        salt,
      });
      onlineCommitRef.current.myCommit = {
        round: m.roundNumber,
        pourUnits: poured,
        salt,
        hash,
      };
      setViewMode('waiting_opponent');
      roomClientRef.current.send({
        type: 'COMMIT',
        matchId: m.matchId,
        round: m.roundNumber,
        role: mySlot,
        hash,
      });
      await maybeAdvanceOnlineRound();
    }
  }, [activeSlot, maybeAdvanceOnlineRound, resetPourBuffer, triggerReveal, viewMode]);

  const handleNextRound = useCallback(() => {
    const m = matchRef.current;
    if (!m || m.winner !== null) return;
    if (m.mode === 'online' && roomClientRef.current && onlineRoleRef.current) {
      const mySlot: PlayerSlot = onlineRoleRef.current === 'host' ? 'p1' : 'p2';
      const completedRound = revealRecord?.roundNumber ?? m.roundNumber - 1;
      onlineCommitRef.current.myNextReadyRound = completedRound;
      roomClientRef.current.send({
        type: 'NEXT_READY',
        matchId: m.matchId,
        round: completedRound,
        role: mySlot,
      });
      if (onlineCommitRef.current.peerNextReadyRound === completedRound) {
        startRoundUI(m, onlineRoleRef.current);
      } else {
        setWaitingNextOnline(true);
      }
      return;
    }
    startRoundUI(m);
  }, [revealRecord, startRoundUI]);

  const handleRematch = useCallback(() => {
    const m = matchRef.current;
    if (!m) return;
    if (m.mode === 'online' && roomClientRef.current && onlineRoleRef.current) {
      const role = onlineRoleRef.current;
      onlineCommitRef.current.myRematchReady = true;
      if (role === 'host' && onlineCommitRef.current.peerRematchReady) {
        const nextM = createMatchState({
          mode: 'online',
          visibility: m.visibility,
          p1Flavor: m.p1Flavor,
          p2Flavor: m.p2Flavor,
          p1Name: m.p1Name,
          p2Name: m.p2Name,
        });
        onlineCommitRef.current.resolvedRound = -1;
        onlineCommitRef.current.myRematchReady = false;
        onlineCommitRef.current.peerRematchReady = false;
        setSummaryOpen(false);
        setWaitingRematchOnline(false);
        roomClientRef.current.send({
          type: 'REMATCH_READY',
          role: 'p1',
          nextMatchState: nextM,
        });
        startRoundUI(nextM, 'host');
      } else {
        setWaitingRematchOnline(true);
        roomClientRef.current.send({
          type: 'REMATCH_READY',
          role: role === 'host' ? 'p1' : 'p2',
        });
      }
      return;
    }

    const fresh = createMatchState({
      mode: m.mode,
      visibility: m.visibility,
      aiDifficulty: m.aiDifficulty,
      p1Flavor: m.p1Flavor,
      p2Flavor: m.p2Flavor,
      p1Name: m.p1Name,
      p2Name: m.p2Name,
    });
    setSummaryOpen(false);
    startRoundUI(fresh);
  }, [startRoundUI]);

  const handleExitToLobby = () => {
    soundEngine.stopPour();
    setMatch(null);
    setSummaryOpen(false);
    setPassCurtainSlot(null);
    setRevealRecord(null);
    if (onlineRole) {
      handleLeaveRoom();
    }
  };

  // Keyboard shortcuts (Space = pour, D = drip, Enter = lock / next)
  useEffect(() => {
    if (!match || passCurtainSlot || rulesOpen || summaryOpen) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.code === 'Space' && viewMode === 'pouring' && !isSuddenDeath(match)) {
        e.preventDefault();
        handlePourStart();
      } else if (e.code === 'KeyD' && viewMode === 'pouring' && !isSuddenDeath(match)) {
        e.preventDefault();
        handleDrip();
      } else if (e.code === 'Enter') {
        if (viewMode === 'pouring') {
          const minP = getMinPourTenths(match, activeSlot);
          if (Math.round(glassRef.current) >= minP && !isPouringRef.current) {
            e.preventDefault();
            void handleLockIn();
          }
        } else if (viewMode === 'revealing' && revealSettled) {
          e.preventDefault();
          if (match.winner !== null) {
            setSummaryOpen(true);
          } else if (!waitingNextOnline) {
            handleNextRound();
          }
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        handlePourEnd();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    activeSlot,
    handleDrip,
    handleLockIn,
    handleNextRound,
    handlePourEnd,
    handlePourStart,
    match,
    passCurtainSlot,
    revealSettled,
    rulesOpen,
    summaryOpen,
    viewMode,
    waitingNextOnline,
  ]);

  const handleToggleMute = () => {
    const next = !muted;
    setMuted(next);
    soundEngine.setMuted(next);
  };

  const handleRevealSettled = useCallback(() => {
    setRevealSettled(true);
    const m = matchRef.current;
    if (!m || !revealRecord) return;
    if (m.winner !== null) {
      soundEngine.playRoundResult('match_win');
    } else if (revealRecord.outcome === 'tie_push' || revealRecord.outcome === 'zero_standoff') {
      soundEngine.playRoundResult('tie');
    } else {
      const iWon = revealRecord.outcome === localSlot;
      soundEngine.playRoundResult(iWon ? 'win' : 'loss');
    }
  }, [localSlot, revealRecord]);

  // Stage banner copy
  const renderStageBanner = () => {
    if (!match) return null;

    if (viewMode === 'revealing' && revealRecord) {
      if (!revealSettled) {
        return (
          <div className={`stage-banner ${revealRecord.isCloseCall ? 'gold' : ''}`}>
            {revealRecord.isCloseCall
              ? 'TOO CLOSE TO CALL — SLIDING GLASSES SIDE-BY-SIDE...'
              : 'LIFTING THE DIVIDER...'}
          </div>
        );
      }

      if (revealRecord.outcome === 'zero_standoff') {
        return (
          <div className="stage-banner gold">
            0–0 STANDOFF · NO POINT AWARDED — REPLAY ROUND
          </div>
        );
      }
      if (revealRecord.outcome === 'tie_push') {
        return (
          <div className="stage-banner gold">
            {revealRecord.isSuddenDeath
              ? '4–4 DEADLOCK DRAW — IDENTICAL LIQUID REMAINING!'
              : 'EXACT TIE · PUSH (NO POINT, LIQUID SPENT)'}
          </div>
        );
      }
      const winnerName =
        revealRecord.outcome === 'p1' ? match.p1Name : match.p2Name;
      const verb = winnerName === 'You' ? 'TAKE' : 'TAKES';
      const bannerTone =
        match.mode === 'local'
          ? 'win'
          : revealRecord.outcome === localSlot
            ? 'win'
            : 'danger';
      return (
        <div className={`stage-banner ${bannerTone}`}>
          {winnerName.toUpperCase()} {verb} ROUND {revealRecord.roundNumber} BY{' '}
          +{formatMl(revealRecord.marginTenths)}!
        </div>
      );
    }

    if (isSuddenDeath(match)) {
      return (
        <div className="stage-banner danger">
          {bottleTenths <= 0
            ? '🔥 4–4 SUDDEN DEATH — BOTTLE EMPTY, READY FOR FINAL REVEAL!'
            : '🔥 4–4 SUDDEN DEATH — EMPTY YOUR ENTIRE BOTTLE BEHIND THE DIVIDER!'}
        </div>
      );
    }

    if (isAntiStallActive(match)) {
      return (
        <div className="stage-banner gold">
          ANTI-STALL ACTIVE: AT LEAST 1 DRIP REQUIRED THIS ROUND
        </div>
      );
    }

    if (match.mode === 'local') {
      const currentName =
        activeSlot === 'p1' ? match.p1Name : match.p2Name;
      return (
        <div className="stage-banner">
          {currentName.toUpperCase()}&apos;S TURN TO POUR BLINDLY
        </div>
      );
    }

    return null;
  };

  // Live always-visible liquid meters for YOUR bottle & cup
  const meterState = (() => {
    if (!match) {
      return {
        show: false,
        bottleLabel: 'YOUR BOTTLE',
        glassLabel: 'YOUR GLASS',
        bottleVal: 0,
        glassVal: 0,
      };
    }
    if (viewMode === 'revealing' && revealRecord) {
      // In Pass & Play with Hidden Bottles, don't leak remaining bottle on shared reveal screen
      if (match.mode === 'local' && match.visibility === 'hidden') {
        return {
          show: false,
          bottleLabel: 'BOTTLE',
          glassLabel: 'GLASS',
          bottleVal: 0,
          glassVal: 0,
        };
      }
      const myRemAfter =
        localSlot === 'p1'
          ? revealRecord.p1RemainingAfter
          : revealRecord.p2RemainingAfter;
      const myPour =
        localSlot === 'p1' ? revealRecord.p1Pour : revealRecord.p2Pour;
      return {
        show: true,
        bottleLabel: match.mode === 'local' ? `${match.p1Name.toUpperCase()} BOTTLE` : 'YOUR BOTTLE',
        glassLabel: match.mode === 'local' ? `${match.p1Name.toUpperCase()} GLASS` : 'YOUR GLASS',
        bottleVal: myRemAfter,
        glassVal: myPour,
      };
    }
    const ownerLabel =
      match.mode === 'local'
        ? (activeSlot === 'p1' ? match.p1Name : match.p2Name).toUpperCase()
        : 'YOUR';
    return {
      show: true,
      bottleLabel: `${ownerLabel} BOTTLE`,
      glassLabel: `${ownerLabel} GLASS`,
      bottleVal: bottleTenths,
      glassVal: glassTenths,
    };
  })();

  const activeFlavor =
    match && activeSlot === 'p2' ? match.p2Flavor : match?.p1Flavor ?? p1Flavor;
  const minPourRequired = match ? getMinPourTenths(match, activeSlot) : 0;
  const canLockIn = glassTenths >= minPourRequired;

  // Prevent score/round/history spoilers while the divider is still lifting
  const hideRevealOutcome = viewMode === 'revealing' && !revealSettled && revealRecord !== null;
  const displayHistory =
    match && hideRevealOutcome ? match.history.slice(0, -1) : match?.history ?? [];
  const displayScore = (() => {
    if (!match) return { p1: 0, p2: 0 };
    if (hideRevealOutcome) {
      const prev = match.history[match.history.length - 2];
      return prev ? prev.scoreAfter : { p1: 0, p2: 0 };
    }
    return match.score;
  })();
  const displayRoundNumber = (() => {
    if (!match) return 1;
    if (viewMode === 'revealing' && revealRecord) {
      return revealRecord.roundNumber;
    }
    return match.roundNumber;
  })();
  const displaySuddenDeath = (() => {
    if (!match) return false;
    if (viewMode === 'revealing' && revealRecord) {
      return revealRecord.isSuddenDeath;
    }
    return isSuddenDeath(match);
  })();
  const isGlassFull = !displaySuddenDeath && glassTenths >= GLASS_CAPACITY_TENTHS;

  return (
    <div className="app-shell">
      {!match ? (
        <LobbyScreen
          mode={mode}
          onModeChange={(nextMode) => {
            if (mode === 'online' && nextMode !== 'online' && roomCode) {
              handleLeaveRoom();
            }
            setMode(nextMode);
          }}
          visibility={visibility}
          onVisibilityChange={setVisibility}
          aiDifficulty={aiDifficulty}
          onAiDifficultyChange={setAiDifficulty}
          p1Flavor={p1Flavor}
          p2Flavor={p2Flavor}
          onP1FlavorChange={(f) => {
            setP1Flavor(f);
            p1FlavorRef.current = f;
            if (f === p2Flavor) {
              const alt: FlavorId = f === 'glacier' ? 'punch' : 'glacier';
              setP2Flavor(alt);
              p2FlavorRef.current = alt;
            }
          }}
          onP2FlavorChange={handleGuestFlavorChange}
          muted={muted}
          onToggleMute={handleToggleMute}
          onOpenRules={() => setRulesOpen(true)}
          onStartOffline={handleStartOffline}
          onlineRole={onlineRole}
          roomCode={roomCode}
          transportStatus={transportStatus}
          peerConnected={peerConnected}
          onCreateRoom={() => connectOnlineRoom(generateRoomCode(), 'host')}
          onJoinRoom={(code) => connectOnlineRoom(code, 'guest')}
          onLeaveRoom={handleLeaveRoom}
          onStartOnlineMatch={handleStartOnlineMatch}
        />
      ) : (
        <>
          <HUD
            match={match}
            displayScore={displayScore}
            displayRoundNumber={displayRoundNumber}
            displaySuddenDeath={displaySuddenDeath}
            muted={muted}
            onToggleMute={handleToggleMute}
            onOpenRules={() => setRulesOpen(true)}
            onExitToLobby={handleExitToLobby}
            roomCode={roomCode}
            transportStatus={transportStatus}
          />

          <main className="stage-wrap">
            {renderStageBanner()}

            <TableCanvas
              viewMode={viewMode}
              activeSlot={activeSlot}
              localRole={localSlot}
              p1Flavor={match.p1Flavor}
              p2Flavor={match.p2Flavor}
              p1Name={match.p1Name}
              p2Name={match.p2Name}
              visibility={match.visibility}
              isSuddenDeath={displaySuddenDeath}
              activeGlassTenths={glassTenths}
              activeBottleTenths={bottleTenths}
              isPouring={isPouring}
              flowIntensity={flowIntensity}
              opponentLocked={opponentLocked}
              revealRecord={revealRecord}
              dripPulseCount={dripPulseCount}
              canPour={
                viewMode === 'pouring' &&
                !displaySuddenDeath &&
                bottleTenths > 0 &&
                !isGlassFull
              }
              onPourStart={handlePourStart}
              onPourEnd={handlePourEnd}
              onRevealSettled={handleRevealSettled}
            />

            {displayHistory.length > 0 && (
              <div className="history-strip" aria-label="Round history">
                {displayHistory.map((r) => {
                  const bg =
                    r.outcome === 'p1'
                      ? FLAVORS[match.p1Flavor].primary
                      : r.outcome === 'p2'
                        ? FLAVORS[match.p2Flavor].primary
                        : '#64748b';
                  return (
                    <span
                      key={r.roundNumber}
                      className="history-dot"
                      style={{ background: bg }}
                      title={`Round ${r.roundNumber}: ${formatMl(r.p1Pour)} vs ${formatMl(r.p2Pour)}`}
                    >
                      {r.roundNumber}
                    </span>
                  );
                })}
              </div>
            )}
          </main>

          <ActionBar
            mode={viewMode}
            flavorId={activeFlavor}
            isPouring={isPouring}
            glassTenths={glassTenths}
            bottleTenths={bottleTenths}
            isGlassFull={isGlassFull}
            isSuddenDeath={displaySuddenDeath}
            antiStallRequired={isAntiStallActive(match)}
            canLockIn={canLockIn}
            revealSettled={revealSettled}
            waitingNextOnline={waitingNextOnline}
            matchEnded={match.winner !== null}
            showMeters={meterState.show}
            meterBottleLabel={meterState.bottleLabel}
            meterGlassLabel={meterState.glassLabel}
            meterBottleTenths={meterState.bottleVal}
            meterGlassTenths={meterState.glassVal}
            onPourStart={handlePourStart}
            onPourEnd={handlePourEnd}
            onDrip={handleDrip}
            onDumpAll={handleDumpAll}
            onLockIn={() => void handleLockIn()}
            onNextRound={handleNextRound}
            onShowSummary={() => setSummaryOpen(true)}
          />

          {passCurtainSlot && (
            <PassOverlay
              nextPlayerName={
                passCurtainSlot === 'p1' ? match.p1Name : match.p2Name
              }
              nextFlavor={
                passCurtainSlot === 'p1' ? match.p1Flavor : match.p2Flavor
              }
              roundNumber={match.roundNumber}
              isSuddenDeath={isSuddenDeath(match)}
              onReady={() => setPassCurtainSlot(null)}
            />
          )}
        </>
      )}

      <RulesDialog open={rulesOpen} onClose={() => setRulesOpen(false)} />

      <MatchSummaryModal
        open={summaryOpen}
        match={match}
        localSlot={localSlot}
        waitingRematchOnline={waitingRematchOnline}
        onRematch={handleRematch}
        onExitToLobby={handleExitToLobby}
        onClose={() => setSummaryOpen(false)}
      />
    </div>
  );
}

export default App;
