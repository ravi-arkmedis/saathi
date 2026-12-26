import crypto from 'node:crypto';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import type {
  EmailAdapter,
  EmailMessage,
  ESignAdapter,
  ESignStartRequest,
  ESignStartResult,
  IfscInfo,
  IfscLookupAdapter,
  IntegrationCallSink,
  MarksheetOcrResult,
  OcrAdapter,
  PanOcrResult,
  PennyDropAdapter,
  PennyDropRequest,
  PennyDropResult,
  SheetsAdapter,
  SmsAdapter,
  SpeechToTextAdapter,
  StorageAdapter,
  SttResult,
} from './interfaces.js';
import { withAdapterRetry } from './interfaces.js';
import { FakeIfscLookupAdapter } from './fakes.js';

export type FetchLike = typeof fetch;

// ---------------------------------------------------------------------------
// 1. S3-Compatible Object Storage (Utho Object Storage / AWS S3)
// ---------------------------------------------------------------------------
export interface S3StorageConfig {
  bucket: string;
  endpoint?: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
  sink?: IntegrationCallSink;
  client?: S3Client;
}

export class S3StorageAdapter implements StorageAdapter {
  readonly name = 's3-storage';
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly sink?: IntegrationCallSink;

  constructor(cfg: S3StorageConfig) {
    this.bucket = cfg.bucket;
    this.sink = cfg.sink;
    this.client =
      cfg.client ??
      new S3Client({
        region: cfg.region,
        endpoint: cfg.endpoint,
        forcePathStyle: cfg.forcePathStyle ?? Boolean(cfg.endpoint),
        credentials: {
          accessKeyId: cfg.accessKeyId,
          secretAccessKey: cfg.secretAccessKey,
        },
      });
  }

  async put(key: string, body: Buffer, contentType = 'application/octet-stream'): Promise<void> {
    await withAdapterRetry(
      async () => {
        await this.client.send(
          new PutObjectCommand({
            Bucket: this.bucket,
            Key: key,
            Body: body,
            ContentType: contentType,
            ServerSideEncryption: 'AES256',
          }),
        );
      },
      { adapter: this.name, operation: 'put', sink: this.sink },
    );
  }

  async get(key: string): Promise<Buffer | null> {
    return withAdapterRetry(
      async () => {
        try {
          const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
          if (!res.Body) return null;
          const bytes = await res.Body.transformToByteArray();
          return Buffer.from(bytes);
        } catch (err) {
          const code = (err as { name?: string; $metadata?: { httpStatusCode?: number } })?.name;
          const status = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
          if (code === 'NoSuchKey' || status === 404) return null;
          throw err;
        }
      },
      { adapter: this.name, operation: 'get', sink: this.sink },
    );
  }

  async delete(key: string): Promise<void> {
    await withAdapterRetry(
      async () => {
        await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
      },
      { adapter: this.name, operation: 'delete', sink: this.sink },
    );
  }

  async signedUrl(key: string, ttlSeconds = 300): Promise<string> {
    return withAdapterRetry(
      async () =>
        getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
          expiresIn: ttlSeconds,
        }),
      { adapter: this.name, operation: 'signedUrl', sink: this.sink },
    );
  }
}

// ---------------------------------------------------------------------------
// 2. Email Adapters (SMTP / AWS SES SMTP + SendGrid REST v3)
// ---------------------------------------------------------------------------
export interface SmtpEmailConfig {
  host: string;
  port: number;
  secure?: boolean;
  user?: string;
  pass?: string;
  from: string;
  sink?: IntegrationCallSink;
}

export class SmtpEmailAdapter implements EmailAdapter {
  readonly name = 'smtp-email';
  private readonly transporter: Transporter;
  private readonly from: string;
  private readonly sink?: IntegrationCallSink;

