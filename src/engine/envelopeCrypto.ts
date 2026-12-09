/**
 * Protocol v2 envelope security.
 *
 * - Every tab has an ECDSA P-256 identity. Its sender id is a hash of the
 *   public key, so nobody can speak as another player without that
 *   player's private key.
 * - Every room has an AES-GCM key and an MQTT topic id, both stretched
 *   from the room code with PBKDF2. People watching the public brokers see
 *   neither the room code nor any game data, and can't inject messages.
 *
 * Wire format:  { v: 2, iv, ct }  where ct = AES-GCM({ b, k, s })
 *   b = JSON body { senderId, msgId, ts, payload }
 *   k = sender's raw public key, s = ECDSA signature over b.
 */

const PBKDF2_ITERATIONS = 150_000;
const KDF_SALT = 'pouroff/v2/room-kdf';
const IDENTITY_STORAGE_KEY = 'pouroff:v2:identity';
const SENDER_ID_LENGTH = 22; // base64url chars ≈ 132 bits

const enc = new TextEncoder();
const dec = new TextDecoder();

export const NEEDS_SECURE_CONTEXT_MESSAGE =
  'Online play needs a secure connection. Open the game over HTTPS (or localhost).';

export function hasWebCrypto(): boolean {
  return typeof crypto !== 'undefined' && typeof crypto.subtle !== 'undefined';
}

// ---------- base64url ----------

export function toB64u(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64u(text: string): Uint8Array<ArrayBuffer> {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---------- identity ----------

export interface Identity {
  senderId: string;
  /** base64url raw (uncompressed) P-256 public key. */
  publicKey: string;
  privateKey: CryptoKey;
}

const ECDSA_KEY = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const ECDSA_SIGN = { name: 'ECDSA', hash: 'SHA-256' } as const;

export async function senderIdForPublicKey(rawPublicKey: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', rawPublicKey);
  return toB64u(digest).slice(0, SENDER_ID_LENGTH);
}

export async function createIdentity(): Promise<{ identity: Identity; privateJwk: JsonWebKey }> {
  const pair = await crypto.subtle.generateKey(ECDSA_KEY, true, ['sign', 'verify']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  // Re-import so the in-memory key can't be exported again.
  const privateKey = await crypto.subtle.importKey('jwk', privateJwk, ECDSA_KEY, false, ['sign']);
  return {
    identity: { senderId: await senderIdForPublicKey(raw), publicKey: toB64u(raw), privateKey },
    privateJwk,
  };
}

async function identityFromStored(stored: { jwk: JsonWebKey; pub: string }): Promise<Identity> {
  const privateKey = await crypto.subtle.importKey('jwk', stored.jwk, ECDSA_KEY, false, ['sign']);
  const raw = fromB64u(stored.pub);
  return { senderId: await senderIdForPublicKey(raw), publicKey: stored.pub, privateKey };
}

let identityPromise: Promise<Identity> | null = null;

/**
 * This tab's identity. It is kept in sessionStorage so a reload rejoins as
 * the same player, while separate tabs are separate players.
 */
export function loadIdentity(): Promise<Identity> {
  if (identityPromise) return identityPromise;
  identityPromise = (async () => {
    if (!hasWebCrypto()) throw new Error(NEEDS_SECURE_CONTEXT_MESSAGE);
    try {
      const saved = window.sessionStorage.getItem(IDENTITY_STORAGE_KEY);
      if (saved) return await identityFromStored(JSON.parse(saved));
    } catch {
      // missing, corrupt or unavailable storage: make a fresh identity
    }
    const { identity, privateJwk } = await createIdentity();
    try {
      window.sessionStorage.setItem(
        IDENTITY_STORAGE_KEY,
        JSON.stringify({ jwk: privateJwk, pub: identity.publicKey }),
      );
    } catch {
      // ignore: identity just won't survive a reload
    }
    return identity;
  })();
  identityPromise.catch(() => {
    identityPromise = null;
  });
  return identityPromise;
}

// ---------- room keys ----------

export interface RoomKeys {
  key: CryptoKey;
  /** Opaque topic id: hex, derived from the room code. */
  topicId: string;
}

export async function deriveRoomKeys(scope: string, roomCode: string): Promise<RoomKeys> {
  const base = await crypto.subtle.importKey(
    'raw',
    enc.encode(`${scope}:${roomCode}`),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(KDF_SALT), iterations: PBKDF2_ITERATIONS },
      base,
      512,
    ),
  );
  const key = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
  const topicId = Array.from(bits.slice(32, 48), (b) => b.toString(16).padStart(2, '0')).join('');
  return { key, topicId };
}

// ---------- sealing ----------

export interface OpenedEnvelope {
  senderId: string;
  msgId: string;
  ts: number;
  payload: unknown;
}

export interface SealedEnvelope {
  v: 2;
  iv: string;
  ct: string;
}

export async function sealEnvelope(
  keys: RoomKeys,
  identity: Identity,
  body: OpenedEnvelope,
): Promise<SealedEnvelope> {
  const b = JSON.stringify(body);
  const sig = await crypto.subtle.sign(ECDSA_SIGN, identity.privateKey, enc.encode(b));
  const inner = JSON.stringify({ b, k: identity.publicKey, s: toB64u(sig) });
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, keys.key, enc.encode(inner));
  return { v: 2, iv: toB64u(iv), ct: toB64u(ct) };
}

