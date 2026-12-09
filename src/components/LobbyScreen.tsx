import { useState } from 'react';
import {
  Bot,
  Check,
  Copy,
  HelpCircle,
  Play,
  Users,
  Volume2,
  VolumeX,
  Wifi,
} from 'lucide-react';
import {
  FLAVOR_LIST,
  FLAVORS,
  type AIDifficulty,
  type BottleVisibility,
  type FlavorId,
  type GameMode,
  type TransportStatus,
} from '../engine/types';
import { buildRoomInviteUrl, normalizeRoomCode } from '../engine/network';

interface LobbyScreenProps {
  mode: GameMode;
  onModeChange: (mode: GameMode) => void;
  visibility: BottleVisibility;
  onVisibilityChange: (vis: BottleVisibility) => void;
  aiDifficulty: AIDifficulty;
  onAiDifficultyChange: (d: AIDifficulty) => void;
  p1Flavor: FlavorId;
  p2Flavor: FlavorId;
  onP1FlavorChange: (f: FlavorId) => void;
  onP2FlavorChange: (f: FlavorId) => void;
  muted: boolean;
  onToggleMute: () => void;
  onOpenRules: () => void;
  onStartOffline: () => void;

  // Online room state
  onlineRole: 'host' | 'guest' | null;
  roomCode: string | null;
  transportStatus: TransportStatus;
  peerConnected: boolean;
  onCreateRoom: () => void;
  onJoinRoom: (code: string) => void;
  onLeaveRoom: () => void;
  onStartOnlineMatch: () => void;
}

