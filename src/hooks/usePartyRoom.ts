import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FLAVOR_LIST,
  type BottleVisibility,
  type FlavorId,
  type GameMode,
  type TransportStatus,
} from '../engine/types';
import { GLASS_CAPACITY_TENTHS } from '../engine/rules';
import { computeCommitHash, generateSalt, verifyReveal } from '../engine/commitReveal';
import {
  DEFAULT_ROUND_TIMER_SEC,
  type PartyFormat,
  type PartyMatchState,
  type PartyPlayer,
  type PartyRoundRecord,
  type PartySettings,
  type PartyWirePayload,
} from '../engine/partyTypes';
import {
  createPartyMatchState,
  decidePartyBotPour,
  getAlivePartyPlayers,
  getFormatPlayerLimits,
  getPartyMaxPourTenths,
  getPartyMinPourTenths,
  isPlayerEliminated,
  resolveEliminationFinal,
  resolvePartyRound,
} from '../engine/partyRules';
import {
  initialPartySync,
  partyLockedIds as computeLockedIds,
  planRevealRequest,
  recordPartyCommit,
  recordVerifiedReveal,
  takeResolvablePours,
  type PartyRoundSync,
} from '../engine/partySync';
import { PartyRoomClient, readPartyInviteFromUrl } from '../engine/partyNetwork';
import {
  NEEDS_SECURE_CONTEXT_MESSAGE,
  loadIdentity,
  readHostPinFromUrl,
  writeHostPinToUrl,
  type Identity,
} from '../engine/envelopeCrypto';
import { normalizeRoomCode } from '../engine/network';
import { soundEngine } from '../engine/audio';
import type { StageViewMode } from '../components/TableCanvas';
import type { PourLoop } from './usePourLoop';

/** Host resolves this long after requesting reveals, even if some are missing. */
const REVEAL_DEADLINE_MS = 8000;
/** Grace after the round timer before the host forces reveals. */
const TIMER_GRACE_MS = 2500;
const PING_INTERVAL_MS = 5000;
const STALE_AFTER_MS = 20000;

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

export interface PartyRoomDeps {
  /** Currently selected lobby mode (party effects only run in race/elim). */
  mode: GameMode;
  /** Shared hidden/visible bottles toggle. */
  visibility: BottleVisibility;
  pour: PourLoop;
  setMode: (mode: GameMode) => void;
  setVisibility: (v: BottleVisibility) => void;
  /** Called before joining a party room (e.g. leave any 1v1 room). */
  onBeforeConnect: () => void;
}

/**
 * Party mode (Race 3–5P, Elimination 6–10P): lobby roster, host-authoritative
 * rounds with commit-reveal, timers, and the derived values the UI renders.
 */
