import crypto from 'node:crypto';
import { authenticator } from 'otplib';

export interface EncryptionKeyRing {
  currentKeyId: string;
  keys: Record<string, Buffer>;
}

const DEFAULT_DEV_KEY = Buffer.from(
  'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
  'base64',
);

export function loadKeyRingFromEnv(env: NodeJS.ProcessEnv = process.env): EncryptionKeyRing {
  const rawJson = env.ENC_KEYS;
  const currentKeyId = env.ENC_KEY_CURRENT ?? 'v1';

  if (!rawJson) {
    if (env.NODE_ENV === 'production') {
      throw new Error('ENC_KEYS environment variable is required in production.');
    }
    return { currentKeyId: 'v1', keys: { v1: DEFAULT_DEV_KEY } };
  }

  const parsed = JSON.parse(rawJson) as Record<string, string>;
  const keys: Record<string, Buffer> = {};
  for (const [id, b64] of Object.entries(parsed)) {
    const buf = Buffer.from(b64, 'base64');
    if (buf.length !== 32) {
      throw new Error(`Encryption key "${id}" must decode to exactly 32 bytes (AES-256).`);
    }
    keys[id] = buf;
  }

  if (!keys[currentKeyId]) {
    throw new Error(`ENC_KEY_CURRENT="${currentKeyId}" not found in ENC_KEYS.`);
  }

  return { currentKeyId, keys };
}

/**
 * Encrypts a column value using AES-256-GCM with envelope format:
 * `<keyId>:<iv_base64>:<authTag_base64>:<ciphertext_base64>`
 */
export function encryptColumn(plaintext: string, keyRing: EncryptionKeyRing = loadKeyRingFromEnv()): string {
  const key = keyRing.keys[keyRing.currentKeyId];
  if (!key) throw new Error(`Missing encryption key ${keyRing.currentKeyId}`);

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${keyRing.currentKeyId}:${iv.toString('base64')}:${authTag.toString('base64')}:${ciphertext.toString('base64')}`;
}

export function decryptColumn(envelope: string, keyRing: EncryptionKeyRing = loadKeyRingFromEnv()): string {
  const parts = envelope.split(':');
  if (parts.length !== 4) {
    throw new Error('Malformed encrypted column envelope.');
  }
  const [keyId, ivB64, tagB64, ctB64] = parts as [string, string, string, string];
  const key = keyRing.keys[keyId];
  if (!key) {
    throw new Error(`Unknown encryption key version "${keyId}".`);
  }

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(ctB64, 'base64')),
    decipher.final(),
  ]);
  return plain.toString('utf8');
}

/**
 * Generates a cryptographically random 6-digit OTP code.
 */
export function generateOtpCode(): string {
  return String(crypto.randomInt(100000, 1000000));
}

/**
 * Generates a cryptographically random URL-safe token (>= 128 bits entropy, SPEC 16.1).
 */
export function generateSecureToken(bytes: number = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

/**
 * Salted SHA-256 hash for OTPs and tokens: `saltHex:digestHex`.
 * Raw OTPs and signing tokens are NEVER stored in the DB (SPEC 9.3, 17).
 */
export function hashSaltedSecret(secret: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const digest = crypto.createHash('sha256').update(`${salt}:${secret}`).digest('hex');
  return `${salt}:${digest}`;
}

export function verifySaltedSecret(secret: string, storedHash: string): boolean {
  const [salt, expectedHex] = storedHash.split(':');
  if (!salt || !expectedHex) return false;
  const actual = crypto.createHash('sha256').update(`${salt}:${secret}`).digest();
  const expected = Buffer.from(expectedHex, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

/**
 * Deterministic SHA-256 hash for lookup-indexed bearer/session/signing tokens.
 */
export function hashLookupToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// ---------------------------------------------------------------------------
// TOTP 2FA (SPEC Section 3 & US-101)
// ---------------------------------------------------------------------------

authenticator.options = { window: 1 };

export function generateTotpSecret(): string {
  return authenticator.generateSecret();
}

export function buildTotpUri(mobileOrEmail: string, secret: string, issuer = 'Saathi'): string {
  return authenticator.keyuri(mobileOrEmail, issuer, secret);
}

export function verifyTotpCode(code: string, secret: string): boolean {
  const clean = code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  return authenticator.check(clean, secret);
}

export function generateTotpCode(secret: string): string {
  return authenticator.generate(secret);
}

// ---------------------------------------------------------------------------
// Masking Helpers (SPEC Section 9.3, 13.2, 17)
// ---------------------------------------------------------------------------

export function maskMobile(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '••••';
  return `••••••${digits.slice(-4)}`;
}

export function maskPan(pan: string): string {
  const clean = pan.trim().toUpperCase();
  if (clean.length !== 10) return '••••••••••';
  return `${clean.slice(0, 5)}••••${clean.slice(9)}`;
}

export function maskAccountNumber(accountNumber: string): string {
  const digits = accountNumber.replace(/\D/g, '');
  if (digits.length < 4) return '••••';
  return `••••${digits.slice(-4)}`;
}

export function maskAadhaarLast4(last4: string): string {
  const clean = last4.replace(/\D/g, '').slice(-4);
  return `XXXX XXXX ${clean}`;
}
