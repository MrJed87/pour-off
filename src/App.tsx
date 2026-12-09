import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FLAVOR_LIST,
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
import { decideCommit, isPeerRole } from './engine/commitLedger';
import {
  OnlineRoomClient,
  generateRoomCode,
  normalizeRoomCode,
  readRoomCodeFromUrl,
  type RoomWirePayload,
} from './engine/network';
import {
  DEFAULT_ROUND_TIMER_SEC,
  type PartyFormat,
  type PartyMatchState,
  type PartyPlayer,
  type PartyRoundRecord,
  type PartySettings,
  type PartyWirePayload,
} from './engine/partyTypes';
import {
  createPartyMatchState,
  decidePartyBotPour,
  getAlivePartyPlayers,
  getFormatPlayerLimits,
  getPartyMaxPourTenths,
  getPartyMinPourTenths,
  isPartyAntiStallActive,
  isPlayerEliminated,
  resolveEliminationFinal,
  resolvePartyRound,
} from './engine/partyRules';
import {
  PartyRoomClient,
  readPartyInviteFromUrl,
} from './engine/partyNetwork';
import { soundEngine } from './engine/audio';
import { LobbyScreen } from './components/LobbyScreen';
import { HUD } from './components/HUD';
import { PartyHUD } from './components/PartyHUD';
import { PartyRevealStage } from './components/PartyRevealStage';
import { PartySummaryModal } from './components/PartySummaryModal';
import { TableCanvas, type StageViewMode } from './components/TableCanvas';
import { ActionBar } from './components/ActionBar';
import { PassOverlay } from './components/PassOverlay';
import { RulesDialog } from './components/RulesDialog';
import { MatchSummaryModal } from './components/MatchSummaryModal';

