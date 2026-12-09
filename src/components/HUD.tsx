import { HelpCircle, Home, Volume2, VolumeX } from 'lucide-react';
import {
  FLAVORS,
  type MatchState,
  type TransportStatus,
} from '../engine/types';
import { WINS_TO_VICTORY } from '../engine/rules';

interface HUDProps {
  match: MatchState;
  displayScore: { p1: number; p2: number };
  displayRoundNumber: number;
  displaySuddenDeath: boolean;
  muted: boolean;
  onToggleMute: () => void;
  onOpenRules: () => void;
  onExitToLobby: () => void;
  roomCode?: string | null;
  transportStatus?: TransportStatus;
}

export function HUD({
  match,
  displayScore,
  displayRoundNumber,
  displaySuddenDeath,
  muted,
  onToggleMute,
  onOpenRules,
  onExitToLobby,
  roomCode,
  transportStatus,
}: HUDProps) {
  const f1 = FLAVORS[match.p1Flavor];
  const f2 = FLAVORS[match.p2Flavor];

  return (
    <header className="hud-bar">
      {/* Player 1 */}
      <div className="player-score-block">
        <span
          className="score-digit"
          style={{ color: f1.primary }}
          aria-label={`${match.p1Name} score ${displayScore.p1}`}
        >
          {displayScore.p1}
        </span>
        <div className="score-meta">
          <div className="player-name-row">
            <span className="mini-swatch" style={{ background: f1.primary }} />
            <span>{match.p1Name}</span>
          </div>
          <div className="pip-row" aria-hidden="true">
            {Array.from({ length: WINS_TO_VICTORY }, (_, i) => (
              <span
                key={i}
                className={`win-pip ${i < displayScore.p1 ? 'filled' : ''}`}
                style={
                  {
                    '--pip-color': f1.primary,
                    '--pip-glow': f1.glow,
                  } as React.CSSProperties
                }
              />
            ))}
          </div>
        </div>
      </div>

      {/* Center Round & Controls */}
      <div className="hud-center">
        <div className={`round-pill ${displaySuddenDeath ? 'sudden-death' : ''}`}>
          {displaySuddenDeath
            ? `ROUND ${displayRoundNumber} · 4–4 SUDDEN DEATH`
            : `ROUND ${displayRoundNumber} · FIRST TO 5`}
        </div>
        <div className="hud-sub-row">
          <span className="tiny-badge">
            {match.visibility === 'hidden' ? 'Hidden Bottles' : 'Visible Bottles'}
          </span>
          {roomCode && (
            <span className="tiny-badge" title={`Room ${roomCode}`}>
              {transportStatus === 'mqtt' ? '● ' : ''}
              {roomCode}
            </span>
          )}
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
            aria-label="Open rules and edge cases"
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

      {/* Player 2 */}
      <div className="player-score-block right">
        <div className="score-meta">
          <div className="player-name-row">
            <span>{match.p2Name}</span>
            <span className="mini-swatch" style={{ background: f2.primary }} />
          </div>
          <div className="pip-row" aria-hidden="true">
            {Array.from({ length: WINS_TO_VICTORY }, (_, i) => (
              <span
                key={i}
                className={`win-pip ${i < displayScore.p2 ? 'filled' : ''}`}
                style={
                  {
                    '--pip-color': f2.primary,
                    '--pip-glow': f2.glow,
                  } as React.CSSProperties
                }
              />
            ))}
          </div>
        </div>
        <span
          className="score-digit"
          style={{ color: f2.primary }}
          aria-label={`${match.p2Name} score ${displayScore.p2}`}
        >
          {displayScore.p2}
        </span>
      </div>
    </header>
  );
}
