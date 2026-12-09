import { useEffect, useRef } from 'react';
import { RotateCcw, Home, Trophy, ShieldAlert } from 'lucide-react';
import {
  BOTTLE_CAPACITY_TENTHS,
  formatMl,
} from '../engine/rules';
import { FLAVORS, type MatchState } from '../engine/types';
import {
  attachDialogFallbacks,
  closeTopLayerDialog,
} from '../utils/modernWeb';

interface MatchSummaryModalProps {
  open: boolean;
  match: MatchState | null;
  localSlot: 'p1' | 'p2';
  waitingRematchOnline: boolean;
  onRematch: () => void;
  onExitToLobby: () => void;
  onClose: () => void;
}

export function MatchSummaryModal({
  open,
  match,
  localSlot,
  waitingRematchOnline,
  onRematch,
  onExitToLobby,
  onClose,
}: MatchSummaryModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    return attachDialogFallbacks(dialog, () => {
      onClose();
    });
  }, [onClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && match && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      closeTopLayerDialog(dialog);
    }
  }, [open, match]);

  if (!match) return null;

  const f1 = FLAVORS[match.p1Flavor];
  const f2 = FLAVORS[match.p2Flavor];

  const localLost =
    match.mode !== 'local' &&
    match.winner !== null &&
    match.winner !== 'draw' &&
    match.winner !== localSlot;

  const winnerHeading =
    match.winner === 'p1'
      ? match.p1Name === 'You'
        ? 'YOU WIN!'
        : `${match.p1Name} WINS!`
      : match.winner === 'p2'
        ? `${match.p2Name} WINS!`
        : 'DEADLOCK DRAW!';

  const nonZeroRounds = match.history.filter(
    (r) => !(r.p1Pour === 0 && r.p2Pour === 0),
  );
  const closestRound =
    nonZeroRounds.length > 0
      ? nonZeroRounds.reduce((best, r) =>
          r.marginTenths < best.marginTenths ? r : best,
        )
      : null;

  const totalConcedes = match.history.reduce(
    (acc, r) => acc + (r.p1Pour === 0 ? 1 : 0) + (r.p2Pour === 0 ? 1 : 0),
    0,
  );

  // Build remaining-liquid curve points for SVG
  const chartW = 460;
  const chartH = 136;
  const padLeft = 44;
  const padRight = 18;
  const padTop = 14;
  const padBottom = 24;
  const steps = Math.max(1, match.history.length);
  const xFor = (idx: number) =>
    padLeft + (idx / steps) * (chartW - padLeft - padRight);
  const yFor = (rem: number) =>
    chartH - padBottom - (rem / BOTTLE_CAPACITY_TENTHS) * (chartH - padTop - padBottom);

  const p1Points = [
    `${xFor(0)},${yFor(BOTTLE_CAPACITY_TENTHS)}`,
    ...match.history.map((r, i) => `${xFor(i + 1)},${yFor(r.p1RemainingAfter)}`),
  ].join(' ');
  const p2Points = [
    `${xFor(0)},${yFor(BOTTLE_CAPACITY_TENTHS)}`,
    ...match.history.map((r, i) => `${xFor(i + 1)},${yFor(r.p2RemainingAfter)}`),
  ].join(' ');

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="summary-dialog-title"
    >
      <div className="dialog-header">
        <h1
          id="summary-dialog-title"
          style={{ display: 'flex', alignItems: 'center', gap: 10 }}
        >
          {localLost ? (
            <ShieldAlert size={22} color="#ff3b5c" />
          ) : (
            <Trophy size={22} color="#fbbf24" />
          )}
          <span>{winnerHeading}</span>
        </h1>
      </div>

      <div className="dialog-body">
        <div className="summary-hero">
          <div className="summary-score">
            <span style={{ color: f1.primary }}>{match.score.p1}</span>
            <span style={{ color: '#64748b', margin: '0 10px' }}>–</span>
            <span style={{ color: f2.primary }}>{match.score.p2}</span>
          </div>
          <p style={{ margin: 0, color: '#cbd5e1' }}>{match.winnerReason}</p>
        </div>

        <div className="summary-stats-grid">
          <div className="stat-card">
            <strong>{match.history.length}</strong>
            <span>Rounds Played</span>
          </div>
          <div className="stat-card">
            <strong>
              {closestRound ? formatMl(closestRound.marginTenths) : '—'}
            </strong>
            <span>Closest Margin</span>
          </div>
          <div className="stat-card">
            <strong>{totalConcedes}</strong>
            <span>Zero-Pour Plays</span>
          </div>
        </div>

        <div className="replay-chart-wrap">
          <div className="field-label" style={{ marginBottom: 8 }}>
            <span>Bottle Depletion Curve</span>
            <span style={{ fontSize: '0.7rem', color: '#94a3b8' }}>
              <span style={{ color: f1.primary }}>● {match.p1Name}</span>
              {' · '}
              <span style={{ color: f2.primary }}>● {match.p2Name}</span>
            </span>
          </div>
          <svg
            viewBox={`0 0 ${chartW} ${chartH}`}
            style={{ width: '100%', height: 'auto', display: 'block' }}
            aria-label="Bottle remaining liquid across rounds"
          >
            <line
              x1={padLeft}
              y1={chartH - padBottom}
              x2={chartW - padRight}
              y2={chartH - padBottom}
              stroke="rgba(255,255,255,0.16)"
              strokeWidth="1"
            />
            <line
              x1={padLeft}
              y1={padTop}
              x2={chartW - padRight}
              y2={padTop}
              stroke="rgba(255,255,255,0.08)"
              strokeDasharray="4 4"
              strokeWidth="1"
            />
            <text
              x={padLeft - 6}
              y={padTop + 4}
              textAnchor="end"
              fill="#6e7f98"
              fontSize="9"
              fontFamily="JetBrains Mono, monospace"
            >
              600mL
            </text>
            <text
              x={padLeft - 6}
              y={chartH - padBottom + 3}
              textAnchor="end"
              fill="#6e7f98"
              fontSize="9"
              fontFamily="JetBrains Mono, monospace"
            >
              0mL
            </text>
            <text
              x={xFor(0)}
              y={chartH - 6}
              textAnchor="middle"
              fill="#6e7f98"
              fontSize="9"
              fontFamily="JetBrains Mono, monospace"
            >
              Start
            </text>
            {match.history.map((r, i) => (
              <text
                key={r.roundNumber}
                x={xFor(i + 1)}
                y={chartH - 6}
                textAnchor="middle"
                fill="#6e7f98"
                fontSize="9"
                fontFamily="JetBrains Mono, monospace"
              >
                R{r.roundNumber}
              </text>
            ))}
            <polyline
              fill="none"
              stroke={f1.primary}
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={p1Points}
            />
            <polyline
              fill="none"
              stroke={f2.primary}
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={p2Points}
            />
          </svg>
        </div>

        <div className="replay-chart-wrap" style={{ padding: 0, overflow: 'hidden' }}>
          <table className="replay-table">
            <thead>
              <tr>
                <th>Rnd</th>
                <th style={{ color: f1.primary }}>{match.p1Name}</th>
                <th style={{ color: f2.primary }}>{match.p2Name}</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {match.history.map((r) => (
                <tr key={r.roundNumber}>
                  <td>
                    {r.roundNumber}
                    {r.isSuddenDeath ? '🔥' : ''}
                  </td>
                  <td>{formatMl(r.p1Pour)}</td>
                  <td>{formatMl(r.p2Pour)}</td>
                  <td>
                    {r.outcome === 'p1'
                      ? match.p1Name
                      : r.outcome === 'p2'
                        ? match.p2Name
                        : r.outcome === 'zero_standoff'
                          ? '0–0'
                          : 'Tie'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="dialog-footer">
        <button
          type="button"
          className="secondary-btn"
          onClick={() => {
            closeTopLayerDialog(dialogRef.current);
            onExitToLobby();
          }}
        >
          <Home size={16} />
          <span>Lobby</span>
        </button>
        <button
          type="button"
          className="primary-btn"
          style={{ width: 'auto', padding: '10px 22px', fontSize: '1.05rem' }}
          disabled={waitingRematchOnline}
          onClick={onRematch}
          autoFocus
        >
          <RotateCcw size={17} />
          <span>
            {waitingRematchOnline ? 'WAITING FOR RIVAL...' : 'REMATCH'}
          </span>
        </button>
      </div>
    </dialog>
  );
}
