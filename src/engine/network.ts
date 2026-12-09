import mqtt, { type MqttClient } from 'mqtt';
import type {
  BottleVisibility,
  FlavorId,
  MatchState,
  PlayerSlot,
  TransportStatus,
} from './types';

const ROOM_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export const MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081',
] as const;

export function generateRoomCode(length = 5): string {
  const bytes = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && 'getRandomValues' in crypto) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => ROOM_ALPHABET[b % ROOM_ALPHABET.length]).join(
    '',
  );
}

export function normalizeRoomCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

export function buildRoomInviteUrl(roomCode: string): string {
  if (typeof window === 'undefined') return `?room=${roomCode}`;
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', roomCode);
  return url.toString();
}

export function readRoomCodeFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('room');
  if (!raw) return null;
  const clean = normalizeRoomCode(raw);
  return clean.length >= 4 ? clean : null;
}

export type RoomWirePayload =
  | {
      type: 'JOIN_REQ';
      guestName: string;
      guestFlavor: FlavorId;
    }
  | {
      type: 'ROOM_STATE';
      matchId: string;
      visibility: BottleVisibility;
      p1Flavor: FlavorId;
      p2Flavor: FlavorId;
      p1Name: string;
      p2Name: string;
      guestConnected: boolean;
      started: boolean;
      matchState?: MatchState;
      /** senderId of the guest the host has seated; other guests ignore it. */
      guestId: string;
    }
  | {
      type: 'ROOM_FULL';
      targetId: string;
      reason: string;
    }
  | {
      type: 'GUEST_PROFILE';
      guestName: string;
      guestFlavor: FlavorId;
    }
  | {
      type: 'START_MATCH';
      matchState: MatchState;
    }
  | {
      type: 'COMMIT';
      matchId: string;
      round: number;
      role: PlayerSlot;
      hash: string;
    }
  | {
      type: 'REVEAL';
      matchId: string;
      round: number;
      role: PlayerSlot;
      pourUnits: number;
      salt: string;
      remainingUnits: number;
    }
  | {
      type: 'NEXT_READY';
      matchId: string;
      round: number;
      role: PlayerSlot;
    }
  | {
      type: 'REMATCH_READY';
      role: PlayerSlot;
      nextMatchState?: MatchState;
    }
  | {
      type: 'PING';
      role: PlayerSlot;
    }
  | {
      type: 'LEAVE';
      role: PlayerSlot;
    };

function randomSenderId(prefix: string, length: number): string {
  const raw =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '')
      : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  return `${prefix}${raw.slice(0, length)}`;
}

/**
 * Returns this tab's sender id for a room, reusing it across reloads (via
 * sessionStorage) so a reloading player is recognised as the same seat.
 */
export function loadOrCreateSenderId(
  scope: '1v1' | 'party',
  roomCode: string,
  prefix = '',
  length = 12,
): string {
  const key = `pouroff:sid:${scope}:${roomCode}`;
  try {
    const existing = window.sessionStorage.getItem(key);
    if (existing && /^[A-Za-z0-9_]{4,40}$/.test(existing)) return existing;
  } catch {
    // storage unavailable (private mode, sandbox) — fall through
  }
  const fresh = randomSenderId(prefix, length);
  try {
    window.sessionStorage.setItem(key, fresh);
  } catch {
    // ignore
  }
  return fresh;
}

export interface WireEnvelope {
  senderId: string;
  msgId: string;
  ts: number;
  payload: RoomWirePayload;
}

export interface OnlineRoomCallbacks {
  onMessage: (payload: RoomWirePayload, senderId: string) => void;
  onStatusChange: (status: TransportStatus, brokerUrl?: string) => void;
}

export class OnlineRoomClient {
  readonly roomCode: string;
  readonly senderId: string;
  private readonly topic: string;
  private readonly callbacks: OnlineRoomCallbacks;
  private mqttClient: MqttClient | null = null;
  private bc: BroadcastChannel | null = null;
  private seenIds = new Set<string>();
  private brokerIndex = 0;
  private closed = false;
  private failoverTimer: number | null = null;
  private status: TransportStatus = 'connecting';
  private activeBroker: string | undefined;

  constructor(roomCode: string, callbacks: OnlineRoomCallbacks) {
    this.roomCode = normalizeRoomCode(roomCode);
    this.senderId = loadOrCreateSenderId('1v1', this.roomCode);
    this.topic = `pouroff/v1/rooms/${this.roomCode}/msg`;
    this.callbacks = callbacks;

    this.setupBroadcastChannel();
    this.connectBroker(0);
  }

  getStatus(): TransportStatus {
    return this.status;
  }

  getActiveBroker(): string | undefined {
    return this.activeBroker;
  }

  private setStatus(status: TransportStatus, brokerUrl?: string) {
    this.status = status;
    this.activeBroker = brokerUrl;
    this.callbacks.onStatusChange(status, brokerUrl);
  }

