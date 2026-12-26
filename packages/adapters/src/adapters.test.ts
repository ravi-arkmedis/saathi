import { describe, expect, it } from 'vitest';
import { createAdaptersFromEnv, withAdapterRetry } from './index.js';
import type { IntegrationCallRecord } from './index.js';

describe('@saathi/adapters — Deterministic Fakes & Retry Wrapper (SPEC Section 7)', () => {
  const adapters = createAdaptersFromEnv();

  it('FakePennyDropAdapter behaves deterministically by last account digit', async () => {
    const invalid = await adapters.pennyDrop.verify({ accountNumber: '1234567890', ifsc: 'SBIN0007312' });
    expect(invalid.status).toBe('invalid');

    const variant = await adapters.pennyDrop.verify({ accountNumber: '1234567899', ifsc: 'SBIN0007312' });
    expect(variant.status).toBe('success');
    expect(variant.holderName).toBe('SUNEEL KUMAR YADAV');

    const ok = await adapters.pennyDrop.verify({
      accountNumber: '381920456112',
      ifsc: 'SBIN0007312',
      expectedName: 'Sunil Yadav',
    });
    expect(ok.status).toBe('success');
    expect(ok.holderName).toBe('SUNIL YADAV');
  });

  it('FakeIfscLookupAdapter resolves bundled SBI Chakan branch and rejects malformed IFSC', async () => {
    const info = await adapters.ifscLookup.lookup('SBIN0007312');
    expect(info?.bank).toBe('State Bank of India');
    expect(info?.branch).toBe('Chakan MIDC');
    expect(await adapters.ifscLookup.lookup('BADIFSC')).toBeNull();
  });

  it('FakeOcrAdapter handles readable and blurry PAN/marksheets', async () => {
    const ok = await adapters.ocr.readPan(Buffer.from('img'), 'pan_sunil.jpg');
    expect(ok.readable).toBe(true);
    expect(ok.pan).toBe('ABXPY4471K');

    const blurry = await adapters.ocr.readPan(Buffer.from('img'), 'blurry_pan.jpg');
    expect(blurry.readable).toBe(false);
  });

  it('withAdapterRetry retries transient errors and records IntegrationCall metrics', async () => {
    const log: IntegrationCallRecord[] = [];
    let attempts = 0;

    const val = await withAdapterRetry(
      async () => {
        attempts++;
        if (attempts < 3) throw new Error('TEMP_503');
        return 'ok';
      },
      { adapter: 'pennydrop', operation: 'verify', retries: 3, baseDelayMs: 5, sink: (r) => { log.push(r); } },
    );

    expect(val).toBe('ok');
    expect(attempts).toBe(3);
    expect(log).toHaveLength(3);
    expect(log[0]?.ok).toBe(false);
    expect(log[2]?.ok).toBe(true);
  });

  it('Real vendor adapters parse API responses and wire via createAdaptersFromEnv', async () => {
    const {
      CashfreePennyDropAdapter,
      SetuPennyDropAdapter,
      RazorpayIfscLookupAdapter,
      GoogleVisionOcrAdapter,
      GoogleSttAdapter,
      BhashiniSttAdapter,
      SendGridEmailAdapter,
      Msg91SmsAdapter,
      LeegalityESignAdapter,
      GoogleSheetsAdapter,
    } = await import('./index.js');
    const crypto = await import('node:crypto');

    const mockJson = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });

    const cf = new CashfreePennyDropAdapter({
      clientId: 'cid',
      clientSecret: 'csec',
      fetchFn: async () => mockJson({ account_status: 'VALID', name_at_bank: 'SUNIL YADAV', reference_id: 991 }),
    });
    expect((await cf.verify({ accountNumber: '1234567891', ifsc: 'SBIN0007312' })).holderName).toBe('SUNIL YADAV');

    const setu = new SetuPennyDropAdapter({
      clientId: 'cid',
      clientSecret: 'csec',
      productInstanceId: 'pid',
      fetchFn: async () => mockJson({ verification: 'success', traceId: 't1', data: { name: 'SUNIL YADAV' } }),
    });
    expect((await setu.verify({ accountNumber: '1234567891', ifsc: 'SBIN0007312' })).status).toBe('success');

    const ifsc = new RazorpayIfscLookupAdapter({
      fetchFn: async () => mockJson({ BANK: 'State Bank of India', BRANCH: 'Chakan MIDC', CITY: 'Pune' }),
    });
    expect((await ifsc.lookup('SBIN0007312'))?.branch).toBe('Chakan MIDC');

    const ocr = new GoogleVisionOcrAdapter({
      apiKey: 'k',
      fetchFn: async () =>
        mockJson({
          responses: [{ fullTextAnnotation: { text: 'INCOME TAX DEPARTMENT\nSUNIL YADAV\n14/06/1998\nABXPY4471K' } }],
        }),
    });
    const pan = await ocr.readPan(Buffer.from('img'));
    expect(pan.readable).toBe(true);
    expect(pan.pan).toBe('ABXPY4471K');

    const stt = new GoogleSttAdapter({
      apiKey: 'k',
      fetchFn: async () => mockJson({ results: [{ alternatives: [{ transcript: 'रामलाल यादव', confidence: 0.94 }] }] }),
    });
    expect((await stt.transcribe(Buffer.from('ogg'), 'hi')).text).toBe('रामलाल यादव');

    const bhashini = new BhashiniSttAdapter({
      inferenceUrl: 'https://dhruva-api.bhashini.gov.in/services/inference/pipeline',
      apiKey: 'k',
      fetchFn: async () => mockJson({ pipelineResponse: [{ output: [{ source: 'सविता देवी' }] }] }),
    });
    expect((await bhashini.transcribe(Buffer.from('ogg'), 'hi')).text).toBe('सविता देवी');

    const sg = new SendGridEmailAdapter({
      apiKey: 'sgk',
      from: 'ops@saathi.in',
      fetchFn: async () => new Response('', { status: 202, headers: { 'x-message-id': 'sg_123' } }),
    });
    expect((await sg.send({ to: ['hr@apex.in'], subject: 'Hi', html: '<p>OK</p>' })).messageId).toBe('sg_123');

    const sms = new Msg91SmsAdapter({
      authKey: 'ak',
      templateId: 'tid',
      fetchFn: async () => mockJson({ request_id: 'req_42' }),
    });
    expect((await sms.sendOtp('+919000011111', '123456')).messageId).toBe('req_42');

    const lg = new LeegalityESignAdapter({
      authToken: 'tok',
      profileId: 'prof',
      fetchFn: async (url) => {
        if (String(url).includes('/sign/request')) {
          return mockJson({ data: { documentId: 'doc_9', invitees: [{ signUrl: 'https://esign.example/sign/9' }] } });
        }
        return mockJson({ data: { file: Buffer.from('%PDF-SIGNED').toString('base64') } });
      },
    });
    const started = await lg.start({ pdf: Buffer.from('%PDF'), signerName: 'Sunil', callbackUrl: 'https://cb' });
    expect(started.txnId).toBe('doc_9');
    expect((await lg.fetchSigned('doc_9')).toString()).toBe('%PDF-SIGNED');

    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const gsheets = new GoogleSheetsAdapter({
      clientEmail: 'sa@saathi.iam.gserviceaccount.com',
      privateKeyPem: privateKey,
      fetchFn: async (url) => {
        const u = String(url);
        if (u.includes('oauth2.googleapis.com')) return mockJson({ access_token: 'tok_g', expires_in: 3600 });
        if (u.includes('fields=sheets.properties')) return mockJson({ sheets: [] });
        if (u.includes('1%3A1')) return mockJson({ values: [['Employee code', 'Name']] });
        return mockJson({ updatedCells: 2 });
      },
    });
    await gsheets.ensureTab('sheet_1', 'CLI01', ['Employee code', 'Name']);
    await gsheets.appendRow('sheet_1', 'CLI01', { 'Employee code': 'CLI01-0001', Name: 'Sunil' });

    const envBuilt = createAdaptersFromEnv({
      PENNYDROP_PROVIDER: 'cashfree',
      CASHFREE_CLIENT_ID: 'a',
      CASHFREE_CLIENT_SECRET: 'b',
      IFSC_PROVIDER: 'razorpay',
      OCR_PROVIDER: 'google_vision',
      GOOGLE_VISION_API_KEY: 'k',
      STT_PROVIDER: 'google_stt',
      GOOGLE_STT_API_KEY: 'k',
      ESIGN_PROVIDER: 'leegality',
      LEEGALITY_AUTH_TOKEN: 't',
      LEEGALITY_PROFILE_ID: 'p',
      EMAIL_PROVIDER: 'sendgrid',
      SENDGRID_API_KEY: 'k',
      EMAIL_FROM: 'a@b.in',
      SMS_PROVIDER: 'msg91',
      MSG91_AUTH_KEY: 'k',
      MSG91_OTP_TEMPLATE_ID: 't',
      STORAGE_PROVIDER: 's3',
      S3_BUCKET: 'saathi',
      S3_ACCESS_KEY_ID: 'ak',
      S3_SECRET_ACCESS_KEY: 'sk',
    });
    expect(envBuilt.pennyDrop.name).toBe('cashfree-pennydrop');
    expect(envBuilt.ifscLookup.name).toBe('razorpay-ifsc');
    expect(envBuilt.ocr.name).toBe('google-vision-ocr');
    expect(envBuilt.stt.name).toBe('google-stt');
    expect(envBuilt.esign.name).toBe('leegality-esign');
    expect(envBuilt.email.name).toBe('sendgrid-email');
    expect(envBuilt.sms.name).toBe('msg91-sms');
    expect(envBuilt.storage.name).toBe('s3-storage');
  });
});

