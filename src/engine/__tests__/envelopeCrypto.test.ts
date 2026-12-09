import { beforeAll, describe, expect, it } from 'vitest';
import {
  createIdentity,
  deriveRoomKeys,
  fromB64u,
  openEnvelope,
  sealEnvelope,
  toB64u,
  type Identity,
  type RoomKeys,
} from '../envelopeCrypto';

let keys: RoomKeys;
let alice: Identity;
let mallory: Identity;

beforeAll(async () => {
  keys = await deriveRoomKeys('1v1', 'ABC234');
  alice = (await createIdentity()).identity;
  mallory = (await createIdentity()).identity;
});

const body = (id: Identity, payload: unknown = { type: 'PING' }) => ({
  senderId: id.senderId,
  msgId: 'm1',
  ts: 123,
  payload,
});

describe('envelopeCrypto', () => {
  it('derives the same keys and topic for the same room, different ones otherwise', async () => {
    const again = await deriveRoomKeys('1v1', 'ABC234');
    const party = await deriveRoomKeys('party', 'ABC234');
    expect(again.topicId).toBe(keys.topicId);
    expect(party.topicId).not.toBe(keys.topicId);
    expect(keys.topicId).toMatch(/^[0-9a-f]{32}$/);
    expect(keys.topicId).not.toContain('abc234');
  });

  it('round-trips a sealed envelope', async () => {
    const sealed = await sealEnvelope(keys, alice, body(alice, { type: 'X', n: 1 }));
    const opened = await openEnvelope(keys, sealed);
    expect(opened).toEqual({ senderId: alice.senderId, msgId: 'm1', ts: 123, payload: { type: 'X', n: 1 } });
  });

  it("rejects a sender claiming someone else's id", async () => {
    const forged = await sealEnvelope(keys, mallory, body(alice));
    expect(await openEnvelope(keys, forged)).toBeNull();
  });

  it('rejects tampered ciphertext and envelopes for another room', async () => {
    const sealed = await sealEnvelope(keys, alice, body(alice));
    const ct = fromB64u(sealed.ct);
    ct[5] ^= 1;
    expect(await openEnvelope(keys, { ...sealed, ct: toB64u(ct) })).toBeNull();

    const other = await deriveRoomKeys('1v1', 'ABC235');
    expect(await openEnvelope(other, sealed)).toBeNull();
  });

  it('rejects malformed input', async () => {
    expect(await openEnvelope(keys, null)).toBeNull();
    expect(await openEnvelope(keys, { v: 1, iv: 'a', ct: 'b' })).toBeNull();
    expect(await openEnvelope(keys, { v: 2, iv: 'a', ct: 'b' })).toBeNull();
  });

  it('gives each identity a stable, id-safe sender id', () => {
    expect(alice.senderId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(alice.senderId).not.toBe(mallory.senderId);
  });
});