const verifyKeyCache = new Map<string, Promise<{ key: CryptoKey; senderId: string }>>();

function importVerifyKey(pub: string) {
  let cached = verifyKeyCache.get(pub);
  if (!cached) {
    cached = (async () => {
      const raw = fromB64u(pub);
      const key = await crypto.subtle.importKey('raw', raw, ECDSA_KEY, false, ['verify']);
      return { key, senderId: await senderIdForPublicKey(raw) };
    })();
    cached.catch(() => verifyKeyCache.delete(pub));
    if (verifyKeyCache.size > 256) verifyKeyCache.clear();
    verifyKeyCache.set(pub, cached);
  }
  return cached;
}

const isStr = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;

/**
 * Decrypts and authenticates an envelope. Returns null for anything that
 * isn't a well-formed v2 envelope sealed with this room's key and signed by
 * the key its sender id is derived from.
 */
export async function openEnvelope(
  keys: RoomKeys,
  sealed: unknown,
): Promise<OpenedEnvelope | null> {
  try {
    if (typeof sealed !== 'object' || sealed === null) return null;
    const { v, iv, ct } = sealed as Record<string, unknown>;
    if (v !== 2 || !isStr(iv, 32) || !isStr(ct, 400_000)) return null;
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64u(iv) },
      keys.key,
      fromB64u(ct),
    );
    const inner = JSON.parse(dec.decode(plain)) as Record<string, unknown>;
    const { b, k, s } = inner;
    if (!isStr(b, 300_000) || !isStr(k, 120) || !isStr(s, 200)) return null;

    const { key, senderId } = await importVerifyKey(k);
    const ok = await crypto.subtle.verify(ECDSA_SIGN, key, fromB64u(s), enc.encode(b));
    if (!ok) return null;

    const body = JSON.parse(b) as Record<string, unknown>;
    if (body.senderId !== senderId) return null;
    if (!isStr(body.msgId, 64) || typeof body.ts !== 'number' || !Number.isFinite(body.ts)) {
      return null;
    }
    return { senderId, msgId: body.msgId, ts: body.ts, payload: body.payload };
  } catch {
    return null;
  }
}

// ---------- invite-link host pin ----------

const SENDER_ID_RE = /^[A-Za-z0-9_-]{22}$/;

/** Host id carried in an invite link's `#h=` fragment, if any. */
export function readHostPinFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const m = /(?:^#|&)h=([A-Za-z0-9_-]+)/.exec(window.location.hash);
  return m && SENDER_ID_RE.test(m[1]) ? m[1] : null;
}

/** Puts the host pin in the current URL so copied invite links carry it. */
export function writeHostPinToUrl(hostId: string) {
  try {
    const u = new URL(window.location.href);
    u.hash = `h=${hostId}`;
    window.history.replaceState({}, '', u.toString());
  } catch {
    // ignore
  }
}
