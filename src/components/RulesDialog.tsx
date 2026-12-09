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
            players start at 0–0 with one identical full <strong>591 mL</strong>{' '}
            bottle and <strong>zero refills</strong>.
          </li>
          <li>
            <strong>Blind Pours:</strong> Every round starts with empty clear,
            straight-sided tall glasses behind an opaque sight-and-sound
            divider. Pour any amount by eye—you may pause, inspect, and add
            more, or concede with 0 mL—never pour liquid back.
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
            liquid early is not an instant loss; you simply have 0 mL left to
            pour. Leftover liquid after someone hits 5 wins has no bonus value.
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

        <h2>Official Edge-Case Rulings</h2>
        <ul>
          <li>
            <strong>Exact Ties (&le; 0.2 mL):</strong> Non-zero ties are a{' '}
            <strong>Push</strong>—no point awarded, and both pours stay spent.
            An exact tie in 4–4 Sudden Death is an official{' '}
            <strong>4–4 Deadlock Draw</strong>.
          </li>
          <li>
            <strong>0–0 Standoffs:</strong> If both players pour 0 mL, no point
            is awarded and the round replays. After <strong>2 consecutive
            0–0 standoffs</strong>, the Anti-Stall Rule requires at least 1
            drop (1.0 mL) from any player who still has liquid.
          </li>
          <li>
            <strong>Glass Capacity:</strong> Each tall glass holds{' '}
            <strong>600 mL</strong> (larger than a full 591 mL bottle), so even
            a full-bottle dump fits cleanly with zero overflow.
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
