import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import {
  attachDialogFallbacks,
  closeTopLayerDialog,
} from '../utils/modernWeb';

interface RulesDialogProps {
  open: boolean;
  onClose: () => void;
}

export function RulesDialog({ open, onClose }: RulesDialogProps) {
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
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      closeTopLayerDialog(dialog);
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="rules-dialog-title"
    >
      <div className="dialog-header">
        <h1 id="rules-dialog-title">HOW TO PLAY · POUR OFF</h1>
        <button
          type="button"
          className="icon-btn"
          onClick={() => closeTopLayerDialog(dialogRef.current)}
          aria-label="Close rules"
        >
          <X size={16} />
        </button>
      </div>

      <div className="dialog-body">
        <h2>Core Rules</h2>
        <ul>
          <li>
            <strong>First to 5 Wins:</strong> Matches last 5 to 9 rounds. Both
            players start at 0–0 with one identical full <strong>600 mL</strong>{' '}
            bottle and <strong>zero refills</strong>.
          </li>
          <li>
            <strong>Blind Pours:</strong> Every round starts with empty clear,
            straight-sided <strong>300 mL</strong> tall glasses behind an opaque
            sight-and-sound divider. Your own bottle and cup mL are always
            displayed live—pause, inspect, and add more, or concede with 0 mL,
            never pouring liquid back.
          </li>
          <li>
            <strong>Simultaneous Reveal:</strong> Once both lock in, the divider
            lifts. The higher liquid level wins 1 point. Close calls (within
            25 mL) slide side-by-side for a precision hairline comparison. All
            poured liquid is permanently spent.
          </li>
          <li>
            <strong>Tied at 4–4 (Sudden Death):</strong> On Round 9 at 4–4,
            headphones come off—both players dump 100% of their remaining
            bottles behind the divider. Whoever conserved more liquid wins!
          </li>
          <li>
            <strong>Early Depletion &amp; Leftovers:</strong> Running out of
            liquid early is not an instant loss. Your next round is your last:
            you concede the remaining rounds while your opponent pours blind as
            usual. After that round they claim 1 point for every full 2.5 mL
            still in their bottle, up to the 5 they need; if they can't reach 5,
            the higher score wins (level is a draw). Leftover liquid after
            someone hits 5 wins has no bonus value.
          </li>
        </ul>

        <h2>Bottle Visibility Modes</h2>
        <ul>
          <li>
            <strong>Hidden Bottles (Default):</strong> Bottles are hidden before
            every reveal so neither player ever sees the opponent&apos;s
            remaining supply.
          </li>
          <li>
            <strong>Visible Bottles:</strong> Both bottles sit on the table
            during every reveal so you can visually eyeball what your rival has
            left.
          </li>
        </ul>

        <h2>Multi-Player Formats (3–10 Players)</h2>
        <p style={{ margin: 0 }}>
          Every format uses the same <strong>300 mL capped glass</strong> and a{' '}
          <strong>30-second simultaneous blind pour timer</strong> (auto-locks
          your glass at 0s so nobody stalls):
        </p>
        <ul>
          <li>
            <strong>3 Players — Race:</strong> <strong>480 mL</strong> bottle ·{' '}
            <strong>First to 4 wins</strong> (max 10 rounds).
          </li>
          <li>
            <strong>4–5 Players — Race:</strong> <strong>360 mL</strong> bottle ·{' '}
            <strong>First to 3 wins</strong> (max 9–11 rounds). Single highest
            pour scores 1 pt; exact 0.1 mL top ties score 0 pts (liquid spent).
            If all bottles run dry, highest points wins.
          </li>
          <li>
            <strong>6–10 Players — Elimination:</strong> Full{' '}
            <strong>600 mL</strong> bottle · <strong>Last player standing</strong>{' '}
            (5–9 rounds). The single lowest pour (or ALL players tied for
            lowest) is eliminated each round. If a tie would eliminate everyone,
            nobody is eliminated. Eliminated players spectate live.
          </li>
          <li>
            <strong>The Elimination Final (2 Remaining):</strong> No last pour!
            Both finalists place their bottles side-by-side and whoever has more
            liquid left wins immediately (no 300 mL cap; equal = draw).
          </li>
        </ul>

        <h2>Official Edge-Case Rulings</h2>
        <ul>
          <li>
            <strong>Exact Ties (Same 0.1 mL):</strong> Ties only happen when
            both pours match to the exact tenth of a mL (e.g.{' '}
            <strong>10.2 mL</strong> vs. <strong>10.2 mL</strong>—even a 0.1
            mL edge like 10.2 vs. 10.1 wins!). Non-zero exact ties are a{' '}
            <strong>Push</strong> (no point awarded, liquid stays spent); an
            exact tie in 4–4 Sudden Death is an official{' '}
            <strong>4–4 Deadlock Draw</strong>.
          </li>
          <li>
            <strong>0–0 Standoffs:</strong> If both players pour 0 mL, no point
            is awarded and the round replays. After <strong>2 consecutive
            0–0 standoffs</strong>, the Anti-Stall Rule requires at least 1
            drop (1.0 mL) from any player who still has liquid.
          </li>
          <li>
            <strong>Glass Capacity (300 mL Cap):</strong> Each tall glass holds{' '}
            <strong>300 mL</strong> (half of your 600 mL bottle). Pouring stops
            cleanly at 300.0 mL—you cannot overflow. In 4–4 Sudden Death, your
            entire remaining bottle is counted even if above 300 mL so whoever
            conserved more always wins.
          </li>
          <li>
            <strong>Pour Order:</strong> Online &amp; vs. AI rounds are{' '}
            <strong>simultaneous blind bids</strong> (sealed with SHA-256
            commit-reveal online, never leaking pour timing). Local Pass &amp;
            Play alternates who pours first each round behind a privacy curtain.
          </li>
        </ul>
      </div>

      <div className="dialog-footer">
        <button
          type="button"
          className="primary-btn"
          style={{ width: 'auto', padding: '10px 22px', fontSize: '1rem' }}
          onClick={() => closeTopLayerDialog(dialogRef.current)}
          autoFocus
        >
          GOT IT
        </button>
      </div>
    </dialog>
  );
}
