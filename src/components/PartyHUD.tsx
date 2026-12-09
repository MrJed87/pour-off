import { Check, HelpCircle, Home, Users, Volume2, VolumeX } from 'lucide-react';
import { FLAVORS, type TransportStatus } from '../engine/types';
import type { PartyMatchState } from '../engine/partyTypes';

interface PartyHUDProps {
  match: PartyMatchState;
  myPlayerId: string;
  displayScores: Record<string, number>;
  displayRoundNumber: number;
  displaySuddenDeath: boolean;
  lockedIds: string[];
  showLockedStatus: boolean;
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
  displayRoundNumber,
  displaySuddenDeath,
  lockedIds,
  showLockedStatus,
  transportStatus,
  muted,
  onToggleMute,
  onOpenRules,
  onExitToLobby,
}: PartyHUDProps) {
  const lockedSet = new Set(lockedIds);
  const sortedPlayers = [...match.players].sort((a, b) => {
    const diff = (displayScores[b.id] ?? 0) - (displayScores[a.id] ?? 0);
    if (diff !== 0) return diff;
    if (a.id === myPlayerId) return -1;
    if (b.id === myPlayerId) return 1;
    return a.name.localeCompare(b.name);
  });

  return (
    <header className="party-hud">
      <div className="party-hud-top">
        <div className="party-hud-left">
          <span className="tiny-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Users size={11} />
            {match.players.length}P PARTY
          </span>
          <span className="tiny-badge">
            {transportStatus === 'mqtt' ? '● ' : ''}
            {match.roomCode}
          </span>
          <span className="tiny-badge party-vis-badge">
            {match.settings.visibility === 'hidden' ? 'Hidden' : 'Visible'}
          </span>
        </div>

        <div className={`round-pill ${displaySuddenDeath ? 'sudden-death' : ''}`}>
          {displaySuddenDeath
            ? `ROUND ${displayRoundNumber} · SUDDEN DEATH`
            : `ROUND ${displayRoundNumber} · FIRST TO ${match.settings.targetWins}`}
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

      {/* Live Sorted Leaderboard Strip */}
      <div
        className="party-leaderboard-strip"
        data-testid="party-leaderboard"
        aria-label="Party leaderboard"
      >
        {sortedPlayers.map((p) => {
          const fl = FLAVORS[p.flavor];
          const sc = displayScores[p.id] ?? 0;
          const isMe = p.id === myPlayerId;
          const isLocked = showLockedStatus && lockedSet.has(p.id);
          return (
            <div
              key={p.id}
              className={`party-chip ${isMe ? 'me' : ''} ${isLocked ? 'locked' : ''}`}
              style={{ '--chip-color': fl.primary } as React.CSSProperties}
            >
              <span className="mini-swatch" style={{ background: fl.primary }} />
              <span className="party-chip-name">
                {p.name}
                {isMe ? ' (You)' : ''}
              </span>
              <span className="party-chip-score">
                {sc}/{match.settings.targetWins}
              </span>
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
