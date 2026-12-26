import crypto from 'node:crypto';
import zlib from 'node:zlib';
import {
  FakeEmailAdapter,
  FakeSheetsAdapter,
  FakeSmsAdapter,
  createAdaptersFromEnv,
} from '@saathi/adapters';
import { encryptColumn, generateTotpCode } from '@saathi/core';
import { PrismaClient } from '@saathi/db';
import QRCode from 'qrcode';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';

const OWNER_URL =
  process.env.DATABASE_TEST_URL ??
  'postgresql://saathi:saathi_dev@localhost:5432/saathi_test?schema=public';
const APP_URL =
  process.env.DATABASE_TEST_APP_URL ??
  'postgresql://saathi_app:saathi_app_dev@localhost:5432/saathi_test?schema=public';

const AG = '0194bbbb-0001-7000-8000-000000000001';
const COMP = '0194bbbb-0002-7000-8000-000000000001';
const CLI1 = '0194bbbb-0003-7000-8000-000000000001';
const CLI2 = '0194bbbb-0003-7000-8000-000000000002';
const WANUM = '0194bbbb-0004-7000-8000-000000000001';
const U_ADMIN = '0194bbbb-0005-7000-8000-000000000001';
const U_HR = '0194bbbb-0005-7000-8000-000000000002';
const U_APP1 = '0194bbbb-0005-7000-8000-000000000003';
const U_APP2 = '0194bbbb-0005-7000-8000-000000000004';
const U_PAY = '0194bbbb-0005-7000-8000-000000000005';
const U_REC = '0194bbbb-0005-7000-8000-000000000006';
const U_CHR1 = '0194bbbb-0005-7000-8000-000000000007';
const TPL_OTP = '0194bbbb-0006-7000-8000-000000000001';
const TPL_SIGN = '0194bbbb-0006-7000-8000-000000000002';
const RC_ID = '0194bbbb-0007-7000-8000-000000000001';
const TOTP = 'JBSWY3DPEHPK3PXP';

function makeSignedAadhaarQrPng(privateKeyPem: string, name: string, last4: string): Promise<Buffer> {
  const delim = Buffer.from([0xff]);
  const tokens = [
    'V3',
    '3',
    `${last4}20260104090512000`,
    name,
    '12-03-1998',
    'M',
    'S/O Ramnath Yadav',
    'Deoria',
    'Main Road',
    '42',
    'Barhaj',
    '274601',
    'Barhaj',
    'Uttar Pradesh',
    'Station Road',
    'Barhaj',
    'Barhaj',
  ];
  const parts: Buffer[] = [];
  for (const t of tokens) {
    parts.push(Buffer.from(t, 'latin1'), delim);
  }
  const signedBody = Buffer.concat([...parts, crypto.randomBytes(80), crypto.randomBytes(64)]);
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signedBody);
  signer.end();
  const sig = signer.sign(privateKeyPem);
  const compressed = zlib.deflateSync(Buffer.concat([signedBody, sig]), { level: 9 });
  const dec = BigInt('0x' + compressed.toString('hex')).toString(10);
  return QRCode.toBuffer(dec, { errorCorrectionLevel: 'L', margin: 4, width: 760 });
}