const POUR_RATE_TENTHS_PER_SEC = 980; // ~98 mL/s full glug stream
const DRIP_AMOUNT_TENTHS = 25; // 2.5 mL precision drip
const BOT_NAMES = [
  'Bot Nova',
  'Bot Blitz',
  'Bot Vex',
  'Bot Kora',
  'Bot Jax',
  'Bot Echo',
  'Bot Zane',
  'Bot Pulse',
  'Bot Flux',
];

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

  const [onlineError, setOnlineError] = useState<string | null>(null);
  const roomClientRef = useRef<OnlineRoomClient | null>(null);
  /** senderId of the one peer we accept 1v1 messages from (host<->guest). */
  const onlinePeerIdRef = useRef<string | null>(null);
  const onlineCommitRef = useRef<{
    myCommit?: { round: number; pourUnits: number; salt: string; hash: string };
    peerCommit?: { matchId: string; round: number; role: PlayerSlot; hash: string };
    peerReveal?: {
      matchId: string;
      round: number;
      role: PlayerSlot;
      pourUnits: number;
      salt: string;
    };
    revealedSentForRound: number;
    resolvedRound: number;
    /** Round whose peer reveal is currently being verified (async). */
    resolvingRound: number;
    myNextReadyRound: number;
    peerNextReadyRound: number;
    myRematchReady: boolean;
    peerRematchReady: boolean;
  }>({
    revealedSentForRound: -1,
    resolvedRound: -1,
    resolvingRound: -1,
    myNextReadyRound: -1,
    peerNextReadyRound: -1,
    myRematchReady: false,
    peerRematchReady: false,
  });

  // Party Mode (2–10 players) state
  const [partyRole, setPartyRole] = useState<'host' | 'guest' | null>(null);
  const [partyRoomCode, setPartyRoomCode] = useState<string | null>(null);
  const [partyTransportStatus, setPartyTransportStatus] =
    useState<TransportStatus>('idle');
  const [partyPlayers, setPartyPlayers] = useState<PartyPlayer[]>([]);
  const [partyMyId, setPartyMyId] = useState<string | null>(null);
  const [partyMyName, setPartyMyName] = useState('Player');
  const [partyMyFlavor, setPartyMyFlavor] = useState<FlavorId>('glacier');
  const [partySettings, setPartySettings] = useState<PartySettings>({
    format: 'race',
    visibility: 'hidden',
    roundTimerSec: DEFAULT_ROUND_TIMER_SEC,
  });
  const [partyError, setPartyError] = useState<string | null>(null);
  const [partyMatch, setPartyMatch] = useState<PartyMatchState | null>(null);
  const [partyViewMode, setPartyViewMode] = useState<StageViewMode>('pouring');
  const [partyLockedIds, setPartyLockedIds] = useState<string[]>([]);
  const [partyRevealRecord, setPartyRevealRecord] =
    useState<PartyRoundRecord | null>(null);
  const [partyRevealSettled, setPartyRevealSettled] = useState(false);
  const [partySummaryOpen, setPartySummaryOpen] = useState(false);
  const [partyRoundDeadline, setPartyRoundDeadline] = useState<number | null>(null);
  const [partyTimeLeft, setPartyTimeLeft] = useState<number | null>(null);

  const partyClientRef = useRef<PartyRoomClient | null>(null);
  /** Guests: senderId of the host they accept instructions from. */
  const partyHostIdRef = useRef<string | null>(null);
  /** Host: players removed from the lobby, who may not rejoin automatically. */
  const partyKickedIdsRef = useRef<Set<string>>(new Set());
  const partyRoleRef = useRef(partyRole);
  partyRoleRef.current = partyRole;
  const partyPlayersRef = useRef(partyPlayers);
  partyPlayersRef.current = partyPlayers;
  const partySettingsRef = useRef(partySettings);
  partySettingsRef.current = partySettings;
  const partyMatchRef = useRef(partyMatch);
  partyMatchRef.current = partyMatch;
  const partyMyIdRef = useRef(partyMyId);
  partyMyIdRef.current = partyMyId;
  const partyMyNameRef = useRef(partyMyName);
  partyMyNameRef.current = partyMyName;
  const partyMyFlavorRef = useRef(partyMyFlavor);
  partyMyFlavorRef.current = partyMyFlavor;

  const partyRoundSyncRef = useRef<{
    myCommit?: { round: number; pourUnits: number; salt: string; hash: string };
    commitsByPlayer: Record<string, string>;
    revealsByPlayer: Record<string, number>;
    expectedRevealIds: string[];
    revealRequestedForRound: number;
    resolvedRound: number;
  }>({
    commitsByPlayer: {},
    revealsByPlayer: {},
    expectedRevealIds: [],
    revealRequestedForRound: -1,
    resolvedRound: -1,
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
      const oc = onlineCommitRef.current;
      const isForNextRound = (entry?: { matchId: string; round: number }) =>
        entry !== undefined &&
        entry.matchId === nextMatch.matchId &&
        entry.round === nextMatch.roundNumber;
      oc.myCommit = undefined;
      // A fast peer may already have committed to the round we are entering;
      // keep that commit instead of discarding it.
      if (!isForNextRound(oc.peerCommit)) oc.peerCommit = undefined;
      if (!isForNextRound(oc.peerReveal)) oc.peerReveal = undefined;
      oc.revealedSentForRound = -1;
      oc.resolvingRound = -1;
      if (oc.peerCommit) setOpponentLocked(true);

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

    const peerCommitCurrent =
      oc.peerCommit !== undefined &&
      oc.peerCommit.matchId === m.matchId &&
      oc.peerCommit.round === m.roundNumber;

    // Once both commits exist for this round, send our reveal!
    if (
      oc.myCommit &&
      peerCommitCurrent &&
      oc.myCommit.round === m.roundNumber &&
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
      peerCommitCurrent &&
      oc.peerReveal &&
      oc.peerReveal.matchId === m.matchId &&
      oc.myCommit.round === m.roundNumber &&
      oc.peerReveal.round === m.roundNumber &&
      oc.resolvedRound !== m.roundNumber &&
      oc.resolvingRound !== m.roundNumber
    ) {
      // Claim this round before awaiting so concurrent calls can't double-resolve.
      oc.resolvingRound = m.roundNumber;
      const myCommit = oc.myCommit;
      const peerReveal = oc.peerReveal;
      const ok = await verifyReveal({
        roomCode: client.roomCode,
        matchId: m.matchId,
        round: m.roundNumber,
        role: peerSlot,
        pourUnits: peerReveal.pourUnits,
        salt: peerReveal.salt,
        expectedHash: oc.peerCommit.hash,
        maxAllowedUnits: getMaxPourTenths(m, peerSlot),
      });
      if (oc.resolvingRound !== m.roundNumber || matchRef.current !== m) {
        // State moved on while verifying (new round/match) — discard.
        return;
      }
      oc.resolvingRound = -1;
      if (!ok) {
        // Hash mismatch or tampered pour — drop it (Batch 5 surfaces this to the user)
        oc.peerReveal = undefined;
        return;
      }
      oc.resolvedRound = m.roundNumber;
      const p1Pour =
        mySlot === 'p1' ? myCommit.pourUnits : peerReveal.pourUnits;
      const p2Pour =
        mySlot === 'p2' ? myCommit.pourUnits : peerReveal.pourUnits;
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
        guestId: onlinePeerIdRef.current ?? '',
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
      setOnlineError(null);
      onlinePeerIdRef.current = null;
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
        onMessage: (payload: RoomWirePayload, senderId: string) => {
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
            // Messages the guest may legitimately send
            if (
              payload.type === 'ROOM_STATE' ||
              payload.type === 'START_MATCH' ||
              payload.type === 'ROOM_FULL'
            ) {
              return;
            }
          } else {
            if (payload.type === 'ROOM_FULL') {
              if (payload.targetId === client.senderId && !onlinePeerIdRef.current) {
                setOnlineError(payload.reason);
              }
              return;
            }
            if (payload.type === 'ROOM_STATE') {
              // Host is seating someone else — not us.
              if (payload.guestId && payload.guestId !== client.senderId) return;
              if (onlinePeerIdRef.current === null) {
                onlinePeerIdRef.current = senderId;
                setOnlineError(null);
              }
            }
            if (senderId !== onlinePeerIdRef.current) return;
            if (payload.type === 'JOIN_REQ' || payload.type === 'GUEST_PROFILE') {
              return;
            }
          }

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
            const mySlot: PlayerSlot = role === 'host' ? 'p1' : 'p2';
            if (!isPeerRole(mySlot, payload.role)) return;
            // Only the current round (or the very next one, if the peer is
            // ahead of us) is meaningful.
            if (payload.round !== m.roundNumber && payload.round !== m.roundNumber + 1) {
              return;
            }
            const oc = onlineCommitRef.current;
            const existing =
              oc.peerCommit &&
              oc.peerCommit.matchId === payload.matchId &&
              oc.peerCommit.round === payload.round
                ? oc.peerCommit.hash
                : undefined;
            const decision = decideCommit({
              existingHash: existing,
              incomingHash: payload.hash,
              revealsLocked:
                payload.round === m.roundNumber &&
                (oc.revealedSentForRound === payload.round ||
                  oc.resolvedRound === payload.round),
            });
            if (decision === 'reject') return;
            if (decision === 'accept') {
              oc.peerCommit = {
                matchId: payload.matchId,
                round: payload.round,
                role: payload.role,
                hash: payload.hash,
              };
            }
            if (payload.round === m.roundNumber) {
              setOpponentLocked(true);
            }
            void maybeAdvanceOnlineRound();
          } else if (payload.type === 'REVEAL') {
            const m = matchRef.current;
            if (!m || payload.matchId !== m.matchId) return;
            const mySlot: PlayerSlot = role === 'host' ? 'p1' : 'p2';
            if (!isPeerRole(mySlot, payload.role)) return;
            onlineCommitRef.current.peerReveal = {
              matchId: payload.matchId,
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
            if (role === 'host' && !matchRef.current) {
              // Free the seat so someone else can join the lobby.
              onlinePeerIdRef.current = null;
            }
          }
        },
      });

      roomClientRef.current = client;
    },
    [maybeAdvanceOnlineRound, sendHostRoomState, startRoundUI],
  );

  // ==================== PARTY MODE (2–10 PLAYERS) ====================

  const pickUnusedPartyFlavor = useCallback(
    (preferred: FlavorId, existing: PartyPlayer[]): FlavorId => {
      const taken = new Set(existing.map((p) => p.flavor));
      if (!taken.has(preferred)) return preferred;
      const free = FLAVOR_LIST.find((f) => !taken.has(f.id));
      return free ? free.id : preferred;
    },
    [],
  );

  const broadcastPartyRoster = useCallback(
    (
      playersList?: PartyPlayer[],
      settingsObj?: PartySettings,
      activeMatch?: PartyMatchState | null,
    ) => {
      const client = partyClientRef.current;
      if (!client || partyRoleRef.current !== 'host') return;
      const ps = playersList ?? partyPlayersRef.current;
      const st = settingsObj ?? partySettingsRef.current;
      const pm = activeMatch !== undefined ? activeMatch : partyMatchRef.current;
      client.send({
        type: 'PARTY_ROSTER',
        roomCode: client.roomCode,
        players: ps,
        settings: st,
        started: Boolean(pm),
        matchState: pm ?? undefined,
      });
    },
    [],
  );

  const startPartyRoundUI = useCallback(
    (
      nextPartyMatch: PartyMatchState,
      myIdOverride?: string | null,
      roundStartedAt?: number,
    ) => {
      const myId = myIdOverride ?? partyMyIdRef.current ?? '';
      setPartyMatch(nextPartyMatch);
      partyMatchRef.current = nextPartyMatch;
      setPartyRevealRecord(null);
      setPartyRevealSettled(false);
      setPartySummaryOpen(false);

      const alive = getAlivePartyPlayers(nextPartyMatch);
      const aliveBotIds = alive.filter((p) => p.isBot).map((p) => p.id);
      setPartyLockedIds(aliveBotIds);

      const myEliminated = isPlayerEliminated(nextPartyMatch, myId);
      setPartyViewMode(myEliminated ? 'waiting_opponent' : 'pouring');

      partyRoundSyncRef.current = {
        myCommit: undefined,
        commitsByPlayer: {},
        revealsByPlayer: {},
        expectedRevealIds: [],
        revealRequestedForRound: -1,
        resolvedRound: -1,
      };

      const timerSec = nextPartyMatch.settings.roundTimerSec;
      if (timerSec > 0) {
        const startTs = roundStartedAt ?? Date.now();
        const deadline = startTs + timerSec * 1000;
        setPartyRoundDeadline(deadline);
        setPartyTimeLeft(
          Math.max(0, Math.ceil((deadline - Date.now()) / 1000)),
        );
      } else {
        setPartyRoundDeadline(null);
        setPartyTimeLeft(null);
      }

      const myRem =
        nextPartyMatch.remaining[myId] ?? nextPartyMatch.bottleCapacityTenths;
      resetPourBuffer(myRem, false);
    },
    [resetPourBuffer],
  );

  const hostTryResolvePartyRound = useCallback(() => {
    const pm = partyMatchRef.current;
    const client = partyClientRef.current;
    if (!pm || !client || partyRoleRef.current !== 'host') return;
    const sync = partyRoundSyncRef.current;
    if (sync.resolvedRound === pm.roundNumber) return;

    const allExpectedRevealed = sync.expectedRevealIds.every(
      (id) => sync.revealsByPlayer[id] !== undefined,
    );
    if (!allExpectedRevealed) return;

    sync.resolvedRound = pm.roundNumber;
    const alive = getAlivePartyPlayers(pm);
    const poursById: Record<string, number> = {};
    for (const p of alive) {
      if (p.isBot) {
        poursById[p.id] = decidePartyBotPour(pm, p.id);
      } else {
        poursById[p.id] = sync.revealsByPlayer[p.id] ?? 0;
      }
    }

    const { nextState, record } = resolvePartyRound(pm, poursById);
    setPartyMatch(nextState);
    partyMatchRef.current = nextState;
    setPartyRevealRecord(record);
    setPartyRevealSettled(false);
    setPartyViewMode('revealing');
    setPartyRoundDeadline(null);
    setPartyTimeLeft(null);
    soundEngine.playDividerLift();
    if (record.isCloseCall) {
      setTimeout(() => soundEngine.playCloseCallSlide(), 520);
    }

    client.send({
      type: 'PARTY_ROUND_RESOLVED',
      matchId: pm.matchId,
      round: pm.roundNumber,
      nextState,
      record,
    });
  }, []);

  const hostRequestPartyReveal = useCallback(
    (force = false) => {
      const pm = partyMatchRef.current;
      const client = partyClientRef.current;
      if (!pm || !client || partyRoleRef.current !== 'host') return;
      const sync = partyRoundSyncRef.current;
      if (sync.revealRequestedForRound === pm.roundNumber) return;

      const alive = getAlivePartyPlayers(pm);
      const aliveHumanIds = alive.filter((p) => !p.isBot).map((p) => p.id);
      const committedHumans = aliveHumanIds.filter(
        (id) => sync.commitsByPlayer[id] !== undefined,
      );
      if (!force && committedHumans.length < aliveHumanIds.length) return;

      sync.revealRequestedForRound = pm.roundNumber;
      sync.expectedRevealIds = committedHumans;

      const myId = partyMyIdRef.current;
      if (
        myId &&
        sync.myCommit &&
        sync.myCommit.round === pm.roundNumber &&
        committedHumans.includes(myId)
      ) {
        sync.revealsByPlayer[myId] = sync.myCommit.pourUnits;
      }

      const aliveBotIds = alive.filter((p) => p.isBot).map((p) => p.id);
      client.send({
        type: 'PARTY_REQUEST_REVEAL',
        matchId: pm.matchId,
        round: pm.roundNumber,
        lockedIds: [...aliveBotIds, ...committedHumans],
      });

      hostTryResolvePartyRound();
    },
    [hostTryResolvePartyRound],
  );

  const handleRunEliminationFinal = useCallback(() => {
    const pm = partyMatchRef.current;
    const client = partyClientRef.current;
    if (
      !pm ||
      !client ||
      partyRoleRef.current !== 'host' ||
      !pm.pendingFinalShowdown
    ) {
      return;
    }
    const { nextState, record } = resolveEliminationFinal(pm);
    setPartyMatch(nextState);
    partyMatchRef.current = nextState;
    setPartyRevealRecord(record);
    setPartyRevealSettled(false);
    setPartyViewMode('revealing');
    soundEngine.playDividerLift();
    if (record.isCloseCall) {
      setTimeout(() => soundEngine.playCloseCallSlide(), 550);
    }
    client.send({
      type: 'PARTY_RUN_FINAL',
      matchId: pm.matchId,
      nextState,
      record,
    });
  }, []);

  const connectPartyRoom = useCallback(
    (code: string, role: 'host' | 'guest', format: PartyFormat = 'race') => {
      partyClientRef.current?.destroy();
      roomClientRef.current?.destroy();
      roomClientRef.current = null;

      const clean = normalizeRoomCode(code);
      partyHostIdRef.current = null;
      partyKickedIdsRef.current = new Set();
      setMode(format);
      setPartyRole(role);
      partyRoleRef.current = role;
      setPartyRoomCode(clean);
      setPartyTransportStatus('connecting');
      setPartyError(null);
      setPartyMatch(null);
      partyMatchRef.current = null;
      setPartyRoundDeadline(null);
      setPartyTimeLeft(null);

      const initialSettings: PartySettings = {
        ...partySettingsRef.current,
        format,
        visibility: visibilityRef.current,
      };
      setPartySettings(initialSettings);
      partySettingsRef.current = initialSettings;

      try {
        const u = new URL(window.location.href);
        u.searchParams.delete('room');
        u.searchParams.delete('party');
        u.searchParams.delete('race');
        u.searchParams.delete('elim');
        u.searchParams.set(format === 'elimination' ? 'elim' : 'race', clean);
        window.history.replaceState({}, '', u.toString());
      } catch {
        // ignore
      }

      const client = new PartyRoomClient(clean, {
        onStatusChange: (status) => {
          setPartyTransportStatus(status);
        },
        onMessage: (payload: PartyWirePayload, senderId: string) => {
          // ---- Sender binding ----
          if (role === 'host') {
            // Players may only speak for themselves.
            if ('playerId' in payload && payload.playerId !== senderId) return;
            if (
              payload.type !== 'PARTY_JOIN_REQ' &&
              !partyPlayersRef.current.some((p) => p.id === senderId && !p.isBot)
            ) {
              return;
            }
          } else {
            if (partyHostIdRef.current === null && payload.type === 'PARTY_ROSTER') {
              const claimsHost = payload.players.some(
                (p) => p.isHost && p.id === senderId,
              );
              if (!claimsHost) return;
              partyHostIdRef.current = senderId;
            }
            // Guests only take instructions from the seated host.
            if (senderId !== partyHostIdRef.current) return;
          }

          if (payload.type === 'PARTY_JOIN_REQ' && role === 'host') {
            const current = partyPlayersRef.current;
            const existing = current.find((p) => p.id === payload.playerId);
            if (existing) {
              broadcastPartyRoster(current);
              return;
            }
            if (partyKickedIdsRef.current.has(payload.playerId)) {
              client.send({
                type: 'PARTY_ROOM_FULL',
                targetPlayerId: payload.playerId,
                reason: 'The host removed you from this room.',
              });
              return;
            }
            if (partyMatchRef.current) {
              client.send({
                type: 'PARTY_ROOM_FULL',
                targetPlayerId: payload.playerId,
                reason: 'This match has already started.',
              });
              return;
            }
            const maxSeats = getFormatPlayerLimits(
              partySettingsRef.current.format,
            ).max;
            if (current.length >= maxSeats) {
              client.send({
                type: 'PARTY_ROOM_FULL',
                targetPlayerId: payload.playerId,
                reason: `Room is full (${maxSeats}/${maxSeats} players).`,
              });
              return;
            }
            const assignedFlavor = pickUnusedPartyFlavor(
              payload.flavor,
              current,
            );
            const cleanName =
              payload.name.trim().slice(0, 16) || `Player ${current.length + 1}`;
            const nextList: PartyPlayer[] = [
              ...current,
              {
                id: payload.playerId,
                name: cleanName,
                flavor: assignedFlavor,
                isHost: false,
                isBot: false,
                connected: true,
              },
            ];
            setPartyPlayers(nextList);
            partyPlayersRef.current = nextList;
            broadcastPartyRoster(nextList);
          } else if (payload.type === 'PARTY_ROSTER' && role === 'guest') {
            setPartyPlayers(payload.players);
            partyPlayersRef.current = payload.players;
            setPartySettings(payload.settings);
            partySettingsRef.current = payload.settings;
            setMode(payload.settings.format);
            setVisibility(payload.settings.visibility);
            const me = payload.players.find((p) => p.id === client.senderId);
            if (me) {
              setPartyMyFlavor(me.flavor);
              partyMyFlavorRef.current = me.flavor;
            }
            if (payload.started && payload.matchState && !partyMatchRef.current) {
              startPartyRoundUI(payload.matchState, client.senderId);
            }
          } else if (payload.type === 'PARTY_ROOM_FULL' && role === 'guest') {
            if (payload.targetPlayerId === client.senderId) {
              setPartyError(payload.reason);
            }
          } else if (payload.type === 'PARTY_UPDATE_PROFILE' && role === 'host') {
            const current = partyPlayersRef.current;
            const others = current.filter((p) => p.id !== payload.playerId);
            const assignedFlavor = pickUnusedPartyFlavor(
              payload.flavor,
              others,
            );
            const nextList = current.map((p) =>
              p.id === payload.playerId
                ? {
                    ...p,
                    name: payload.name.trim().slice(0, 16) || p.name,
                    flavor: assignedFlavor,
                  }
                : p,
            );
            setPartyPlayers(nextList);
            partyPlayersRef.current = nextList;
            broadcastPartyRoster(nextList);
          } else if (payload.type === 'PARTY_LEAVE' && role === 'host') {
            if (!partyMatchRef.current) {
              const nextList = partyPlayersRef.current.filter(
                (p) => p.id !== payload.playerId,
              );
              setPartyPlayers(nextList);
              partyPlayersRef.current = nextList;
              broadcastPartyRoster(nextList);
            }
          } else if (payload.type === 'PARTY_START_MATCH' && role === 'guest') {
            startPartyRoundUI(
              payload.matchState,
              client.senderId,
              payload.roundStartedAt,
            );
          } else if (payload.type === 'PARTY_COMMIT' && role === 'host') {
            const pm = partyMatchRef.current;
            if (!pm || payload.matchId !== pm.matchId || payload.round !== pm.roundNumber) {
              return;
            }
            if (isPlayerEliminated(pm, payload.playerId)) return;
            const sync = partyRoundSyncRef.current;
            const decision = decideCommit({
              existingHash: sync.commitsByPlayer[payload.playerId],
              incomingHash: payload.hash,
              revealsLocked: sync.revealRequestedForRound === pm.roundNumber,
            });
            if (decision === 'reject') return;
            sync.commitsByPlayer[payload.playerId] = payload.hash;
            const alive = getAlivePartyPlayers(pm);
            const botIds = alive.filter((p) => p.isBot).map((p) => p.id);
            const locked = [...botIds, ...Object.keys(sync.commitsByPlayer)];
            setPartyLockedIds(locked);
            client.send({
              type: 'PARTY_LOCK_STATUS',
              matchId: pm.matchId,
              round: pm.roundNumber,
              lockedIds: locked,
            });
            hostRequestPartyReveal(false);
          } else if (payload.type === 'PARTY_LOCK_STATUS' && role === 'guest') {
            const pm = partyMatchRef.current;
            if (!pm || payload.matchId !== pm.matchId || payload.round !== pm.roundNumber) {
              return;
            }
            setPartyLockedIds(payload.lockedIds);
          } else if (payload.type === 'PARTY_REQUEST_REVEAL' && role === 'guest') {
            const pm = partyMatchRef.current;
            if (!pm || payload.matchId !== pm.matchId || payload.round !== pm.roundNumber) {
              return;
            }
            const myCommit = partyRoundSyncRef.current.myCommit;
            if (myCommit && myCommit.round === pm.roundNumber) {
              client.send({
                type: 'PARTY_REVEAL_SUBMIT',
                matchId: pm.matchId,
                round: pm.roundNumber,
                playerId: client.senderId,
                pourUnits: myCommit.pourUnits,
                salt: myCommit.salt,
              });
            }
          } else if (payload.type === 'PARTY_REVEAL_SUBMIT' && role === 'host') {
            const pm = partyMatchRef.current;
            if (!pm || payload.matchId !== pm.matchId || payload.round !== pm.roundNumber) {
              return;
            }
            const sync = partyRoundSyncRef.current;
            const expectedHash = sync.commitsByPlayer[payload.playerId];
            if (!expectedHash) return;
            void verifyReveal({
              roomCode: client.roomCode,
              matchId: pm.matchId,
              round: pm.roundNumber,
              role: payload.playerId,
              pourUnits: payload.pourUnits,
              salt: payload.salt,
              expectedHash,
              maxAllowedUnits: getPartyMaxPourTenths(pm, payload.playerId),
            }).then((ok) => {
              if (!ok) return;
              sync.revealsByPlayer[payload.playerId] = payload.pourUnits;
              hostTryResolvePartyRound();
            });
          } else if (payload.type === 'PARTY_ROUND_RESOLVED' && role === 'guest') {
            const pm = partyMatchRef.current;
            if (!pm || payload.matchId !== pm.matchId) return;
            setPartyMatch(payload.nextState);
            partyMatchRef.current = payload.nextState;
            setPartyRevealRecord(payload.record);
            setPartyRevealSettled(false);
            setPartyViewMode('revealing');
            setPartyRoundDeadline(null);
            setPartyTimeLeft(null);
            soundEngine.playDividerLift();
            if (payload.record.isCloseCall) {
              setTimeout(() => soundEngine.playCloseCallSlide(), 520);
            }
          } else if (payload.type === 'PARTY_RUN_FINAL' && role === 'guest') {
            const pm = partyMatchRef.current;
            if (!pm || payload.matchId !== pm.matchId) return;
            setPartyMatch(payload.nextState);
            partyMatchRef.current = payload.nextState;
            setPartyRevealRecord(payload.record);
            setPartyRevealSettled(false);
            setPartyViewMode('revealing');
            setPartyRoundDeadline(null);
            setPartyTimeLeft(null);
            soundEngine.playDividerLift();
            if (payload.record.isCloseCall) {
              setTimeout(() => soundEngine.playCloseCallSlide(), 550);
            }
          } else if (payload.type === 'PARTY_NEXT_ROUND' && role === 'guest') {
            const pm = partyMatchRef.current;
            if (!pm || payload.matchId !== pm.matchId) return;
            startPartyRoundUI(pm, client.senderId, payload.roundStartedAt);
          }
        },
      });

      partyClientRef.current = client;
      setPartyMyId(client.senderId);
      partyMyIdRef.current = client.senderId;

      if (role === 'host') {
        const hostName =
          partyMyNameRef.current === 'Player'
            ? 'Host'
            : partyMyNameRef.current.trim() || 'Host';
        setPartyMyName(hostName);
        partyMyNameRef.current = hostName;
        const initialRoster: PartyPlayer[] = [
          {
            id: client.senderId,
            name: hostName,
            flavor: partyMyFlavorRef.current,
            isHost: true,
            isBot: false,
            connected: true,
          },
        ];
        setPartyPlayers(initialRoster);
        partyPlayersRef.current = initialRoster;
      } else {
        setPartyPlayers([]);
        partyPlayersRef.current = [];
      }
    },
    [
      broadcastPartyRoster,
      hostRequestPartyReveal,
      hostTryResolvePartyRound,
      pickUnusedPartyFlavor,
      startPartyRoundUI,
    ],
  );

  // Auto-join if ?race=CODE, ?elim=CODE, ?party=CODE, or ?room=CODE is present on first load
  useEffect(() => {
    const initialParty = readPartyInviteFromUrl();
    if (initialParty) {
      connectPartyRoom(initialParty.code, 'guest', initialParty.format);
    } else {
      const initialCode = readRoomCodeFromUrl();
      if (initialCode) {
        connectOnlineRoom(initialCode, 'guest');
      }
    }
    return () => {
      roomClientRef.current?.destroy();
      partyClientRef.current?.destroy();
    };
  }, [connectOnlineRoom, connectPartyRoom]);

  // Party Guest periodic JOIN_REQ until seated in roster
  useEffect(() => {
    if (partyRole !== 'guest' || !partyRoomCode || !partyMyId || partyError) return;
    const isSeated = partyPlayers.some((p) => p.id === partyMyId);
    if (isSeated) return;
    const sendJoin = () => {
      partyClientRef.current?.send({
        type: 'PARTY_JOIN_REQ',
        playerId: partyMyId,
        name: partyMyNameRef.current.trim() || 'Guest',
        flavor: partyMyFlavorRef.current,
      });
    };
    sendJoin();
    const id = window.setInterval(sendJoin, 1200);
    return () => window.clearInterval(id);
  }, [partyRole, partyRoomCode, partyMyId, partyPlayers, partyError, partyTransportStatus]);

  // Keep Party visibility in sync with shared visibility toggle
  useEffect(() => {
    if ((mode === 'race' || mode === 'elimination') && partyRole === 'host' && !partyMatch) {
      const nextSettings: PartySettings = {
        ...partySettingsRef.current,
        visibility,
      };
      setPartySettings(nextSettings);
      partySettingsRef.current = nextSettings;
      broadcastPartyRoster(partyPlayersRef.current, nextSettings);
    }
  }, [mode, partyRole, partyMatch, visibility, broadcastPartyRoster]);

  const handleLeaveParty = () => {
    if (partyClientRef.current && partyMyIdRef.current) {
      partyClientRef.current.send({
        type: 'PARTY_LEAVE',
        playerId: partyMyIdRef.current,
      });
      partyClientRef.current.destroy();
      partyClientRef.current = null;
    }
    setPartyRoomCode(null);
    setPartyRole(null);
    partyRoleRef.current = null;
    partyHostIdRef.current = null;
    setPartyPlayers([]);
    partyPlayersRef.current = [];
    setPartyMatch(null);
    partyMatchRef.current = null;
    setPartyTransportStatus('idle');
    setPartyError(null);
    setPartySummaryOpen(false);
    setPartyRoundDeadline(null);
    setPartyTimeLeft(null);
    try {
      const u = new URL(window.location.href);
      u.searchParams.delete('party');
      u.searchParams.delete('race');
      u.searchParams.delete('elim');
      window.history.replaceState({}, '', u.toString());
    } catch {
      // ignore
    }
  };

  const handlePartyNameChange = (name: string) => {
    setPartyMyName(name);
    partyMyNameRef.current = name;
    const myId = partyMyIdRef.current;
    if (!myId || !partyRoomCode) return;
    if (partyRoleRef.current === 'host') {
      const nextList = partyPlayersRef.current.map((p) =>
        p.id === myId ? { ...p, name: name.trim().slice(0, 16) || 'Host' } : p,
      );
      setPartyPlayers(nextList);
      partyPlayersRef.current = nextList;
      broadcastPartyRoster(nextList);
    } else {
      partyClientRef.current?.send({
        type: 'PARTY_UPDATE_PROFILE',
        playerId: myId,
        name,
        flavor: partyMyFlavorRef.current,
      });
    }
  };

  const handlePartyFlavorChange = (flavor: FlavorId) => {
    setPartyMyFlavor(flavor);
    partyMyFlavorRef.current = flavor;
    const myId = partyMyIdRef.current;
    if (!myId || !partyRoomCode) return;
    if (partyRoleRef.current === 'host') {
      const nextList = partyPlayersRef.current.map((p) =>
        p.id === myId ? { ...p, flavor } : p,
      );
      setPartyPlayers(nextList);
      partyPlayersRef.current = nextList;
      broadcastPartyRoster(nextList);
    } else {
      partyClientRef.current?.send({
        type: 'PARTY_UPDATE_PROFILE',
        playerId: myId,
        name: partyMyNameRef.current,
        flavor,
      });
    }
  };

  const handlePartyTimerChange = (roundTimerSec: 0 | 30) => {
    const nextSettings: PartySettings = {
      ...partySettingsRef.current,
      roundTimerSec,
    };
    setPartySettings(nextSettings);
    partySettingsRef.current = nextSettings;
    broadcastPartyRoster(partyPlayersRef.current, nextSettings);
  };

  const handleAddPartyBot = () => {
    if (partyRoleRef.current !== 'host') return;
    const current = partyPlayersRef.current;
    const maxSeats = getFormatPlayerLimits(partySettingsRef.current.format).max;
    if (current.length >= maxSeats) return;
    const usedNames = new Set(current.map((p) => p.name));
    const botName =
      BOT_NAMES.find((n) => !usedNames.has(n)) ?? `Bot ${current.length + 1}`;
    const flavor = pickUnusedPartyFlavor(
      FLAVOR_LIST[current.length % FLAVOR_LIST.length].id,
      current,
    );
    const nextList: PartyPlayer[] = [
      ...current,
      {
        id: `bot_${Date.now().toString(36)}_${current.length}`,
        name: botName,
        flavor,
        isHost: false,
        isBot: true,
        connected: true,
      },
    ];
    setPartyPlayers(nextList);
    partyPlayersRef.current = nextList;
    broadcastPartyRoster(nextList);
  };

  const handleFillPartyMinBots = () => {
    if (partyRoleRef.current !== 'host') return;
    const limits = getFormatPlayerLimits(partySettingsRef.current.format);
    let nextList = [...partyPlayersRef.current];
    while (nextList.length < limits.min) {
      const usedNames = new Set(nextList.map((p) => p.name));
      const botName =
        BOT_NAMES.find((n) => !usedNames.has(n)) ?? `Bot ${nextList.length + 1}`;
      const flavor = pickUnusedPartyFlavor(
        FLAVOR_LIST[nextList.length % FLAVOR_LIST.length].id,
        nextList,
      );
      nextList.push({
        id: `bot_${Date.now().toString(36)}_${nextList.length}`,
        name: botName,
        flavor,
        isHost: false,
        isBot: true,
        connected: true,
      });
    }
    setPartyPlayers(nextList);
    partyPlayersRef.current = nextList;
    broadcastPartyRoster(nextList);
  };

  const handleRemovePartyPlayer = (playerId: string) => {
    if (partyRoleRef.current !== 'host') return;
    const removed = partyPlayersRef.current.find((p) => p.id === playerId);
    if (removed && !removed.isBot) partyKickedIdsRef.current.add(playerId);
    const nextList = partyPlayersRef.current.filter((p) => p.id !== playerId);
    setPartyPlayers(nextList);
    partyPlayersRef.current = nextList;
    broadcastPartyRoster(nextList);
  };

  const handleStartPartyMatch = () => {
    if (partyRoleRef.current !== 'host' || !partyClientRef.current) return;
    const limits = getFormatPlayerLimits(partySettingsRef.current.format);
    if (
      partyPlayersRef.current.length < limits.min ||
      partyPlayersRef.current.length > limits.max
    ) {
      return;
    }
    const pm = createPartyMatchState({
      roomCode: partyClientRef.current.roomCode,
      players: partyPlayersRef.current,
      settings: {
        ...partySettingsRef.current,
        visibility: visibilityRef.current,
      },
    });
    const roundStartedAt = Date.now();
    partyClientRef.current.send({
      type: 'PARTY_START_MATCH',
      matchState: pm,
      roundStartedAt,
    });
    startPartyRoundUI(pm, partyMyIdRef.current, roundStartedAt);
  };

  const handlePartyLockIn = useCallback(async () => {
    const pm = partyMatchRef.current;
    const client = partyClientRef.current;
    const myId = partyMyIdRef.current;
    if (!pm || !client || !myId || partyViewMode !== 'pouring') return;
    if (isPlayerEliminated(pm, myId)) return;

    isPouringRef.current = false;
    dumpingAllRef.current = false;
    setIsPouring(false);
    soundEngine.stopPour();
    soundEngine.playLockIn();

    const poured = Math.round(glassRef.current);
    const salt = generateSalt();
    const hash = await computeCommitHash({
      roomCode: client.roomCode,
      matchId: pm.matchId,
      round: pm.roundNumber,
      role: myId,
      pourUnits: poured,
      salt,
    });

    partyRoundSyncRef.current.myCommit = {
      round: pm.roundNumber,
      pourUnits: poured,
      salt,
      hash,
    };
    setPartyViewMode('waiting_opponent');

    if (partyRoleRef.current === 'host') {
      partyRoundSyncRef.current.commitsByPlayer[myId] = hash;
      const alive = getAlivePartyPlayers(pm);
      const botIds = alive.filter((p) => p.isBot).map((p) => p.id);
      const locked = [
        ...botIds,
        ...Object.keys(partyRoundSyncRef.current.commitsByPlayer),
      ];
      setPartyLockedIds(locked);
      client.send({
        type: 'PARTY_LOCK_STATUS',
        matchId: pm.matchId,
        round: pm.roundNumber,
        lockedIds: locked,
      });
      hostRequestPartyReveal(false);
    } else {
      client.send({
        type: 'PARTY_COMMIT',
        matchId: pm.matchId,
        round: pm.roundNumber,
        playerId: myId,
        hash,
      });
    }
  }, [hostRequestPartyReveal, partyViewMode]);

  // 30-second blind pour countdown timer + auto-lock on expiry
  useEffect(() => {
    if (!partyMatch || partyViewMode === 'revealing' || !partyRoundDeadline) {
      return;
    }
    const tickTimer = () => {
      const remSec = Math.max(
        0,
        Math.ceil((partyRoundDeadline - Date.now()) / 1000),
      );
      setPartyTimeLeft(remSec);
      if (remSec <= 0) {
        if (partyViewMode === 'pouring') {
          void handlePartyLockIn();
        }
        if (partyRoleRef.current === 'host') {
          window.setTimeout(() => {
            hostRequestPartyReveal(true);
          }, 1500);
        }
      }
    };
    tickTimer();
    const id = window.setInterval(tickTimer, 250);
    return () => window.clearInterval(id);
  }, [
    partyMatch,
    partyViewMode,
    partyRoundDeadline,
    handlePartyLockIn,
    hostRequestPartyReveal,
  ]);

  const handlePartyNextRound = useCallback(() => {
    const pm = partyMatchRef.current;
    const client = partyClientRef.current;
    if (!pm || !client || partyRoleRef.current !== 'host') return;
    if (pm.winnerIds.length > 0 || pm.pendingFinalShowdown) return;
    const roundStartedAt = Date.now();
    client.send({
      type: 'PARTY_NEXT_ROUND',
      matchId: pm.matchId,
      roundNumber: pm.roundNumber,
      roundStartedAt,
    });
    startPartyRoundUI(pm, partyMyIdRef.current, roundStartedAt);
  }, [startPartyRoundUI]);

  const handlePartyRevealSettled = useCallback(() => {
    setPartyRevealSettled(true);
    const pm = partyMatchRef.current;
    const rec = partyRevealRecord;
    const myId = partyMyIdRef.current;
    if (!pm || !rec) return;
    if (pm.winnerIds.length > 0) {
      soundEngine.playRoundResult('match_win');
    } else if (
      rec.outcome === 'tie_push' ||
      rec.outcome === 'zero_standoff' ||
      rec.outcome === 'no_elimination_tie'
    ) {
      soundEngine.playRoundResult('tie');
    } else if (rec.outcome === 'eliminated') {
      soundEngine.playRoundResult(
        myId && rec.eliminatedIds.includes(myId) ? 'loss' : 'win',
      );
    } else {
      soundEngine.playRoundResult(rec.winnerId === myId ? 'win' : 'loss');
    }
  }, [partyRevealRecord]);

  // Guest periodic JOIN_REQ until connected to host
  useEffect(() => {
    if (onlineRole !== 'guest' || !roomCode || peerConnected || onlineError) return;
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
  }, [onlineRole, roomCode, peerConnected, onlineError, transportStatus]);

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
    setOnlineError(null);
    onlinePeerIdRef.current = null;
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
    const activeMode = partyMatchRef.current ? partyViewMode : viewMode;
    if (
      activeMode !== 'pouring' ||
      bottleRef.current <= 0 ||
      glassRef.current >= maxGlassForTurnRef.current
    ) {
      return;
    }
    isPouringRef.current = true;
    setIsPouring(true);
  }, [partyViewMode, viewMode]);

  const handlePourEnd = useCallback(() => {
    isPouringRef.current = false;
    setIsPouring(false);
  }, []);

  const handleDrip = useCallback(() => {
    const activeMode = partyMatchRef.current ? partyViewMode : viewMode;
    const roomLeft = Math.max(0, maxGlassForTurnRef.current - glassRef.current);
    if (activeMode !== 'pouring' || bottleRef.current <= 0 || roomLeft <= 0) return;
    const amt = Math.min(bottleRef.current, roomLeft, DRIP_AMOUNT_TENTHS);
    glassRef.current = Math.min(maxGlassForTurnRef.current, glassRef.current + amt);
    bottleRef.current = Math.max(0, startRoundBottleRef.current - glassRef.current);
    setBottleTenths(Math.round(bottleRef.current));
    setGlassTenths(Math.round(glassRef.current));
    setDripPulseCount((c) => c + 1);
    soundEngine.playDrip(Math.min(1, glassRef.current / GLASS_CAPACITY_TENTHS));
  }, [partyViewMode, viewMode]);

  const handleDumpAll = useCallback(() => {
    const activeMode = partyMatchRef.current ? partyViewMode : viewMode;
    if (activeMode !== 'pouring' || bottleRef.current <= 0) return;
    dumpingAllRef.current = true;
    isPouringRef.current = true;
    setIsPouring(true);
  }, [partyViewMode, viewMode]);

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
    if (partyRoomCode || partyMatch) {
      handleLeaveParty();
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

  // Party Mode derived display values (spoiler-free during divider lift)
  const partyMyPlayer = partyMatch?.players.find((p) => p.id === partyMyId);
  const partyHideOutcome =
    partyViewMode === 'revealing' &&
    !partyRevealSettled &&
    partyRevealRecord !== null;
  const partyDisplayScores = (() => {
    if (!partyMatch) return {};
    if (partyHideOutcome) {
      const prev = partyMatch.history[partyMatch.history.length - 2];
      if (prev) return prev.scoresAfter;
      const zeros: Record<string, number> = {};
      for (const p of partyMatch.players) zeros[p.id] = 0;
      return zeros;
    }
    return partyMatch.scores;
  })();
  const partyDisplayEliminatedIds = (() => {
    if (!partyMatch) return [];
    if (partyHideOutcome && partyRevealRecord) {
      const newlyOut = new Set(partyRevealRecord.eliminatedIds);
      return partyMatch.eliminatedIds.filter((id) => !newlyOut.has(id));
    }
    return partyMatch.eliminatedIds;
  })();
  const partyDisplayRound =
    partyMatch && partyViewMode === 'revealing' && partyRevealRecord
      ? partyRevealRecord.roundNumber
      : partyMatch?.roundNumber ?? 1;
  const partyDisplayIsFinal = Boolean(
    partyViewMode === 'revealing' && partyRevealRecord?.isFinalBottleShowdown,
  );
  const partyAliveCount = partyMatch ? getAlivePartyPlayers(partyMatch).length : 0;
  const partyMyEliminated = Boolean(
    partyMatch && partyMyId && isPlayerEliminated(partyMatch, partyMyId),
  );
  const partyMinPour =
    partyMatch && partyMyId ? getPartyMinPourTenths(partyMatch, partyMyId) : 0;
  const partyCanLockIn = glassTenths >= partyMinPour;
  const partyIsGlassFull = glassTenths >= GLASS_CAPACITY_TENTHS;
  const partyMyRevealEntry =
    partyViewMode === 'revealing' && partyRevealRecord && partyMyId
      ? partyRevealRecord.entries.find((e) => e.playerId === partyMyId)
      : null;

  return (
    <div className="app-shell">
      {!match && !partyMatch ? (
        <LobbyScreen
          mode={mode}
          onModeChange={(nextMode) => {
            if (mode === 'online' && nextMode !== 'online' && roomCode) {
              handleLeaveRoom();
            }
            if (
              (mode === 'race' || mode === 'elimination') &&
              nextMode !== mode &&
              partyRoomCode
            ) {
              handleLeaveParty();
            }
            if (nextMode === 'race' || nextMode === 'elimination') {
              const nextSettings: PartySettings = {
                ...partySettingsRef.current,
                format: nextMode,
              };
              setPartySettings(nextSettings);
              partySettingsRef.current = nextSettings;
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
          onlineError={onlineError}
          onCreateRoom={() => connectOnlineRoom(generateRoomCode(), 'host')}
          onJoinRoom={(code) => connectOnlineRoom(code, 'guest')}
          onLeaveRoom={handleLeaveRoom}
          onStartOnlineMatch={handleStartOnlineMatch}
          partyRole={partyRole}
          partyRoomCode={partyRoomCode}
          partyTransportStatus={partyTransportStatus}
          partyPlayers={partyPlayers}
          partyMyId={partyMyId}
          partyMyName={partyMyName}
          partyMyFlavor={partyMyFlavor}
          partySettings={partySettings}
          partyError={partyError}
          onPartyNameChange={handlePartyNameChange}
          onPartyFlavorChange={handlePartyFlavorChange}
          onPartyTimerChange={handlePartyTimerChange}
          onCreateParty={(fmt) =>
            connectPartyRoom(generateRoomCode(), 'host', fmt)
          }
          onJoinParty={(code, fmt) => connectPartyRoom(code, 'guest', fmt)}
          onLeaveParty={handleLeaveParty}
          onAddPartyBot={handleAddPartyBot}
          onFillPartyMinBots={handleFillPartyMinBots}
          onRemovePartyPlayer={handleRemovePartyPlayer}
          onStartPartyMatch={handleStartPartyMatch}
        />
      ) : partyMatch ? (
        <>
          <PartyHUD
            match={partyMatch}
            myPlayerId={partyMyId ?? ''}
            displayScores={partyDisplayScores}
            displayEliminatedIds={partyDisplayEliminatedIds}
            displayEliminatedRound={partyMatch.eliminatedRound}
            displayRoundNumber={partyDisplayRound}
            displayIsFinal={partyDisplayIsFinal}
            lockedIds={partyLockedIds}
            showLockedStatus={partyViewMode !== 'revealing'}
            timeLeftSec={partyTimeLeft}
            transportStatus={partyTransportStatus}
            muted={muted}
            onToggleMute={handleToggleMute}
            onOpenRules={() => setRulesOpen(true)}
            onExitToLobby={handleExitToLobby}
          />

          <main className="stage-wrap">
            {partyViewMode === 'revealing' && partyRevealRecord ? (
              <PartyRevealStage
                match={partyMatch}
                myPlayerId={partyMyId ?? ''}
                record={partyRevealRecord}
                onRevealSettled={handlePartyRevealSettled}
              />
            ) : (
              <>
                {isPartyAntiStallActive(partyMatch) && (
                  <div className="stage-banner gold">
                    ANTI-STALL ACTIVE: AT LEAST 1 DRIP REQUIRED THIS ROUND
                  </div>
                )}
                <TableCanvas
                  viewMode={partyViewMode}
                  activeSlot="p1"
                  localRole="p1"
                  p1Flavor={partyMyPlayer?.flavor ?? partyMyFlavor}
                  p2Flavor="punch"
                  p1Name={partyMyPlayer?.name ?? 'You'}
                  p2Name="Group"
                  visibility={partyMatch.settings.visibility}
                  isSuddenDeath={false}
                  activeGlassTenths={glassTenths}
                  activeBottleTenths={bottleTenths}
                  bottleCapacityTenths={partyMatch.bottleCapacityTenths}
                  isPouring={isPouring}
                  flowIntensity={flowIntensity}
                  opponentLocked={partyLockedIds.length >= partyAliveCount - 1}
                  dividerBadgeTitle={`${partyLockedIds.length} / ${partyAliveCount} LOCKED IN`}
                  dividerBadgeSubtitle={
                    partyMatch.format === 'elimination'
                      ? 'Lowest pour eliminated'
                      : 'Highest pour wins 1 pt'
                  }
                  revealRecord={null}
                  dripPulseCount={dripPulseCount}
                  canPour={
                    partyViewMode === 'pouring' &&
                    !partyMyEliminated &&
                    bottleTenths > 0 &&
                    !partyIsGlassFull
                  }
                  onPourStart={handlePourStart}
                  onPourEnd={handlePourEnd}
                />
              </>
            )}
          </main>

          <ActionBar
            mode={partyViewMode}
            flavorId={partyMyPlayer?.flavor ?? partyMyFlavor}
            isPouring={isPouring}
            glassTenths={glassTenths}
            bottleTenths={bottleTenths}
            isGlassFull={partyIsGlassFull}
            isSuddenDeath={false}
            antiStallRequired={isPartyAntiStallActive(partyMatch)}
            canLockIn={partyCanLockIn}
            revealSettled={partyRevealSettled}
            waitingNextOnline={partyRole !== 'host'}
            waitingNextLabel="WAITING FOR HOST..."
            waitingOpponentTitle={`LOCKED IN (${partyLockedIds.length} / ${partyAliveCount})`}
            waitingOpponentSubtitle="All screens will lift simultaneously"
            canForceReveal={
              partyRole === 'host' && partyLockedIds.length < partyAliveCount
            }
            onForceReveal={() => hostRequestPartyReveal(true)}
            matchEnded={partyMatch.winnerIds.length > 0}
            pendingFinalShowdown={partyMatch.pendingFinalShowdown}
            onRunFinalShowdown={handleRunEliminationFinal}
            isEliminatedSpectator={partyMyEliminated}
            eliminatedRoundNum={
              partyMyId ? partyMatch.eliminatedRound[partyMyId] : undefined
            }
            showMeters={true}
            bottleCapacityTenths={partyMatch.bottleCapacityTenths}
            meterBottleLabel="YOUR BOTTLE"
            meterGlassLabel="YOUR GLASS"
            meterBottleTenths={
              partyMyRevealEntry
                ? partyMyRevealEntry.remainingAfter
                : bottleTenths
            }
            meterGlassTenths={
              partyMyRevealEntry ? partyMyRevealEntry.pour : glassTenths
            }
            onPourStart={handlePourStart}
            onPourEnd={handlePourEnd}
            onDrip={handleDrip}
            onDumpAll={handleDumpAll}
            onLockIn={() => void handlePartyLockIn()}
            onNextRound={handlePartyNextRound}
            onShowSummary={() => setPartySummaryOpen(true)}
          />
        </>
      ) : match ? (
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
      ) : null}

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

      <PartySummaryModal
        open={partySummaryOpen}
        match={partyMatch}
        myPlayerId={partyMyId ?? ''}
        isHost={partyRole === 'host'}
        onRematch={handleStartPartyMatch}
        onExitToLobby={handleExitToLobby}
        onClose={() => setPartySummaryOpen(false)}
      />
    </div>
  );
}

export default App;
