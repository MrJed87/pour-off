import { useState } from 'react';
import {
  Bot,
  Check,
  Clock,
  Copy,
  Flame,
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
  getFormatPlayerLimits,
  getRaceConfigForPlayerCount,
} from '../engine/partyRules';
import type {
  PartyFormat,
  PartyPlayer,
  PartySettings,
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
  onlineError: string | null;
  onCreateRoom: () => void;
  onJoinRoom: (code: string) => void;
  onLeaveRoom: () => void;
  onStartOnlineMatch: () => void;

  // Party (Race 3-5P & Elimination 6-10P) state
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
  onPartyTimerChange: (sec: 0 | 30) => void;
  onCreateParty: (format: PartyFormat) => void;
  onJoinParty: (code: string, format: PartyFormat) => void;
  onLeaveParty: () => void;
  onAddPartyBot: () => void;
  onFillPartyMinBots: () => void;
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
  onlineError,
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
  onPartyTimerChange,
  onCreateParty,
  onJoinParty,
  onLeaveParty,
  onAddPartyBot,
  onFillPartyMinBots,
  onRemovePartyPlayer,
  onStartPartyMatch,
}: LobbyScreenProps) {
  const [joinInput, setJoinInput] = useState('');
  const [partyJoinInput, setPartyJoinInput] = useState('');
  const [copied, setCopied] = useState(false);

  const isPartyMode = mode === 'race' || mode === 'elimination';
  const activeFormat: PartyFormat =
    partyRoomCode ? partySettings.format : mode === 'elimination' ? 'elimination' : 'race';
  const limits = getFormatPlayerLimits(activeFormat);
  const racePreview = getRaceConfigForPlayerCount(
    Math.max(3, Math.min(5, partyPlayers.length || 3)),
  );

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

  const myFlavor = isPartyMode
    ? partyMyFlavor
    : onlineRole === 'guest'
      ? p2Flavor
      : p1Flavor;
  const rivalFlavor = onlineRole === 'guest' ? p1Flavor : p2Flavor;
  const handleMyFlavor = (f: FlavorId) => {
    if (isPartyMode) {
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
            <span className="brand-eyebrow">BLIND POUR · 2 TO 10 PLAYERS</span>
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

        {/* 5-Mode Selector */}
        <div className="mode-tabs five" role="tablist" aria-label="Game mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'online'}
            className={`mode-tab ${mode === 'online' ? 'active' : ''}`}
            onClick={() => onModeChange('online')}
          >
            <Wifi size={16} />
            <span>1v1</span>
            <small>2P Link</small>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'race'}
            className={`mode-tab ${mode === 'race' ? 'active' : ''}`}
            onClick={() => onModeChange('race')}
          >
            <Sparkles size={16} />
            <span>Race</span>
            <small>3–5P</small>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'elimination'}
            className={`mode-tab ${mode === 'elimination' ? 'active' : ''}`}
            onClick={() => onModeChange('elimination')}
          >
            <Flame size={16} />
            <span>Elim</span>
            <small>6–10P</small>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'ai'}
            className={`mode-tab ${mode === 'ai' ? 'active' : ''}`}
            onClick={() => onModeChange('ai')}
          >
            <Bot size={16} />
            <span>vs. AI</span>
            <small>Solo</small>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'local'}
            className={`mode-tab ${mode === 'local' ? 'active' : ''}`}
            onClick={() => onModeChange('local')}
          >
            <Users size={16} />
            <span>Pass</span>
            <small>Local</small>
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
                    <span>CREATE 1V1 ROOM</span>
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
                  {onlineError && (
                    <div className="party-error-banner" role="alert">
                      {onlineError}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* RACE (3–5P) & ELIMINATION (6–10P) BOX */}
          {isPartyMode && (
            <div className="online-box" data-testid="party-lobby-box">
              {/* Auto-Balanced Format Summary Banner */}
              <div className="format-spec-banner" data-testid="format-spec-banner">
                {activeFormat === 'race' ? (
                  <>
                    <strong>RACE FORMAT (3–5 PLAYERS)</strong>
                    <span>
                      {partyPlayers.length >= 3
                        ? `${partyPlayers.length}P auto-scaled: ${Math.round(racePreview.bottleCapacityTenths / 10)} mL bottle · First to ${racePreview.targetWins} wins`
                        : '3P: 480 mL / First to 4 · 4–5P: 360 mL / First to 3'}
                    </span>
                  </>
                ) : (
                  <>
                    <strong>ELIMINATION FORMAT (6–10 PLAYERS)</strong>
                    <span>
                      600 mL bottle · Lowest pour eliminated each round · 2-Bottle Final
                    </span>
                  </>
                )}
              </div>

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
                    onClick={() => onCreateParty(activeFormat)}
                  >
                    {activeFormat === 'elimination' ? (
                      <Flame size={19} />
                    ) : (
                      <Sparkles size={19} />
                    )}
                    <span>
                      {activeFormat === 'elimination'
                        ? 'CREATE ELIMINATION ROOM (6–10P)'
                        : 'CREATE RACE ROOM (3–5P)'}
                    </span>
                  </button>
                  <div className="join-row">
                    <input
                      type="text"
                      className="code-input"
                      placeholder="ROOM CODE"
                      value={partyJoinInput}
                      maxLength={8}
                      aria-label="Group room code"
                      onChange={(e) =>
                        setPartyJoinInput(normalizeRoomCode(e.target.value))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && partyJoinInput.length >= 4) {
                          onJoinParty(partyJoinInput, activeFormat);
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="secondary-btn"
                      disabled={partyJoinInput.length < 4}
                      onClick={() => onJoinParty(partyJoinInput, activeFormat)}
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
                    {renderStatusPill(partyTransportStatus)}
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ padding: '5px 10px', fontSize: '0.75rem' }}
                      onClick={onLeaveParty}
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
                        {activeFormat === 'elimination'
                          ? 'Elimination Room Code'
                          : 'Race Room Code'}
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
                        handleCopyInvite(
                          buildPartyInviteUrl(partyRoomCode, activeFormat),
                        )
                      }
                    >
                      {copied ? <Check size={15} /> : <Copy size={15} />}
                      <span>{copied ? 'Copied!' : 'Copy Link'}</span>
                    </button>
                  </div>

                  {/* Live Roster */}
                  <div>
                    <div className="field-label" style={{ marginBottom: 6 }}>
                      <span data-testid="party-player-count">
                        Players ({partyPlayers.length} / {limits.max})
                      </span>
                      {partyRole === 'host' && (
                        <div style={{ display: 'flex', gap: 6 }}>
                          {partyPlayers.length < limits.min && (
                            <button
                              type="button"
                              className="mini-add-bot-btn"
                              onClick={onFillPartyMinBots}
                            >
                              <span>Fill to {limits.min}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="mini-add-bot-btn"
                            disabled={partyPlayers.length >= limits.max}
                            onClick={onAddPartyBot}
                          >
                            <Plus size={12} />
                            <span>Add Bot</span>
                          </button>
                        </div>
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

                  {/* 30s Blind Pour Timer Toggle */}
                  <div>
                    <div className="field-label" style={{ marginBottom: 6 }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <Clock size={12} /> Blind Pour Timer
                      </span>
                    </div>
                    <div className="difficulty-row" style={{ gridTemplateColumns: '1fr 1fr' }}>
                      <button
                        type="button"
                        disabled={partyRole !== 'host'}
                        className={`pill-choice ${partySettings.roundTimerSec === 30 ? 'selected' : ''}`}
                        onClick={() => onPartyTimerChange(30)}
                      >
                        30s Official Timer
                      </button>
                      <button
                        type="button"
                        disabled={partyRole !== 'host'}
                        className={`pill-choice ${partySettings.roundTimerSec === 0 ? 'selected' : ''}`}
                        onClick={() => onPartyTimerChange(0)}
                      >
                        Untimed
                      </button>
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
                        ? `✓ Connected (${partyPlayers.length}/${limits.max} players) — waiting for Host to start...`
                        : 'Connecting to Host...'}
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
                  : isPartyMode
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
                  (isPartyMode &&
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

          {/* Hidden Bottles vs Visible Bottles Switch */}
          <label className="switch-row">
            <div className="switch-copy">
              <strong>Hidden Bottles Mode</strong>
              <span>
                {visibility === 'hidden'
                  ? 'Bottles stay out of sight (official default)'
                  : 'Bottles stay visible during reveals (visual peeking)'}
              </span>
            </div>
            <input
              type="checkbox"
              {...({ switch: '' } as Record<string, string>)}
              checked={visibility === 'hidden'}
              disabled={
                (mode === 'online' && onlineRole === 'guest') ||
                (isPartyMode && partyRole === 'guest')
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
                    ? 'START 1V1 MATCH'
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
                disabled={
                  partyPlayers.length < limits.min ||
                  partyPlayers.length > limits.max
                }
                onClick={onStartPartyMatch}
              >
                <Play size={19} fill="currentColor" />
                <span>
                  {partyPlayers.length < limits.min
                    ? `NEED AT LEAST ${limits.min} PLAYERS (${partyPlayers.length}/${limits.min})`
                    : activeFormat === 'elimination'
                      ? `START ELIMINATION (${partyPlayers.length} PLAYERS)`
                      : `START RACE (${partyPlayers.length} PLAYERS)`}
                </span>
              </button>
            )
          )}
        </div>
      </div>
    </main>
  );
}
