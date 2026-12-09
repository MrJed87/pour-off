import { loadOrCreateSenderId, normalizeRoomCode } from './network';
import { RoomTransport } from './roomTransport';
import { isPartyWirePayload } from './wireSchema';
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

export interface PartyRoomCallbacks {
  onMessage: (payload: PartyWirePayload, senderId: string, ts: number) => void;
  onStatusChange: (status: TransportStatus, brokerUrl?: string) => void;
}

/** Party room client: a RoomTransport carrying validated PartyWirePayloads. */
export class PartyRoomClient {
  readonly roomCode: string;
  readonly senderId: string;
  private readonly transport: RoomTransport<PartyWirePayload>;

  constructor(roomCode: string, callbacks: PartyRoomCallbacks) {
    this.roomCode = normalizeRoomCode(roomCode);
    this.senderId = loadOrCreateSenderId('party', this.roomCode, 'p_', 10);
    this.transport = new RoomTransport<PartyWirePayload>({
      topic: `pouroff/v1/party/${this.roomCode}/msg`,
      channelName: `pouroff-party-${this.roomCode}`,
      senderId: this.senderId,
      clientIdPrefix: 'pouroff_party',
      validate: isPartyWirePayload,
      onMessage: callbacks.onMessage,
      onStatusChange: callbacks.onStatusChange,
    });
  }

  getStatus(): TransportStatus {
    return this.transport.getStatus();
  }

  send(payload: PartyWirePayload) {
    this.transport.send(payload);
  }

  /** Re-send until cleared (see RoomTransport.sendSticky). */
  sendSticky(key: string, payload: PartyWirePayload) {
    this.transport.sendSticky(key, payload);
  }

  clearSticky(key: string) {
    this.transport.clearSticky(key);
  }

  hasSticky(key: string): boolean {
    return this.transport.hasSticky(key);
  }

  destroy() {
    this.transport.destroy();
  }
}
