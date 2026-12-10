import { useRef } from 'react';
import { Droplets, Flame, Lock, ArrowRight } from 'lucide-react';
import {
  BOTTLE_CAPACITY_TENTHS,
  GLASS_CAPACITY_TENTHS,
  formatMl,
} from '../engine/rules';
import { FLAVORS, type FlavorId } from '../engine/types';

interface ActionBarProps {
  mode: 'pouring' | 'waiting_opponent' | 'revealing';
  flavorId: FlavorId;
  isPouring: boolean;
  glassTenths: number;
  bottleTenths: number;
  isGlassFull: boolean;
  isSuddenDeath: boolean;
  antiStallRequired: boolean;
  canLockIn: boolean;
  revealSettled: boolean;
  waitingNextOnline: boolean;
  waitingNextLabel?: string;
  waitingOpponentTitle?: string;
  waitingOpponentSubtitle?: string;
  canForceReveal?: boolean;
  onForceReveal?: () => void;
  matchEnded: boolean;
  showMeters: boolean;
  meterBottleLabel: string;
  meterGlassLabel: string;
  meterBottleTenths: number;
  meterGlassTenths: number;
  bottleCapacityTenths?: number;
  isEliminatedSpectator?: boolean;
  eliminatedRoundNum?: number;
  pendingFinalShowdown?: boolean;
  onRunFinalShowdown?: () => void;
  onPourStart: () => void;
  onPourEnd: () => void;
  onDrip: () => void;
  onDumpAll: () => void;
  onLockIn: () => void;
  /** 1v1: this player starts the round dry, so locking in ends the match. */
  concedesMatch?: boolean;
  onNextRound: () => void;
  onShowSummary: () => void;
}

