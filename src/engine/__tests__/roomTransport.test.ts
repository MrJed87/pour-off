import { EventEmitter } from 'node:events';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { MqttClient } from 'mqtt';
import { RoomTransport } from '../roomTransport';
import {
  createIdentity,
  deriveRoomKeys,
  sealEnvelope,
  type Identity,
  type RoomKeys,
} from '../envelopeCrypto';

type Payload = { type: 'HELLO'; n: number };
const isPayload = (v: unknown): v is Payload =>
  typeof v === 'object' && v !== null && (v as Payload).type === 'HELLO';

/** In-memory stand-in for the public brokers: one fan-out bus per URL. */
class FakeBus {
  clients: FakeClient[] = [];
  publishedTo(url: string) {
    return this.clients.filter((c) => c.url === url).flatMap((c) => c.published);
  }
}

class FakeClient extends EventEmitter {
  connected = false;
  published: string[] = [];
  constructor(
    readonly url: string,
    private bus: FakeBus,
  ) {
    super();
    bus.clients.push(this);
  }
  subscribe(_t: string, _o: unknown, cb: (err: Error | null) => void) {
    cb(null);
  }
  publish(topic: string, text: string) {
    this.published.push(text);
    // Like MQTT: every subscriber on this broker gets it, sender included.
    for (const c of this.bus.clients) {
      if (c.url === this.url && c.connected) c.emit('message', topic, Buffer.from(text));
    }
  }
  end() {
    this.connected = false;
  }
  goOnline() {
    this.connected = true;
    this.emit('connect');
  }
}

let keys: RoomKeys;
let alice: Identity;
let bob: Identity;

beforeAll(async () => {
  keys = await deriveRoomKeys('test', 'ROOM42');
  alice = (await createIdentity()).identity;
  bob = (await createIdentity()).identity;
});

const flush = () => new Promise((r) => setTimeout(r, 20));

async function makeTransport(bus: FakeBus, identity: Identity, brokers = ['wss://a', 'wss://b']) {
  const onMessage = vi.fn();
  const onStatusChange = vi.fn();
  const clients: FakeClient[] = [];
  const transport = new RoomTransport<Payload>({
    scope: 'test',
    roomCode: 'ROOM42',
    identity,
    keys,
    resendMs: 30,
    validate: isPayload,
    onMessage,
    onStatusChange,
    brokers,
    connect: (url) => {
      const c = new FakeClient(url, bus);
      clients.push(c);
      return c as unknown as MqttClient;
    },
  });
  await transport.whenReady();
  return { transport, clients, onMessage, onStatusChange };
}

describe('RoomTransport', () => {
  it('connects to every broker at once', async () => {
    const bus = new FakeBus();
    const { clients, transport } = await makeTransport(bus, alice, ['wss://a', 'wss://b', 'wss://c']);
    expect(clients.map((c) => c.url)).toEqual(['wss://a', 'wss://b', 'wss://c']);
    transport.destroy();
  });

  it('delivers once across brokers, signed by the sender, and drops its own echo', async () => {
    const bus = new FakeBus();
    const a = await makeTransport(bus, alice);
    const b = await makeTransport(bus, bob);
    [...a.clients, ...b.clients].forEach((c) => c.goOnline());

    a.transport.send({ type: 'HELLO', n: 7 });
    await vi.waitFor(() => expect(b.onMessage).toHaveBeenCalled());
    await flush();
    expect(bus.publishedTo('wss://a')).toHaveLength(1);
    expect(bus.publishedTo('wss://b')).toHaveLength(1);
    expect(b.onMessage).toHaveBeenCalledTimes(1);
    expect(b.onMessage.mock.calls[0][0]).toEqual({ type: 'HELLO', n: 7 });
    expect(b.onMessage.mock.calls[0][1]).toBe(alice.senderId);
    expect(a.onMessage).not.toHaveBeenCalled();
    a.transport.destroy();
    b.transport.destroy();
  });

  it('never puts the payload or the sender id on the wire in clear text', async () => {
    const bus = new FakeBus();
    const a = await makeTransport(bus, alice);
    a.clients.forEach((c) => c.goOnline());
    a.transport.send({ type: 'HELLO', n: 31337 });
    await vi.waitFor(() => expect(bus.publishedTo('wss://a')).toHaveLength(1));
    const wire = bus.publishedTo('wss://a')[0];
    expect(wire).not.toContain('31337');
    expect(wire).not.toContain('HELLO');
    expect(wire).not.toContain(alice.senderId);
    a.transport.destroy();
  });

  it('drops envelopes sealed with another room key or garbage', async () => {
    const bus = new FakeBus();
    const b = await makeTransport(bus, bob);
    b.clients.forEach((c) => c.goOnline());
    const otherKeys = await deriveRoomKeys('test', 'OTHER1');
    const foreign = await sealEnvelope(otherKeys, alice, {
      senderId: alice.senderId,
      msgId: 'm1',
      ts: 1,
      payload: { type: 'HELLO', n: 1 },
    });
    b.clients[0].emit('message', 't', Buffer.from(JSON.stringify(foreign)));
    b.clients[0].emit('message', 't', Buffer.from('{not json'));
    b.clients[0].emit('message', 't', Buffer.from(JSON.stringify({ v: 2, iv: 'x', ct: 'y' })));
    await flush();
    expect(b.onMessage).not.toHaveBeenCalled();
    b.transport.destroy();
  });

  it('re-sends a sticky message until cleared, and the peer handles it once', async () => {
    const bus = new FakeBus();
    const a = await makeTransport(bus, alice, ['wss://a']);
    const b = await makeTransport(bus, bob, ['wss://a']);
    [...a.clients, ...b.clients].forEach((c) => c.goOnline());

    a.transport.sendSticky('commit', { type: 'HELLO', n: 3 });
    await vi.waitFor(() => expect(a.clients[0].published.length).toBeGreaterThanOrEqual(3));
    const sent = a.clients[0].published.length;
    expect(sent).toBeGreaterThanOrEqual(3);
    expect(new Set(a.clients[0].published).size).toBe(1); // identical envelope
    expect(b.onMessage).toHaveBeenCalledTimes(1);

    a.transport.clearSticky('commit');
    expect(a.transport.hasSticky('commit')).toBe(false);
    await new Promise((r) => setTimeout(r, 100));
    expect(a.clients[0].published.length).toBe(sent);
    a.transport.destroy();
    b.transport.destroy();
  });

  it('still publishes a message sent right before destroy', async () => {
    const bus = new FakeBus();
    const a = await makeTransport(bus, alice, ['wss://a']);
    const b = await makeTransport(bus, bob, ['wss://a']);
    [...a.clients, ...b.clients].forEach((c) => c.goOnline());
    a.transport.send({ type: 'HELLO', n: 99 });
    a.transport.destroy();
    await vi.waitFor(() => expect(b.onMessage).toHaveBeenCalledTimes(1));
    b.transport.destroy();
  });

  it('reports mqtt while any broker is up, and falls back once all have failed', async () => {
    const bus = new FakeBus();
    const { clients, onStatusChange, transport } = await makeTransport(bus, alice, [
      'wss://a',
      'wss://b',
      'wss://c',
    ]);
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

    clients[0].goOnline();
    expect(transport.getStatus()).toBe('mqtt');
    transport.destroy();
  });
});