  constructor(cfg: SmtpEmailConfig) {
    this.from = cfg.from;
    this.sink = cfg.sink;
    this.transporter = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure ?? cfg.port === 465,
      ...(cfg.user && cfg.pass ? { auth: { user: cfg.user, pass: cfg.pass } } : {}),
    });
  }

  async send(msg: EmailMessage): Promise<{ messageId: string }> {
    return withAdapterRetry(
      async () => {
        const info = await this.transporter.sendMail({
          from: this.from,
          to: msg.to.join(', '),
          subject: msg.subject,
          html: msg.html,
          attachments: msg.attachments?.map((a) => ({
            filename: a.filename,
            content: a.content,
            contentType: a.contentType,
          })),
        });
        return { messageId: info.messageId || `smtp_${crypto.randomBytes(6).toString('hex')}` };
      },
      { adapter: this.name, operation: 'send', sink: this.sink },
    );
  }
}

export class SendGridEmailAdapter implements EmailAdapter {
  readonly name = 'sendgrid-email';
  private readonly apiKey: string;
  private readonly from: string;
  private readonly fetchFn: FetchLike;
  private readonly sink?: IntegrationCallSink;

  constructor(cfg: { apiKey: string; from: string; fetchFn?: FetchLike; sink?: IntegrationCallSink }) {
    this.apiKey = cfg.apiKey;
    this.from = cfg.from;
    this.fetchFn = cfg.fetchFn ?? fetch;
    this.sink = cfg.sink;
  }

  async send(msg: EmailMessage): Promise<{ messageId: string }> {
    return withAdapterRetry(
      async () => {
        const res = await this.fetchFn('https://api.sendgrid.com/v3/mail/send', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            personalizations: [{ to: msg.to.map((email) => ({ email })) }],
            from: { email: this.from },
            subject: msg.subject,
            content: [{ type: 'text/html', value: msg.html }],
            ...(msg.attachments?.length
              ? {
                  attachments: msg.attachments.map((a) => ({
                    filename: a.filename,
                    type: a.contentType ?? 'application/pdf',
                    content: a.content.toString('base64'),
                  })),
                }
              : {}),
          }),
        });
        if (!res.ok) throw new Error(`SENDGRID_HTTP_${res.status}`);
        return { messageId: res.headers.get('x-message-id') ?? `sg_${crypto.randomBytes(6).toString('hex')}` };
      },
      { adapter: this.name, operation: 'send', sink: this.sink },
    );
  }
}

// ---------------------------------------------------------------------------
// 3. Google Sheets REST v4 Adapter (RS256 Service Account JWT, zero bloat)
// ---------------------------------------------------------------------------
export interface GoogleSheetsConfig {
  clientEmail: string;
  privateKeyPem: string;
  fetchFn?: FetchLike;
  sink?: IntegrationCallSink;
}

export class GoogleSheetsAdapter implements SheetsAdapter {
  readonly name = 'google-sheets';
  private readonly clientEmail: string;
  private readonly privateKeyPem: string;
  private readonly fetchFn: FetchLike;
  private readonly sink?: IntegrationCallSink;
  private cachedToken: { token: string; expiresAt: number } | null = null;

  constructor(cfg: GoogleSheetsConfig) {
    this.clientEmail = cfg.clientEmail;
    this.privateKeyPem = cfg.privateKeyPem.replace(/\\n/g, '\n');
    this.fetchFn = cfg.fetchFn ?? fetch;
    this.sink = cfg.sink;
  }

  private async getAccessToken(): Promise<string> {
    if (this.cachedToken && this.cachedToken.expiresAt > Date.now() + 60_000) {
      return this.cachedToken.token;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const claim = Buffer.from(
      JSON.stringify({
        iss: this.clientEmail,
        scope: 'https://www.googleapis.com/auth/spreadsheets',
        aud: 'https://oauth2.googleapis.com/token',
        iat: nowSec,
        exp: nowSec + 3600,
      }),
    ).toString('base64url');
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(`${header}.${claim}`);
    const sig = signer.sign(this.privateKeyPem).toString('base64url');
    const assertion = `${header}.${claim}.${sig}`;

    const res = await this.fetchFn('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${assertion}`,
    });
    if (!res.ok) throw new Error(`GSHEETS_AUTH_HTTP_${res.status}`);
    const json = (await res.json()) as { access_token: string; expires_in?: number };
    this.cachedToken = {
      token: json.access_token,
      expiresAt: Date.now() + (json.expires_in ?? 3500) * 1000,
    };
    return json.access_token;
  }

