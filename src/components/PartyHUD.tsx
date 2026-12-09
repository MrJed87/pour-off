import {
  Check,
  Clock,
  HelpCircle,
  Home,
  Skull,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { FLAVORS, type TransportStatus } from '../engine/types';
import type { PartyMatchState } from '../engine/partyTypes';

interface PartyHUDProps {
  /** Players who missed the last reveal deadline. */
  offlineIds?: string[];
  match: PartyMatchState;
  myPlayerId: string;
  displayScores: Record<string, number>;
  displayEliminatedIds: string[];
  displayEliminatedRound: Record<string, number>;
  displayRoundNumber: number;
  displayIsFinal: boolean;
  lockedIds: string[];
  showLockedStatus: boolean;
  timeLeftSec: number | null;
  transportStatus: TransportStatus;
  muted: boolean;
  onToggleMute: () => void;
  onOpenRules: () => void;
  onExitToLobby: () => void;
}

export function PartyHUD({
  match,
  myPlayerId,
  displayScores,
  displayEliminatedIds,
  displayEliminatedRound,
  displayRoundNumber,
  displayIsFinal,
  lockedIds,
  showLockedStatus,
  timeLeftSec,
  transportStatus,
  muted,
  onToggleMute,
  onOpenRules,
  onExitToLobby,
  offlineIds = [],
}: PartyHUDProps) {
  const offlineSet = new Set(offlineIds);
  const lockedSet = new Set(lockedIds);
  const elimSet = new Set(displayEliminatedIds);
  const aliveCount = match.players.length - elimSet.size;

  const sortedPlayers = [...match.players].sort((a, b) => {
    if (match.format === 'elimination') {
      const aOut = elimSet.has(a.id);
      const bOut = elimSet.has(b.id);
      if (aOut !== bOut) return aOut ? 1 : -1;
      if (aOut && bOut) {
        return (displayEliminatedRound[b.id] ?? 0) - (displayEliminatedRound[a.id] ?? 0);
      }
    } else {
      const diff = (displayScores[b.id] ?? 0) - (displayScores[a.id] ?? 0);
      if (diff !== 0) return diff;
    }
    if (a.id === myPlayerId) return -1;
    if (b.id === myPlayerId) return 1;
    return a.name.localeCompare(b.name);
  });

  const roundLabel = displayIsFinal
    ? 'THE FINAL · BOTTLE SHOWDOWN'
    : match.format === 'elimination'
      ? `ROUND ${displayRoundNumber} · ${aliveCount} ALIVE`
      : `ROUND ${displayRoundNumber} · FIRST TO ${match.targetWins}`;

  return (
    <header className="party-hud">
      <div className="party-hud-top">
        <div className="party-hud-left">
          <span
            className="tiny-badge"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
          >
            <Users size={11} />
            {match.format === 'elimination'
              ? `${match.players.length}P ELIM`
              : `${match.players.length}P RACE`}
          </span>
          <span className="tiny-badge">
            {transportStatus === 'mqtt' ? '● ' : ''}
            {match.roomCode}
          </span>
          {timeLeftSec !== null && showLockedStatus && (
            <span
              className={`timer-pill ${timeLeftSec <= 5 ? 'danger' : timeLeftSec <= 10 ? 'warn' : ''}`}
              data-testid="round-timer"
            >
              <Clock size={11} />
              <span>{timeLeftSec}s</span>
            </span>
          )}
        </div>

        <div className={`round-pill ${displayIsFinal ? 'sudden-death' : ''}`}>
          {roundLabel}
        </div>

        <div className="party-hud-right">
          <button
            type="button"
            className="hud-mini-btn"
            onClick={onToggleMute}
            aria-label={muted ? 'Unmute sound effects' : 'Mute sound effects'}
            title={muted ? 'Unmute sound' : 'Mute sound'}
          >
            {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
          </button>
          <button
            type="button"
            className="hud-mini-btn"
            onClick={onOpenRules}
            aria-label="Open rules"
            title="Rules"
          >
            <HelpCircle size={14} />
          </button>
          <button
            type="button"
            className="hud-mini-btn"
            onClick={onExitToLobby}
            aria-label="Return to lobby"
            title="Back to Lobby"
          >
            <Home size={14} />
          </button>
        </div>
      </div>

      {/* Live Sorted Leaderboard / Survival Strip */}
      <div
        className="party-leaderboard-strip"
        data-testid="party-leaderboard"
        aria-label="Party standings"
      >
        {sortedPlayers.map((p) => {
          const fl = FLAVORS[p.flavor];
          const sc = displayScores[p.id] ?? 0;
          const isMe = p.id === myPlayerId;
          const isOut = elimSet.has(p.id);
          const isLocked = showLockedStatus && !isOut && lockedSet.has(p.id);

          return (
            <div
              key={p.id}
              className={`party-chip ${isMe ? 'me' : ''} ${isLocked ? 'locked' : ''} ${isOut ? 'eliminated' : ''}`}
              style={{ '--chip-color': fl.primary } as React.CSSProperties}
            >
              <span className="mini-swatch" style={{ background: fl.primary }} />
              <span className="party-chip-name">
                {p.name}
                {isMe ? ' (You)' : ''}
                {offlineSet.has(p.id) ? ' · offline' : ''}
              </span>
              {match.format === 'elimination' ? (
                isOut ? (
                  <span className="party-chip-out" title="Eliminated">
                    <Skull size={10} /> R{displayEliminatedRound[p.id] ?? ''}
                  </span>
                ) : (
                  <span className="party-chip-alive">ALIVE</span>
                )
              ) : (
                <span className="party-chip-score">
                  {sc}/{match.targetWins}
                </span>
              )}
              {isLocked && (
                <span className="party-chip-lock" title="Locked in">
                  <Check size={11} strokeWidth={3} />
                </span>
              )}
            </div>
          );
        })}
      </div>
    </header>
  );
}