export function usePartyRoom(deps: PartyRoomDeps) {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const { mode, visibility } = deps;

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
  /** Bumped on every connect/leave so a late identity load is ignored. */
  const partyConnectGenRef = useRef(0);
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

  const partyRoundSyncRef = useRef<PartyRoundSync>(initialPartySync());
  /** `${matchId}:${round}` of the round currently in play (guards re-delivery). */
  const partyActiveRoundRef = useRef<string | null>(null);
  /** Guests: best estimate of (host clock − local clock), in ms. */
  const hostClockOffsetRef = useRef<number | null>(null);
  /** Guests: when we last heard from the host. */
  const hostLastHeardRef = useRef(0);
  const [partyHostStale, setPartyHostStale] = useState(false);
  /** Host: timer that force-resolves a round if reveals don't all arrive. */
  const revealDeadlineTimerRef = useRef<number | null>(null);
  /** Round for which the timer's auto-lock / forced reveal already fired. */
  const timerFiredForRef = useRef<string | null>(null);
  const lockingInRef = useRef(false);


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

  const clearRevealDeadline = () => {
    if (revealDeadlineTimerRef.current !== null) {
      window.clearTimeout(revealDeadlineTimerRef.current);
      revealDeadlineTimerRef.current = null;
    }
  };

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

      partyRoundSyncRef.current = initialPartySync();
      partyActiveRoundRef.current = `${nextPartyMatch.matchId}:${nextPartyMatch.roundNumber}`;
      lockingInRef.current = false;
      const client = partyClientRef.current;
      client?.clearSticky('commit');
      client?.clearSticky('reveal');
      client?.clearSticky('resolved');
      client?.clearSticky('revealReq');
      clearRevealDeadline();

      const timerSec = nextPartyMatch.settings.roundTimerSec;
      if (timerSec > 0) {
        // roundStartedAt is on the host's clock; convert to ours.
        const offset =
          partyRoleRef.current === 'host' ? 0 : (hostClockOffsetRef.current ?? 0);
        const startTs =
          roundStartedAt !== undefined ? roundStartedAt - offset : Date.now();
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
      depsRef.current.pour.resetPourBuffer(myRem, false);
    },
    [],
  );

  const hostTryResolvePartyRound = useCallback((force = false) => {
    const pm = partyMatchRef.current;
    const client = partyClientRef.current;
    if (!pm || !client || partyRoleRef.current !== 'host') return;
    const taken = takeResolvablePours(
      partyRoundSyncRef.current,
      pm,
      (botId) => decidePartyBotPour(pm, botId),
      force,
    );
    partyRoundSyncRef.current = taken.state;
    const poursById = taken.poursById;
    if (!poursById) return;
    clearRevealDeadline();
    client.clearSticky('revealReq');
    client.clearSticky('roundStart');
    if (taken.missingIds && taken.missingIds.length > 0) {
      const missing = new Set(taken.missingIds);
      const nextList = partyPlayersRef.current.map((p) =>
        missing.has(p.id) ? { ...p, connected: false } : p,
      );
      setPartyPlayers(nextList);
      partyPlayersRef.current = nextList;
      broadcastPartyRoster(nextList);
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

    client.sendSticky('resolved', {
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
      const plan = planRevealRequest(
        partyRoundSyncRef.current,
        pm,
        partyMyIdRef.current,
        force,
      );
      partyRoundSyncRef.current = plan.state;
      if (!plan.lockedIds) return;

      client.sendSticky('revealReq', {
        type: 'PARTY_REQUEST_REVEAL',
        matchId: pm.matchId,
        round: pm.roundNumber,
        lockedIds: plan.lockedIds,
      });

      // Don't wait forever on a player who committed but never reveals.
      clearRevealDeadline();
      revealDeadlineTimerRef.current = window.setTimeout(() => {
        revealDeadlineTimerRef.current = null;
        if (partyMatchRef.current === pm) hostTryResolvePartyRound(true);
      }, REVEAL_DEADLINE_MS);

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
    client.sendSticky('resolved', {
      type: 'PARTY_RUN_FINAL',
      matchId: pm.matchId,
      nextState,
      record,
    });
  }, []);

  const connectPartyRoom = useCallback(
    (code: string, role: 'host' | 'guest', format: PartyFormat = 'race') => {
      partyClientRef.current?.destroy();
      depsRef.current.onBeforeConnect();

      const clean = normalizeRoomCode(code);
      partyHostIdRef.current = null;
      partyKickedIdsRef.current = new Set();
      hostClockOffsetRef.current = null;
      hostLastHeardRef.current = Date.now();
      partyActiveRoundRef.current = null;
      setPartyHostStale(false);
      clearRevealDeadline();
      depsRef.current.setMode(format);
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
        visibility: depsRef.current.visibility,
      };
      setPartySettings(initialSettings);
      partySettingsRef.current = initialSettings;

      // Only trust a pin that came with a link to this same room.
      const invite = readPartyInviteFromUrl();
      const hostPin =
        role === 'guest' && invite?.code === clean ? readHostPinFromUrl() : null;

      try {
        const u = new URL(window.location.href);
        u.searchParams.delete('room');
        u.searchParams.delete('party');
        u.searchParams.delete('race');
        u.searchParams.delete('elim');
        u.searchParams.set(format === 'elimination' ? 'elim' : 'race', clean);
        u.hash = hostPin ? `h=${hostPin}` : '';
        window.history.replaceState({}, '', u.toString());
      } catch {
        // ignore
      }

      const gen = ++partyConnectGenRef.current;
      void loadIdentity().then(
        (identity) => {
          if (gen === partyConnectGenRef.current) startClient(identity);
        },
        () => {
          if (gen !== partyConnectGenRef.current) return;
          setPartyError(NEEDS_SECURE_CONTEXT_MESSAGE);
          setPartyTransportStatus('error');
        },
      );

      function startClient(identity: Identity) {
        if (role === 'host') writeHostPinToUrl(identity.senderId);
        const client = new PartyRoomClient(clean, identity, {
          onStatusChange: (status) => {
            setPartyTransportStatus(status);
          },
          onMessage: (payload: PartyWirePayload, senderId: string, ts: number) => {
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
              if (hostPin && senderId !== hostPin) return; // not the host our link names
              if (partyHostIdRef.current === null && payload.type === 'PARTY_ROSTER') {
                const claimsHost = payload.players.some(
                  (p) => p.isHost && p.id === senderId,
                );
                if (!claimsHost) return;
                partyHostIdRef.current = senderId;
              }
              // Guests only take instructions from the seated host.
              if (senderId !== partyHostIdRef.current) return;
              hostLastHeardRef.current = Date.now();
              setPartyHostStale(false);
              // ts is the host's clock at first send; re-sent copies are older,
              // so the max over messages is the least-delayed estimate.
              const est = ts - Date.now();
              if (hostClockOffsetRef.current === null || est > hostClockOffsetRef.current) {
                hostClockOffsetRef.current = est;
              }
              if (payload.type === 'PARTY_PING') return;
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
              depsRef.current.setMode(payload.settings.format);
              depsRef.current.setVisibility(payload.settings.visibility);
              const me = payload.players.find((p) => p.id === client.senderId);
              if (me) {
                setPartyMyFlavor(me.flavor);
                partyMyFlavorRef.current = me.flavor;
              }
              // Adopt the host's match if we have none, or if we fell behind
              // (e.g. missed a round result) — this doubles as a resync.
              const cur = partyMatchRef.current;
              const hostState = payload.matchState;
              if (
                payload.started &&
                hostState &&
                (!cur ||
                  (cur.matchId === hostState.matchId &&
                    cur.roundNumber < hostState.roundNumber))
              ) {
                startPartyRoundUI(hostState, client.senderId);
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
              if (partyMatchRef.current?.matchId === payload.matchState.matchId) return;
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
              const recorded = recordPartyCommit(
                partyRoundSyncRef.current,
                pm,
                payload.playerId,
                payload.hash,
              );
              if (!recorded.accepted) return;
              partyRoundSyncRef.current = recorded.state;
              if (partyPlayersRef.current.some((p) => p.id === payload.playerId && !p.connected)) {
                const nextList = partyPlayersRef.current.map((p) =>
                  p.id === payload.playerId ? { ...p, connected: true } : p,
                );
                setPartyPlayers(nextList);
                partyPlayersRef.current = nextList;
                broadcastPartyRoster(nextList);
              }
              const locked = computeLockedIds(recorded.state, pm);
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
              if (payload.lockedIds.includes(client.senderId)) client.clearSticky('commit');
            } else if (payload.type === 'PARTY_REQUEST_REVEAL' && role === 'guest') {
              const pm = partyMatchRef.current;
              if (!pm || payload.matchId !== pm.matchId || payload.round !== pm.roundNumber) {
                return;
              }
              const myCommit = partyRoundSyncRef.current.myCommit;
              client.clearSticky('commit');
              if (myCommit && myCommit.round === pm.roundNumber) {
                client.sendSticky('reveal', {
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
              const expectedHash =
                partyRoundSyncRef.current.commitsByPlayer[payload.playerId];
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
                if (!ok || partyMatchRef.current !== pm) return;
                partyRoundSyncRef.current = recordVerifiedReveal(
                  partyRoundSyncRef.current,
                  payload.playerId,
                  payload.pourUnits,
                );
                hostTryResolvePartyRound();
              });
            } else if (payload.type === 'PARTY_ROUND_RESOLVED' && role === 'guest') {
              const pm = partyMatchRef.current;
              if (!pm || payload.matchId !== pm.matchId || payload.round !== pm.roundNumber) {
                return;
              }
              client.clearSticky('commit');
              client.clearSticky('reveal');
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
              if (!pm || payload.matchId !== pm.matchId || !pm.pendingFinalShowdown) return;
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
              if (partyActiveRoundRef.current === `${pm.matchId}:${payload.roundNumber}`) {
                return; // already playing this round
              }
              if (payload.roundNumber !== pm.roundNumber) {
                // We missed a result — ask the host for the current state.
                client.send({
                  type: 'PARTY_JOIN_REQ',
                  playerId: client.senderId,
                  name: partyMyNameRef.current.trim() || 'Guest',
                  flavor: partyMyFlavorRef.current,
                });
                return;
              }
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
    partyConnectGenRef.current++;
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
        visibility: depsRef.current.visibility,
      },
    });
    const roundStartedAt = Date.now();
    startPartyRoundUI(pm, partyMyIdRef.current, roundStartedAt);
    partyClientRef.current.sendSticky('roundStart', {
      type: 'PARTY_START_MATCH',
      matchState: pm,
      roundStartedAt,
    });
  };

  const handlePartyLockIn = useCallback(async () => {
    const pm = partyMatchRef.current;
    const client = partyClientRef.current;
    const myId = partyMyIdRef.current;
    if (!pm || !client || !myId || partyViewMode !== 'pouring') return;
    if (isPlayerEliminated(pm, myId)) return;
    if (lockingInRef.current) return; // e.g. timer tick while hashing
    lockingInRef.current = true;

    const poured = depsRef.current.pour.stopForLockIn();
    const salt = generateSalt();
    const hash = await computeCommitHash({
      roomCode: client.roomCode,
      matchId: pm.matchId,
      round: pm.roundNumber,
      role: myId,
      pourUnits: poured,
      salt,
    });

    if (partyMatchRef.current !== pm) return; // round moved on while hashing
    partyRoundSyncRef.current = {
      ...partyRoundSyncRef.current,
      myCommit: { round: pm.roundNumber, pourUnits: poured, salt, hash },
    };
    setPartyViewMode('waiting_opponent');

    if (partyRoleRef.current === 'host') {
      const recorded = recordPartyCommit(partyRoundSyncRef.current, pm, myId, hash);
      if (!recorded.accepted) return;
      partyRoundSyncRef.current = recorded.state;
      const locked = computeLockedIds(recorded.state, pm);
      setPartyLockedIds(locked);
      client.send({
        type: 'PARTY_LOCK_STATUS',
        matchId: pm.matchId,
        round: pm.roundNumber,
        lockedIds: locked,
      });
      hostRequestPartyReveal(false);
    } else {
      client.sendSticky('commit', {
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
        const roundKey = partyActiveRoundRef.current;
        if (partyRoleRef.current === 'host' && timerFiredForRef.current !== roundKey) {
          timerFiredForRef.current = roundKey;
          window.setTimeout(() => {
            if (partyActiveRoundRef.current === roundKey) hostRequestPartyReveal(true);
          }, TIMER_GRACE_MS);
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
    startPartyRoundUI(pm, partyMyIdRef.current, roundStartedAt);
    client.sendSticky('roundStart', {
      type: 'PARTY_NEXT_ROUND',
      matchId: pm.matchId,
      roundNumber: pm.roundNumber,
      roundStartedAt,
    });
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
  const partyCanLockIn = deps.pour.glassTenths >= partyMinPour;
  const partyIsGlassFull = deps.pour.glassTenths >= GLASS_CAPACITY_TENTHS;
  const partyMyRevealEntry =
    partyViewMode === 'revealing' && partyRevealRecord && partyMyId
      ? partyRevealRecord.entries.find((e) => e.playerId === partyMyId)
      : null;


  // Host heartbeat; guests watch for a silent host.
  useEffect(() => {
    if (!partyRoomCode || !partyRole) return;
    const id = window.setInterval(() => {
      const client = partyClientRef.current;
      if (!client) return;
      if (partyRoleRef.current === 'host') {
        client.send({ type: 'PARTY_PING' });
      } else if (partyHostIdRef.current) {
        setPartyHostStale(Date.now() - hostLastHeardRef.current > STALE_AFTER_MS);
      }
    }, PING_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [partyRoomCode, partyRole]);

  // Tear down on unmount.
  useEffect(
    () => () => {
      clearRevealDeadline();
      partyClientRef.current?.destroy();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /** Lobby: switch the selected party format before a room exists. */
  const setPartyFormat = useCallback((format: PartyFormat) => {
    const nextSettings: PartySettings = { ...partySettingsRef.current, format };
    setPartySettings(nextSettings);
    partySettingsRef.current = nextSettings;
  }, []);

  return {
    partyRole,
    partyRoomCode,
    partyTransportStatus,
    partyPlayers,
    partyMyId,
    partyMyName,
    partyMyFlavor,
    partySettings,
    partyError,
    partyMatch,
    partyMatchRef,
    partyHostStale,
    partyViewMode,
    partyLockedIds,
    partyRevealRecord,
    partyRevealSettled,
    partySummaryOpen,
    setPartySummaryOpen,
    partyTimeLeft,
    connectPartyRoom,
    handleLeaveParty,
    handlePartyNameChange,
    handlePartyFlavorChange,
    handlePartyTimerChange,
    handleAddPartyBot,
    handleFillPartyMinBots,
    handleRemovePartyPlayer,
    handleStartPartyMatch,
    hostRequestPartyReveal,
    handleRunEliminationFinal,
    handlePartyLockIn,
    handlePartyNextRound,
    handlePartyRevealSettled,
    setPartyFormat,
    partyMyPlayer,
    partyDisplayScores,
    partyDisplayEliminatedIds,
    partyDisplayRound,
    partyDisplayIsFinal,
    partyAliveCount,
    partyMyEliminated,
    partyCanLockIn,
    partyIsGlassFull,
    partyMyRevealEntry,
  };
}