  private async api<T>(url: string, init?: RequestInit): Promise<T> {
    const token = await this.getAccessToken();
    const res = await this.fetchFn(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
    if (!res.ok) throw new Error(`GSHEETS_HTTP_${res.status}`);
    return (await res.json()) as T;
  }

  async ensureTab(sheetId: string, tabName: string, columns: string[]): Promise<void> {
    await withAdapterRetry(
      async () => {
        const meta = await this.api<{ sheets?: Array<{ properties?: { sheetId?: number; title?: string } }> }>(
          `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}?fields=sheets.properties`,
        );
        const exists = meta.sheets?.some((s) => s.properties?.title === tabName);
        if (!exists) {
          await this.api(
            `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}:batchUpdate`,
            {
              method: 'POST',
              body: JSON.stringify({
                requests: [{ addSheet: { properties: { title: tabName } } }],
              }),
            },
          );
          await this.api(
            `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(`${tabName}!A1`)}?valueInputOption=RAW`,
            {
              method: 'PUT',
              body: JSON.stringify({ values: [columns] }),
            },
          );
        }
      },
      { adapter: this.name, operation: 'ensureTab', sink: this.sink },
    );
  }

  async appendRow(sheetId: string, tabName: string, row: Record<string, string | number>): Promise<void> {
    await withAdapterRetry(
      async () => {
        const headerRes = await this.api<{ values?: string[][] }>(
          `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(`${tabName}!1:1`)}`,
        );
        const columns = headerRes.values?.[0] ?? Object.keys(row);
        const values = columns.map((col) => (row[col] !== undefined ? String(row[col]) : ''));
        await this.api(
          `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(`${tabName}!A1`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
          {
            method: 'POST',
            body: JSON.stringify({ values: [values] }),
          },
        );
      },
      { adapter: this.name, operation: 'appendRow', sink: this.sink },
    );
  }

  async updateRowByKey(
    sheetId: string,
    tabName: string,
    keyColumn: string,
    keyValue: string,
    patch: Record<string, string | number>,
  ): Promise<boolean> {
    return withAdapterRetry(
      async () => {
        const allRes = await this.api<{ values?: string[][] }>(
          `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(tabName)}`,
        );
        const rows = allRes.values ?? [];
        if (rows.length < 2) return false;
        const headers = rows[0]!;
        const keyIdx = headers.indexOf(keyColumn);
        if (keyIdx < 0) return false;

        const targetRowIndex = rows.findIndex((r, i) => i > 0 && r[keyIdx] === keyValue);
        if (targetRowIndex < 0) return false;

        const existing = [...rows[targetRowIndex]!];
        while (existing.length < headers.length) existing.push('');
        for (const [k, v] of Object.entries(patch)) {
          const colIdx = headers.indexOf(k);
          if (colIdx >= 0) existing[colIdx] = String(v);
        }

        const rowNum = targetRowIndex + 1;
        await this.api(
          `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(`${tabName}!A${rowNum}`)}?valueInputOption=USER_ENTERED`,
          {
            method: 'PUT',
            body: JSON.stringify({ values: [existing] }),
          },
        );
        return true;
      },
      { adapter: this.name, operation: 'updateRowByKey', sink: this.sink },
    );
  }
}

// ---------------------------------------------------------------------------
// 4. Penny-Drop Adapters (Cashfree & Setu)
// ---------------------------------------------------------------------------
export class CashfreePennyDropAdapter implements PennyDropAdapter {
  readonly name = 'cashfree-pennydrop';
  private readonly baseUrl: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly fetchFn: FetchLike;
  private readonly sink?: IntegrationCallSink;

  constructor(cfg: {
    baseUrl?: string;
    clientId: string;
    clientSecret: string;
    fetchFn?: FetchLike;
    sink?: IntegrationCallSink;
  }) {
    this.baseUrl = cfg.baseUrl ?? 'https://api.cashfree.com/verification';
    this.clientId = cfg.clientId;
    this.clientSecret = cfg.clientSecret;
    this.fetchFn = cfg.fetchFn ?? fetch;
    this.sink = cfg.sink;
  }

  async verify(req: PennyDropRequest): Promise<PennyDropResult> {
    return withAdapterRetry(
      async () => {
        const res = await this.fetchFn(`${this.baseUrl}/bank-account/sync`, {
          method: 'POST',
          headers: {
            'x-client-id': this.clientId,
            'x-client-secret': this.clientSecret,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            bank_account: req.accountNumber,
            ifsc: req.ifsc.toUpperCase(),
            ...(req.expectedName ? { name: req.expectedName } : {}),
          }),
        });
        if (!res.ok) throw new Error(`CASHFREE_HTTP_${res.status}`);
        const data = (await res.json()) as {
          account_status?: string;
          name_at_bank?: string;
          reference_id?: string | number;
        };
        const statusUpper = (data.account_status ?? '').toUpperCase();
        if (statusUpper === 'VALID') {
          return {
            status: 'success',
            holderName: data.name_at_bank ?? '',
            ref: String(data.reference_id ?? `cf_${Date.now()}`),
          };
        }
        if (statusUpper === 'PENDING' || statusUpper === 'RECEIVED') {
          return { status: 'pending', ref: String(data.reference_id ?? `cf_${Date.now()}`) };
        }
        return { status: 'invalid', ref: String(data.reference_id ?? `cf_${Date.now()}`) };
      },
      { adapter: this.name, operation: 'verify', sink: this.sink, timeoutMs: 30_000 },
    );
  }
}

export class SetuPennyDropAdapter implements PennyDropAdapter {
  readonly name = 'setu-pennydrop';
  private readonly baseUrl: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly productInstanceId: string;
  private readonly fetchFn: FetchLike;
  private readonly sink?: IntegrationCallSink;

  constructor(cfg: {
    baseUrl?: string;
    clientId: string;
    clientSecret: string;
    productInstanceId: string;
    fetchFn?: FetchLike;
    sink?: IntegrationCallSink;
  }) {
    this.baseUrl = cfg.baseUrl ?? 'https://dg.setu.co/api/verify/ban';
    this.clientId = cfg.clientId;
    this.clientSecret = cfg.clientSecret;
    this.productInstanceId = cfg.productInstanceId;
    this.fetchFn = cfg.fetchFn ?? fetch;
    this.sink = cfg.sink;
  }

  async verify(req: PennyDropRequest): Promise<PennyDropResult> {
    return withAdapterRetry(
      async () => {
        const res = await this.fetchFn(this.baseUrl, {
          method: 'POST',
          headers: {
            'x-client-id': this.clientId,
            'x-client-secret': this.clientSecret,
            'x-product-instance-id': this.productInstanceId,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            ifsc: req.ifsc.toUpperCase(),
            accountNumber: req.accountNumber,
          }),
        });
        if (!res.ok) throw new Error(`SETU_HTTP_${res.status}`);
        const data = (await res.json()) as {
          verification?: string;
          traceId?: string;
          data?: { name?: string };
        };
        const ok = (data.verification ?? '').toLowerCase() === 'success';
        return {
          status: ok ? 'success' : 'invalid',
          holderName: data.data?.name,
          ref: data.traceId ?? `setu_${Date.now()}`,
        };
      },
      { adapter: this.name, operation: 'verify', sink: this.sink, timeoutMs: 30_000 },
    );
  }
}

// ---------------------------------------------------------------------------
// 5. IFSC Lookup Adapter (Razorpay public RBI IFSC API + local cache + fallback)
// ---------------------------------------------------------------------------
export class RazorpayIfscLookupAdapter implements IfscLookupAdapter {
  readonly name = 'razorpay-ifsc';
  private readonly cache = new Map<string, IfscInfo | null>();
  private readonly fallback = new FakeIfscLookupAdapter();
  private readonly fetchFn: FetchLike;
  private readonly sink?: IntegrationCallSink;

  constructor(cfg: { fetchFn?: FetchLike; sink?: IntegrationCallSink } = {}) {
    this.fetchFn = cfg.fetchFn ?? fetch;
    this.sink = cfg.sink;
  }

  async lookup(ifsc: string): Promise<IfscInfo | null> {
    const code = ifsc.trim().toUpperCase();
    if (this.cache.has(code)) return this.cache.get(code) ?? null;

    try {
      const info = await withAdapterRetry(
        async () => {
          const res = await this.fetchFn(`https://ifsc.razorpay.com/${encodeURIComponent(code)}`);
          if (res.status === 404) return null;
          if (!res.ok) throw new Error(`IFSC_HTTP_${res.status}`);
          const d = (await res.json()) as { BANK: string; BRANCH: string; CITY?: string; STATE?: string };
          return { ifsc: code, bank: d.BANK, branch: d.BRANCH, city: d.CITY, state: d.STATE } satisfies IfscInfo;
        },
        { adapter: this.name, operation: 'lookup', retries: 2, sink: this.sink },
      );
      this.cache.set(code, info);
      return info;
    } catch {
      return this.fallback.lookup(code);
    }
  }
}

