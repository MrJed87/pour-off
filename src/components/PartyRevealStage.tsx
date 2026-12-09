import { useEffect, useState } from 'react';
import { Crown, Flame, Skull } from 'lucide-react';
import { GLASS_CAPACITY_TENTHS, formatMl } from '../engine/rules';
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

    const settleMs = record.isFinalBottleShowdown
      ? 1400
      : record.isCloseCall
        ? 1450
        : 850;
    const settleTimer = window.setTimeout(() => {
      setSettled(true);
      onRevealSettled();
    }, settleMs);

    return () => {
      window.clearTimeout(liftTimer);
      window.clearTimeout(settleTimer);
    };
  }, [record, onRevealSettled]);

  const playerMap = new Map(match.players.map((p) => [p.id, p]));
  const nameOf = (id: string) => playerMap.get(id)?.name ?? 'Player';

  // ==================== ELIMINATION FINAL: BOTTLE-TO-BOTTLE SHOWDOWN ====================
  if (record.isFinalBottleShowdown && record.finalBottles) {
    const winnerPlayer = record.winnerId ? playerMap.get(record.winnerId) : null;
    const isDraw = record.winnerId === null;
    const maxBottle = match.bottleCapacityTenths;

    return (
      <div
        className="party-reveal-stage final-showdown"
        data-testid="final-bottle-showdown"
      >
        <div
          className={`stage-banner ${!settled ? 'gold' : isDraw ? 'gold' : record.winnerId === myPlayerId ? 'win' : 'danger'}`}
        >
          {!settled
            ? '🔥 THE FINAL — COMPARING REMAINING BOTTLES SIDE-BY-SIDE...'
            : isDraw
              ? 'OFFICIAL FINAL DRAW — IDENTICAL LIQUID REMAINING!'
              : record.winnerId === myPlayerId
                ? `🏆 YOU WIN THE FINAL BY +${formatMl(record.marginTenths)}!`
                : `🏆 ${(winnerPlayer?.name ?? 'CHAMPION').toUpperCase()} WINS THE FINAL BY +${formatMl(record.marginTenths)}!`}
        </div>

        <div
          className={`party-divider-curtain ${lifted ? 'lifted' : ''}`}
          aria-hidden="true"
        >
          <div className="party-divider-handle" />
          <span>THE FINAL · LIFTING DIVIDER...</span>
        </div>

        <div className="final-bottles-arena">
          {record.finalBottles.map((fb) => {
            const player = playerMap.get(fb.playerId);
            if (!player) return null;
            const flavor = FLAVORS[player.flavor];
            const fillPct = Math.max(
              0,
              Math.min(98, (fb.remaining / maxBottle) * 98),
            );
            const isChamp = settled && record.winnerId === player.id;
            const isMe = player.id === myPlayerId;

            return (
              <div
                key={player.id}
                data-testid={`final-bottle-${player.id}`}
                className={`final-bottle-card ${isChamp ? 'winner' : ''} ${isMe ? 'me' : ''}`}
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
                    isChamp ? (
                      <span className="rank-badge win">
                        <Crown size={12} /> CHAMPION
                      </span>
                    ) : isDraw ? (
                      <span className="rank-badge tie">DRAW</span>
                    ) : (
                      <span className="rank-badge">RUNNER-UP</span>
                    )
                  ) : (
                    <span className="rank-badge">FINALIST</span>
                  )}
                </div>

                {/* Tall 600 mL Bottle silhouette */}
                <div className="final-bottle-shell">
                  <div className="final-bottle-cap" style={{ background: flavor.cap }} />
                  <div className="final-bottle-neck" />
                  <div className="final-bottle-body">
                    <div
                      className="party-glass-liquid"
                      style={{ height: lifted ? `${fillPct}%` : '0%' }}
                    >
                      {fillPct > 1 && <div className="party-glass-meniscus" />}
                    </div>
                    <div className="party-glass-specular" />
                  </div>
                </div>

                <div className="party-glass-name" style={{ fontSize: '0.92rem' }}>
                  {player.name}
                  {isMe ? ' (You)' : ''}
                </div>
                <div className="party-glass-ml" style={{ fontSize: '0.95rem' }}>
                  {settled ? `${formatMl(fb.remaining)} left` : '···'}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // ==================== STANDARD RACE / ELIMINATION MULTI-GLASS REVEAL ====================
  const maxPour = Math.max(
    GLASS_CAPACITY_TENTHS,
    ...record.entries.map((e) => e.pour),
  );
  const winnerPlayer = record.winnerId ? playerMap.get(record.winnerId) : null;
  const elimSet = new Set(record.eliminatedIds);

  const renderBanner = () => {
    if (!settled) {
      return (
        <div className={`stage-banner ${record.isCloseCall ? 'gold' : ''}`}>
          {record.isCloseCall
            ? 'CLOSE CALL — COMPARING GLASSES AT EYE LEVEL...'
            : 'LIFTING ALL SCREENS...'}
        </div>
      );
    }

    if (match.format === 'elimination') {
      if (record.outcome === 'no_elimination_tie') {
        return (
          <div className="stage-banner gold">
            EVERYONE TIED AT LOWEST — NOBODY ELIMINATED!
          </div>
        );
      }
      const outNames = record.eliminatedIds
        .map((id) => nameOf(id).toUpperCase())
        .join(' & ');
      if (match.pendingFinalShowdown) {
        return (
          <div className="stage-banner danger">
            💀 {outNames} ELIMINATED — 2 REMAIN FOR THE BOTTLE FINAL!
          </div>
        );
      }
      if (match.winnerIds.length === 1) {
        return (
          <div className="stage-banner win">
            🏆 {outNames} OUT — {nameOf(match.winnerIds[0]).toUpperCase()} WINS!
          </div>
        );
      }
      return (
        <div className="stage-banner danger">
          💀 {outNames} ELIMINATED
          {record.isCloseCall ? ` (BY ${formatMl(record.marginTenths)}!)` : '!'}
        </div>
      );
    }

    // Race format banners
    if (record.outcome === 'zero_standoff') {
      return (
        <div className="stage-banner gold">
          ALL-ZERO STANDOFF · NO POINT AWARDED — REPLAY ROUND
        </div>
      );
    }

    if (record.outcome === 'tie_push') {
      const names = record.tiedLeaderIds.map((id) => nameOf(id).toUpperCase()).join(' & ');
      return (
        <div className="stage-banner gold">
          EXACT TOP TIE ({names}) · NO POINT, LIQUID SPENT
        </div>
      );
    }

    const iWon = record.winnerId === myPlayerId;
    const label = iWon
      ? 'YOU TAKE'
      : `${(winnerPlayer?.name ?? 'PLAYER').toUpperCase()} TAKES`;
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

      <div
        className={`party-divider-curtain ${lifted ? 'lifted' : ''}`}
        aria-hidden="true"
      >
        <div className="party-divider-handle" />
        <span>LIFTING SCREENS...</span>
      </div>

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
          const isRaceWinner =
            settled && match.format === 'race' && record.winnerId === player.id;
          const isEliminatedNow = settled && elimSet.has(player.id);
          const isTiedTop =
            settled &&
            match.format === 'race' &&
            record.outcome === 'tie_push' &&
            record.tiedLeaderIds.includes(player.id);
          const isMe = player.id === myPlayerId;
          const remPct = Math.max(
            0,
            Math.min(100, (entry.remainingAfter / match.bottleCapacityTenths) * 100),
          );

          return (
            <div
              key={player.id}
              data-testid={`party-glass-${player.id}`}
              className={`party-glass-card ${isRaceWinner ? 'winner' : ''} ${isEliminatedNow ? 'knocked-out' : ''} ${isTiedTop ? 'tied' : ''} ${isMe ? 'me' : ''}`}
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
                  isEliminatedNow ? (
                    <span className="rank-badge out">
                      <Skull size={10} /> OUT
                    </span>
                  ) : isRaceWinner ? (
                    <span className="rank-badge win">
                      <Crown size={11} /> #1
                    </span>
                  ) : isTiedTop ? (
                    <span className="rank-badge tie">TIE</span>
                  ) : match.format === 'elimination' ? (
                    <span className="rank-badge safe">SAFE</span>
                  ) : (
                    <span className="rank-badge">#{entry.rank}</span>
                  )
                ) : (
                  <span className="rank-badge">·</span>
                )}
                {record.isCloseCall && isEliminatedNow && (
                  <Flame size={11} color="#ff3b5c" />
                )}
              </div>

              <div className="party-glass-vessel">
                <div
                  className="party-glass-liquid"
                  style={{ height: lifted ? `${fillPct}%` : '0%' }}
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
