import mqtt, { type IClientOptions, type MqttClient } from 'mqtt';
import type { TransportStatus } from './types';
import {
  deriveRoomKeys,
  openEnvelope,
  sealEnvelope,
  type Identity,
  type RoomKeys,
  type SealedEnvelope,
} from './envelopeCrypto';
import { isObj } from './wireSchema';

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

export interface RoomTransportOptions<T> {
  /** Separates 1v1 and Party rooms that share a code. */
  scope: string;
  roomCode: string;
  identity: Identity;
  validate: (payload: unknown) => payload is T;
  /** `ts` is the sender's clock when the envelope was first sent. */
  onMessage: (payload: T, senderId: string, ts: number) => void;
  onStatusChange: (status: TransportStatus, brokerUrl?: string) => void;
  brokers?: readonly string[];
  /** Injected in tests; defaults to mqtt.connect. */
  connect?: (url: string, opts: IClientOptions) => MqttClient;
  /** Injected in tests to skip PBKDF2. */
  keys?: RoomKeys;
  resendMs?: number;
}

interface BrokerSlot {
  url: string;
  client: MqttClient;
  subscribed: boolean;
  failedOnce: boolean;
}

interface StickyEntry {
  timer: ReturnType<typeof setInterval> | null;
}

const randomToken = () =>
  `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

/**
 * One room's message bus.
 *
 * Every client connects to *all* public brokers at once and publishes each
 * message to every broker it is connected to. Two players therefore share a
 * route as long as any single broker works for both of them, instead of
 * silently drifting onto different brokers during failover. A
 * BroadcastChannel carries the same envelopes between tabs of one browser,
 * which also makes local testing work with no network.
 *
 * Envelopes are encrypted with a key derived from the room code and signed
 * by the sender (see envelopeCrypto). The topic is derived from the room
 * code too, so the broker never sees the code. Duplicate copies are dropped
 * by IV before any crypto runs.
 */
export class RoomTransport<T> {
  readonly senderId: string;
  private readonly opts: RoomTransportOptions<T>;
  private keys: RoomKeys | null = null;
  private topic = '';
  private slots: BrokerSlot[] = [];
  private bc: BroadcastChannel | null = null;
  private seenIvs = new Set<string>();
  private seenIds = new Set<string>();
  /** No longer delivering messages. */
  private closed = false;
  /** Brokers and channel shut down. */
  private torn = false;
  private status: TransportStatus = 'connecting';
  private activeBroker: string | undefined;
  private sticky = new Map<string, StickyEntry>();
  private readonly ready: Promise<void>;
  private outQueue: Promise<unknown> = Promise.resolve();
  private inQueue: Promise<unknown> = Promise.resolve();

  constructor(opts: RoomTransportOptions<T>) {
    this.opts = opts;
    this.senderId = opts.identity.senderId;
    this.ready = this.start();
  }

  private async start() {
    try {
      this.keys = this.opts.keys ?? (await deriveRoomKeys(this.opts.scope, this.opts.roomCode));
    } catch {
      this.setStatus('error', undefined);
      return;
    }
    if (this.closed) return;
    this.topic = `pouroff/v2/r/${this.keys.topicId}`;
    this.setupBroadcastChannel(`pouroff-v2-${this.keys.topicId}`);
    const brokers = this.opts.brokers ?? MQTT_BROKERS;
    for (const url of brokers) this.connectBroker(url);
    this.refreshStatus();
  }

  /** Resolves once keys are derived and brokers are dialling (tests). */
  whenReady(): Promise<void> {
    return this.ready;
  }

  getStatus(): TransportStatus {
    return this.status;
  }

  getActiveBroker(): string | undefined {
    return this.activeBroker;
  }

  private setupBroadcastChannel(name: string) {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      this.bc = new BroadcastChannel(name);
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
        // Random, so the broker can't link connections to a player.
        clientId: `po_${randomToken()}`,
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
      client.subscribe(this.topic, { qos: 1 }, (err) => {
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
    this.setStatus(next, live?.url);
  }

  private setStatus(next: TransportStatus, url: string | undefined) {
    if (next === this.status && url === this.activeBroker) return;
    this.status = next;
    this.activeBroker = url;
    this.opts.onStatusChange(next, url);
  }

  private remember(set: Set<string>, key: string): Set<string> {
    set.add(key);
    if (set.size <= DEDUPE_LIMIT) return set;
    const items = Array.from(set);
    return new Set(items.slice(items.length - DEDUPE_LIMIT / 2));
  }

  private handleRawEnvelope(raw: unknown) {
    if (this.closed || !isObj(raw) || raw.v !== 2 || typeof raw.iv !== 'string') return;
    const iv = raw.iv;
    if (this.seenIvs.has(iv)) {
      // Refresh recency so envelopes that keep being re-sent stay known.
      this.seenIvs.delete(iv);
      this.seenIvs.add(iv);
      return;
    }
    this.seenIvs = this.remember(this.seenIvs, iv);

    // Process in arrival order even though opening is async.
    this.inQueue = this.inQueue.then(async () => {
      await this.ready;
      if (this.closed || !this.keys) return;
      const opened = await openEnvelope(this.keys, raw);
      if (this.closed || !opened) return;
      if (opened.senderId === this.senderId) return;
      const dedupeKey = `${opened.senderId}:${opened.msgId}`;
      if (this.seenIds.has(dedupeKey)) return;
      if (!this.opts.validate(opened.payload)) return;
      this.seenIds = this.remember(this.seenIds, dedupeKey);
      try {
        this.opts.onMessage(opened.payload, opened.senderId, opened.ts);
      } catch (err) {
        console.error(err);
      }
    });
  }

  /** Seal `payload` (in send order) and hand the result to `then`. */
  private enqueue(payload: T, then: (sealed: SealedEnvelope) => void) {
    const body = { senderId: this.senderId, msgId: randomToken(), ts: Date.now(), payload };
    this.outQueue = this.outQueue
      .then(() => this.ready)
      .then(async () => {
        if (this.torn || !this.keys) return;
        const sealed = await sealEnvelope(this.keys, this.opts.identity, body);
        this.seenIvs = this.remember(this.seenIvs, sealed.iv); // our own echo
        then(sealed);
      })
      .catch(() => {});
  }

  send(payload: T) {
    if (this.closed) return;
    this.enqueue(payload, (sealed) => this.publish(sealed));
  }

  /**
   * Send `payload` and keep re-publishing the *same* sealed envelope every
   * STICKY_RESEND_MS until `clearSticky(key)`. Receivers drop the repeats by
   * IV, so handlers run once, while a peer that missed the first copy
   * (broker hiccup, brief disconnect) still gets a later one.
   */
  sendSticky(key: string, payload: T) {
    if (this.closed) return;
    this.clearSticky(key);
    const entry: StickyEntry = { timer: null };
    this.sticky.set(key, entry);
    this.enqueue(payload, (sealed) => {
      this.publish(sealed);
      if (this.sticky.get(key) !== entry) return; // cleared while sealing
      entry.timer = setInterval(
        () => this.publish(sealed),
        this.opts.resendMs ?? STICKY_RESEND_MS,
      );
    });
  }

  clearSticky(key: string) {
    const entry = this.sticky.get(key);
    if (!entry) return;
    if (entry.timer !== null) clearInterval(entry.timer);
    this.sticky.delete(key);
  }

  hasSticky(key: string): boolean {
    return this.sticky.has(key);
  }

  clearAllSticky() {
    for (const key of Array.from(this.sticky.keys())) this.clearSticky(key);
  }

  private publish(sealed: SealedEnvelope) {
    if (this.torn) return;
    const text = JSON.stringify(sealed);

    for (const slot of this.slots) {
      if (!slot.client.connected) continue;
      try {
        slot.client.publish(this.topic, text, { qos: 1 });
      } catch {
        // ignore publish errors on one broker; others still carry it
      }
    }

    if (this.bc) {
      try {
        this.bc.postMessage(sealed);
      } catch {
        // ignore closed channel
      }
    }
  }

  /** Stops delivery now; shuts the connections once queued sends are out. */
  destroy() {
    if (this.closed) return;
    this.clearAllSticky();
    this.closed = true;
    void this.outQueue.finally(() => this.teardown());
  }

  private teardown() {
    this.torn = true;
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
