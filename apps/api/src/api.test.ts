import { FakeSmsAdapter, createAdaptersFromEnv } from '@saathi/adapters';
import { encryptColumn, generateTotpCode } from '@saathi/core';
import { PrismaClient } from '@saathi/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';

const OWNER_URL =
  process.env.DATABASE_TEST_URL ??
  'postgresql://saathi:saathi_dev@localhost:5432/saathi_test?schema=public';
const APP_URL =
  process.env.DATABASE_TEST_APP_URL ??
  'postgresql://saathi_app:saathi_app_dev@localhost:5432/saathi_test?schema=public';

const TEST_AGENCY = '0194aaaa-0001-7000-8000-000000000001';
const TEST_COMPANY = '0194aaaa-0002-7000-8000-000000000001';
const TEST_CLIENT = '0194aaaa-0003-7000-8000-000000000001';
const TEST_WANUM = '0194aaaa-0004-7000-8000-000000000001';
const TEST_ADMIN = '0194aaaa-0005-7000-8000-000000000001';
const TEST_HR = '0194aaaa-0005-7000-8000-000000000002';
const TEST_REC = '0194aaaa-0005-7000-8000-000000000003';
const TEST_PLAT = '0194aaaa-0005-7000-8000-000000000004';
const TEST_RC = '0194aaaa-0006-7000-8000-000000000001';
const TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

