/**
 * Helper kriptografi zero-knowledge untuk sinkronisasi lintas perangkat.
 * Semua derivasi kunci & enkripsi terjadi di browser (Web Crypto API);
 * server hanya menyimpan ciphertext yang tidak bisa dibaca.
 */

const SYNC_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // tanpa 0/O/1/I (32 karakter)
const SYNC_ID_PREFIX = "bri-sync-id:";
const PBKDF2_ITERATIONS = 100_000;
const IV_BYTES = 12;

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function toHex(bytes: Uint8Array): string {
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return hex;
}

function utf8Bytes(value: string): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(value);
  const out = new Uint8Array(new ArrayBuffer(encoded.length));
  out.set(encoded);
  return out;
}

export function generateSyncCode(): string {
  const random = new Uint8Array(12);
  crypto.getRandomValues(random);
  const chars = Array.from(random, (byte) => SYNC_ALPHABET[byte & 31]);
  return `BRI-${chars.slice(0, 4).join("")}-${chars.slice(4, 8).join("")}-${chars.slice(8, 12).join("")}`;
}

export function normalizeSyncCode(code: string): string {
  return String(code ?? "")
    .toUpperCase()
    .replace(/[\s-]+/g, "");
}

export async function deriveSyncCredentials(
  code: string
): Promise<{ syncId: string; cryptoKey: CryptoKey }> {
  const normalized = normalizeSyncCode(code);
  const idBytes = utf8Bytes(`${SYNC_ID_PREFIX}${normalized}`);
  const digest = await crypto.subtle.digest("SHA-256", idBytes);
  const syncId = toHex(new Uint8Array(digest));

  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    utf8Bytes(normalized),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  const cryptoKey = await crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: utf8Bytes(syncId),
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );

  return { syncId, cryptoKey };
}

export async function encryptSyncPayload(
  key: CryptoKey,
  payload: unknown
): Promise<{ iv: string; ciphertext: string }> {
  const iv = new Uint8Array(new ArrayBuffer(IV_BYTES));
  crypto.getRandomValues(iv);
  const plaintext = utf8Bytes(JSON.stringify(payload));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    plaintext
  );
  return {
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(encrypted)),
  };
}

export async function decryptSyncPayload<T>(
  key: CryptoKey,
  iv: string,
  ciphertext: string
): Promise<T> {
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(iv) },
    key,
    fromBase64(ciphertext)
  );
  const json = new TextDecoder().decode(new Uint8Array(decrypted));
  return JSON.parse(json) as T;
}
