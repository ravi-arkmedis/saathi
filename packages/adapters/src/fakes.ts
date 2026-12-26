import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AdapterRegistry,
  ESignAdapter,
  ESignStartRequest,
  ESignStartResult,
  EmailAdapter,
  EmailMessage,
  IfscInfo,
  IfscLookupAdapter,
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

// ---------------------------------------------------------------------------
// Deterministic Fake Adapters (SPEC Section 7)
// ---------------------------------------------------------------------------

/**
 * Deterministic by last digit of accountNumber (SPEC Section 7):
 * - ends with '0' -> invalid
 * - ends with '9' -> holderName "SUNEEL KUMAR YADAV"
 * - else -> expectedName?.toUpperCase() || "SUNIL YADAV"
 */
export class FakePennyDropAdapter implements PennyDropAdapter {
  readonly name = 'fake-pennydrop';

  async verify(req: PennyDropRequest): Promise<PennyDropResult> {
    const clean = req.accountNumber.replace(/\D/g, '');
    const lastChar = clean.slice(-1);
    const ref = `FAKE_PD_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    if (lastChar === '0' || clean.length < 9) {
      return { status: 'invalid', ref };
    }
    if (lastChar === '9') {
      return { status: 'success', holderName: 'SUNEEL KUMAR YADAV', ref };
    }
    if (lastChar === '8') {
      return { status: 'success', holderName: 'RAJESH KUMAR SHARMA', ref };
    }
    return {
      status: 'success',
      holderName: (req.expectedName ?? 'SUNIL YADAV').toUpperCase(),
      ref,
    };
  }
}

const SAMPLE_IFSC_DIRECTORY: Record<string, IfscInfo> = {
  SBIN0007312: {
    ifsc: 'SBIN0007312',
    bank: 'State Bank of India',
    branch: 'Chakan MIDC',
    city: 'Pune',
    state: 'Maharashtra',
  },
  SBIN0000300: {
    ifsc: 'SBIN0000300',
    bank: 'State Bank of India',
    branch: 'Mumbai Main',
    city: 'Mumbai',
    state: 'Maharashtra',
  },
  HDFC0001234: {
    ifsc: 'HDFC0001234',
    bank: 'HDFC Bank',
    branch: 'Chakan',
    city: 'Pune',
    state: 'Maharashtra',
  },
  ICIC0000021: {
    ifsc: 'ICIC0000021',
    bank: 'ICICI Bank',
    branch: 'Tiruppur',
    city: 'Tiruppur',
    state: 'Tamil Nadu',
  },
  BARB0CHAKAN: {
    ifsc: 'BARB0CHAKAN',
    bank: 'Bank of Baroda',
    branch: 'Chakan',
    city: 'Pune',
    state: 'Maharashtra',
  },
  KKBK0000721: {
    ifsc: 'KKBK0000721',
    bank: 'Kotak Mahindra Bank',
    branch: 'Bhiwandi',
    city: 'Thane',
    state: 'Maharashtra',
  },
};

export class FakeIfscLookupAdapter implements IfscLookupAdapter {
  readonly name = 'fake-ifsc';

  async lookup(ifsc: string): Promise<IfscInfo | null> {
    const code = ifsc.trim().toUpperCase();
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(code)) return null;
    if (SAMPLE_IFSC_DIRECTORY[code]) return SAMPLE_IFSC_DIRECTORY[code]!;
    return {
      ifsc: code,
      bank: `${code.slice(0, 4)} Bank`,
      branch: `Branch ${code.slice(5)}`,
    };
  }
}

export class FakeOcrAdapter implements OcrAdapter {
  readonly name = 'fake-ocr';

  async readPan(_image: Buffer, filenameHint = ''): Promise<PanOcrResult> {
    if (/blurry|unreadable/i.test(filenameHint)) {
      return { readable: false, confidence: 0.22 };
    }
    return {
      readable: true,
      name: 'SUNIL YADAV',
      pan: 'ABXPY4471K',
      dob: '12-03-1998',
      confidence: 0.96,
    };
  }

  async readMarksheet(_image: Buffer, filenameHint = ''): Promise<MarksheetOcrResult> {
    if (/blurry|unreadable/i.test(filenameHint)) {
      return { readable: false, confidence: 0.18 };
    }
    return {
      readable: true,
      board: 'UP Board',
      name: 'SUNIL YADAV',
      confidence: 0.93,
    };
  }
}

const STEP_TRANSCRIPTS: Record<string, string> = {
  'doc:marksheet_year_pct': '2014, 58 percent',
  'q:father_name': 'Ramnath Yadav',
  'q:nominee_details': 'Savita Devi, 15-05-2000',
  'q:family': 'Savita Devi wife 15-05-2000',
};

export class FakeSpeechToTextAdapter implements SpeechToTextAdapter {
  readonly name = 'fake-stt';

  async transcribe(_audio: Buffer, _lang: string, stepHint?: string): Promise<SttResult> {
    return {
      text: (stepHint && STEP_TRANSCRIPTS[stepHint]) ?? 'Ramnath Yadav',
      confidence: 0.94,
    };
  }
}

export class FakeESignAdapter implements ESignAdapter {
  readonly name = 'fake-esign';
  private readonly store = new Map<string, Buffer>();

  async start(req: ESignStartRequest): Promise<ESignStartResult> {
    const txnId = `fake_esign_${crypto.randomBytes(6).toString('hex')}`;
    this.store.set(txnId, req.pdf);
    return {
      txnId,
      redirectUrl: `${req.callbackUrl}?txnId=${txnId}&status=signed`,
    };
  }

  async fetchSigned(txnId: string): Promise<Buffer> {
    const pdf = this.store.get(txnId);
    if (!pdf) throw new Error(`Fake eSign txn ${txnId} not found`);
    return pdf;
  }
}

export class FakeSheetsAdapter implements SheetsAdapter {
  readonly name = 'fake-sheets';
  readonly tabs = new Map<string, { columns: string[]; rows: Array<Record<string, string | number>> }>();

  private tabKey(sheetId: string, tabName: string): string {
    return `${sheetId}::${tabName}`;
  }

  async ensureTab(sheetId: string, tabName: string, columns: string[]): Promise<void> {
    const k = this.tabKey(sheetId, tabName);
    if (!this.tabs.has(k)) {
      this.tabs.set(k, { columns: [...columns], rows: [] });
    }
  }

  async appendRow(sheetId: string, tabName: string, row: Record<string, string | number>): Promise<void> {
    const k = this.tabKey(sheetId, tabName);
    const tab = this.tabs.get(k) ?? { columns: Object.keys(row), rows: [] };
    tab.rows.push({ ...row });
    this.tabs.set(k, tab);
  }

  async updateRowByKey(
    sheetId: string,
    tabName: string,
    keyColumn: string,
    keyValue: string,
    patch: Record<string, string | number>,
  ): Promise<boolean> {
    const tab = this.tabs.get(this.tabKey(sheetId, tabName));
    if (!tab) return false;
    const row = tab.rows.find((r) => String(r[keyColumn] ?? '') === keyValue);
    if (!row) return false;
    Object.assign(row, patch);
    return true;
  }
}

export interface DevMailboxItem {
  id: string;
  kind: 'email' | 'sms';
  to: string[];
  subject?: string;
  body: string;
  createdAt: string;
}

export class FakeEmailAdapter implements EmailAdapter {
  readonly name = 'fake-email';
  readonly sent: DevMailboxItem[] = [];
  private readonly mailDir: string;

  constructor(mailDir = path.resolve(process.cwd(), 'tmp/mail')) {
    this.mailDir = mailDir;
  }

  async send(msg: EmailMessage): Promise<{ messageId: string }> {
    const id = `mail_${crypto.randomBytes(6).toString('hex')}`;
    const item: DevMailboxItem = {
      id,
      kind: 'email',
      to: msg.to,
      subject: msg.subject,
      body: msg.html,
      createdAt: new Date().toISOString(),
    };
    this.sent.unshift(item);

    try {
      await fs.mkdir(this.mailDir, { recursive: true });
      const eml = `To: ${msg.to.join(', ')}\nSubject: ${msg.subject}\nDate: ${item.createdAt}\nContent-Type: text/html; charset=utf-8\n\n${msg.html}\n`;
      await fs.writeFile(path.join(this.mailDir, `${id}.eml`), eml, 'utf8');
    } catch {
      // Non-fatal in read-only test contexts
    }

    return { messageId: id };
  }
}

export class FakeSmsAdapter implements SmsAdapter {
  readonly name = 'fake-sms';
  readonly sent: DevMailboxItem[] = [];

  async sendOtp(phone: string, code: string, purpose = 'otp'): Promise<{ messageId: string }> {
    const id = `sms_${crypto.randomBytes(6).toString('hex')}`;
    this.sent.unshift({
      id,
      kind: 'sms',
      to: [phone],
      subject: `OTP (${purpose})`,
      body: `Saathi OTP (${purpose}): ${code}`,
      createdAt: new Date().toISOString(),
    });
    return { messageId: id };
  }
}

export class LocalStorageAdapter implements StorageAdapter {
  readonly name = 'local-storage';
  private readonly baseDir: string;

  constructor(baseDir = process.env.STORAGE_LOCAL_DIR ?? path.resolve(process.cwd(), 'tmp/storage')) {
    this.baseDir = path.resolve(baseDir);
  }

  private resolveSafe(key: string): string {
    const clean = key.replace(/^\/+/, '').replace(/\.\.+/g, '');
    return path.join(this.baseDir, clean);
  }

  async put(key: string, body: Buffer): Promise<void> {
    const target = this.resolveSafe(key);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, body);
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      return await fs.readFile(this.resolveSafe(key));
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await fs.unlink(this.resolveSafe(key));
    } catch {
      // Already deleted
    }
  }

  async signedUrl(key: string, ttlSeconds = 300): Promise<string> {
    return `/dev/storage/${encodeURIComponent(key)}?expiresIn=${ttlSeconds}`;
  }
}

/**
 * Factory building the AdapterRegistry from env configuration (SPEC Section 7 & 19.1).
 * Defaults to deterministic fakes so the full product runs and tests offline.
 */
export function createAdaptersFromEnv(env: NodeJS.ProcessEnv = process.env): AdapterRegistry {
  // Real vendor adapters will be plugged in here by provider name (cashfree/setu/ses/s3)
  // as Vishal finalises vendor selection (SPEC Section 21.2).
  void env;
  return {
    pennyDrop: new FakePennyDropAdapter(),
    ifscLookup: new FakeIfscLookupAdapter(),
    ocr: new FakeOcrAdapter(),
    stt: new FakeSpeechToTextAdapter(),
    esign: new FakeESignAdapter(),
    sheets: new FakeSheetsAdapter(),
    email: new FakeEmailAdapter(),
    sms: new FakeSmsAdapter(),
    storage: new LocalStorageAdapter(env.STORAGE_LOCAL_DIR),
  };
}
