import type { AdapterRegistry, IntegrationCallSink } from './interfaces.js';
import {
  FakeEmailAdapter,
  FakeESignAdapter,
  FakeIfscLookupAdapter,
  FakeOcrAdapter,
  FakePennyDropAdapter,
  FakeSheetsAdapter,
  FakeSmsAdapter,
  FakeSpeechToTextAdapter,
  LocalStorageAdapter,
} from './fakes.js';
import {
  BhashiniSttAdapter,
  CashfreePennyDropAdapter,
  GoogleSheetsAdapter,
  GoogleSttAdapter,
  GoogleVisionOcrAdapter,
  LeegalityESignAdapter,
  Msg91SmsAdapter,
  RazorpayIfscLookupAdapter,
  S3StorageAdapter,
  SendGridEmailAdapter,
  SetuPennyDropAdapter,
  SmtpEmailAdapter,
} from './real.js';

/**
 * Env-driven AdapterRegistry factory (SPEC Section 7 & 19.1).
 * Defaults to deterministic fakes when *_PROVIDER is unset or 'fake'.
 * Setting *_PROVIDER=<vendor> activates the corresponding production adapter.
 */
export function createAdaptersFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  sink?: IntegrationCallSink,
): AdapterRegistry {
  // 1. PennyDrop
  const pdProvider = (env.PENNYDROP_PROVIDER ?? 'fake').toLowerCase();
  const pennyDrop =
    pdProvider === 'cashfree' && env.CASHFREE_CLIENT_ID && env.CASHFREE_CLIENT_SECRET
      ? new CashfreePennyDropAdapter({
          baseUrl: env.CASHFREE_BASE_URL,
          clientId: env.CASHFREE_CLIENT_ID,
          clientSecret: env.CASHFREE_CLIENT_SECRET,
          sink,
        })
      : pdProvider === 'setu' && env.SETU_CLIENT_ID && env.SETU_CLIENT_SECRET && env.SETU_PRODUCT_INSTANCE_ID
        ? new SetuPennyDropAdapter({
            baseUrl: env.SETU_BASE_URL,
            clientId: env.SETU_CLIENT_ID,
            clientSecret: env.SETU_CLIENT_SECRET,
            productInstanceId: env.SETU_PRODUCT_INSTANCE_ID,
            sink,
          })
        : new FakePennyDropAdapter();

  // 2. IFSC Lookup
  const ifscProvider = (env.IFSC_PROVIDER ?? 'fake').toLowerCase();
  const ifscLookup =
    ifscProvider === 'razorpay' ? new RazorpayIfscLookupAdapter({ sink }) : new FakeIfscLookupAdapter();

  // 3. OCR (PAN & Marksheets only — NEVER Aadhaar)
  const ocrProvider = (env.OCR_PROVIDER ?? 'fake').toLowerCase();
  const ocr =
    ocrProvider === 'google_vision' && env.GOOGLE_VISION_API_KEY
      ? new GoogleVisionOcrAdapter({ apiKey: env.GOOGLE_VISION_API_KEY, sink })
      : new FakeOcrAdapter();

  // 4. Speech-to-Text
  const sttProvider = (env.STT_PROVIDER ?? 'fake').toLowerCase();
  const stt =
    sttProvider === 'google_stt' && env.GOOGLE_STT_API_KEY
      ? new GoogleSttAdapter({ apiKey: env.GOOGLE_STT_API_KEY, sink })
      : sttProvider === 'bhashini' && env.BHASHINI_INFERENCE_URL && env.BHASHINI_API_KEY
        ? new BhashiniSttAdapter({
            inferenceUrl: env.BHASHINI_INFERENCE_URL,
            apiKey: env.BHASHINI_API_KEY,
            sink,
          })
        : new FakeSpeechToTextAdapter();

  // 5. eSign ESP (US-404)
  const esignProvider = (env.ESIGN_PROVIDER ?? 'fake').toLowerCase();
  const esign =
    esignProvider === 'leegality' && env.LEEGALITY_AUTH_TOKEN && env.LEEGALITY_PROFILE_ID
      ? new LeegalityESignAdapter({
          baseUrl: env.LEEGALITY_BASE_URL,
          authToken: env.LEEGALITY_AUTH_TOKEN,
          profileId: env.LEEGALITY_PROFILE_ID,
          sink,
        })
      : new FakeESignAdapter();

  // 6. Google Sheets
  const sheetsProvider = (env.SHEETS_PROVIDER ?? 'fake').toLowerCase();
  const sheets =
    sheetsProvider === 'google' && env.GOOGLE_SHEETS_CLIENT_EMAIL && env.GOOGLE_SHEETS_PRIVATE_KEY
      ? new GoogleSheetsAdapter({
          clientEmail: env.GOOGLE_SHEETS_CLIENT_EMAIL,
          privateKeyPem: env.GOOGLE_SHEETS_PRIVATE_KEY,
          sink,
        })
      : new FakeSheetsAdapter();

  // 7. Email
  const emailProvider = (env.EMAIL_PROVIDER ?? 'fake').toLowerCase();
  const email =
    emailProvider === 'smtp' && env.SMTP_HOST && env.EMAIL_FROM
      ? new SmtpEmailAdapter({
          host: env.SMTP_HOST,
          port: Number(env.SMTP_PORT ?? 587),
          secure: env.SMTP_SECURE === 'true',
          user: env.SMTP_USER,
          pass: env.SMTP_PASS,
          from: env.EMAIL_FROM,
          sink,
        })
      : emailProvider === 'sendgrid' && env.SENDGRID_API_KEY && env.EMAIL_FROM
        ? new SendGridEmailAdapter({
            apiKey: env.SENDGRID_API_KEY,
            from: env.EMAIL_FROM,
            sink,
          })
        : new FakeEmailAdapter();

  // 8. SMS
  const smsProvider = (env.SMS_PROVIDER ?? 'fake').toLowerCase();
  const sms =
    smsProvider === 'msg91' && env.MSG91_AUTH_KEY && env.MSG91_OTP_TEMPLATE_ID
      ? new Msg91SmsAdapter({
          authKey: env.MSG91_AUTH_KEY,
          templateId: env.MSG91_OTP_TEMPLATE_ID,
          sink,
        })
      : new FakeSmsAdapter();

  // 9. Object Storage (Utho S3-compatible / AWS S3)
  const storageProvider = (env.STORAGE_PROVIDER ?? 'local').toLowerCase();
  const storage =
    storageProvider === 's3' && env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
      ? new S3StorageAdapter({
          bucket: env.S3_BUCKET,
          endpoint: env.S3_ENDPOINT,
          region: env.S3_REGION ?? 'ap-south-1',
          accessKeyId: env.S3_ACCESS_KEY_ID,
          secretAccessKey: env.S3_SECRET_ACCESS_KEY,
          sink,
        })
      : new LocalStorageAdapter(env.STORAGE_LOCAL_DIR);

  return { pennyDrop, ifscLookup, ocr, stt, esign, sheets, email, sms, storage };
}
