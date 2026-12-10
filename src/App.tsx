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
} from './engine/types';
import {
  GLASS_CAPACITY_TENTHS,
  createMatchState,
  formatMl,
  getLocalFirstPourer,
  getMinPourTenths,
  isAntiStallActive,
  isConcedingMatch,
  isSuddenDeath,
  resolveRound,
} from './engine/rules';
import { decideAIPour } from './engine/ai';
import { generateRoomCode, readRoomCodeFromUrl } from './engine/network';
import { isPartyAntiStallActive } from './engine/partyRules';
import { readPartyInviteFromUrl } from './engine/partyNetwork';
import { soundEngine } from './engine/audio';
import { usePourLoop } from './hooks/usePourLoop';
import { useOnlineRoom, type OnlineRole } from './hooks/useOnlineRoom';
import { usePartyRoom } from './hooks/usePartyRoom';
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

export function App() {
  // Setup preferences
  const [mode, setMode] = useState<GameMode>('ai');
  const [visibility, setVisibility] = useState<BottleVisibility>('hidden');
  const [aiDifficulty, setAiDifficulty] = useState<AIDifficulty>('tactician');
  const [p1Flavor, setP1Flavor] = useState<FlavorId>('glacier');
  const [p2Flavor, setP2Flavor] = useState<FlavorId>('punch');
  const [muted, setMuted] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);

  // Match state (AI, Pass & Play, 1v1 online)
  const [match, setMatch] = useState<MatchState | null>(null);
  const [viewMode, setViewMode] = useState<StageViewMode>('pouring');
  const [activeSlot, setActiveSlot] = useState<PlayerSlot>('p1');
  const [passCurtainSlot, setPassCurtainSlot] = useState<PlayerSlot | null>(null);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [revealRecord, setRevealRecord] = useState<RoundRecord | null>(null);
  const [revealSettled, setRevealSettled] = useState(false);

  // Local pass-and-play stored first pour
  const localFirstPourRef = useRef<{ slot: PlayerSlot; amount: number } | null>(
    null,
  );
  const matchRef = useRef<MatchState | null>(null);
  matchRef.current = match;

  const pour = usePourLoop();
  const {
    glassTenths,
    bottleTenths,
    isPouring,
    flowIntensity,
    dripPulseCount,
    resetPourBuffer,
  } = pour;

  const online = useOnlineRoom({
    matchRef,
    visibility,
    p1Flavor,
    p2Flavor,
    setVisibility,
    setP1Flavor,
    setP2Flavor,
    setMode,
    setSummaryOpen,
    startRoundUI: (m, role) => startRoundUI(m, role),
    triggerReveal: (m, a, b) => triggerReveal(m, a, b),
  });
  const {
    onlineRole,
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
    handleStartOnlineMatch,
    handleGuestFlavorChange,
  } = online;

  const party = usePartyRoom({
    mode,
    visibility,
    pour,
    setMode,
    setVisibility,
    onBeforeConnect: online.destroyOnlineClient,
  });
  const {
    partyRole,
    partyRoomCode,
    partyTransportStatus,
    partyPlayers,
    partyMyId,
    partyMyName,
    partyMyFlavor,
    partySettings,
    partyError,
    partyHostStale,
    partyMatch,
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
  } = party;

  const localSlot: PlayerSlot =
    match?.mode === 'online' && onlineRole === 'guest' ? 'p2' : 'p1';

  const startRoundUI = useCallback(
    (nextMatch: MatchState, roleOverride?: OnlineRole | null) => {
      setMatch(nextMatch);
      matchRef.current = nextMatch;
      setRevealRecord(null);
      setRevealSettled(false);
      localFirstPourRef.current = null;
      if (nextMatch.mode === 'online') {
        online.onOnlineRoundStarted(nextMatch);
      }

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
        const r = roleOverride ?? online.onlineRoleRef.current;
        const slot: PlayerSlot =
          nextMatch.mode === 'online' && r === 'guest' ? 'p2' : 'p1';
        setActiveSlot(slot);
        resetPourBuffer(nextMatch.remaining[slot], suddenDeath);
        setPassCurtainSlot(null);
        setViewMode('pouring');
      }
    },
    [online.onOnlineRoundStarted, online.onlineRoleRef, resetPourBuffer],
  );

  const triggerReveal = useCallback(
    (currentMatch: MatchState, p1Pour: number, p2Pour: number) => {
      const { nextState, record } = resolveRound(currentMatch, p1Pour, p2Pour);
      setMatch(nextState);
      matchRef.current = nextState;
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
    // Only on first load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  const activeViewMode = partyMatch ? partyViewMode : viewMode;
  const canActOnPour = activeViewMode === 'pouring';
  const handlePourStart = useCallback(
    () => pour.startPour(canActOnPour),
    [pour.startPour, canActOnPour],
  );
  const handlePourEnd = pour.endPour;
  const handleDrip = useCallback(
    () => pour.drip(canActOnPour),
    [pour.drip, canActOnPour],
  );
  const handleDumpAll = useCallback(
    () => pour.dumpAll(canActOnPour),
    [pour.dumpAll, canActOnPour],
  );

  const handleLockIn = useCallback(async () => {
    const m = matchRef.current;
    if (!m || viewMode !== 'pouring') return;
    const poured = pour.stopForLockIn();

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

    if (m.mode === 'online') {
      setViewMode('waiting_opponent');
      await online.lockInOnline(m, poured);
    }
  }, [activeSlot, online.lockInOnline, pour.stopForLockIn, resetPourBuffer, triggerReveal, viewMode]);

  const handleNextRound = useCallback(() => {
    const m = matchRef.current;
    if (!m || m.winner !== null) return;
    if (m.mode === 'online') {
      const completedRound = revealRecord?.roundNumber ?? m.roundNumber - 1;
      online.nextRoundOnline(m, completedRound);
      return;
    }
    startRoundUI(m);
  }, [online.nextRoundOnline, revealRecord, startRoundUI]);

  const handleRematch = useCallback(() => {
    const m = matchRef.current;
    if (!m) return;
    if (m.mode === 'online') {
      online.rematchOnline(m);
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
  }, [online.rematchOnline, startRoundUI]);

  const handleExitToLobby = () => {
    soundEngine.stopPour();
    setMatch(null);
    matchRef.current = null;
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
          if (pour.readGlass() >= minP && !pour.isHoldingPour()) {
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
              party.setPartyFormat(nextMode);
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
            if (f === p2Flavor) {
              const alt: FlavorId = f === 'glacier' ? 'punch' : 'glacier';
              setP2Flavor(alt);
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
            offlineIds={partyPlayers.filter((p) => !p.connected).map((p) => p.id)}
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
            concedesMatch={isConcedingMatch(match, activeSlot)}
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

      {(() => {
        let message: string | null = null;
        if (match?.mode === 'online' && revealFailed) {
          message =
            "Your opponent's reveal didn't match what they locked in. This match is void.";
        } else if (match?.mode === 'online' && peerStale && match.winner === null) {
          message = 'Opponent disconnected — waiting for them to come back…';
        } else if (partyMatch && partyRole === 'guest' && partyHostStale) {
          message = 'Lost contact with the host — waiting for them to come back…';
        }
        if (!message) return null;
        return (
          <div className="connection-banner" role="alert">
            <span>{message}</span>
            <button type="button" onClick={handleExitToLobby}>
              Leave
            </button>
          </div>
        );
      })()}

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
