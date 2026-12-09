import { RoomTransport } from './roomTransport';
import { isRoomWirePayload } from './wireSchema';
import type {
  BottleVisibility,
  FlavorId,
  MatchState,
  PlayerSlot,
  TransportStatus,
} from './types';

const ROOM_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export { MQTT_BROKERS } from './roomTransport';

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

export interface OnlineRoomCallbacks {
  onMessage: (payload: RoomWirePayload, senderId: string, ts: number) => void;
  onStatusChange: (status: TransportStatus, brokerUrl?: string) => void;
}

/** 1v1 room client: a RoomTransport carrying validated RoomWirePayloads. */
export class OnlineRoomClient {
  readonly roomCode: string;
  readonly senderId: string;
  private readonly transport: RoomTransport<RoomWirePayload>;

  constructor(roomCode: string, callbacks: OnlineRoomCallbacks) {
    this.roomCode = normalizeRoomCode(roomCode);
    this.senderId = loadOrCreateSenderId('1v1', this.roomCode);
    this.transport = new RoomTransport<RoomWirePayload>({
      topic: `pouroff/v1/rooms/${this.roomCode}/msg`,
      channelName: `pouroff-room-${this.roomCode}`,
      senderId: this.senderId,
      clientIdPrefix: 'pouroff',
      validate: isRoomWirePayload,
      onMessage: callbacks.onMessage,
      onStatusChange: callbacks.onStatusChange,
    });
  }

  getStatus(): TransportStatus {
    return this.transport.getStatus();
  }

  getActiveBroker(): string | undefined {
    return this.transport.getActiveBroker();
  }

  send(payload: RoomWirePayload) {
    this.transport.send(payload);
  }

  /** Re-send until cleared (see RoomTransport.sendSticky). */
  sendSticky(key: string, payload: RoomWirePayload) {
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
