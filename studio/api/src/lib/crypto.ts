/**
 * Hashing, sessions and the small amount of encryption this product needs.
 *
 * Passwords: PBKDF2-SHA256, 120 000 iterations, a random salt per password.
 * Cloudflare API tokens: AES-GCM with a key that lives in a Worker secret when one is configured, and otherwise in
 * D1 (documented in SECURITY.md — a secret is better, and the panel says so).
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const toBase64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const fromBase64Url = (text: string): Uint8Array => {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index++) out[index] = raw.charCodeAt(index);
  return out;
};

export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}

export const randomToken = (length = 32): string => toBase64Url(randomBytes(length));

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** A constant-time-ish comparison — good enough for hashes, and it never short-circuits on content. */
export function sameSecret(a: string, b: string): boolean {
  const left = String(a ?? '');
  const right = String(b ?? '');
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index++) diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return diff === 0;
}

/* ------------------------------------------------------------------ passwords */

export const PASSWORD_ITERATIONS = 120_000;

export async function hashPassword(password: string, iterations = PASSWORD_ITERATIONS): Promise<string> {
  const salt = randomBytes(16);
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, key, 256);
  return `pbkdf2$${iterations}$${toBase64Url(salt)}$${toBase64Url(new Uint8Array(bits))}`;
}

export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  const parts = String(stored ?? '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 1000) return false;
  const salt = fromBase64Url(parts[2]);
  const expected = parts[3];
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, key, 256);
  return sameSecret(toBase64Url(new Uint8Array(bits)), expected);
}

/* ------------------------------------------------------------------ AES-GCM */

const keyCache = new Map<string, CryptoKey>();

async function importKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** The key used for tokens: `STUDIO_KEY` (a secret) if set, otherwise a random key kept in D1. */
export async function masterKey(secret: string | undefined, loadStored: () => Promise<string | null>, storeStored: (value: string) => Promise<void>): Promise<CryptoKey> {
  const source = secret && secret.length >= 16 ? `env:${secret}` : `db:${await loadStored() ?? ''}`;
  const cached = keyCache.get(source);
  if (cached) return cached;
  let material: Uint8Array;
  if (secret && secret.length >= 16) {
    material = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(`amin-config-studio:${secret}`)));
  } else {
    let stored = await loadStored();
    if (!stored) {
      stored = toBase64Url(randomBytes(32));
      await storeStored(stored);
    }
    material = fromBase64Url(stored);
  }
  const key = await importKey(new Uint8Array(material));
  keyCache.set(source, key);
  return key;
}

export async function encryptText(key: CryptoKey, plaintext: string): Promise<string> {
  const iv = randomBytes(12);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(plaintext));
  return `v1.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(cipher))}`;
}

export async function decryptText(key: CryptoKey, payload: string): Promise<string> {
  const parts = String(payload ?? '').split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') throw new Error('unknown ciphertext format');
  const iv = fromBase64Url(parts[1]);
  const data = fromBase64Url(parts[2]);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
  return decoder.decode(plain);
}

/** A stable, non-reversible fingerprint used to recognise a token in the UI without keeping it. */
export async function fingerprint(value: string): Promise<string> {
  const hash = await sha256Hex(value);
  return `${hash.slice(0, 6)}…${hash.slice(-4)}`;
}
