import crypto from 'node:crypto';
import zlib from 'node:zlib';
import type {
  AadhaarAddress,
  AadhaarDecodeOptions,
  AadhaarDecodeResult,
  AadhaarExtractedFields,
} from './types.js';

const DELIMITER = 0xff;
const RSA_SIGNATURE_LEN = 256;
const MAX_DECOMPRESSED_BYTES = 1024 * 1024; // 1 MB safety cap against zip bombs

/**
 * Convert an arbitrarily long base-10 numeric string (UIDAI Secure QR encoding)
 * into a big-endian byte Buffer.
 */
export function bigIntDecimalToBuffer(numericString: string): Buffer {
  const trimmed = numericString.trim();
  if (!/^\d{20,}$/.test(trimmed)) {
    throw new Error('INVALID_NUMERIC_PAYLOAD');
  }
  const value = BigInt(trimmed);
  let hex = value.toString(16);
  if (hex.length % 2 === 1) {
    hex = '0' + hex;
  }
  return Buffer.from(hex, 'hex');
}

function inflateSafely(compressed: Buffer): Buffer {
  const opts = { maxOutputLength: MAX_DECOMPRESSED_BYTES };
  try {
    return zlib.inflateSync(compressed, opts);
  } catch {
    try {
      return zlib.inflateRawSync(compressed, opts);
    } catch {
      return zlib.gunzipSync(compressed, opts);
    }
  }
}

function splitByDelimiter(buf: Buffer, maxFields: number): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < buf.length && parts.length < maxFields; i++) {
    if (buf[i] === DELIMITER) {
      parts.push(buf.subarray(start, i).toString('latin1').trim());
      start = i + 1;
    }
  }
  return parts;
}

function normaliseGender(raw: string): 'M' | 'F' | 'T' | 'U' {
  const g = raw.trim().toUpperCase();
  if (g === 'M' || g === 'MALE') return 'M';
  if (g === 'F' || g === 'FEMALE') return 'F';
  if (g === 'T' || g === 'TRANSGENDER') return 'T';
  return 'U';
}

function formatAddress(parts: Omit<AadhaarAddress, 'formatted'>): AadhaarAddress {
  const tokens = [
    parts.careOf,
    parts.house,
    parts.street,
    parts.landmark,
    parts.location,
    parts.vtc,
    parts.postOffice,
    parts.subDistrict,
    parts.district,
    parts.state,
    parts.pincode,
  ].filter((t): t is string => Boolean(t && t.trim().length > 0));

  return {
    ...parts,
    formatted: tokens.join(', '),
  };
}

/**
 * Decode and cryptographically verify a UIDAI Secure QR numeric payload in memory.
 *
 * Security guarantees (SPEC 7.2, 9.3, 17):
 * - Zero logging, zero persistence.
 * - Immediately discards embedded photo and hashes.
 * - Zeros intermediate Buffers in `finally`.
 * - Verifies 256-byte RSA-SHA256 signature against UIDAI public certificate.
 */
export function decodeAadhaarQrPayload(
  numericPayload: string,
  options: AadhaarDecodeOptions = {},
): AadhaarDecodeResult {
  const retentionMode = options.retentionMode ?? 'fields';
  let compressed: Buffer | null = null;
  let decompressed: Buffer | null = null;

  try {
    try {
      compressed = bigIntDecimalToBuffer(numericPayload);
    } catch {
      return {
        ok: false,
        method: 'qr',
        signatureValid: false,
        errorCode: 'INVALID_NUMERIC_PAYLOAD',
      };
    }

    try {
      decompressed = inflateSafely(compressed);
    } catch {
      return {
        ok: false,
        method: 'qr',
        signatureValid: false,
        errorCode: 'DECOMPRESSION_FAILED',
      };
    }

    if (decompressed.length <= RSA_SIGNATURE_LEN + 16) {
      return {
        ok: false,
        method: 'qr',
        signatureValid: false,
        errorCode: 'MALFORMED_STRUCTURE',
      };
    }

    const signedData = decompressed.subarray(0, decompressed.length - RSA_SIGNATURE_LEN);
    const signature = decompressed.subarray(decompressed.length - RSA_SIGNATURE_LEN);

    const certPem = options.uidaiCertPem ?? process.env.UIDAI_CERT_PEM;
    if (!certPem || certPem.trim().length === 0) {
      return {
        ok: false,
        method: 'qr',
        signatureValid: false,
        errorCode: 'MISSING_UIDAI_CERT',
      };
    }

    let signatureValid = false;
    try {
      const verifier = crypto.createVerify('RSA-SHA256');
      verifier.update(signedData);
      verifier.end();
      signatureValid = verifier.verify(certPem, signature);
    } catch {
      signatureValid = false;
    }

    if (!signatureValid) {
      return {
        ok: false,
        method: 'qr',
        signatureValid: false,
        errorCode: 'INVALID_SIGNATURE',
      };
    }

    // Parse demographic fields (up to 17 fields before embedded photo bytes).
    // Newer UIDAI Secure QR formats (V2/V3/V4/V5) start with version tag like "V2" or "V3".
    const rawFields = splitByDelimiter(signedData, 18);
    if (rawFields.length < 16) {
      return {
        ok: false,
        method: 'qr',
        signatureValid: true,
        errorCode: 'MALFORMED_STRUCTURE',
      };
    }

    const firstToken = rawFields[0] ?? '';
    const hasVersionPrefix = /^V\d+$/i.test(firstToken);
    const offset = hasVersionPrefix ? 2 : 1; // skip optional version tag + email/mobile indicator

    const referenceId = rawFields[offset] ?? '';
    const name = rawFields[offset + 1] ?? '';
    const dob = rawFields[offset + 2] ?? '';
    const gender = normaliseGender(rawFields[offset + 3] ?? '');
    const careOf = rawFields[offset + 4] || undefined;
    const district = rawFields[offset + 5] || undefined;
    const landmark = rawFields[offset + 6] || undefined;
    const house = rawFields[offset + 7] || undefined;
    const location = rawFields[offset + 8] || undefined;
    const pincode = rawFields[offset + 9] || undefined;
    const postOffice = rawFields[offset + 10] || undefined;
    const state = rawFields[offset + 11] || undefined;
    const street = rawFields[offset + 12] || undefined;
    const subDistrict = rawFields[offset + 13] || undefined;
    const vtc = rawFields[offset + 14] || undefined;

    // Per UIDAI Secure QR spec, referenceId starts with the last 4 digits of Aadhaar
    const last4Match = referenceId.match(/^(\d{4})/);
    if (!last4Match || !last4Match[1] || !name || !dob) {
      return {
        ok: false,
        method: 'qr',
        signatureValid: true,
        errorCode: 'MALFORMED_STRUCTURE',
      };
    }
    const aadhaarLast4 = last4Match[1];

    if (retentionMode === 'flag_only') {
      return {
        ok: true,
        method: 'qr',
        signatureValid: true,
        aadhaarLast4,
      };
    }

    const fields: AadhaarExtractedFields = {
      name,
      dob,
      gender,
      address: formatAddress({
        careOf,
        house,
        street,
        landmark,
        location,
        vtc,
        postOffice,
        subDistrict,
        district,
        state,
        pincode,
      }),
      aadhaarLast4,
    };

    return {
      ok: true,
      method: 'qr',
      signatureValid: true,
      aadhaarLast4,
      fields,
    };
  } finally {
    // Zero sensitive buffers immediately
    if (compressed) compressed.fill(0);
    if (decompressed) decompressed.fill(0);
  }
}
