export type AadhaarRetentionMode = 'fields' | 'flag_only';

export interface AadhaarAddress {
  careOf?: string;
  house?: string;
  street?: string;
  landmark?: string;
  location?: string;
  vtc?: string;
  subDistrict?: string;
  district?: string;
  state?: string;
  pincode?: string;
  postOffice?: string;
  formatted: string;
}

export interface AadhaarExtractedFields {
  name: string;
  dob: string;
  gender: 'M' | 'F' | 'T' | 'U';
  address: AadhaarAddress;
  aadhaarLast4: string;
}

export type AadhaarErrorCode =
  | 'QR_NOT_FOUND'
  | 'INVALID_NUMERIC_PAYLOAD'
  | 'DECOMPRESSION_FAILED'
  | 'MALFORMED_STRUCTURE'
  | 'MISSING_UIDAI_CERT'
  | 'INVALID_SIGNATURE'
  | 'INVALID_PDF_PASSWORD_FORMAT'
  | 'PDF_DECRYPT_FAILED'
  | 'PDF_PARSE_FAILED'
  | 'PDF_SIGNATURE_INVALID';

export interface AadhaarDecodeResult {
  ok: boolean;
  method: 'qr' | 'eaadhaar_pdf';
  signatureValid: boolean;
  /** Present when retentionMode is 'fields' and ok is true. Omitted in 'flag_only' mode. */
  fields?: AadhaarExtractedFields;
  /** Always safe to retain (only last 4 digits, never full Aadhaar number). */
  aadhaarLast4?: string;
  errorCode?: AadhaarErrorCode;
}

export interface AadhaarDecodeOptions {
  /** UIDAI public certificate or public key in PEM format. */
  uidaiCertPem?: string;
  /** Configurable per SPEC 21.1: 'fields' (default) or 'flag_only'. */
  retentionMode?: AadhaarRetentionMode;
}