// ---------------------------------------------------------------------------
// 6. OCR Adapter (Google Cloud Vision REST — PAN & Marksheets only; NEVER Aadhaar)
// ---------------------------------------------------------------------------
export class GoogleVisionOcrAdapter implements OcrAdapter {
  readonly name = 'google-vision-ocr';
  private readonly apiKey: string;
  private readonly fetchFn: FetchLike;
  private readonly sink?: IntegrationCallSink;

  constructor(cfg: { apiKey: string; fetchFn?: FetchLike; sink?: IntegrationCallSink }) {
    this.apiKey = cfg.apiKey;
    this.fetchFn = cfg.fetchFn ?? fetch;
    this.sink = cfg.sink;
  }

  private async extractText(image: Buffer): Promise<string> {
    return withAdapterRetry(
      async () => {
        const res = await this.fetchFn(
          `https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(this.apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              requests: [
                {
                  image: { content: image.toString('base64') },
                  features: [{ type: 'DOCUMENT_TEXT_DETECTION' }],
                },
              ],
            }),
          },
        );
        if (!res.ok) throw new Error(`VISION_HTTP_${res.status}`);
        const json = (await res.json()) as {
          responses?: Array<{ fullTextAnnotation?: { text?: string } }>;
        };
        return json.responses?.[0]?.fullTextAnnotation?.text ?? '';
      },
      { adapter: this.name, operation: 'annotate', sink: this.sink },
    );
  }

  async readPan(image: Buffer): Promise<PanOcrResult> {
    const text = await this.extractText(image);
    const panMatch = text.match(/\b([A-Z]{5}[0-9]{4}[A-Z])\b/);
    const dobMatch = text.match(/\b(\d{2}[/-]\d{2}[/-]\d{4})\b/);
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length >= 3 && !/INCOME TAX|GOVT\.? OF INDIA|PERMANENT ACCOUNT/i.test(l));
    const nameLine = lines.find((l) => /^[A-Z\s.]{4,40}$/.test(l) && (!panMatch || !l.includes(panMatch[1]!)));

    if (!panMatch) {
      return { readable: false, confidence: 0.2 };
    }
    return {
      readable: true,
      pan: panMatch[1],
      dob: dobMatch?.[1]?.replace(/-/g, '/'),
      name: nameLine,
      confidence: 0.91,
    };
  }

  async readMarksheet(image: Buffer): Promise<MarksheetOcrResult> {
    const text = await this.extractText(image);
    if (text.trim().length < 15) return { readable: false, confidence: 0.2 };
    const boardMatch = text.match(
      /(CBSE|ICSE|UP BOARD|MAHARASHTRA STATE BOARD|BSEB|WBBSE|BSE ODISHA|MPBSE|RBSE|NIOS)/i,
    );
    return {
      readable: true,
      board: boardMatch?.[1]?.toUpperCase() ?? 'State Board',
      confidence: 0.88,
    };
  }
}

// ---------------------------------------------------------------------------
// 7. Speech-to-Text Adapters (Google STT v1/v2 & Bhashini ASR)
// ---------------------------------------------------------------------------
const LANG_TO_BCP47: Record<string, string> = {
  hi: 'hi-IN',
  or: 'or-IN',
  bn: 'bn-IN',
  en: 'en-IN',
};

export class GoogleSttAdapter implements SpeechToTextAdapter {
  readonly name = 'google-stt';
  private readonly apiKey: string;
  private readonly fetchFn: FetchLike;
  private readonly sink?: IntegrationCallSink;

  constructor(cfg: { apiKey: string; fetchFn?: FetchLike; sink?: IntegrationCallSink }) {
    this.apiKey = cfg.apiKey;
    this.fetchFn = cfg.fetchFn ?? fetch;
    this.sink = cfg.sink;
  }

  async transcribe(audio: Buffer, lang: string): Promise<SttResult> {
    return withAdapterRetry(
      async () => {
        const res = await this.fetchFn(
          `https://speech.googleapis.com/v1/speech:recognize?key=${encodeURIComponent(this.apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              config: {
                encoding: 'OGG_OPUS',
                sampleRateHertz: 16000,
                languageCode: LANG_TO_BCP47[lang] ?? 'hi-IN',
              },
              audio: { content: audio.toString('base64') },
            }),
          },
        );
        if (!res.ok) throw new Error(`STT_HTTP_${res.status}`);
        const json = (await res.json()) as {
          results?: Array<{ alternatives?: Array<{ transcript?: string; confidence?: number }> }>;
        };
        const alt = json.results?.[0]?.alternatives?.[0];
        return { text: alt?.transcript ?? '', confidence: alt?.confidence ?? 0.85 };
      },
      { adapter: this.name, operation: 'transcribe', sink: this.sink },
    );
  }
}

