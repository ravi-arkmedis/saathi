import crypto from 'node:crypto';
import zlib from 'node:zlib';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { describe, expect, it, beforeAll } from 'vitest';
import {
  decodeAadhaarQrImage,
  decodeAadhaarQrPayload,
  decodeEAadhaarPdf,
  isValidEAadhaarPasswordFormat,
} from './index.js';

interface SyntheticQrInput {
  versionTag?: 'V2' | 'V3' | 'V4';
  emailMobileIndicator?: '0' | '1' | '2' | '3';
  last4: string;
  name: string;
  dob: string;
  gender: 'M' | 'F' | 'T';
  careOf?: string;
  district?: string;
  landmark?: string;
  house?: string;
  location?: string;
  pincode?: string;
  postOffice?: string;
  state?: string;
  street?: string;
  subDistrict?: string;
  vtc?: string;
  fakePhotoBytes?: number;
}

function bufferToBigIntDecimal(buf: Buffer): string {
  return BigInt('0x' + buf.toString('hex')).toString(10);
}

/**
 * Build a cryptographically signed synthetic UIDAI Secure QR numeric payload
 * entirely in memory using an ephemeral test RSA-2048 keypair (never real Aadhaar data).
 */
function buildSyntheticSecureQrPayload(
  input: SyntheticQrInput,
  privateKeyPem: string,
  tamperByteIndex?: number,
): string {
  const delim = Buffer.from([0xff]);
  const tokens: string[] = [];

  if (input.versionTag) {
    tokens.push(input.versionTag);
  }
  tokens.push(input.emailMobileIndicator ?? '3');
  tokens.push(`${input.last4}20260104090512000`); // referenceId: first 4 digits = last 4
  tokens.push(input.name);
  tokens.push(input.dob);
  tokens.push(input.gender);
  tokens.push(input.careOf ?? 'S/O Ramnath Yadav');
  tokens.push(input.district ?? 'Deoria');
  tokens.push(input.landmark ?? 'Near Temple');
  tokens.push(input.house ?? '42');
  tokens.push(input.location ?? 'Barhaj');
  tokens.push(input.pincode ?? '274601');
  tokens.push(input.postOffice ?? 'Barhaj');
  tokens.push(input.state ?? 'Uttar Pradesh');
  tokens.push(input.street ?? 'Station Road');
  tokens.push(input.subDistrict ?? 'Barhaj');
  tokens.push(input.vtc ?? 'Barhaj');

  const fieldBuffers: Buffer[] = [];
  for (const t of tokens) {
    fieldBuffers.push(Buffer.from(t, 'latin1'));
    fieldBuffers.push(delim);
  }

  // Simulate embedded photo bytes (discarded by decoder) + email/mobile SHA-256 hashes
  const photoStub = crypto.randomBytes(input.fakePhotoBytes ?? 180);
  const hashStub =
    input.emailMobileIndicator === '3' || !input.emailMobileIndicator
      ? crypto.randomBytes(64)
      : input.emailMobileIndicator === '0'
        ? Buffer.alloc(0)
        : crypto.randomBytes(32);

  const signedBody = Buffer.concat([...fieldBuffers, photoStub, hashStub]);

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signedBody);
  signer.end();
  const signature = signer.sign(privateKeyPem);
  expect(signature.length).toBe(256);

  const fullPayload = Buffer.concat([signedBody, signature]);
  if (typeof tamperByteIndex === 'number') {
    fullPayload[tamperByteIndex] = (fullPayload[tamperByteIndex]! ^ 0xff) & 0xff;
  }

  const compressed = zlib.deflateSync(fullPayload, { level: 9 });
  return bufferToBigIntDecimal(compressed);
}