  private setupBroadcastChannel() {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      this.bc = new BroadcastChannel(`pouroff-room-${this.roomCode}`);
      this.bc.onmessage = (event: MessageEvent) => {
        this.handleRawEnvelope(event.data);
      };
    } catch {
      this.bc = null;
    }
  }

  private connectBroker(index: number) {
    if (this.closed) return;
    this.clearFailoverTimer();
    if (this.mqttClient) {
      try {
        this.mqttClient.removeAllListeners();
        this.mqttClient.end(true);
      } catch {
        // ignore cleanup errors
      }
      this.mqttClient = null;
    }

    if (index >= MQTT_BROKERS.length) {
      // All public brokers failed; stay alive on BroadcastChannel if available
      this.setStatus(this.bc ? 'local-only' : 'error');
      // Retry primary broker after 8 seconds
      this.failoverTimer = window.setTimeout(() => {
        if (!this.closed) this.connectBroker(0);
      }, 8000);
      return;
    }

    this.brokerIndex = index;
    const brokerUrl = MQTT_BROKERS[index];
    this.setStatus('connecting', brokerUrl);

    let connected = false;
    try {
      const client = mqtt.connect(brokerUrl, {
        clientId: `pouroff_${this.senderId}_${Math.floor(Math.random() * 10000)}`,
        clean: true,
        connectTimeout: 4500,
        reconnectPeriod: 0, // we manage ordered multi-broker failover ourselves
        keepalive: 25,
      });
      this.mqttClient = client;

      this.failoverTimer = window.setTimeout(() => {
        if (!connected && !this.closed) {
          this.connectBroker(this.brokerIndex + 1);
        }
      }, 5000);

      client.on('connect', () => {
        if (this.closed) return;
        connected = true;
        this.clearFailoverTimer();
        client.subscribe(this.topic, { qos: 1 }, (err) => {
          if (err && !this.closed) {
            this.connectBroker(this.brokerIndex + 1);
            return;
          }
          this.setStatus('mqtt', brokerUrl);
        });
      });

      client.on('message', (_topic, payloadBuf) => {
        if (this.closed) return;
        try {
          const text =
            typeof payloadBuf === 'string'
              ? payloadBuf
              : new TextDecoder().decode(payloadBuf);
          const parsed = JSON.parse(text) as WireEnvelope;
          this.handleRawEnvelope(parsed);
        } catch {
          // ignore malformed messages from shared public broker
        }
      });

      client.on('error', () => {
        if (!connected && !this.closed) {
          this.connectBroker(this.brokerIndex + 1);
        }
      });

      client.on('close', () => {
        if (connected && !this.closed) {
          // Dropped after connecting — attempt failover
          this.connectBroker((this.brokerIndex + 1) % MQTT_BROKERS.length);
        }
      });
    } catch {
      this.connectBroker(index + 1);
    }
  }

  private clearFailoverTimer() {
    if (this.failoverTimer !== null) {
      window.clearTimeout(this.failoverTimer);
      this.failoverTimer = null;
    }
  }

  private handleRawEnvelope(raw: unknown) {
    if (!raw || typeof raw !== 'object') return;
    const env = raw as Partial<WireEnvelope>;
    if (
      typeof env.senderId !== 'string' ||
      typeof env.msgId !== 'string' ||
      !env.payload ||
      typeof env.payload !== 'object'
    ) {
      return;
    }
    if (env.senderId === this.senderId) return;

    const dedupeKey = `${env.senderId}:${env.msgId}`;
    if (this.seenIds.has(dedupeKey)) return;
    this.seenIds.add(dedupeKey);
    if (this.seenIds.size > 400) {
      // Prune oldest half
      const items = Array.from(this.seenIds);
      this.seenIds = new Set(items.slice(items.length - 200));
    }

    this.callbacks.onMessage(env.payload as RoomWirePayload, env.senderId);
  }

  send(payload: RoomWirePayload) {
    if (this.closed) return;
    const envelope: WireEnvelope = {
      senderId: this.senderId,
      msgId: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      ts: Date.now(),
      payload,
    };

    if (this.mqttClient && this.mqttClient.connected) {
      try {
        this.mqttClient.publish(this.topic, JSON.stringify(envelope), {
          qos: 1,
        });
      } catch {
        // ignore publish errors
      }
    }

    if (this.bc) {
      try {
        this.bc.postMessage(envelope);
      } catch {
        // ignore closed channel
      }
    }
  }

  destroy() {
    this.closed = true;
    this.clearFailoverTimer();
    if (this.mqttClient) {
      try {
        this.mqttClient.removeAllListeners();
        this.mqttClient.end(true);
      } catch {
        // ignore
      }
      this.mqttClient = null;
    }
    if (this.bc) {
      try {
        this.bc.close();
      } catch {
        // ignore
      }
      this.bc = null;
    }
  }
}
