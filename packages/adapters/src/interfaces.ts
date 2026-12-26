// ---------------------------------------------------------------------------
// Vendor Adapter Interfaces & Retry/Telemetry Wrapper (SPEC Section 7)
// ---------------------------------------------------------------------------

export interface IntegrationCallRecord {
  adapter: string;
  operation: string;
  ok: boolean;
  latencyMs: number;
  errorCode?: string;
}

export type IntegrationCallSink = (entry: IntegrationCallRecord) => void | Promise<void>;

export interface RetryOptions {
  adapter: string;
  operation: string;
  retries?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
  sink?: IntegrationCallSink;
}

/**
 * Executes an idempotent vendor adapter call with timeout, exponential backoff retries,
 * and non-PII IntegrationCall recording (SPEC Section 7).
 */
export async function withAdapterRetry<T>(
  fn: () => Promise<T>,
  opts: RetryOptions,
): Promise<T> {
  const maxAttempts = (opts.retries ?? 3) + 1;
  const baseDelayMs = opts.baseDelayMs ?? 150;
  const timeoutMs = opts.timeoutMs ?? 15_000;

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const start = Date.now();
    try {
      const result = await Promise.race([
        fn(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('ADAPTER_TIMEOUT')), timeoutMs),
        ),
      ]);
      await opts.sink?.({
        adapter: opts.adapter,
        operation: opts.operation,
        ok: true,
        latencyMs: Date.now() - start,
      });
      return result;
    } catch (err) {
      lastError = err;
      const code = err instanceof Error ? err.message.slice(0, 64) : 'UNKNOWN_ERROR';
      await opts.sink?.({
        adapter: opts.adapter,
        operation: opts.operation,
        ok: false,
        latencyMs: Date.now() - start,
        errorCode: code,
      });
      if (attempt < maxAttempts) {
        const delay = baseDelayMs * Math.pow(2, attempt - 1);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
  throw lastError;
}

// 1. PennyDrop
export interface PennyDropRequest {
  accountNumber: string;
  ifsc: string;
  expectedName?: string;
}

export interface PennyDropResult {
  status: 'success' | 'invalid' | 'pending';
  holderName?: string;
  ref: string;
}

export interface PennyDropAdapter {
  readonly name: string;
  verify(req: PennyDropRequest): Promise<PennyDropResult>;
}

// 2. IfscLookup
export interface IfscInfo {
  ifsc: string;
  bank: string;
  branch: string;
  city?: string;
  state?: string;
}

export interface IfscLookupAdapter {
  readonly name: string;
  lookup(ifsc: string): Promise<IfscInfo | null>;
}

// 3. OCR (PAN & Marksheet only — NEVER Aadhaar!)
export interface PanOcrResult {
  readable: boolean;
  name?: string;
  pan?: string;
  dob?: string;
  confidence: number;
}

export interface MarksheetOcrResult {
  readable: boolean;
  board?: string;
  name?: string;
  confidence: number;
}

export interface OcrAdapter {
  readonly name: string;
  readPan(image: Buffer, filenameHint?: string): Promise<PanOcrResult>;
  readMarksheet(image: Buffer, filenameHint?: string): Promise<MarksheetOcrResult>;
}

// 4. SpeechToText
export interface SttResult {
  text: string;
  confidence: number;
}

export interface SpeechToTextAdapter {
  readonly name: string;
  transcribe(audio: Buffer, lang: string, stepHint?: string): Promise<SttResult>;
}

// 5. ESign [After pilot — interface + fake only]
export interface ESignStartRequest {
  pdf: Buffer;
  signerName: string;
  callbackUrl: string;
}

export interface ESignStartResult {
  redirectUrl: string;
  txnId: string;
}

export interface ESignAdapter {
  readonly name: string;
  start(req: ESignStartRequest): Promise<ESignStartResult>;
  fetchSigned(txnId: string): Promise<Buffer>;
}

// 6. Google Sheets
export interface SheetsAdapter {
  readonly name: string;
  ensureTab(sheetId: string, tabName: string, columns: string[]): Promise<void>;
  appendRow(sheetId: string, tabName: string, row: Record<string, string | number>): Promise<void>;
  updateRowByKey(
    sheetId: string,
    tabName: string,
    keyColumn: string,
    keyValue: string,
    patch: Record<string, string | number>,
  ): Promise<boolean>;
}

// 7. Email
export interface EmailMessage {
  to: string[];
  subject: string;
  html: string;
  attachments?: Array<{ filename: string; content: Buffer; contentType?: string }>;
}

export interface EmailAdapter {
  readonly name: string;
  send(msg: EmailMessage): Promise<{ messageId: string }>;
}

// 8. SMS
export interface SmsAdapter {
  readonly name: string;
  sendOtp(phone: string, code: string, purpose?: string): Promise<{ messageId: string }>;
}

// 9. Object Storage
export interface StorageAdapter {
  readonly name: string;
  put(key: string, body: Buffer, contentType?: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
  signedUrl(key: string, ttlSeconds?: number): Promise<string>;
}

export interface AdapterRegistry {
  pennyDrop: PennyDropAdapter;
  ifscLookup: IfscLookupAdapter;
  ocr: OcrAdapter;
  stt: SpeechToTextAdapter;
  esign: ESignAdapter;
  sheets: SheetsAdapter;
  email: EmailAdapter;
  sms: SmsAdapter;
  storage: StorageAdapter;
}
