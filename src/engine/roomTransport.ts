import mqtt, { type IClientOptions, type MqttClient } from 'mqtt';
import type { TransportStatus } from './types';
import { isId, isObj } from './wireSchema';

export const MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081',
] as const;

/** Max serialized envelope size we will parse from the broker. */
const MAX_MESSAGE_BYTES = 256 * 1024;
const DEDUPE_LIMIT = 800;
const RECONNECT_PERIOD_MS = 4000;
export const STICKY_RESEND_MS = 1500;

export interface WireEnvelope<T> {
  senderId: string;
  msgId: string;
  ts: number;
  payload: T;
}

export interface RoomTransportOptions<T> {
  topic: string;
  channelName: string;
  senderId: string;
  clientIdPrefix: string;
  validate: (payload: unknown) => payload is T;
  /** `ts` is the sender's clock when the envelope was first sent. */
  onMessage: (payload: T, senderId: string, ts: number) => void;
  onStatusChange: (status: TransportStatus, brokerUrl?: string) => void;
  brokers?: readonly string[];
  /** Injected in tests; defaults to mqtt.connect. */
  connect?: (url: string, opts: IClientOptions) => MqttClient;
}

interface BrokerSlot {
  url: string;
  client: MqttClient;
  subscribed: boolean;
  failedOnce: boolean;
}

/**
 * One room's message bus.
 *
 * Every client connects to *all* public brokers at once and publishes each
 * message to every broker it is connected to. Two players therefore share a
 * route as long as any single broker works for both of them, instead of
 * silently drifting onto different brokers during failover. Duplicate copies
 * are dropped by (senderId, msgId). A BroadcastChannel carries the same
 * envelopes between tabs of one browser, which also makes local testing work
 * with no network.
 */
export class RoomTransport<T> {
  readonly senderId: string;
  private readonly opts: RoomTransportOptions<T>;
  private slots: BrokerSlot[] = [];
  private bc: BroadcastChannel | null = null;
  private seenIds = new Set<string>();
  private closed = false;
  private status: TransportStatus = 'connecting';
  private activeBroker: string | undefined;
  private sticky = new Map<string, { envelope: WireEnvelope<T>; timer: ReturnType<typeof setInterval> }>();

  constructor(opts: RoomTransportOptions<T>) {
    this.opts = opts;
    this.senderId = opts.senderId;
    this.setupBroadcastChannel();
    const brokers = opts.brokers ?? MQTT_BROKERS;
    for (const url of brokers) this.connectBroker(url);
    this.refreshStatus();
  }

  getStatus(): TransportStatus {
    return this.status;
  }

  getActiveBroker(): string | undefined {
    return this.activeBroker;
  }