export function ActionBar({
  mode,
  flavorId,
  isPouring,
  glassTenths,
  bottleTenths,
  concedesMatch = false,
  isGlassFull,
  isSuddenDeath,
  antiStallRequired,
  canLockIn,
  revealSettled,
  waitingNextOnline,
  waitingNextLabel,
  waitingOpponentTitle,
  waitingOpponentSubtitle,
  canForceReveal,
  onForceReveal,
  matchEnded,
  showMeters,
  meterBottleLabel,
  meterGlassLabel,
  meterBottleTenths,
  meterGlassTenths,
  bottleCapacityTenths = BOTTLE_CAPACITY_TENTHS,
  isEliminatedSpectator = false,
  eliminatedRoundNum,
  pendingFinalShowdown = false,
  onRunFinalShowdown,
  onPourStart,
  onPourEnd,
  onDrip,
  onDumpAll,
  onLockIn,
  onNextRound,
  onShowSummary,
}: ActionBarProps) {
  const flavor = FLAVORS[flavorId];
  const pointerIdRef = useRef<number | null>(null);

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (bottleTenths <= 0 || isGlassFull) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore synthetic events
    }
    pointerIdRef.current = e.pointerId;
    onPourStart();
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (pointerIdRef.current !== null) {
      try {
        e.currentTarget.releasePointerCapture(pointerIdRef.current);
      } catch {
        // ignore
      }
      pointerIdRef.current = null;
    }
    onPourEnd();
  };

  const renderMeters = () => {
    if (!showMeters || isEliminatedSpectator) return null;
    const bottlePct = Math.max(
      0,
      Math.min(100, (meterBottleTenths / bottleCapacityTenths) * 100),
    );
    const bottleCapMl = Math.round(bottleCapacityTenths / 10);
    const glassCap = isSuddenDeath
      ? Math.max(GLASS_CAPACITY_TENTHS, meterGlassTenths)
      : GLASS_CAPACITY_TENTHS;
    const glassPct = Math.max(
      0,
      Math.min(100, (meterGlassTenths / glassCap) * 100),
    );
    const glassCapped = !isSuddenDeath && meterGlassTenths >= GLASS_CAPACITY_TENTHS;

    return (
      <div className="liquid-meters-bar" aria-label="Your bottle and glass liquid levels">
        <div className="meter-card" data-testid="bottle-meter">
          <div className="meter-top">
            <span className="meter-label">{meterBottleLabel}</span>
            <span
              className={`meter-value ${meterBottleTenths <= 0 ? 'empty' : meterBottleTenths < bottleCapacityTenths * 0.2 ? 'low' : ''}`}
            >
              {formatMl(meterBottleTenths)}{' '}
              <small>/ {bottleCapMl} mL</small>
            </span>
          </div>
          <div className="meter-track" aria-hidden="true">
            <div
              className="meter-fill"
              style={{
                width: `${bottlePct}%`,
                background: flavor.primary,
                boxShadow: `0 0 10px ${flavor.glow}`,
              }}
            />
          </div>
        </div>

        <div className="meter-card" data-testid="glass-meter">
          <div className="meter-top">
            <span className="meter-label">
              {meterGlassLabel}
              {glassCapped && <span className="meter-max-chip">MAX CAP</span>}
            </span>
            <span className={`meter-value ${glassCapped ? 'capped' : ''}`}>
              {formatMl(meterGlassTenths)}{' '}
              <small>/ {isSuddenDeath ? 'ALL' : '300 mL'}</small>
            </span>
          </div>
          <div className="meter-track" aria-hidden="true">
            <div
              className="meter-fill"
              style={{
                width: `${glassPct}%`,
                background: glassCapped ? '#fbbf24' : flavor.primary,
                boxShadow: glassCapped
                  ? '0 0 10px rgba(251, 191, 36, 0.55)'
                  : `0 0 10px ${flavor.glow}`,
              }}
            />
          </div>
        </div>
      </div>
    );
  };

  if (mode !== 'revealing' && isEliminatedSpectator) {
    return (
      <div className="action-bar">
        <div
          className={`action-row ${canForceReveal ? 'party-wait-row' : 'single'}`}
        >
          <button
            type="button"
            className="lock-btn concede"
            disabled
            data-testid="spectator-banner"
          >
            <span>
              ELIMINATED{eliminatedRoundNum ? ` IN ROUND ${eliminatedRoundNum}` : ''} · SPECTATING
            </span>
            <small>
              {waitingOpponentTitle ?? 'Watching remaining players pour...'}
            </small>
          </button>
          {canForceReveal && onForceReveal && (
            <button
              type="button"
              className="secondary-btn"
              onClick={onForceReveal}
            >
              FORCE REVEAL
            </button>
          )}
        </div>
        <div className="action-hint">
          You&apos;re out of the pouring, but you can watch every reveal and The Final live!
        </div>
      </div>
    );
  }

  if (mode === 'waiting_opponent') {
    return (
      <div className="action-bar">
        {renderMeters()}
        <div
          className={`action-row ${canForceReveal ? 'party-wait-row' : 'single'}`}
        >
          <button type="button" className="lock-btn concede" disabled>
            <span>
              {waitingOpponentTitle ?? 'LOCKED IN · WAITING FOR OPPONENT'}
            </span>
            <small>
              {waitingOpponentSubtitle ??
                'Both glasses will reveal simultaneously'}
            </small>
          </button>
          {canForceReveal && onForceReveal && (
            <button
              type="button"
              className="secondary-btn"
              onClick={onForceReveal}
              title="Force reveal now (unlocked players count as 0 mL)"
            >
              FORCE REVEAL
            </button>
          )}
        </div>
        <div className="action-hint">
          Your pour is sealed behind the divider with a SHA-256 blind commitment.
        </div>
      </div>
    );
  }

  if (mode === 'revealing') {
    return (
      <div className="action-bar">
        {renderMeters()}
        <div className="action-row single">
          {matchEnded ? (
            <button
              type="button"
              className="primary-btn"
              disabled={!revealSettled}
              onClick={onShowSummary}
            >
              <span>VIEW MATCH BREAKDOWN</span>
              <ArrowRight size={20} />
            </button>
          ) : pendingFinalShowdown ? (
            <button
              type="button"
              className="primary-btn"
              disabled={!revealSettled || waitingNextOnline}
              onClick={onRunFinalShowdown}
              style={{
                background: 'linear-gradient(135deg, #ff3b5c 0%, #fbbf24 100%)',
              }}
            >
              <Flame size={19} />
              <span>
                {waitingNextOnline
                  ? 'HOST ENTERING THE FINAL...'
                  : 'ENTER THE FINAL — COMPARE BOTTLES'}
              </span>
            </button>
          ) : (
            <button
              type="button"
              className="primary-btn"
              disabled={!revealSettled || waitingNextOnline}
              onClick={onNextRound}
            >
              <span>
                {waitingNextOnline
                  ? waitingNextLabel ?? 'WAITING FOR OPPONENT...'
                  : 'NEXT ROUND'}
              </span>
              {!waitingNextOnline && <ArrowRight size={20} />}
            </button>
          )}
        </div>
        <div className="action-hint">
          {revealSettled
            ? pendingFinalShowdown
              ? '2 players left! No last pour — bottles will be compared side by side.'
              : waitingNextOnline
                ? 'Host controls when the next round starts.'
                : 'Press Enter or click above to continue.'
            : 'Lifting the divider...'}
        </div>
      </div>
    );
  }

  // 4-4 Sudden Death special action bar
  if (isSuddenDeath) {
    const dumpedAll = bottleTenths <= 0;
    return (
      <div className="action-bar">
        {renderMeters()}
        <div className="action-row single">
          {!dumpedAll ? (
            <button
              type="button"
              className="primary-btn"
              onClick={onDumpAll}
              style={{
                background: 'linear-gradient(135deg, #ff3b5c 0%, #fbbf24 100%)',
              }}
            >
              <Flame size={20} />
              <span>DUMP ENTIRE REMAINING BOTTLE</span>
            </button>
          ) : (
            <button type="button" className="primary-btn" onClick={onLockIn}>
              <Lock size={18} />
              <span>REVEAL 4–4 SHOWDOWN</span>
            </button>
          )}
        </div>
        <div className="action-hint">
          Tied 4–4! Headphones off — empty everything left in your bottle for the final reveal.
        </div>
      </div>
    );
  }

  const isConcede = glassTenths === 0;
  const pourDisabled = bottleTenths <= 0 || isGlassFull;

  return (
    <div className="action-bar">
      {renderMeters()}
      <div className="action-row">
        <button
          type="button"
          className={`pour-trigger ${isPouring ? 'pouring' : ''}`}
          style={
            {
              '--btn-color': flavor.primary,
              '--btn-glow': flavor.glow,
            } as React.CSSProperties
          }
          disabled={pourDisabled}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onLostPointerCapture={handlePointerUp}
          onContextMenu={(e) => e.preventDefault()}
        >
          <span>
            {bottleTenths <= 0
              ? 'BOTTLE EMPTY'
              : isGlassFull
                ? 'GLASS FULL (300 mL)'
                : 'HOLD TO POUR'}
          </span>
          <small>
            {bottleTenths <= 0
              ? 'No liquid remaining'
              : isGlassFull
                ? 'Capped at 300 mL — ready to lock in'
                : 'Hold here, the glass, or Space'}
          </small>
        </button>

        <button
          type="button"
          className="drip-btn"
          disabled={pourDisabled || isPouring}
          onClick={onDrip}
          title="Add a tiny 2.5 mL precision splash (D key)"
        >
          <Droplets size={16} />
          <span>+ DRIP</span>
          <small>2.5 mL</small>
        </button>

        <button
          type="button"
          className={`lock-btn ${isConcede ? 'concede' : ''}`}
          disabled={!canLockIn || isPouring}
          onClick={onLockIn}
        >
          <span>
            {concedesMatch
              ? 'CONCEDE REMAINING ROUNDS'
              : isConcede
                ? 'CONCEDE (0 mL)'
                : 'LOCK IN POUR'}
          </span>
          <small>
            {concedesMatch
              ? 'Bottle empty · ends the match'
              : antiStallRequired && isConcede && bottleTenths > 0
              ? 'Anti-stall: add 1 drip'
              : isConcede
                ? 'Save your bottle'
                : 'Enter key · Final'}
          </small>
        </button>
      </div>
      <div className="action-hint">
        {Math.round(bottleCapacityTenths / 10)} mL bottle · 300 mL glass cap (no overflow). Pause anytime to top up — never pour back.
      </div>
    </div>
  );
}
