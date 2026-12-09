import { useEffect, useState } from 'react';
import { Crown, Flame } from 'lucide-react';
import {
  BOTTLE_CAPACITY_TENTHS,
  GLASS_CAPACITY_TENTHS,
  formatMl,
} from '../engine/rules';
import { FLAVORS } from '../engine/types';
import type {
  PartyMatchState,
  PartyRoundRecord,
} from '../engine/partyTypes';

interface PartyRevealStageProps {
  match: PartyMatchState;
  myPlayerId: string;
  record: PartyRoundRecord;
  onRevealSettled: () => void;
}

export function PartyRevealStage({
  match,
  myPlayerId,
  record,
  onRevealSettled,
}: PartyRevealStageProps) {
  const [lifted, setLifted] = useState(false);
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    setLifted(false);
    setSettled(false);

    const liftTimer = window.setTimeout(() => {
      setLifted(true);
    }, 80);

    const settleMs = record.isCloseCall ? 1450 : 850;
    const settleTimer = window.setTimeout(() => {
      setSettled(true);
      onRevealSettled();
    }, settleMs);

    return () => {
      window.clearTimeout(liftTimer);
      window.clearTimeout(settleTimer);
    };
  }, [record, onRevealSettled]);

  const maxPour = Math.max(
    GLASS_CAPACITY_TENTHS,
    ...record.entries.map((e) => e.pour),
  );

  const playerMap = new Map(match.players.map((p) => [p.id, p]));
  const winnerPlayer = record.winnerId ? playerMap.get(record.winnerId) : null;

  const renderBanner = () => {
    if (!settled) {
      return (
        <div className={`stage-banner ${record.isCloseCall ? 'gold' : ''}`}>
          {record.isCloseCall
            ? 'CLOSE CALL — MEASURING TOP CONTENDERS...'
            : 'LIFTING THE DIVIDER FOR ALL PLAYERS...'}
        </div>
      );
    }

    if (record.outcome === 'zero_standoff') {
      return (
        <div className="stage-banner gold">
          ALL-ZERO STANDOFF · NO POINT AWARDED — REPLAY ROUND
        </div>
      );
    }

    if (record.outcome === 'tie_push') {
      const names = record.tiedLeaderIds
        .map((id) => playerMap.get(id)?.name ?? 'Player')
        .join(' & ');
      return (
        <div className="stage-banner gold">
          {record.isSuddenDeath
            ? `SUDDEN DEATH DEADLOCK — ${names.toUpperCase()}!`
            : `EXACT TOP TIE (${names.toUpperCase()}) · PUSH (LIQUID SPENT)`}
        </div>
      );
    }

    const iWon = record.winnerId === myPlayerId;
    const label = iWon ? 'YOU TAKE' : `${(winnerPlayer?.name ?? 'PLAYER').toUpperCase()} TAKES`;
    return (
      <div className={`stage-banner ${iWon ? 'win' : 'gold'}`}>
        {record.isCloseCall ? '🔥 CLOSE CALL · ' : ''}
        {label} ROUND {record.roundNumber} BY +{formatMl(record.marginTenths)}!
      </div>
    );
  };

  return (
    <div className="party-reveal-stage" data-testid="party-reveal-stage">
      {renderBanner()}

      {/* Animated Opaque Studio Divider Curtain that hoists upward */}
      <div
        className={`party-divider-curtain ${lifted ? 'lifted' : ''}`}
        aria-hidden="true"
      >
        <div className="party-divider-handle" />
        <span>LIFTING DIVIDER...</span>
      </div>

      {/* Responsive 2–10 Glass Grid */}
      <div
        className={`party-glass-grid count-${Math.min(10, record.entries.length)}`}
      >
        {record.entries.map((entry) => {
          const player = playerMap.get(entry.playerId);
          if (!player) return null;
          const flavor = FLAVORS[player.flavor];
          const fillPct = Math.max(
            0,
            Math.min(98, (entry.pour / maxPour) * 98),
          );
          const isWinner = settled && record.winnerId === player.id;
          const isTiedTop =
            settled &&
            record.outcome === 'tie_push' &&
            record.tiedLeaderIds.includes(player.id);
          const isCloseContender =
            record.isCloseCall && (entry.rank === 1 || entry.rank === 2);
          const isMe = player.id === myPlayerId;
          const remPct = Math.max(
            0,
            Math.min(100, (entry.remainingAfter / BOTTLE_CAPACITY_TENTHS) * 100),
          );

          return (
            <div
              key={player.id}
              data-testid={`party-glass-${player.id}`}
              className={`party-glass-card ${isWinner ? 'winner' : ''} ${isTiedTop ? 'tied' : ''} ${isCloseContender && settled ? 'close' : ''} ${isMe ? 'me' : ''}`}
              style={
                {
                  '--g-color': flavor.primary,
                  '--g-deep': flavor.deep,
                  '--g-glow': flavor.glow,
                  '--g-foam': flavor.foam,
                } as React.CSSProperties
              }
            >
              <div className="party-glass-rank-row">
                {settled ? (
                  isWinner ? (
                    <span className="rank-badge win">
                      <Crown size={11} /> #1
                    </span>
                  ) : isTiedTop ? (
                    <span className="rank-badge tie">TIE</span>
                  ) : (
                    <span className="rank-badge">#{entry.rank}</span>
                  )
                ) : (
                  <span className="rank-badge">·</span>
                )}
                {record.isSuddenDeath && entry.rank === 1 && settled && (
                  <Flame size={12} color="#fbbf24" />
                )}
              </div>

              <div className="party-glass-vessel">
                <div
                  className="party-glass-liquid"
                  style={{
                    height: lifted ? `${fillPct}%` : '0%',
                  }}
                >
                  {fillPct > 1 && <div className="party-glass-meniscus" />}
                </div>
                <div className="party-glass-specular" />
              </div>

              <div className="party-glass-name" title={player.name}>
                {player.name}
                {isMe ? ' (You)' : ''}
              </div>

              <div className="party-glass-ml">
                {settled ? formatMl(entry.pour) : '···'}
              </div>

              {match.settings.visibility === 'visible' && settled && (
                <div
                  className="party-visible-bottle-bar"
                  title={`Bottle remaining: ${formatMl(entry.remainingAfter)}`}
                >
                  <div
                    className="party-visible-bottle-fill"
                    style={{ width: `${remPct}%`, background: flavor.primary }}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
