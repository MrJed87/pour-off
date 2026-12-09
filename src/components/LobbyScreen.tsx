import { useState } from 'react';
import {
  Bot,
  Check,
  Copy,
  HelpCircle,
  Play,
  Plus,
  Sparkles,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  X,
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
import { buildPartyInviteUrl } from '../engine/partyNetwork';
import {
  MAX_PARTY_PLAYERS,
  type PartyPlayer,
  type PartySettings,
} from '../engine/partyTypes';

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

  // 1v1 Online room state
  onlineRole: 'host' | 'guest' | null;
  roomCode: string | null;
  transportStatus: TransportStatus;
  peerConnected: boolean;
  onCreateRoom: () => void;
  onJoinRoom: (code: string) => void;
  onLeaveRoom: () => void;
  onStartOnlineMatch: () => void;

  // Party Mode (2-10 players) state
  partyRole: 'host' | 'guest' | null;
  partyRoomCode: string | null;
  partyTransportStatus: TransportStatus;
  partyPlayers: PartyPlayer[];
  partyMyId: string | null;
  partyMyName: string;
  partyMyFlavor: FlavorId;
  partySettings: PartySettings;
  partyError: string | null;
  onPartyNameChange: (name: string) => void;
  onPartyFlavorChange: (flavor: FlavorId) => void;
  onPartyTargetWinsChange: (wins: 3 | 4 | 5) => void;
  onCreateParty: () => void;
  onJoinParty: (code: string) => void;
  onLeaveParty: () => void;
  onAddPartyBot: () => void;
  onRemovePartyPlayer: (playerId: string) => void;
  onStartPartyMatch: () => void;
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
  partyRole,
  partyRoomCode,
  partyTransportStatus,
  partyPlayers,
  partyMyId,
  partyMyName,
  partyMyFlavor,
  partySettings,
  partyError,
  onPartyNameChange,
  onPartyFlavorChange,
  onPartyTargetWinsChange,
  onCreateParty,
  onJoinParty,
  onLeaveParty,
  onAddPartyBot,
  onRemovePartyPlayer,
  onStartPartyMatch,
}: LobbyScreenProps) {
  const [joinInput, setJoinInput] = useState('');
  const [partyJoinInput, setPartyJoinInput] = useState('');
  const [copied, setCopied] = useState(false);

  const handleCopyInvite = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const renderStatusPill = (status: TransportStatus) => {
    if (status === 'mqtt') {
      return (
        <span className="status-pill online" data-testid="relay-status">
          <span className="status-dot" />
          ONLINE RELAY CONNECTED
        </span>
      );
    }
    if (status === 'local-only') {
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

  const myFlavor =
    mode === 'party'
      ? partyMyFlavor
      : onlineRole === 'guest'
        ? p2Flavor
        : p1Flavor;
  const rivalFlavor = onlineRole === 'guest' ? p1Flavor : p2Flavor;
  const handleMyFlavor = (f: FlavorId) => {
    if (mode === 'party') {
      onPartyFlavorChange(f);
    } else if (onlineRole === 'guest') {
      onP2FlavorChange(f);
    } else {
      onP1FlavorChange(f);
    }
  };

  const takenPartyFlavors = new Set(
    partyPlayers.filter((p) => p.id !== partyMyId).map((p) => p.flavor),
  );

  return (
    <main className="lobby-screen">
      <div className="lobby-card">
        <div className="lobby-header">
          <div className="brand-lockup">
            <span className="brand-eyebrow">BLIND POUR · FIRST TO 5</span>
            <h1 className="brand-title">POUR OFF</h1>
            <p className="brand-tagline">
              One bottle. Zero refills. Outpour your rivals behind the divider.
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
            <button type="button" className="icon-btn" onClick={onOpenRules}>
              <HelpCircle size={15} />
              <span>Rules</span>
            </button>
          </div>
        </div>

        {/* 4-Mode Selector */}
        <div className="mode-tabs four" role="tablist" aria-label="Game mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'online'}
            className={`mode-tab ${mode === 'online' ? 'active' : ''}`}
            onClick={() => onModeChange('online')}
          >
            <Wifi size={17} />
            <span>Online</span>
            <small>1v1 Link</small>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'party'}
            className={`mode-tab ${mode === 'party' ? 'active' : ''}`}
            onClick={() => onModeChange('party')}
          >
            <Sparkles size={17} />
            <span>Party</span>
            <small>Up to 10</small>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'ai'}
            className={`mode-tab ${mode === 'ai' ? 'active' : ''}`}
            onClick={() => onModeChange('ai')}
          >
            <Bot size={17} />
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
            <Users size={17} />
            <span>Pass</span>
            <small>1 Device</small>
          </button>
        </div>

        <div className="setup-panel">
          {/* 1v1 Online Room Box */}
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
                    {renderStatusPill(transportStatus)}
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
                      onClick={() =>
                        handleCopyInvite(buildRoomInviteUrl(roomCode))
                      }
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

          {/* PARTY MODE (2–10 PLAYERS) BOX */}
          {mode === 'party' && (
            <div className="online-box" data-testid="party-lobby-box">
              <div>
                <div className="field-label" style={{ marginBottom: 4 }}>
                  <span>Your Display Name</span>
                </div>
                <input
                  type="text"
                  className="name-input"
                  value={partyMyName}
                  maxLength={16}
                  placeholder="Enter your name"
                  aria-label="Your display name"
                  onChange={(e) => onPartyNameChange(e.target.value)}
                />
              </div>

              {partyError && (
                <div className="party-error-banner" role="alert">
                  {partyError}
                </div>
              )}

              {!partyRoomCode ? (
                <>
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={onCreateParty}
                  >
                    <Sparkles size={19} />
                    <span>CREATE PARTY ROOM (UP TO 10)</span>
                  </button>
                  <div className="join-row">
                    <input
                      type="text"
                      className="code-input"
                      placeholder="PARTY CODE"
                      value={partyJoinInput}
                      maxLength={8}
                      aria-label="Party room code"
                      onChange={(e) =>
                        setPartyJoinInput(normalizeRoomCode(e.target.value))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && partyJoinInput.length >= 4) {
                          onJoinParty(partyJoinInput);
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="secondary-btn"
                      disabled={partyJoinInput.length < 4}
                      onClick={() => onJoinParty(partyJoinInput)}
                    >
                      JOIN PARTY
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
                    {renderStatusPill(partyTransportStatus)}
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ padding: '5px 10px', fontSize: '0.75rem' }}
                      onClick={onLeaveParty}
                    >
                      Leave Party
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
                        {partyRole === 'host'
                          ? 'Party Room Code'
                          : 'Joined Party Room'}
                      </div>
                      <div
                        className="room-code-value"
                        data-testid="party-room-code"
                      >
                        {partyRoomCode}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={() =>
                        handleCopyInvite(buildPartyInviteUrl(partyRoomCode))
                      }
                    >
                      {copied ? <Check size={15} /> : <Copy size={15} />}
                      <span>{copied ? 'Copied!' : 'Copy Link'}</span>
                    </button>
                  </div>

                  {/* Live 10-Player Roster */}
                  <div>
                    <div className="field-label" style={{ marginBottom: 6 }}>
                      <span data-testid="party-player-count">
                        Players ({partyPlayers.length} / {MAX_PARTY_PLAYERS})
                      </span>
                      {partyRole === 'host' && (
                        <button
                          type="button"
                          className="mini-add-bot-btn"
                          disabled={partyPlayers.length >= MAX_PARTY_PLAYERS}
                          onClick={onAddPartyBot}
                        >
                          <Plus size={12} />
                          <span>Add Bot</span>
                        </button>
                      )}
                    </div>
                    <div className="party-roster-grid">
                      {partyPlayers.map((p) => {
                        const fl = FLAVORS[p.flavor];
                        const isMe = p.id === partyMyId;
                        return (
                          <div
                            key={p.id}
                            className={`roster-chip ${isMe ? 'me' : ''}`}
                          >
                            <span
                              className="mini-swatch"
                              style={{ background: fl.primary }}
                            />
                            <span className="roster-chip-name">{p.name}</span>
                            {p.isHost && (
                              <span className="roster-tag host">HOST</span>
                            )}
                            {p.isBot && (
                              <span className="roster-tag bot">BOT</span>
                            )}
                            {partyRole === 'host' && !p.isHost && (
                              <button
                                type="button"
                                className="roster-remove-btn"
                                onClick={() => onRemovePartyPlayer(p.id)}
                                aria-label={`Remove ${p.name}`}
                                title={`Remove ${p.name}`}
                              >
                                <X size={11} />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Target Wins selector */}
                  <div>
                    <div className="field-label" style={{ marginBottom: 6 }}>
                      <span>Match Target</span>
                    </div>
                    <div className="difficulty-row">
                      {([3, 4, 5] as const).map((w) => (
                        <button
                          key={w}
                          type="button"
                          disabled={partyRole !== 'host'}
                          className={`pill-choice ${partySettings.targetWins === w ? 'selected' : ''}`}
                          onClick={() => onPartyTargetWinsChange(w)}
                        >
                          First to {w}
                        </button>
                      ))}
                    </div>
                  </div>

                  {partyRole === 'guest' && (
                    <div
                      style={{
                        fontSize: '0.82rem',
                        color: partyPlayers.length > 0 ? '#86efac' : '#cbd5e1',
                        fontWeight: 600,
                      }}
                    >
                      {partyPlayers.length > 0
                        ? `✓ Connected to Party (${partyPlayers.length}/${MAX_PARTY_PLAYERS} players) — waiting for Host to start...`
                        : 'Connecting to Party Host...'}
                    </div>
                  )}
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

          {/* 10-Flavor Bottle Picker */}
          <div>
            <div className="field-label">
              <span>
                {mode === 'local'
                  ? 'Player 1 Bottle'
                  : mode === 'party'
                    ? 'Your Bottle'
                    : onlineRole === 'guest'
                      ? 'Your Bottle (Guest)'
                      : 'Your Bottle'}
              </span>
              <span style={{ color: FLAVORS[myFlavor].primary }}>
                {FLAVORS[myFlavor].name}
              </span>
            </div>
            <div className="flavor-grid ten">
              {FLAVOR_LIST.map((f) => {
                const disabled =
                  (mode === 'online' && roomCode !== null && f.id === rivalFlavor) ||
                  (mode === 'party' &&
                    partyRoomCode !== null &&
                    takenPartyFlavors.has(f.id));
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
                    <span className="flavor-name">{f.name.split(' ')[0]}</span>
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
              <div className="flavor-grid ten">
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
                    <span className="flavor-name">{f.name.split(' ')[0]}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Hidden Bottles vs Visible Bottles Native HTML Switch */}
          <label className="switch-row">
            <div className="switch-copy">
              <strong>Hidden Bottles Mode</strong>
              <span>
                {visibility === 'hidden'
                  ? 'Bottles hidden before every reveal (pure mind-game)'
                  : 'Bottles stay visible during reveals (visual peeking)'}
              </span>
            </div>
            <input
              type="checkbox"
              {...({ switch: '' } as Record<string, string>)}
              checked={visibility === 'hidden'}
              disabled={
                (mode === 'online' && onlineRole === 'guest') ||
                (mode === 'party' && partyRole === 'guest')
              }
              onChange={(e) =>
                onVisibilityChange(e.target.checked ? 'hidden' : 'visible')
              }
              aria-label="Toggle Hidden Bottles Mode"
            />
          </label>

          {/* Start CTA */}
          {mode === 'ai' || mode === 'local' ? (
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
          ) : mode === 'online' ? (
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
          ) : (
            partyRoomCode &&
            partyRole === 'host' && (
              <button
                type="button"
                className="primary-btn"
                disabled={partyPlayers.length < 2}
                onClick={onStartPartyMatch}
              >
                <Play size={19} fill="currentColor" />
                <span>
                  {partyPlayers.length < 2
                    ? 'NEED AT LEAST 2 PLAYERS'
                    : `START PARTY (${partyPlayers.length} PLAYERS)`}
                </span>
              </button>
            )
          )}
        </div>
      </div>
    </main>
  );
}