describe('@saathi/api — Auth (OTP+TOTP), RBAC, Audit & WhatsApp Simulator E2E', () => {
  const ownerPrisma = new PrismaClient({ datasources: { db: { url: OWNER_URL } } });
  const appPrisma = new PrismaClient({ datasources: { db: { url: APP_URL } } });
  const adapters = createAdaptersFromEnv();
  let app: Awaited<ReturnType<typeof buildApp>>['app'];

  beforeAll(async () => {
    // Cleanup prior test fixtures
    await ownerPrisma.session.deleteMany({ where: { userId: { in: [TEST_ADMIN, TEST_HR, TEST_REC, TEST_PLAT] } } });
    await ownerPrisma.otpChallenge.deleteMany({ where: { target: { in: ['+919111100001', '+919111100002', '+919111100004'] } } });
    await ownerPrisma.auditLog.deleteMany({ where: { agencyId: TEST_AGENCY } });
    await ownerPrisma.consentRecord.deleteMany({ where: { agencyId: TEST_AGENCY } });
    await ownerPrisma.onboardingRecord.deleteMany({ where: { agencyId: TEST_AGENCY } });
    await ownerPrisma.conversation.deleteMany({ where: { agencyId: TEST_AGENCY } });
    await ownerPrisma.workerAgencyLink.deleteMany({ where: { agencyId: TEST_AGENCY } });
    await ownerPrisma.processedWebhookMessage.deleteMany({ where: { agencyId: TEST_AGENCY } });
    await ownerPrisma.messageLog.deleteMany({ where: { agencyId: TEST_AGENCY } });
    await ownerPrisma.recruiterClient.deleteMany({ where: { id: TEST_RC } });
    await ownerPrisma.clientDocumentRule.deleteMany({ where: { clientId: TEST_CLIENT } });
    await ownerPrisma.client.deleteMany({ where: { id: TEST_CLIENT } });
    await ownerPrisma.company.deleteMany({ where: { id: TEST_COMPANY } });
    await ownerPrisma.whatsAppNumber.deleteMany({ where: { id: TEST_WANUM } });
    await ownerPrisma.user.deleteMany({ where: { id: { in: [TEST_ADMIN, TEST_HR, TEST_REC, TEST_PLAT] } } });
    await ownerPrisma.agency.deleteMany({ where: { id: TEST_AGENCY } });

    await ownerPrisma.agency.create({
      data: {
        id: TEST_AGENCY,
        name: 'OM Test Agency',
        legalName: 'OM Test Pvt Ltd',
        consentEntityName: 'OM Test Agency',
      },
    });
    await ownerPrisma.whatsAppNumber.create({
      data: {
        id: TEST_WANUM,
        agencyId: TEST_AGENCY,
        mode: 'own',
        wabaId: 'waba_test_01',
        phoneNumberId: 'sim_phone_test_01',
        displayNumber: '+91 91111 99999',
        displayName: 'OM Test · Workforce',
        accessToken: encryptColumn('sim-token'),
      },
    });
    await ownerPrisma.company.create({
      data: { id: TEST_COMPANY, agencyId: TEST_AGENCY, name: 'OM Test Staffing' },
    });
    await ownerPrisma.user.createMany({
      data: [
        {
          id: TEST_ADMIN,
          agencyId: TEST_AGENCY,
          name: 'Admin User',
          mobile: '+919111100001',
          roles: ['admin'],
          mfaEnabled: true,
          totpSecret: encryptColumn(TOTP_SECRET),
        },
        {
          id: TEST_HR,
          agencyId: TEST_AGENCY,
          name: 'HR User',
          mobile: '+919111100002',
          roles: ['hr'],
          mfaEnabled: false,
        },
        {
          id: TEST_REC,
          agencyId: TEST_AGENCY,
          name: 'Manoj Sharma',
          mobile: '+919111100003',
          roles: ['recruiter'],
          mfaEnabled: false,
        },
        {
          id: TEST_PLAT,
          agencyId: null,
          name: 'Platform Admin',
          mobile: '+919111100004',
          roles: ['platform_admin'],
          mfaEnabled: true,
          totpSecret: encryptColumn(TOTP_SECRET),
        },
      ],
    });
    await ownerPrisma.client.create({
      data: {
        id: TEST_CLIENT,
        agencyId: TEST_AGENCY,
        companyId: TEST_COMPANY,
        name: 'Apex Auto Parts',
        location: 'Chakan',
        codePrefix: 'CLI01',
        payslipDay: 7,
        clientHrEmails: ['hr@apex.example'],
        payrollHeadUserId: TEST_ADMIN,
        approverStep1UserId: TEST_ADMIN,
        approverStep2UserId: TEST_HR,
        reportingInfo: {},
      },
    });
    await ownerPrisma.clientDocumentRule.createMany({
      data: [
        { id: '0194aaaa-0007-7000-8000-000000000001', agencyId: TEST_AGENCY, clientId: TEST_CLIENT, docType: 'aadhaar', required: true, order: 1 },
        { id: '0194aaaa-0007-7000-8000-000000000002', agencyId: TEST_AGENCY, clientId: TEST_CLIENT, docType: 'bank', required: true, order: 2 },
      ],
    });
    await ownerPrisma.recruiterClient.create({
      data: {
        id: TEST_RC,
        agencyId: TEST_AGENCY,
        recruiterId: TEST_REC,
        clientId: TEST_CLIENT,
        shortCode: 'MS',
        qrToken: 'qr_test_cli01_ms',
      },
    });

    const built = await buildApp({ prisma: appPrisma, adapters, logger: false });
    app = built.app;
  });

  afterAll(async () => {
    await app.close();
    await ownerPrisma.session.deleteMany({ where: { userId: { in: [TEST_ADMIN, TEST_HR, TEST_REC, TEST_PLAT] } } });
    await ownerPrisma.otpChallenge.deleteMany({ where: { target: { in: ['+919111100001', '+919111100002', '+919111100004'] } } });
    await ownerPrisma.auditLog.deleteMany({ where: { agencyId: TEST_AGENCY } });
    await ownerPrisma.consentRecord.deleteMany({ where: { agencyId: TEST_AGENCY } });
    await ownerPrisma.onboardingRecord.deleteMany({ where: { agencyId: TEST_AGENCY } });
    await ownerPrisma.conversation.deleteMany({ where: { agencyId: TEST_AGENCY } });
    await ownerPrisma.workerAgencyLink.deleteMany({ where: { agencyId: TEST_AGENCY } });
    await ownerPrisma.processedWebhookMessage.deleteMany({ where: { agencyId: TEST_AGENCY } });
    await ownerPrisma.messageLog.deleteMany({ where: { agencyId: TEST_AGENCY } });
    await ownerPrisma.recruiterClient.deleteMany({ where: { id: TEST_RC } });
    await ownerPrisma.clientDocumentRule.deleteMany({ where: { clientId: TEST_CLIENT } });
    await ownerPrisma.client.deleteMany({ where: { id: TEST_CLIENT } });
    await ownerPrisma.company.deleteMany({ where: { id: TEST_COMPANY } });
    await ownerPrisma.whatsAppNumber.deleteMany({ where: { id: TEST_WANUM } });
    await ownerPrisma.user.deleteMany({ where: { id: { in: [TEST_ADMIN, TEST_HR, TEST_REC, TEST_PLAT] } } });
    await ownerPrisma.agency.deleteMany({ where: { id: TEST_AGENCY } });
    await appPrisma.$disconnect();
    await ownerPrisma.$disconnect();
  });

  function extractLatestOtp(phone: string): string {
    const sms = adapters.sms as FakeSmsAdapter;
    const msg = sms.sent.find((m) => m.to.includes(phone));
    const match = msg?.body.match(/(\d{6})/);
    if (!match?.[1]) throw new Error(`No OTP found for ${phone}`);
    return match[1];
  }

  it('rejects unregistered mobile with standard non-enumerating message (US-101)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/otp/request',
      payload: { mobile: '9999900000' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.message).toBe("This number isn't set up. Ask your admin.");
  });

  it('enforces OTP + TOTP 2FA for Admin, allows /audit after TOTP, and records audit entries', async () => {
    const reqRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/otp/request',
      payload: { mobile: '9111100001' },
    });
    expect(reqRes.statusCode).toBe(200);
    const otp = extractLatestOtp('+919111100001');

    const verifyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/otp/verify',
      payload: { mobile: '9111100001', code: otp },
    });
    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.json().mfaRequired).toBe(true);
    const setCookie = verifyRes.headers['set-cookie'] as string;
    const cookieHeader = setCookie.split(';')[0]!;

    // Blocked from /api/v1/audit before TOTP is passed!
    const blockedAudit = await app.inject({
      method: 'GET',
      url: '/api/v1/audit',
      headers: { cookie: cookieHeader },
    });
    expect(blockedAudit.statusCode).toBe(403);
    expect(blockedAudit.json().error.code).toBe('MFA_REQUIRED');

    // Pass TOTP
    const totpCode = generateTotpCode(TOTP_SECRET);
    const totpRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/verify',
      headers: { cookie: cookieHeader },
      payload: { code: totpCode },
    });
    expect(totpRes.statusCode).toBe(200);

    // Now /api/v1/audit succeeds and includes our auth audit events
    const auditRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit',
      headers: { cookie: cookieHeader },
    });
    expect(auditRes.statusCode).toBe(200);
    const actions = (auditRes.json().items as Array<{ action: string }>).map((i) => i.action);
    expect(actions).toContain('auth.totp_verified');
    expect(actions).toContain('auth.otp_verified');
  });

  it('allows HR login with OTP only (no TOTP), and blocks HR from /audit and /platform/health', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/otp/request',
      payload: { mobile: '9111100002' },
    });
    const otp = extractLatestOtp('+919111100002');
    const ver = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/otp/verify',
      payload: { mobile: '9111100002', code: otp },
    });
    expect(ver.statusCode).toBe(200);
    expect(ver.json().mfaRequired).toBe(false);
    const cookieHeader = (ver.headers['set-cookie'] as string).split(';')[0]!;

    const meRes = await app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie: cookieHeader } });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().mfaVerified).toBe(true);

    const auditDenied = await app.inject({ method: 'GET', url: '/api/v1/audit', headers: { cookie: cookieHeader } });
    expect(auditDenied.statusCode).toBe(403);

    const platDenied = await app.inject({ method: 'GET', url: '/api/v1/platform/health', headers: { cookie: cookieHeader } });
    expect(platDenied.statusCode).toBe(403);
  });

  it('runs a full simulator conversation via /api/v1/dev/simulator/inbound and disables simulator in production', async () => {
    const phone = '+919111144471';
    const send = (payload: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/dev/simulator/inbound',
        payload: { phoneNumberId: 'sim_phone_test_01', fromPhone: phone, ...payload },
      });

    let res = await send({ kind: 'text', text: 'JOIN CLI01-MS' });
    expect(res.statusCode).toBe(200);
    expect(res.json().step).toBe('choose_language');

    res = await send({ kind: 'list_reply', id: 'lang:hi', title: 'हिंदी' });
    expect(res.json().step).toBe('choose_mode');

    res = await send({ kind: 'button_reply', id: 'mode:voice', title: '🎤 बोलकर' });
    expect(res.json().step).toBe('confirm_client');

    res = await send({ kind: 'button_reply', id: 'client:yes', title: 'हाँ, सही है' });
    expect(res.json().step).toBe('consent');

    res = await send({ kind: 'button_reply', id: 'consent:agree', title: 'सहमत हूँ' });
    expect(res.json().step).toBe('doc:aadhaar_photo');

    // Verify simulator routes do NOT exist when NODE_ENV=production
    const prodBuilt = await buildApp({
      prisma: appPrisma,
      adapters,
      env: { ...process.env, NODE_ENV: 'production' },
      logger: false,
    });
    const prodRes = await prodBuilt.app.inject({ method: 'GET', url: '/api/v1/dev/simulator/numbers' });
    expect(prodRes.statusCode).toBe(404);
    await prodBuilt.app.close();
  });
});
