import { useRef } from 'react';
import { Droplets, Flame, Lock, ArrowRight } from 'lucide-react';
import { FLAVORS, type FlavorId } from '../engine/types';

interface ActionBarProps {
  mode: 'pouring' | 'waiting_opponent' | 'revealing';
  flavorId: FlavorId;
  isPouring: boolean;
  glassTenths: number;
  bottleTenths: number;
  isSuddenDeath: boolean;
  antiStallRequired: boolean;
  canLockIn: boolean;
  revealSettled: boolean;
  waitingNextOnline: boolean;
  matchEnded: boolean;
  onPourStart: () => void;
  onPourEnd: () => void;
  onDrip: () => void;
  onDumpAll: () => void;
  onLockIn: () => void;
  onNextRound: () => void;
  onShowSummary: () => void;
}

export function ActionBar({
  mode,
  flavorId,
  isPouring,
  glassTenths,
  bottleTenths,
  isSuddenDeath,
  antiStallRequired,
  canLockIn,
  revealSettled,
  waitingNextOnline,
  matchEnded,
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
    if (bottleTenths <= 0) return;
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

  if (mode === 'waiting_opponent') {
    return (
      <div className="action-bar">
        <div className="action-row single">
          <button type="button" className="lock-btn concede" disabled>
            <span>LOCKED IN · WAITING FOR OPPONENT</span>
            <small>Both glasses will reveal simultaneously</small>
          </button>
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
          ) : (
            <button
              type="button"
              className="primary-btn"
              disabled={!revealSettled || waitingNextOnline}
              onClick={onNextRound}
            >
              <span>
                {waitingNextOnline
                  ? 'WAITING FOR OPPONENT...'
                  : 'NEXT ROUND'}
              </span>
              {!waitingNextOnline && <ArrowRight size={20} />}
            </button>
          )}
        </div>
        <div className="action-hint">
          {revealSettled
            ? 'Press Enter or click above to continue.'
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

  return (
    <div className="action-bar">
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
          disabled={bottleTenths <= 0}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onLostPointerCapture={handlePointerUp}
          onContextMenu={(e) => e.preventDefault()}
        >
          <span>{bottleTenths <= 0 ? 'BOTTLE EMPTY' : 'HOLD TO POUR'}</span>
          <small>
            {bottleTenths <= 0
              ? 'No liquid remaining'
              : 'Hold mouse, touch, or Spacebar'}
          </small>
        </button>

        <button
          type="button"
          className="drip-btn"
          disabled={bottleTenths <= 0 || isPouring}
          onClick={onDrip}
          title="Add a tiny ~2.5 mL precision splash (D key)"
        >
          <Droplets size={16} />
          <span>+ DRIP</span>
          <small>D KEY</small>
        </button>

        <button
          type="button"
          className={`lock-btn ${isConcede ? 'concede' : ''}`}
          disabled={!canLockIn || isPouring}
          onClick={onLockIn}
        >
          <span>
            {isConcede ? 'CONCEDE (0 mL)' : 'LOCK IN POUR'}
          </span>
          <small>
            {antiStallRequired && isConcede && bottleTenths > 0
              ? 'Anti-stall: add 1 drip'
              : isConcede
                ? 'Save your bottle'
                : 'Enter key · Final'}
          </small>
        </button>
      </div>
      <div className="action-hint">
        Pause anytime to judge your level by eye — you can always top up, never pour back.
      </div>
    </div>
  );
}
