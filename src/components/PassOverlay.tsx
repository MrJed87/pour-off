import { EyeOff } from 'lucide-react';
import { FLAVORS, type FlavorId } from '../engine/types';

interface PassOverlayProps {
  nextPlayerName: string;
  nextFlavor: FlavorId;
  roundNumber: number;
  isSuddenDeath: boolean;
  onReady: () => void;
}

export function PassOverlay({
  nextPlayerName,
  nextFlavor,
  roundNumber,
  isSuddenDeath,
  onReady,
}: PassOverlayProps) {
  const flavor = FLAVORS[nextFlavor];
  return (
    <div className="pass-curtain" role="region" aria-label="Privacy handover screen">
      <div
        style={{
          width: 64,
          height: 64,
          borderRadius: '50%',
          display: 'grid',
          placeItems: 'center',
          background: 'rgba(255,255,255,0.06)',
          border: `2px solid ${flavor.primary}`,
          boxShadow: `0 0 28px ${flavor.glow}`,
        }}
      >
        <EyeOff size={28} color={flavor.primary} />
      </div>
      <span className="brand-eyebrow">
        {isSuddenDeath
          ? `ROUND ${roundNumber} · 4–4 SUDDEN DEATH`
          : `ROUND ${roundNumber} · BLIND HANDOVER`}
      </span>
      <h2>
        PASS DEVICE TO <span style={{ color: flavor.primary }}>{nextPlayerName}</span>
      </h2>
      <p>
        Make sure your opponent looks away before you tap ready. Your bottle and
        glass are hidden behind the divider.
      </p>
      <div style={{ width: '100%', maxWidth: 320, marginTop: 8 }}>
        <button type="button" className="primary-btn" onClick={onReady}>
          I&apos;M {nextPlayerName.toUpperCase()} — READY TO POUR
        </button>
      </div>
    </div>
  );
}
