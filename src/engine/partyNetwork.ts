import mqtt, { type MqttClient } from 'mqtt';
import { MQTT_BROKERS, normalizeRoomCode } from './network';
import type { PartyFormat, PartyWirePayload } from './partyTypes';
import type { TransportStatus } from './types';

export function buildPartyInviteUrl(
  roomCode: string,
  format: PartyFormat = 'race',
): string {
  const param = format === 'elimination' ? 'elim' : 'race';
  if (typeof window === 'undefined') return `?${param}=${roomCode}`;
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set(param, roomCode);
  return url.toString();
}

export function readPartyInviteFromUrl(): {
  code: string;
  format: PartyFormat;
} | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const elim = params.get('elim');
  if (elim) {
    const clean = normalizeRoomCode(elim);
    if (clean.length >= 4) return { code: clean, format: 'elimination' };
  }
  const race = params.get('race') ?? params.get('party');
  if (race) {
    const clean = normalizeRoomCode(race);
    if (clean.length >= 4) return { code: clean, format: 'race' };
  }
  return null;
}

interface PartyEnvelope {
  senderId: string;
  msgId: string;
  ts: number;
  payload: PartyWirePayload;
}

export interface PartyRoomCallbacks {
  onMessage: (payload: PartyWirePayload, senderId: string) => void;
  onStatusChange: (status: TransportStatus, brokerUrl?: string) => void;
}

export class PartyRoomClient {
  readonly roomCode: string;
  readonly senderId: string;
  private readonly topic: string;
  private readonly callbacks: PartyRoomCallbacks;
  private mqttClient: MqttClient | null = null;
  private bc: BroadcastChannel | null = null;
  private seenIds = new Set<string>();
  private brokerIndex = 0;
  private closed = false;
  private failoverTimer: number | null = null;
  private status: TransportStatus = 'connecting';

  constructor(roomCode: string, callbacks: PartyRoomCallbacks) {
    this.roomCode = normalizeRoomCode(roomCode);
    this.senderId =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? `p_${crypto.randomUUID().slice(0, 10)}`
        : `p_${Math.random().toString(36).slice(2, 12)}`;
    this.topic = `pouroff/v1/party/${this.roomCode}/msg`;
    this.callbacks = callbacks;

    this.setupBroadcastChannel();
    this.connectBroker(0);
  }

  getStatus(): TransportStatus {
    return this.status;
  }

  private setStatus(status: TransportStatus, brokerUrl?: string) {
    this.status = status;
    this.callbacks.onStatusChange(status, brokerUrl);
  }

  private setupBroadcastChannel() {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      this.bc = new BroadcastChannel(`pouroff-party-${this.roomCode}`);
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
        // ignore
      }
      this.mqttClient = null;
    }

    if (index >= MQTT_BROKERS.length) {
      this.setStatus(this.bc ? 'local-only' : 'error');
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
        clientId: `pouroff_party_${this.senderId}_${Math.floor(Math.random() * 10000)}`,
        clean: true,
        connectTimeout: 4500,
        reconnectPeriod: 0,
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
          const parsed = JSON.parse(text) as PartyEnvelope;
          this.handleRawEnvelope(parsed);
        } catch {
          // ignore malformed messages
        }
      });

      client.on('error', () => {
        if (!connected && !this.closed) {
          this.connectBroker(this.brokerIndex + 1);
        }
      });

      client.on('close', () => {
        if (connected && !this.closed) {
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
    const env = raw as Partial<PartyEnvelope>;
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
    if (this.seenIds.size > 600) {
      const items = Array.from(this.seenIds);
      this.seenIds = new Set(items.slice(items.length - 300));
    }

    this.callbacks.onMessage(env.payload as PartyWirePayload, env.senderId);
  }

  send(payload: PartyWirePayload) {
    if (this.closed) return;
    const envelope: PartyEnvelope = {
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
        // ignore
      }
    }

    if (this.bc) {
      try {
        this.bc.postMessage(envelope);
      } catch {
        // ignore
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
