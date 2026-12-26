import sharp from 'sharp';
import { readBarcodesFromImageData } from 'zxing-wasm/reader';
import { decodeAadhaarQrPayload } from './secureQr.js';
import type { AadhaarDecodeOptions, AadhaarDecodeResult } from './types.js';

interface ImageVariant {
  name: string;
  build: (base: sharp.Sharp, meta: sharp.Metadata) => sharp.Sharp;
}

const IMAGE_VARIANTS: ImageVariant[] = [
  {
    name: 'original',
    build: (img) => img.resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true }),
  },
  {
    name: 'grayscale-normalize',
    build: (img) =>
      img
        .resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true })
        .grayscale()
        .normalize(),
  },
  {
    name: 'high-contrast-sharpen',
    build: (img) =>
      img
        .resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true })
        .grayscale()
        .normalize()
        .linear(1.35, -30)
        .sharpen(),
  },
  {
    name: 'threshold-128',
    build: (img) =>
      img
        .resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true })
        .grayscale()
        .normalize()
        .threshold(128),
  },
  {
    name: 'rotate-90',
    build: (img) =>
      img
        .rotate(90)
        .resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true })
        .grayscale()
        .normalize(),
  },
  {
    name: 'rotate-180',
    build: (img) =>
      img
        .rotate(180)
        .resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true })
        .grayscale()
        .normalize(),
  },
  {
    name: 'rotate-270',
    build: (img) =>
      img
        .rotate(270)
        .resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true })
        .grayscale()
        .normalize(),
  },
  {
    name: 'bottom-half-crop',
    build: (img, meta) => {
      const w = meta.width ?? 0;
      const h = meta.height ?? 0;
      if (w >= 200 && h >= 200) {
        return img
          .extract({ left: 0, top: Math.floor(h * 0.35), width: w, height: h - Math.floor(h * 0.35) })
          .grayscale()
          .normalize()
          .sharpen();
      }
      return img.grayscale().normalize();
    },
  },
];

async function tryDecodeQrFromSharp(pipeline: sharp.Sharp): Promise<string | null> {
  let rawData: Buffer | null = null;
  try {
    const { data, info } = await pipeline
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    rawData = data;

    const imageData = {
      data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength),
      width: info.width,
      height: info.height,
      colorSpace: 'srgb' as const,
    };

    const results = await readBarcodesFromImageData(imageData, {
      formats: ['QRCode'],
      tryHarder: true,
      tryRotate: true,
      tryInvert: true,
      tryDownscale: true,
      maxNumberOfSymbols: 1,
    });

    const first = results[0];
    if (first && first.isValid && first.text) {
      return first.text;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (rawData) rawData.fill(0);
  }
}

/**
 * Detect and decode a UIDAI Secure QR code directly from an in-memory image buffer
 * (JPEG / PNG / WebP / HEIC). Runs multi-pass sharp preprocessing + zxing-wasm.
 *
 * Never writes to disk or logs any bytes or decoded fields.
 */
export async function decodeAadhaarQrImage(
  imageBuffer: Buffer,
  options: AadhaarDecodeOptions = {},
): Promise<AadhaarDecodeResult> {
  if (!imageBuffer || imageBuffer.length === 0) {
    return {
      ok: false,
      method: 'qr',
      signatureValid: false,
      errorCode: 'QR_NOT_FOUND',
    };
  }

  let meta: sharp.Metadata;
  try {
    meta = await sharp(imageBuffer, { failOn: 'none' }).metadata();
  } catch {
    return {
      ok: false,
      method: 'qr',
      signatureValid: false,
      errorCode: 'QR_NOT_FOUND',
    };
  }

  for (const variant of IMAGE_VARIANTS) {
    const pipeline = variant.build(sharp(imageBuffer, { failOn: 'none' }), meta);
    const decodedText = await tryDecodeQrFromSharp(pipeline);
    if (decodedText) {
      return decodeAadhaarQrPayload(decodedText, options);
    }
  }

  return {
    ok: false,
    method: 'qr',
    signatureValid: false,
    errorCode: 'QR_NOT_FOUND',
  };
}