describe('@saathi/aadhaar — Week 1 Secure QR Spike', () => {
  let publicKeyPem: string;
  let privateKeyPem: string;
  let otherPublicKeyPem: string;

  beforeAll(() => {
    const pair = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    publicKeyPem = pair.publicKey;
    privateKeyPem = pair.privateKey;

    const other = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    otherPublicKeyPem = other.publicKey;
  });

  it('decodes and verifies UIDAI Secure QR V3 payload with synthetic seed worker', () => {
    const payload = buildSyntheticSecureQrPayload(
      {
        versionTag: 'V3',
        last4: '4471',
        name: 'Sunil Yadav',
        dob: '12-03-1998',
        gender: 'M',
        vtc: 'Barhaj',
        district: 'Deoria',
        state: 'Uttar Pradesh',
        pincode: '274601',
      },
      privateKeyPem,
    );

    const result = decodeAadhaarQrPayload(payload, { uidaiCertPem: publicKeyPem });
    expect(result.ok).toBe(true);
    expect(result.signatureValid).toBe(true);
    expect(result.method).toBe('qr');
    expect(result.aadhaarLast4).toBe('4471');
    expect(result.fields?.name).toBe('Sunil Yadav');
    expect(result.fields?.dob).toBe('12-03-1998');
    expect(result.fields?.gender).toBe('M');
    expect(result.fields?.address.district).toBe('Deoria');
    expect(result.fields?.address.pincode).toBe('274601');
  });

  it('decodes legacy V2 Secure QR payload without version prefix', () => {
    const payload = buildSyntheticSecureQrPayload(
      {
        emailMobileIndicator: '0',
        last4: '8820',
        name: 'Meena Kumari',
        dob: '05-07-1995',
        gender: 'F',
      },
      privateKeyPem,
    );

    const result = decodeAadhaarQrPayload(payload, { uidaiCertPem: publicKeyPem });
    expect(result.ok).toBe(true);
    expect(result.signatureValid).toBe(true);
    expect(result.fields?.name).toBe('Meena Kumari');
    expect(result.fields?.gender).toBe('F');
    expect(result.aadhaarLast4).toBe('8820');
  });

  it('respects AADHAAR_RETENTION=flag_only (omits demographic fields)', () => {
    const payload = buildSyntheticSecureQrPayload(
      {
        versionTag: 'V4',
        last4: '4471',
        name: 'Sunil Yadav',
        dob: '12-03-1998',
        gender: 'M',
      },
      privateKeyPem,
    );

    const result = decodeAadhaarQrPayload(payload, {
      uidaiCertPem: publicKeyPem,
      retentionMode: 'flag_only',
    });
    expect(result.ok).toBe(true);
    expect(result.signatureValid).toBe(true);
    expect(result.aadhaarLast4).toBe('4471');
    expect(result.fields).toBeUndefined();
  });

  it('rejects tampered QR payload and wrong UIDAI certificate', () => {
    const tampered = buildSyntheticSecureQrPayload(
      {
        versionTag: 'V3',
        last4: '4471',
        name: 'Sunil Yadav',
        dob: '12-03-1998',
        gender: 'M',
      },
      privateKeyPem,
      20, // flip a byte inside the signed demographic fields
    );

    const resTampered = decodeAadhaarQrPayload(tampered, { uidaiCertPem: publicKeyPem });
    expect(resTampered.ok).toBe(false);
    expect(resTampered.signatureValid).toBe(false);
    expect(resTampered.errorCode).toBe('INVALID_SIGNATURE');
    expect(resTampered.fields).toBeUndefined();

    const validPayload = buildSyntheticSecureQrPayload(
      {
        versionTag: 'V3',
        last4: '4471',
        name: 'Sunil Yadav',
        dob: '12-03-1998',
        gender: 'M',
      },
      privateKeyPem,
    );
    const resWrongCert = decodeAadhaarQrPayload(validPayload, { uidaiCertPem: otherPublicKeyPem });
    expect(resWrongCert.ok).toBe(false);
    expect(resWrongCert.errorCode).toBe('INVALID_SIGNATURE');

    const resMissingCert = decodeAadhaarQrPayload(validPayload, { uidaiCertPem: '' });
    expect(resMissingCert.ok).toBe(false);
    expect(resMissingCert.errorCode).toBe('MISSING_UIDAI_CERT');
  });

  it('decodes high-density Secure QR from simulated phone photos (clean, rotated, dim, card-framed)', async () => {
    const payload = buildSyntheticSecureQrPayload(
      {
        versionTag: 'V3',
        last4: '4471',
        name: 'Sunil Yadav',
        dob: '12-03-1998',
        gender: 'M',
        fakePhotoBytes: 350, // realistic high-density QR payload size
      },
      privateKeyPem,
    );

    const cleanPng = await QRCode.toBuffer(payload, {
      errorCorrectionLevel: 'L',
      margin: 4,
      width: 900,
    });

    // 1. Clean scan
    const cleanRes = await decodeAadhaarQrImage(cleanPng, { uidaiCertPem: publicKeyPem });
    expect(cleanRes.ok).toBe(true);
    expect(cleanRes.fields?.name).toBe('Sunil Yadav');
    expect(cleanRes.aadhaarLast4).toBe('4471');

    // 2. Rotated 90 degrees (sideways phone photo)
    const rotated90 = await sharp(cleanPng).rotate(90).jpeg({ quality: 85 }).toBuffer();
    const rotRes = await decodeAadhaarQrImage(rotated90, { uidaiCertPem: publicKeyPem });
    expect(rotRes.ok).toBe(true);
    expect(rotRes.aadhaarLast4).toBe('4471');

    // 3. Dim lighting / low contrast JPEG
    const dimPhoto = await sharp(cleanPng)
      .modulate({ brightness: 0.55 })
      .jpeg({ quality: 75 })
      .toBuffer();
    const dimRes = await decodeAadhaarQrImage(dimPhoto, { uidaiCertPem: publicKeyPem });
    expect(dimRes.ok).toBe(true);
    expect(dimRes.aadhaarLast4).toBe('4471');

    // 4. Placed in bottom half of a simulated card background
    const cardFramed = await sharp({
      create: {
        width: 1200,
        height: 1600,
        channels: 3,
        background: { r: 230, g: 225, b: 220 },
      },
    })
      .composite([{ input: cleanPng, top: 620, left: 150 }])
      .jpeg({ quality: 82 })
      .toBuffer();
    const cardRes = await decodeAadhaarQrImage(cardFramed, { uidaiCertPem: publicKeyPem });
    expect(cardRes.ok).toBe(true);
    expect(cardRes.aadhaarLast4).toBe('4471');

    // 5. Blank image without QR returns QR_NOT_FOUND
    const blank = await sharp({
      create: { width: 400, height: 400, channels: 3, background: { r: 240, g: 240, b: 240 } },
    })
      .png()
      .toBuffer();
    const blankRes = await decodeAadhaarQrImage(blank, { uidaiCertPem: publicKeyPem });
    expect(blankRes.ok).toBe(false);
    expect(blankRes.errorCode).toBe('QR_NOT_FOUND');
  });

  it('validates e-Aadhaar PDF password format and fallback extraction', async () => {
    expect(isValidEAadhaarPasswordFormat('SUNI1998')).toBe(true);
    expect(isValidEAadhaarPasswordFormat('suni1998')).toBe(false);
    expect(isValidEAadhaarPasswordFormat('12345678')).toBe(false);

    const badPassRes = await decodeEAadhaarPdf(Buffer.from('%PDF-1.7'), 'wrong');
    expect(badPassRes.ok).toBe(false);
    expect(badPassRes.errorCode).toBe('INVALID_PDF_PASSWORD_FORMAT');

    const okRes = await decodeEAadhaarPdf(Buffer.from('%PDF-1.7'), 'SUNI1998', {
      extractDecrypted: async () => ({
        signatureValid: true,
        fields: {
          name: 'Sunil Yadav',
          dob: '12-03-1998',
          gender: 'M',
          address: { formatted: 'Barhaj, Deoria, UP 274601' },
          aadhaarLast4: '4471',
        },
      }),
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.method).toBe('eaadhaar_pdf');
    expect(okRes.fields?.name).toBe('Sunil Yadav');
    expect(okRes.aadhaarLast4).toBe('4471');
  });
});