export class BhashiniSttAdapter implements SpeechToTextAdapter {
  readonly name = 'bhashini-stt';
  private readonly inferenceUrl: string;
  private readonly apiKey: string;
  private readonly fetchFn: FetchLike;
  private readonly sink?: IntegrationCallSink;

  constructor(cfg: { inferenceUrl: string; apiKey: string; fetchFn?: FetchLike; sink?: IntegrationCallSink }) {
    this.inferenceUrl = cfg.inferenceUrl;
    this.apiKey = cfg.apiKey;
    this.fetchFn = cfg.fetchFn ?? fetch;
    this.sink = cfg.sink;
  }

  async transcribe(audio: Buffer, lang: string): Promise<SttResult> {
    return withAdapterRetry(
      async () => {
        const res = await this.fetchFn(this.inferenceUrl, {
          method: 'POST',
          headers: {
            Authorization: this.apiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            pipelineTasks: [
              {
                taskType: 'asr',
                config: { language: { sourceLanguage: lang }, audioFormat: 'ogg' },
              },
            ],
            inputData: { audio: [{ audioContent: audio.toString('base64') }] },
          }),
        });
        if (!res.ok) throw new Error(`BHASHINI_HTTP_${res.status}`);
        const json = (await res.json()) as {
          pipelineResponse?: Array<{ output?: Array<{ source?: string }> }>;
        };
        return { text: json.pipelineResponse?.[0]?.output?.[0]?.source ?? '', confidence: 0.86 };
      },
      { adapter: this.name, operation: 'transcribe', sink: this.sink },
    );
  }
}