export function LobbyScreen({
  mode,
  onModeChange,
  visibility,
  onVisibilityChange,
  aiDifficulty,
  onAiDifficultyChange,
  p1Flavor,
  p2Flavor,
  onP1FlavorChange,
  onP2FlavorChange,
  muted,
  onToggleMute,
  onOpenRules,
  onStartOffline,
  onlineRole,
  roomCode,
  transportStatus,
  peerConnected,
  onCreateRoom,
  onJoinRoom,
  onLeaveRoom,
  onStartOnlineMatch,
}: LobbyScreenProps) {
  const [joinInput, setJoinInput] = useState('');
  const [copied, setCopied] = useState(false);

  const handleCopyInvite = async () => {
    if (!roomCode) return;
    const url = buildRoomInviteUrl(roomCode);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const renderStatusPill = () => {
    if (transportStatus === 'mqtt') {
      return (
        <span className="status-pill online" data-testid="relay-status">
          <span className="status-dot" />
          ONLINE RELAY CONNECTED
        </span>
      );
    }
    if (transportStatus === 'local-only') {
      return (
        <span className="status-pill local" data-testid="relay-status">
          <span className="status-dot" />
          SAME-BROWSER MODE
        </span>
      );
    }
    return (
      <span className="status-pill connecting" data-testid="relay-status">
        <span className="status-dot" />
        CONNECTING RELAY...
      </span>
    );
  };

  const myFlavor = onlineRole === 'guest' ? p2Flavor : p1Flavor;
  const rivalFlavor = onlineRole === 'guest' ? p1Flavor : p2Flavor;
  const handleMyFlavor =
    onlineRole === 'guest' ? onP2FlavorChange : onP1FlavorChange;

  return (
    <main className="lobby-screen">
      <div className="lobby-card">
        <div className="lobby-header">
          <div className="brand-lockup">
            <span className="brand-eyebrow">BLIND POUR · FIRST TO 5</span>
            <h1 className="brand-title">POUR OFF</h1>
            <p className="brand-tagline">
              One bottle. Zero refills. Outpour your rival behind the divider.
            </p>
          </div>
          <div className="header-icon-actions">
            <button
              type="button"
              className="icon-btn"
              onClick={onToggleMute}
              aria-label={muted ? 'Unmute audio' : 'Mute audio'}
              title={muted ? 'Unmute audio' : 'Mute audio'}
            >
              {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onOpenRules}
            >
              <HelpCircle size={15} />
              <span>Rules</span>
            </button>
          </div>
        </div>

        {/* Mode Selector */}
        <div className="mode-tabs" role="tablist" aria-label="Game mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'online'}
            className={`mode-tab ${mode === 'online' ? 'active' : ''}`}
            onClick={() => onModeChange('online')}
          >
            <Wifi size={18} />
            <span>Online</span>
            <small>Room Link</small>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'ai'}
            className={`mode-tab ${mode === 'ai' ? 'active' : ''}`}
            onClick={() => onModeChange('ai')}
          >
            <Bot size={18} />
            <span>vs. AI</span>
            <small>Solo Duel</small>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'local'}
            className={`mode-tab ${mode === 'local' ? 'active' : ''}`}
            onClick={() => onModeChange('local')}
          >
            <Users size={18} />
            <span>Pass &amp; Play</span>
            <small>1 Device</small>
          </button>
        </div>

        <div className="setup-panel">
          {/* Online Room Box */}
          {mode === 'online' && (
            <div className="online-box">
              {!roomCode ? (
                <>
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={onCreateRoom}
                  >
                    <Wifi size={19} />
                    <span>CREATE ONLINE ROOM</span>
                  </button>
                  <div className="join-row">
                    <input
                      type="text"
                      className="code-input"
                      placeholder="ENTER CODE"
                      value={joinInput}
                      maxLength={8}
                      aria-label="Room code"
                      onChange={(e) =>
                        setJoinInput(normalizeRoomCode(e.target.value))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && joinInput.length >= 4) {
                          onJoinRoom(joinInput);
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="secondary-btn"
                      disabled={joinInput.length < 4}
                      onClick={() => onJoinRoom(joinInput)}
                    >
                      JOIN ROOM
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    {renderStatusPill()}
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ padding: '5px 10px', fontSize: '0.75rem' }}
                      onClick={onLeaveRoom}
                    >
                      Leave Room
                    </button>
                  </div>

                  <div className="room-code-banner">
                    <div>
                      <div
                        style={{
                          fontSize: '0.68rem',
                          textTransform: 'uppercase',
                          letterSpacing: '0.1em',
                          color: '#94a3b8',
                        }}
                      >
                        {onlineRole === 'host' ? 'Your Room Code' : 'Joined Room'}
                      </div>
                      <div className="room-code-value" data-testid="room-code">
                        {roomCode}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={handleCopyInvite}
                    >
                      {copied ? <Check size={15} /> : <Copy size={15} />}
                      <span>{copied ? 'Copied!' : 'Copy Link'}</span>
                    </button>
                  </div>

                  <div
                    style={{
                      fontSize: '0.84rem',
                      color: peerConnected ? '#86efac' : '#cbd5e1',
                      fontWeight: 600,
                    }}
                  >
                    {peerConnected
                      ? onlineRole === 'host'
                        ? `✓ Opponent joined (${FLAVORS[p2Flavor].name}) — ready to start!`
                        : `✓ Connected to Host (${FLAVORS[p1Flavor].name}) — waiting for Host to start...`
                      : onlineRole === 'host'
                        ? 'Share the invite link or room code above with a friend.'
                        : 'Connecting to Host...'}
                  </div>
                </>
              )}
            </div>
          )}

          {/* AI Difficulty */}
          {mode === 'ai' && (
            <div>
              <div className="field-label">
                <span>AI Opponent</span>
              </div>
              <div className="difficulty-row">
                {(
                  [
                    ['rookie', 'Rookie'],
                    ['tactician', 'Tactician'],
                    ['shark', 'Shark'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={`pill-choice ${aiDifficulty === id ? 'selected' : ''}`}
                    onClick={() => onAiDifficultyChange(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Drink Flavor Picker */}
          <div>
            <div className="field-label">
              <span>
                {mode === 'local'
                  ? 'Player 1 Bottle'
                  : onlineRole === 'guest'
                    ? 'Your Bottle (Guest)'
                    : 'Your Bottle'}
              </span>
              <span style={{ color: FLAVORS[myFlavor].primary }}>
                {FLAVORS[myFlavor].name}
              </span>
            </div>
            <div className="flavor-grid">
              {FLAVOR_LIST.map((f) => {
                const disabled =
                  mode === 'online' && roomCode !== null && f.id === rivalFlavor;
                return (
                  <button
                    key={f.id}
                    type="button"
                    disabled={disabled}
                    className={`flavor-swatch ${myFlavor === f.id ? 'selected' : ''}`}
                    style={
                      {
                        '--swatch-color': f.primary,
                        '--swatch-deep': f.deep,
                        '--swatch-glow': f.glow,
                      } as React.CSSProperties
                    }
                    onClick={() => handleMyFlavor(f.id)}
                    aria-label={`Select ${f.name}`}
                  >
                    <span className="flavor-dot" />
                    <span className="flavor-name">
                      {f.name.split(' ')[0]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {mode === 'local' && (
            <div>
              <div className="field-label">
                <span>Player 2 Bottle</span>
                <span style={{ color: FLAVORS[p2Flavor].primary }}>
                  {FLAVORS[p2Flavor].name}
                </span>
              </div>
              <div className="flavor-grid">
                {FLAVOR_LIST.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    disabled={f.id === p1Flavor}
                    className={`flavor-swatch ${p2Flavor === f.id ? 'selected' : ''}`}
                    style={
                      {
                        '--swatch-color': f.primary,
                        '--swatch-deep': f.deep,
                        '--swatch-glow': f.glow,
                      } as React.CSSProperties
                    }
                    onClick={() => onP2FlavorChange(f.id)}
                    aria-label={`Select Player 2 ${f.name}`}
                  >
                    <span className="flavor-dot" />
                    <span className="flavor-name">
                      {f.name.split(' ')[0]}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Hidden Bottles vs Visible Bottles Native HTML Switch (modern-web-guidance: switch) */}
          <label className="switch-row">
            <div className="switch-copy">
              <strong>Hidden Bottles Mode</strong>
              <span>
                {visibility === 'hidden'
                  ? 'Bottles hidden before every reveal (pure mind-game)'
                  : 'Bottles stay on the table during reveals (visual peeking)'}
              </span>
            </div>
            <input
              type="checkbox"
              {...({ switch: '' } as Record<string, string>)}
              checked={visibility === 'hidden'}
              disabled={mode === 'online' && onlineRole === 'guest'}
              onChange={(e) =>
                onVisibilityChange(e.target.checked ? 'hidden' : 'visible')
              }
              aria-label="Toggle Hidden Bottles Mode"
            />
          </label>

          {/* Start CTA */}
          {mode !== 'online' ? (
            <button
              type="button"
              className="primary-btn"
              onClick={onStartOffline}
            >
              <Play size={19} fill="currentColor" />
              <span>
                {mode === 'ai' ? 'START DUEL VS AI' : 'START PASS & PLAY'}
              </span>
            </button>
          ) : (
            roomCode &&
            onlineRole === 'host' && (
              <button
                type="button"
                className="primary-btn"
                disabled={!peerConnected}
                onClick={onStartOnlineMatch}
              >
                <Play size={19} fill="currentColor" />
                <span>
                  {peerConnected
                    ? 'START ONLINE MATCH'
                    : 'WAITING FOR OPPONENT...'}
                </span>
              </button>
            )
          )}
        </div>
      </div>
    </main>
  );
}