  private setupBroadcastChannel() {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      this.bc = new BroadcastChannel(this.opts.channelName);
      this.bc.onmessage = (event: MessageEvent) => {
        this.handleRawEnvelope(event.data);
      };
    } catch {
      this.bc = null;
    }
  }

  private connectBroker(url: string) {
    const connect = this.opts.connect ?? mqtt.connect;
    let client: MqttClient;
    try {
      client = connect(url, {
        clientId: `${this.opts.clientIdPrefix}_${this.senderId}_${Math.floor(Math.random() * 1e6)}`,
        clean: true,
        connectTimeout: 4500,
        reconnectPeriod: RECONNECT_PERIOD_MS,
        keepalive: 25,
      });
    } catch {
      return;
    }
    const slot: BrokerSlot = { url, client, subscribed: false, failedOnce: false };
    this.slots.push(slot);

    client.on('connect', () => {
      if (this.closed) return;
      // Clean sessions forget subscriptions, so subscribe on every (re)connect.
      client.subscribe(this.opts.topic, { qos: 1 }, (err) => {
        if (this.closed) return;
        slot.subscribed = !err;
        if (err) slot.failedOnce = true;
        this.refreshStatus();
      });
    });

    const markDown = () => {
      if (this.closed) return;
      slot.subscribed = false;
      slot.failedOnce = true;
      this.refreshStatus();
    };
    client.on('close', markDown);
    client.on('offline', markDown);
    client.on('error', markDown);

    client.on('message', (_topic, payloadBuf) => {
      if (this.closed) return;
      try {
        if (payloadBuf.length > MAX_MESSAGE_BYTES) return;
        const text =
          typeof payloadBuf === 'string'
            ? payloadBuf
            : new TextDecoder().decode(payloadBuf);
        this.handleRawEnvelope(JSON.parse(text));
      } catch {
        // ignore malformed messages from the shared public broker
      }
    });
  }

  private refreshStatus() {
    if (this.closed) return;
    const live = this.slots.find((s) => s.subscribed);
    let next: TransportStatus;
    if (live) {
      next = 'mqtt';
    } else if (this.slots.length === 0 || this.slots.every((s) => s.failedOnce)) {
      next = this.bc ? 'local-only' : 'error';
    } else {
      next = 'connecting';
    }
    const url = live?.url;
    if (next === this.status && url === this.activeBroker) return;
    this.status = next;
    this.activeBroker = url;
    this.opts.onStatusChange(next, url);
  }

  private handleRawEnvelope(raw: unknown) {
    if (!isObj(raw)) return;
    const { senderId, msgId, payload, ts } = raw;
    if (!isId(senderId) || !isId(msgId)) return;
    if (senderId === this.senderId) return;
    if (typeof ts !== 'number' || !Number.isFinite(ts)) return;

    const dedupeKey = `${senderId}:${msgId}`;
    if (this.seenIds.has(dedupeKey)) {
      // Refresh recency so ids that keep being re-sent are never pruned.
      this.seenIds.delete(dedupeKey);
      this.seenIds.add(dedupeKey);
      return;
    }
    if (!this.opts.validate(payload)) return;
    this.seenIds.add(dedupeKey);
    if (this.seenIds.size > DEDUPE_LIMIT) {
      const items = Array.from(this.seenIds);
      this.seenIds = new Set(items.slice(items.length - DEDUPE_LIMIT / 2));
    }

    this.opts.onMessage(payload, senderId, ts);
  }

  private makeEnvelope(payload: T): WireEnvelope<T> {
    return {
      senderId: this.senderId,
      msgId: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
      ts: Date.now(),
      payload,
    };
  }

  send(payload: T) {
    if (this.closed) return;
    this.publish(this.makeEnvelope(payload));
  }

  /**
   * Send `payload` and keep re-publishing the *same* envelope every
   * STICKY_RESEND_MS until `clearSticky(key)`. Receivers drop the repeats by
   * msgId, so handlers run once, while a peer that missed the first copy
   * (broker hiccup, brief disconnect) still gets a later one.
   */
  sendSticky(key: string, payload: T) {
    if (this.closed) return;
    this.clearSticky(key);
    const envelope = this.makeEnvelope(payload);
    this.publish(envelope);
    const timer = setInterval(() => this.publish(envelope), STICKY_RESEND_MS);
    this.sticky.set(key, { envelope, timer });
  }

  clearSticky(key: string) {
    const entry = this.sticky.get(key);
    if (!entry) return;
    clearInterval(entry.timer);
    this.sticky.delete(key);
  }

  hasSticky(key: string): boolean {
    return this.sticky.has(key);
  }

  clearAllSticky() {
    for (const key of Array.from(this.sticky.keys())) this.clearSticky(key);
  }

  private publish(envelope: WireEnvelope<T>) {
    if (this.closed) return;
    const text = JSON.stringify(envelope);

    for (const slot of this.slots) {
      if (!slot.client.connected) continue;
      try {
        slot.client.publish(this.opts.topic, text, { qos: 1 });
      } catch {
        // ignore publish errors on one broker; others still carry it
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
    this.clearAllSticky();
    this.closed = true;
    for (const slot of this.slots) {
      try {
        slot.client.removeAllListeners();
        // A pending connack timer can still emit 'error' after teardown;
        // without a listener EventEmitter would throw it as uncaught.
        slot.client.on('error', () => {});
        slot.client.end(true);
      } catch {
        // ignore
      }
    }
    this.slots = [];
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