// ---------------------------------------------------------------------------
// 8. DLT SMS OTP Adapter (MSG91 Flow / OTP API)
// ---------------------------------------------------------------------------
export class Msg91SmsAdapter implements SmsAdapter {
  readonly name = 'msg91-sms';
  private readonly authKey: string;
  private readonly templateId: string;
  private readonly fetchFn: FetchLike;
  private readonly sink?: IntegrationCallSink;

  constructor(cfg: { authKey: string; templateId: string; fetchFn?: FetchLike; sink?: IntegrationCallSink }) {
    this.authKey = cfg.authKey;
    this.templateId = cfg.templateId;
    this.fetchFn = cfg.fetchFn ?? fetch;
    this.sink = cfg.sink;
  }

  async sendOtp(phone: string, code: string): Promise<{ messageId: string }> {
    return withAdapterRetry(
      async () => {
        const mobile = phone.replace(/^\+/, '');
        const res = await this.fetchFn('https://control.msg91.com/api/v5/otp', {
          method: 'POST',
          headers: {
            authkey: this.authKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            template_id: this.templateId,
            mobile,
            otp: code,
          }),
        });
        if (!res.ok) throw new Error(`MSG91_HTTP_${res.status}`);
        const json = (await res.json()) as { request_id?: string };
        return { messageId: json.request_id ?? `msg91_${Date.now()}` };
      },
      { adapter: this.name, operation: 'sendOtp', sink: this.sink },
    );
  }
}

