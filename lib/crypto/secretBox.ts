import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // Standard 96-bit IV for GCM
const VERSION = 'v1';

function getChannelCredKey(): Buffer {
  const rawKey = process.env.CHANNEL_CRED_KEY;
  if (!rawKey) {
    throw new Error('[SecretBox] Missing required environment variable: CHANNEL_CRED_KEY');
  }

  const trimmed = rawKey.trim();
  let keyBuffer: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    keyBuffer = Buffer.from(trimmed, 'hex');
  } else {
    throw new Error(
      `[SecretBox] Malformed CHANNEL_CRED_KEY: expected exactly 64 hexadecimal characters (32 bytes), got length ${trimmed.length}`
    );
  }

  if (keyBuffer.length !== 32) {
    throw new Error(`[SecretBox] CHANNEL_CRED_KEY must be exactly 32 bytes; received ${keyBuffer.length} bytes`);
  }

  return keyBuffer;
}

export function assertSecretBoxConfiguration(): void {
  getChannelCredKey();
}

/**
 * Encrypts a plaintext credential string using AES-256-GCM.
 * Returns a versioned envelope string: `v1:<ivHex>:<tagHex>:<cipherHex>`.
 */
export function encryptSecret(plaintext: string): string {
  if (typeof plaintext !== 'string') {
    throw new Error('[SecretBox] Plaintext must be a string');
  }

  const key = getChannelCredKey();
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);

  let encrypted = cipher.update(plaintext, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const tag = cipher.getAuthTag();

  return `${VERSION}:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted}`;
}

/**
 * Decrypts a versioned AES-256-GCM envelope string.
 */
export function decryptSecret(payload: string): string {
  if (typeof payload !== 'string' || !payload) {
    throw new Error('[SecretBox] Payload must be a non-empty string');
  }

  const parts = payload.split(':');
  if (parts.length !== 4) {
    throw new Error('[SecretBox] Malformed encrypted payload format');
  }

  const [version, ivHex, tagHex, cipherHex] = parts;
  if (version !== VERSION) {
    throw new Error(`[SecretBox] Unsupported secret envelope version: ${version}`);
  }

  const key = getChannelCredKey();
  const iv = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');

  if (iv.length !== IV_LENGTH || tag.length !== 16) {
    throw new Error('[SecretBox] Invalid IV or authentication tag length in secret envelope');
  }

  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);

  let decrypted = decipher.update(cipherHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');

  return decrypted;
}

/**
 * Redacts secrets and credentials from records or payloads before logging.
 */
export function redactSecret<T>(input: T): T {
  if (!input || typeof input !== 'object') {
    if (typeof input === 'string' && input.startsWith('v1:')) {
      return '[REDACTED_ENCRYPTED_SECRET]' as unknown as T;
    }
    return input;
  }

  if (Array.isArray(input)) {
    return input.map((item) => redactSecret(item)) as unknown as T;
  }

  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const lowerKey = k.toLowerCase();
    if (
      lowerKey.includes('credential') ||
      lowerKey.includes('token') ||
      lowerKey.includes('secret') ||
      lowerKey.includes('password') ||
      lowerKey.includes('apikey') ||
      lowerKey.includes('key_encrypted') ||
      lowerKey.includes('credentialsencrypted')
    ) {
      copy[k] = '[REDACTED]';
    } else if (typeof v === 'object' && v !== null) {
      copy[k] = redactSecret(v);
    } else if (typeof v === 'string' && v.startsWith('v1:')) {
      copy[k] = '[REDACTED_ENCRYPTED_SECRET]';
    } else {
      copy[k] = v;
    }
  }

  return copy as T;
}
