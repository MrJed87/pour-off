import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { MqttClient } from 'mqtt';
import { RoomTransport } from '../roomTransport';

type Payload = { type: 'HELLO'; n: number };
const isPayload = (v: unknown): v is Payload =>
  typeof v === 'object' && v !== null && (v as Payload).type === 'HELLO';

/** Minimal in-memory stand-in for an mqtt.js client. */
class FakeClient extends EventEmitter {
  connected = false;
  published: string[] = [];
  constructor(readonly url: string) {
    super();
  }
  subscribe(_t: string, _o: unknown, cb: (err: Error | null) => void) {
    cb(null);
  }
  publish(_t: string, text: string) {
    this.published.push(text);
  }
  end() {
    this.connected = false;
  }
  goOnline() {
    this.connected = true;
    this.emit('connect');
  }
  deliver(envelope: unknown) {
    this.emit('message', 'topic', Buffer.from(JSON.stringify(envelope)));
  }
}

function setup() {
  const clients: FakeClient[] = [];
  const onMessage = vi.fn();
  const onStatusChange = vi.fn();
  const transport = new RoomTransport<Payload>({
    topic: 't',
    channelName: `test-${Math.random()}`,
    senderId: 'me_1',
    clientIdPrefix: 'test',
    validate: isPayload,
    onMessage,
    onStatusChange,
    brokers: ['wss://a', 'wss://b', 'wss://c'],
    connect: (url) => {
      const c = new FakeClient(url);
      clients.push(c);
      return c as unknown as MqttClient;
    },
  });
  return { transport, clients, onMessage, onStatusChange };
}

describe('RoomTransport', () => {
  it('connects to every broker at once', () => {
    const { clients, transport } = setup();
    expect(clients.map((c) => c.url)).toEqual(['wss://a', 'wss://b', 'wss://c']);
    transport.destroy();
  });

  it('publishes each message to every connected broker', () => {
    const { clients, transport } = setup();
    clients[0].goOnline();
    clients[2].goOnline();
    transport.send({ type: 'HELLO', n: 1 });
    expect(clients[0].published).toHaveLength(1);
    expect(clients[1].published).toHaveLength(0);
    expect(clients[2].published).toHaveLength(1);
    transport.destroy();
  });

  it('delivers a message once even when it arrives via several brokers', () => {
    const { clients, onMessage, transport } = setup();
    const env = { senderId: 'peer_1', msgId: 'm1', ts: 1, payload: { type: 'HELLO', n: 7 } };
    clients[0].deliver(env);
    clients[1].deliver(env);
    clients[2].deliver(env);
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onMessage).toHaveBeenCalledWith({ type: 'HELLO', n: 7 }, 'peer_1');
    transport.destroy();
  });

  it('drops invalid payloads, bad envelopes, and its own echoes', () => {
    const { clients, onMessage, transport } = setup();
    clients[0].deliver({ senderId: 'peer_1', msgId: 'm1', ts: 1, payload: { type: 'EVIL' } });
    clients[0].deliver({ senderId: 'has spaces', msgId: 'm2', ts: 1, payload: { type: 'HELLO', n: 1 } });
    clients[0].deliver({ senderId: 'me_1', msgId: 'm3', ts: 1, payload: { type: 'HELLO', n: 1 } });
    clients[0].emit('message', 't', Buffer.from('{not json'));
    expect(onMessage).not.toHaveBeenCalled();
    transport.destroy();
  });

  it('reports mqtt while any broker is up, and falls back once all have failed', () => {
    const { clients, onStatusChange, transport } = setup();
    clients[1].goOnline();
    expect(transport.getStatus()).toBe('mqtt');
    expect(transport.getActiveBroker()).toBe('wss://b');

    clients[1].connected = false;
    clients[1].emit('close');
    clients[0].emit('error', new Error('x'));
    expect(transport.getStatus()).toBe('connecting');
    clients[2].emit('close');
    expect(['local-only', 'error']).toContain(transport.getStatus());
    expect(onStatusChange).toHaveBeenCalled();

    // A broker coming back restores mqtt status.
    clients[0].goOnline();
    expect(transport.getStatus()).toBe('mqtt');
    transport.destroy();
  });
});
