import { useEffect, useRef } from 'react';
import { Home, RotateCcw, Trophy } from 'lucide-react';
import { BOTTLE_CAPACITY_TENTHS, formatMl } from '../engine/rules';
import { FLAVORS } from '../engine/types';
import type { PartyMatchState } from '../engine/partyTypes';
import {
  attachDialogFallbacks,
  closeTopLayerDialog,
} from '../utils/modernWeb';

interface PartySummaryModalProps {
  open: boolean;
  match: PartyMatchState | null;
  myPlayerId: string;
  isHost: boolean;
  onRematch: () => void;
  onExitToLobby: () => void;
  onClose: () => void;
}

export function PartySummaryModal({
  open,
  match,
  myPlayerId,
  isHost,
  onRematch,
  onExitToLobby,
  onClose,
}: PartySummaryModalProps) {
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

  const standings = [...match.players].sort((a, b) => {
    const scoreDiff = (match.scores[b.id] ?? 0) - (match.scores[a.id] ?? 0);
    if (scoreDiff !== 0) return scoreDiff;
    return (match.remaining[b.id] ?? 0) - (match.remaining[a.id] ?? 0);
  });

  const winnerNames = match.winnerIds
    .map((id) => match.players.find((p) => p.id === id)?.name ?? 'Player')
    .join(' & ');

  const heading =
    match.winnerIds.length === 1 && match.winnerIds[0] === myPlayerId
      ? 'YOU WIN THE PARTY!'
      : match.winnerIds.length === 1
        ? `${winnerNames.toUpperCase()} WINS!`
        : 'PARTY DEADLOCK DRAW!';

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="party-summary-title"
    >
      <div className="dialog-header">
        <h1
          id="party-summary-title"
          style={{ display: 'flex', alignItems: 'center', gap: 10 }}
        >
          <Trophy size={22} color="#fbbf24" />
          <span>{heading}</span>
        </h1>
      </div>

      <div className="dialog-body">
        <div className="summary-hero">
          <p style={{ margin: 0, color: '#e2e8f0', fontWeight: 600 }}>
            {match.winnerReason}
          </p>
          <p style={{ margin: '4px 0 0', fontSize: '0.8rem', color: '#94a3b8' }}>
            {match.players.length} Players · {match.history.length} Rounds · First to{' '}
            {match.settings.targetWins}
          </p>
        </div>

        <div className="replay-chart-wrap" style={{ padding: 0, overflow: 'hidden' }}>
          <table className="replay-table">
            <thead>
              <tr>
                <th>#</th>
                <th style={{ textAlign: 'left' }}>Player</th>
                <th>Wins</th>
                <th>Spent</th>
                <th>Left</th>
              </tr>
            </thead>
            <tbody>
              {standings.map((p, idx) => {
                const fl = FLAVORS[p.flavor];
                const rem = match.remaining[p.id] ?? 0;
                const spent = BOTTLE_CAPACITY_TENTHS - rem;
                const isChamp = match.winnerIds.includes(p.id);
                return (
                  <tr
                    key={p.id}
                    style={
                      isChamp
                        ? { background: 'rgba(251, 191, 36, 0.1)' }
                        : undefined
                    }
                  >
                    <td>{idx + 1}</td>
                    <td
                      style={{
                        textAlign: 'left',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        color: p.id === myPlayerId ? '#ffffff' : '#cbd5e1',
                        fontWeight: isChamp || p.id === myPlayerId ? 700 : 500,
                      }}
                    >
                      <span
                        className="mini-swatch"
                        style={{ background: fl.primary }}
                      />
                      <span>
                        {p.name}
                        {p.id === myPlayerId ? ' (You)' : ''}
                      </span>
                    </td>
                    <td style={{ color: fl.primary, fontWeight: 700 }}>
                      {match.scores[p.id] ?? 0}
                    </td>
                    <td>{formatMl(spent)}</td>
                    <td>{formatMl(rem)}</td>
                  </tr>
                );
              })}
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
        {isHost ? (
          <button
            type="button"
            className="primary-btn"
            style={{ width: 'auto', padding: '10px 22px', fontSize: '1.05rem' }}
            onClick={onRematch}
            autoFocus
          >
            <RotateCcw size={17} />
            <span>PLAY AGAIN</span>
          </button>
        ) : (
          <span style={{ fontSize: '0.82rem', color: '#94a3b8' }}>
            Waiting for Host to start rematch...
          </span>
        )}
      </div>
    </dialog>
  );
}