describe('Saathi Milestones 2–5 End-to-End Integration Suite', () => {
  const ownerPrisma = new PrismaClient({ datasources: { db: { url: OWNER_URL } } });
  const appPrisma = new PrismaClient({ datasources: { db: { url: APP_URL } } });
  const adapters = createAdaptersFromEnv();
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let simulator: Awaited<ReturnType<typeof buildApp>>['simulator'];
  let uidaiPubPem = '';
  let uidaiPrivPem = '';

  async function cleanup() {
    await ownerPrisma.signingLink.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.formAcceptance.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.approval.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.reviewCase.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.consentRecord.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.documentItem.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.bankDetails.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.personalDetails.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.onboardingRecord.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.conversation.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.workerAgencyLink.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.messageLog.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.processedWebhookMessage.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.clientNotificationEmail.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.clientFormRule.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.clientDocumentRule.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.formTemplate.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.recruiterClient.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.client.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.company.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.whatsAppNumber.deleteMany({ where: { id: WANUM } });
    await ownerPrisma.session.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.otpChallenge.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.auditLog.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.user.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.agency.deleteMany({ where: { id: AG } });
  }

  async function loginAs(mobile: string, needsTotp: boolean): Promise<string> {
    const reqRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/otp/request',
      payload: { mobile },
    });
    expect(reqRes.statusCode).toBe(200);
    const sms = adapters.sms as FakeSmsAdapter;
    const msg = sms.sent.find((m) => m.to.includes(mobile));
    const otp = msg?.body.match(/(\d{6})/)?.[1];
    expect(otp).toBeTruthy();

    const verRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/otp/verify',
      payload: { mobile, code: otp },
    });
    expect(verRes.statusCode).toBe(200);
    const cookie = (verRes.headers['set-cookie'] as string).split(';')[0]!;

    if (needsTotp) {
      const totpRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/totp/verify',
        headers: { cookie },
        payload: { code: generateTotpCode(TOTP) },
      });
      expect(totpRes.statusCode).toBe(200);
    }
    return cookie;
  }

  beforeAll(async () => {
    const pair = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    uidaiPubPem = pair.publicKey;
    uidaiPrivPem = pair.privateKey;

    await cleanup();

    await ownerPrisma.agency.create({
      data: { id: AG, name: 'OM M2M5', legalName: 'OM M2M5 Pvt Ltd', consentEntityName: 'OM M2M5' },
    });
    await ownerPrisma.whatsAppNumber.create({
      data: {
        id: WANUM,
        agencyId: AG,
        mode: 'own',
        wabaId: 'waba_m2m5',
        phoneNumberId: 'sim_phone_m2m5',
        displayNumber: '+91 92222 10000',
        displayName: 'OM M2M5 · Workforce',
        accessToken: encryptColumn('sim-token'),
      },
    });
    await ownerPrisma.company.create({ data: { id: COMP, agencyId: AG, name: 'OM Staffing' } });
    await ownerPrisma.user.createMany({
      data: [
        { id: U_ADMIN, agencyId: AG, name: 'Admin M2', mobile: '+919222200001', roles: ['admin'], mfaEnabled: true, totpSecret: encryptColumn(TOTP) },
        { id: U_HR, agencyId: AG, name: 'HR M2', mobile: '+919222200002', roles: ['hr'], mfaEnabled: false },
        { id: U_APP1, agencyId: AG, name: 'Ravi Singh', mobile: '+919222200003', roles: ['approver'], mfaEnabled: true, totpSecret: encryptColumn(TOTP) },
        { id: U_APP2, agencyId: AG, name: 'Anita Sharma', mobile: '+919222200004', roles: ['approver'], mfaEnabled: true, totpSecret: encryptColumn(TOTP) },
        { id: U_PAY, agencyId: AG, name: 'Neha Gupta', mobile: '+919222200005', email: 'payroll@m2m5.example', roles: ['payroll'], mfaEnabled: true, totpSecret: encryptColumn(TOTP) },
        { id: U_REC, agencyId: AG, name: 'Manoj Sharma', mobile: '+919222200006', roles: ['recruiter'], clientScope: [CLI1], mfaEnabled: false },
        { id: U_CHR1, agencyId: AG, name: 'Kavya Rao', mobile: '+919222200007', email: 'kavya@apex.example', roles: ['client_hr'], clientScope: [CLI1], clientId: CLI1, mfaEnabled: false },
      ],
    });
    await ownerPrisma.client.createMany({
      data: [
        {
          id: CLI1,
          agencyId: AG,
          companyId: COMP,
          name: 'Apex Auto Parts',
          location: 'Chakan',
          codePrefix: 'APX',
          nextCodeNumber: 1,
          payslipDay: 7,
          clientHrEmails: ['hr@apex.example'],
          payrollHeadUserId: U_PAY,
          approverStep1UserId: U_APP1,
          approverStep2UserId: U_APP2,
          googleSheetEnabled: true,
          salaryStructureEnabled: true,
          sheetTabName: 'APX Apex Auto Parts',
          reportingInfo: { gate: 'Gate 2', time: '08:30 AM', supervisor: 'Rajesh' },
        },
        {
          id: CLI2,
          agencyId: AG,
          companyId: COMP,
          name: 'Kaveri Textiles',
          location: 'Tiruppur',
          codePrefix: 'KAV',
          nextCodeNumber: 1,
          payslipDay: 5,
          clientHrEmails: ['hr@kaveri.example'],
          payrollHeadUserId: U_PAY,
          approverStep1UserId: U_APP1,
          approverStep2UserId: U_APP2,
          googleSheetEnabled: false,
          salaryStructureEnabled: false,
          sheetTabName: 'KAV Kaveri Textiles',
          reportingInfo: {},
        },
      ],
    });
    await ownerPrisma.clientDocumentRule.createMany({
      data: [
        { id: '0194bbbb-0008-7000-8000-000000000001', agencyId: AG, clientId: CLI1, docType: 'aadhaar', required: true, order: 1 },
        { id: '0194bbbb-0008-7000-8000-000000000002', agencyId: AG, clientId: CLI1, docType: 'pan', required: true, order: 2 },
        { id: '0194bbbb-0008-7000-8000-000000000003', agencyId: AG, clientId: CLI1, docType: 'marksheet_10', required: true, order: 3 },
        { id: '0194bbbb-0008-7000-8000-000000000004', agencyId: AG, clientId: CLI1, docType: 'bank', required: true, order: 4 },
      ],
    });
    await ownerPrisma.formTemplate.createMany({
      data: [
        { id: TPL_OTP, agencyId: AG, name: 'Appointment Letter', version: 1, files: {}, mergeFields: ['name'] },
        { id: TPL_SIGN, agencyId: AG, name: 'PF Form 11', version: 1, files: {}, mergeFields: ['name'] },
      ],
    });
    await ownerPrisma.clientFormRule.createMany({
      data: [
        { id: '0194bbbb-0009-7000-8000-000000000001', agencyId: AG, clientId: CLI1, formTemplateId: TPL_OTP, consentMethod: 'otp', order: 1 },
        { id: '0194bbbb-0009-7000-8000-000000000002', agencyId: AG, clientId: CLI1, formTemplateId: TPL_SIGN, consentMethod: 'drawn_signature', order: 2 },
      ],
    });
    await ownerPrisma.recruiterClient.create({
      data: { id: RC_ID, agencyId: AG, recruiterId: U_REC, clientId: CLI1, shortCode: 'MS', qrToken: 'qr_apx_ms' },
    });

    const built = await buildApp({
      prisma: appPrisma,
      adapters,
      env: { ...process.env, UIDAI_CERT_PEM: uidaiPubPem, SIGN_BASE_URL: 'https://sign.saathi.example' },
      logger: false,
    });
    app = built.app;
    simulator = built.simulator;
  });

  afterAll(async () => {
    await app.close();
    await cleanup();
    await appPrisma.$disconnect();
    await ownerPrisma.$disconnect();
  });

  it('Milestone 2 Setup: enforces distinct approvers, doc rules, and generates A5 QR poster PDF', async () => {
    const adminCookie = await loginAs('+919222200001', true);

    // Same user for step 1 & step 2 rejected
    const badApprovers = await app.inject({
      method: 'PATCH',
      url: `/api/v1/clients/${CLI1}`,
      headers: { cookie: adminCookie },
      payload: { approverStep1UserId: U_APP1, approverStep2UserId: U_APP1 },
    });
    expect(badApprovers.statusCode).toBe(400);
    expect(badApprovers.json().error.code).toBe('SAME_APPROVER');

    // Document rules require 2–4 docs and Aadhaar first
    const badDocs = await app.inject({
      method: 'PUT',
      url: `/api/v1/clients/${CLI1}/document-rules`,
      headers: { cookie: adminCookie },
      payload: { rules: [{ docType: 'aadhaar', required: true, order: 1 }] },
    });
    expect(badDocs.statusCode).toBe(400);

    // A5 QR Poster PDF generated cleanly
    const posterRes = await app.inject({
      method: 'GET',
      url: `/api/v1/recruiter-clients/${RC_ID}/poster.pdf`,
      headers: { cookie: adminCookie },
    });
    expect(posterRes.statusCode).toBe(200);
    expect(posterRes.headers['content-type']).toContain('application/pdf');
    expect(posterRes.rawPayload.subarray(0, 5).toString('utf8')).toBe('%PDF-');
  });

  it('Full E2 -> E3 -> E4 -> Confirmation -> Client HR -> Excel Export end-to-end lifecycle', async () => {
    const workerPhone = '+919222244471';
    const sendWa = (payload: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/dev/simulator/inbound',
        payload: { phoneNumberId: 'sim_phone_m2m5', fromPhone: workerPhone, ...payload },
      });

    // 1. Recruiter assisted joining (S06 -> S08)
    const recCookie = await loginAs('+919222200006', false);
    const addRes = await app.inject({
      method: 'POST',
      url: '/api/v1/recruiter/workers',
      headers: { cookie: recCookie },
      payload: { clientId: CLI1, phone: workerPhone, name: 'Sunil Yadav', language: 'hi' },
    });
    expect(addRes.statusCode).toBe(201);
    const recordId = addRes.json().recordId as string;

    // Waiting screen shows waiting
    const wait1 = await app.inject({
      method: 'GET',
      url: `/api/v1/recruiter/records/${recordId}/otp-status`,
      headers: { cookie: recCookie },
    });
    expect(wait1.json().otpState).toBe('waiting');

    // Extract assist_otp code from simulator thread
    const thread0 = simulator.getThread('sim_phone_m2m5', workerPhone);
    const assistText = thread0[thread0.length - 1]?.outbound?.kind === 'template'
      ? thread0[thread0.length - 1]!.outbound!.renderedText ?? ''
      : '';
    const assistOtp = assistText.match(/(\d{3}\s?\d{3})/)?.[1]?.replace(/\s+/g, '');
    expect(assistOtp).toMatch(/^\d{6}$/);

    // Worker replies with assist OTP -> matched!
    let wa = await sendWa({ kind: 'text', text: assistOtp });
    expect(wa.json().step).toBe('choose_language');

    const wait2 = await app.inject({
      method: 'GET',
      url: `/api/v1/recruiter/records/${recordId}/otp-status`,
      headers: { cookie: recCookie },
    });
    expect(wait2.json().otpState).toBe('matched');

    // 2. Language -> Mode -> Confirm Client -> Consent
    wa = await sendWa({ kind: 'list_reply', id: 'lang:hi', title: 'हिंदी' });
    wa = await sendWa({ kind: 'button_reply', id: 'mode:voice', title: '🎤 बोलकर' });
    wa = await sendWa({ kind: 'button_reply', id: 'client:yes', title: 'हाँ, सही है' });
    wa = await sendWa({ kind: 'button_reply', id: 'consent:agree', title: 'सहमत हूँ' });
    expect(wa.json().step).toBe('doc:aadhaar_photo');

    // 3. Real RSA-signed Aadhaar QR image decoded in memory -> confirm
    const qrPng = await makeSignedAadhaarQrPng(uidaiPrivPem, 'Sunil Yadav', '4471');
    wa = await sendWa({ kind: 'image', mimeType: 'image/png', base64Data: qrPng.toString('base64') });
    expect(wa.json().step).toBe('doc:aadhaar_confirm');
    wa = await sendWa({ kind: 'button_reply', id: 'aadhaar:ok', title: '✓ हाँ, सही है' });
    expect(wa.json().step).toBe('doc:pan_photo');

    // 4. PAN -> Marksheet + year/% -> Missing fields + ESIC IP -> Bank ₹1 check
    wa = await sendWa({ kind: 'image', mimeType: 'image/jpeg', base64Data: Buffer.from('pan').toString('base64') });
    expect(wa.json().step).toBe('doc:pan_confirm');
    wa = await sendWa({ kind: 'button_reply', id: 'pan:ok', title: '✓ हाँ, सही है' });
    expect(wa.json().step).toBe('doc:marksheet_photo');

    wa = await sendWa({ kind: 'image', mimeType: 'image/jpeg', base64Data: Buffer.from('ms').toString('base64') });
    expect(wa.json().step).toBe('doc:marksheet_year_pct');
    wa = await sendWa({ kind: 'text', text: '2014, 58%' });
    expect(wa.json().step).toBe('doc:marksheet_confirm');
    wa = await sendWa({ kind: 'button_reply', id: 'ms:ok', title: '✓ हाँ, सही है' });

    wa = await sendWa({ kind: 'text', text: 'Ramnath Yadav' });
    wa = await sendWa({ kind: 'button_reply', id: 'father:ok', title: '✓ हाँ, सही है' });
    wa = await sendWa({ kind: 'button_reply', id: 'nom:spouse', title: 'पत्नी' });
    wa = await sendWa({ kind: 'text', text: 'Savita Devi, 15-05-2000' });
    wa = await sendWa({ kind: 'button_reply', id: 'fam:none', title: 'कोई नहीं' });
    wa = await sendWa({ kind: 'button_reply', id: 'esic:yes', title: 'हाँ, है' });
    wa = await sendWa({ kind: 'text', text: '3109876543' });
    expect(wa.json().step).toBe('bank:details');

    // Bank details + penny-drop pass -> sends Form 1 (OTP)
    wa = await sendWa({ kind: 'text', text: '381920456112 SBIN0007312 Sunil Yadav' });
    expect(wa.json().step).toBe('form:otp_accept');

    // 5. Form 1 OTP acceptance -> Form 2 Drawn Signature Link
    const threadForms = simulator.getThread('sim_phone_m2m5', workerPhone);
    const lastFormBody = threadForms[threadForms.length - 1]?.outbound?.kind === 'text'
      ? threadForms[threadForms.length - 1]!.outbound!.body
      : '';
    const formOtp = lastFormBody.match(/(\d{3}\s\d{3})/)?.[1]?.replace(/\s+/g, '');
    expect(formOtp).toMatch(/^\d{6}$/);

    wa = await sendWa({ kind: 'text', text: formOtp });
    expect(wa.json().step).toBe('form:drawn_sign');

    // Extract single-use signing token from link and submit drawn signature (>= 20 points)
    const threadSign = simulator.getThread('sim_phone_m2m5', workerPhone);
    const signBody = threadSign[threadSign.length - 1]?.outbound?.kind === 'text'
      ? threadSign[threadSign.length - 1]!.outbound!.body
      : '';
    const signToken = signBody.match(/\/s\/([A-Za-z0-9_-]+)/)?.[1];
    expect(signToken).toBeTruthy();

    const signMeta = await app.inject({ method: 'GET', url: `/api/v1/sign/${signToken}` });
    expect(signMeta.statusCode).toBe(200);
    expect(signMeta.json().formName).toBe('PF Form 11');

    // Reject < 20 points
    const badSign = await app.inject({
      method: 'POST',
      url: `/api/v1/sign/${signToken}`,
      payload: { signaturePng: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', accepted: true, pointCount: 5 },
    });
    expect(badSign.statusCode).toBe(400);

    const okSign = await app.inject({
      method: 'POST',
      url: `/api/v1/sign/${signToken}`,
      payload: { signaturePng: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', accepted: true, pointCount: 35 },
    });
    expect(okSign.statusCode).toBe(200);
    expect(okSign.json().allAccepted).toBe(true);

    // 6. Two-Step Approvals (S20): Step 1 Ravi -> Step 1 user blocked on Step 2 -> Step 2 Anita
    const app1Cookie = await loginAs('+919222200003', true);
    const app2Cookie = await loginAs('+919222200004', true);

    const step1Res = await app.inject({
      method: 'POST',
      url: `/api/v1/records/${recordId}/approve`,
      headers: { cookie: app1Cookie },
      payload: { step: 1 },
    });
    expect(step1Res.statusCode).toBe(200);
    expect(step1Res.json().status).toBe('awaiting_approval_2');

    // Ravi cannot approve Step 2
    const sameUserStep2 = await app.inject({
      method: 'POST',
      url: `/api/v1/records/${recordId}/approve`,
      headers: { cookie: app1Cookie },
      payload: { step: 2 },
    });
    expect(sameUserStep2.statusCode).toBe(403);

    const step2Res = await app.inject({
      method: 'POST',
      url: `/api/v1/records/${recordId}/approve`,
      headers: { cookie: app2Cookie },
      payload: { step: 2 },
    });
    expect(step2Res.statusCode).toBe(200);
    expect(step2Res.json().status).toBe('awaiting_worker_confirmation');

    // 7. Worker taps "All correct" on Summary -> Confirmed! Employee code APX-0001, Email, Sheet!
    wa = await sendWa({ kind: 'button_reply', id: 'summary:confirm', title: '✓ सब सही है' });
    expect(wa.json().step).toBe('onboarded');

    // Check confirmation email sent (no Aadhaar full number) & Google Sheet row appended
    const mailAdapter = adapters.email as FakeEmailAdapter;
    const confEmail = mailAdapter.sent.find((e) => e.subject?.includes('APX-0001'));
    expect(confEmail).toBeTruthy();
    expect(confEmail?.to).toContain('hr@apex.example');
    expect(confEmail?.to).toContain('payroll@m2m5.example');

    const sheetsAdapter = adapters.sheets as FakeSheetsAdapter;
    const sheetTab = sheetsAdapter.tabs.get(`${COMP}::APX Apex Auto Parts`);
    expect(sheetTab?.rows.some((r) => r['Employee code'] === 'APX-0001')).toBe(true);

    // 8. Recruiter My Recruits + Position/Salary update (S25)
    const recruitsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/recruiter/recruits',
      headers: { cookie: recCookie },
    });
    expect(recruitsRes.statusCode).toBe(200);
    expect(recruitsRes.json().counters.confirmed).toBe(1);
    expect(recruitsRes.json().items[0].panMasked).toBeUndefined(); // No sensitive PII

    const posRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/recruiter/records/${recordId}`,
      headers: { cookie: recCookie },
      payload: { position: 'Assembly Operator', monthlySalary: 17500 },
    });
    expect(posRes.statusCode).toBe(200);

    // 9. Client HR Portal (C01–C05): own client only, UAN/ESIC entry, Excel download!
    const chrCookie = await loginAs('+919222200007', false);
    const cwList = await app.inject({
      method: 'GET',
      url: '/api/v1/client/workers',
      headers: { cookie: chrCookie },
    });
    expect(cwList.statusCode).toBe(200);
    expect(cwList.json().items).toHaveLength(1);
    expect(cwList.json().items[0].employeeCode).toBe('APX-0001');

    const uanBad = await app.inject({
      method: 'PATCH',
      url: `/api/v1/client/workers/${recordId}`,
      headers: { cookie: chrCookie },
      payload: { uan: '12345' },
    });
    expect(uanBad.statusCode).toBe(400);

    const uanOk = await app.inject({
      method: 'PATCH',
      url: `/api/v1/client/workers/${recordId}`,
      headers: { cookie: chrCookie },
      payload: { uan: '101234567890', esicNumber: '3109876543' },
    });
    expect(uanOk.statusCode).toBe(200);
    expect(sheetTab?.rows[0]?.UAN).toBe('101234567890');

    const xlsxRes = await app.inject({
      method: 'GET',
      url: '/api/v1/client/exports/month.xlsx',
      headers: { cookie: chrCookie },
    });
    expect(xlsxRes.statusCode).toBe(200);
    expect(xlsxRes.headers['content-type']).toContain('spreadsheetml.sheet');
    // XLSX is a ZIP archive starting with 'PK'
    expect(xlsxRes.rawPayload.subarray(0, 2).toString('utf8')).toBe('PK');

    // Code prefix is now locked after APX-0001 was issued!
    const adminCookie = await loginAs('+919222200001', true);
    const lockedRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/clients/${CLI1}`,
      headers: { cookie: adminCookie },
      payload: { codePrefix: 'NEWP' },
    });
    expect(lockedRes.statusCode).toBe(400);
    expect(lockedRes.json().error.code).toBe('CODE_SERIES_LOCKED');
  });
});