// ---------------------------------------------------------------------------
// 9. Aadhaar eSign ESP Adapters (Leegality & Digio — US-404)
// ---------------------------------------------------------------------------
export class LeegalityESignAdapter implements ESignAdapter {
  readonly name = 'leegality-esign';
  private readonly baseUrl: string;
  private readonly authToken: string;
  private readonly profileId: string;
  private readonly fetchFn: FetchLike;
  private readonly sink?: IntegrationCallSink;

  constructor(cfg: {
    baseUrl?: string;
    authToken: string;
    profileId: string;
    fetchFn?: FetchLike;
    sink?: IntegrationCallSink;
  }) {
    this.baseUrl = cfg.baseUrl ?? 'https://app1.leegality.com/api/v3.0';
    this.authToken = cfg.authToken;
    this.profileId = cfg.profileId;
    this.fetchFn = cfg.fetchFn ?? fetch;
    this.sink = cfg.sink;
  }

  async start(req: ESignStartRequest): Promise<ESignStartResult> {
    return withAdapterRetry(
      async () => {
        const res = await this.fetchFn(`${this.baseUrl}/sign/request`, {
          method: 'POST',
          headers: {
            'X-Auth-Token': this.authToken,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            profileId: this.profileId,
            file: { name: 'joining-form.pdf', file: req.pdf.toString('base64') },
            invitees: [{ name: req.signerName, signType: 'AADHAAR' }],
            webhookUrl: req.callbackUrl,
          }),
        });
        if (!res.ok) throw new Error(`LEEGALITY_HTTP_${res.status}`);
        const json = (await res.json()) as {
          data?: { documentId?: string; invitees?: Array<{ signUrl?: string }> };
        };
        const txnId = json.data?.documentId ?? `lg_${Date.now()}`;
        const redirectUrl = json.data?.invitees?.[0]?.signUrl ?? '';
        if (!redirectUrl) throw new Error('LEEGALITY_MISSING_SIGN_URL');
        return { txnId, redirectUrl };
      },
      { adapter: this.name, operation: 'start', sink: this.sink, timeoutMs: 25_000 },
    );
  }

  async fetchSigned(txnId: string): Promise<Buffer> {
    return withAdapterRetry(
      async () => {
        const res = await this.fetchFn(
          `${this.baseUrl}/document/details?documentId=${encodeURIComponent(txnId)}`,
          {
            headers: { 'X-Auth-Token': this.authToken },
          },
        );
        if (!res.ok) throw new Error(`LEEGALITY_FETCH_HTTP_${res.status}`);
        const json = (await res.json()) as { data?: { file?: string } };
        if (!json.data?.file) throw new Error('LEEGALITY_NO_SIGNED_FILE');
        return Buffer.from(json.data.file, 'base64');
      },
      { adapter: this.name, operation: 'fetchSigned', sink: this.sink, timeoutMs: 25_000 },
    );
  }
}
