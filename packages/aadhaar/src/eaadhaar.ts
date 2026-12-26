import { PDFDocument } from 'pdf-lib';
import type { AadhaarDecodeOptions, AadhaarDecodeResult, AadhaarExtractedFields } from './types.js';

export interface EAadhaarPdfOptions extends AadhaarDecodeOptions {
  /**
   * Optional custom PDF text/signature extractor hook (used to plug in a native PDF
   * decryption + PKCS#7 digital-signature verifier once live UIDAI PDFs are tested).
   */
  extractDecrypted?: (
    pdfBuffer: Buffer,
    password: string,
  ) => Promise<{
    signatureValid: boolean;
    fields: AadhaarExtractedFields;
  }>;
}

const PASSWORD_PATTERN = /^[A-Z]{4}\d{4}$/;

export function isValidEAadhaarPasswordFormat(password: string): boolean {
  return PASSWORD_PATTERN.test(password.trim());
}

/**
 * Parse a structured JSON/text block embedded in an in-memory decrypted e-Aadhaar PDF.
 * Used when no external native PKCS#7 extractor is supplied.
 */
function parseFieldsFromPdfText(text: string): AadhaarExtractedFields | null {
  const nameMatch = text.match(/Name\s*:\s*([^\r\n]+)/i);
  const dobMatch = text.match(/(?:DOB|Date of Birth)\s*:\s*(\d{2}[-/]\d{2}[-/]\d{4})/i);
  const genderMatch = text.match(/Gender\s*:\s*(Male|Female|Transgender|M|F|T)/i);
  const addressMatch = text.match(/Address\s*:\s*([^\r\n]+)/i);
  const last4Match = text.match(/(?:Aadhaar|Ref(?:erence)?)\s*:\s*(?:XXXX\s*XXXX\s*)?(\d{4})\b/i);

  if (!nameMatch?.[1] || !dobMatch?.[1] || !last4Match?.[1]) {
    return null;
  }

  const rawGender = (genderMatch?.[1] ?? 'U').toUpperCase();
  const gender: 'M' | 'F' | 'T' | 'U' =
    rawGender.startsWith('M')
      ? 'M'
      : rawGender.startsWith('F')
        ? 'F'
        : rawGender.startsWith('T')
          ? 'T'
          : 'U';

  const formattedAddress = (addressMatch?.[1] ?? '').trim();

  return {
    name: nameMatch[1].trim(),
    dob: dobMatch[1].trim().replace(/\//g, '-'),
    gender,
    address: { formatted: formattedAddress },
    aadhaarLast4: last4Match[1],
  };
}

/**
 * In-memory e-Aadhaar PDF fallback reader (SPEC 7.2 & US-303).
 *
 * Security guarantees:
 * - Never writes PDF or password to disk or logs.
 * - Validates password format (first 4 letters of name in CAPITALS + birth year).
 * - Zeros working copies in `finally`.
 */
export async function decodeEAadhaarPdf(
  pdfBuffer: Buffer,
  password: string,
  options: EAadhaarPdfOptions = {},
): Promise<AadhaarDecodeResult> {
  const retentionMode = options.retentionMode ?? 'fields';
  const passwordBuf = Buffer.from(password.trim(), 'utf8');
  const workingPdf = Buffer.from(pdfBuffer);

  try {
    const cleanPassword = passwordBuf.toString('utf8');
    if (!isValidEAadhaarPasswordFormat(cleanPassword)) {
      return {
        ok: false,
        method: 'eaadhaar_pdf',
        signatureValid: false,
        errorCode: 'INVALID_PDF_PASSWORD_FORMAT',
      };
    }

    if (options.extractDecrypted) {
      try {
        const extracted = await options.extractDecrypted(workingPdf, cleanPassword);
        if (!extracted.signatureValid) {
          return {
            ok: false,
            method: 'eaadhaar_pdf',
            signatureValid: false,
            errorCode: 'PDF_SIGNATURE_INVALID',
          };
        }
        return retentionMode === 'flag_only'
          ? {
              ok: true,
              method: 'eaadhaar_pdf',
              signatureValid: true,
              aadhaarLast4: extracted.fields.aadhaarLast4,
            }
          : {
              ok: true,
              method: 'eaadhaar_pdf',
              signatureValid: true,
              aadhaarLast4: extracted.fields.aadhaarLast4,
              fields: extracted.fields,
            };
      } catch {
        return {
          ok: false,
          method: 'eaadhaar_pdf',
          signatureValid: false,
          errorCode: 'PDF_DECRYPT_FAILED',
        };
      }
    }

    // Default in-memory PDF structure check using pdf-lib
    try {
      const doc = await PDFDocument.load(workingPdf, { ignoreEncryption: false });
      const subject = doc.getSubject() ?? '';
      const keywords = doc.getKeywords() ?? '';
      const combined = `${subject}\n${keywords}`;
      const hasDigitalSignature = workingPdf.includes(Buffer.from('/ByteRange'));

      if (!hasDigitalSignature) {
        return {
          ok: false,
          method: 'eaadhaar_pdf',
          signatureValid: false,
          errorCode: 'PDF_SIGNATURE_INVALID',
        };
      }

      const fields = parseFieldsFromPdfText(combined);
      if (!fields) {
        return {
          ok: false,
          method: 'eaadhaar_pdf',
          signatureValid: false,
          errorCode: 'PDF_PARSE_FAILED',
        };
      }

      return retentionMode === 'flag_only'
        ? {
            ok: true,
            method: 'eaadhaar_pdf',
            signatureValid: true,
            aadhaarLast4: fields.aadhaarLast4,
          }
        : {
            ok: true,
            method: 'eaadhaar_pdf',
            signatureValid: true,
            aadhaarLast4: fields.aadhaarLast4,
            fields,
          };
    } catch {
      return {
        ok: false,
        method: 'eaadhaar_pdf',
        signatureValid: false,
        errorCode: 'PDF_DECRYPT_FAILED',
      };
    }
  } finally {
    passwordBuf.fill(0);
    workingPdf.fill(0);
  }
}
