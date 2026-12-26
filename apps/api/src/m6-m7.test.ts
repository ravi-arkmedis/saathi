import {
  FakeEmailAdapter,
  FakeSheetsAdapter,
  FakeSmsAdapter,
  createAdaptersFromEnv,
} from '@saathi/adapters';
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

const AG = '0194cccc-0001-7000-8000-000000000001';
const COMP = '0194cccc-0002-7000-8000-000000000001';
const CLI = '0194cccc-0003-7000-8000-000000000001';
const WANUM = '0194cccc-0004-7000-8000-000000000001';
const U_ADMIN = '0194cccc-0005-7000-8000-000000000001';
const U_HR = '0194cccc-0005-7000-8000-000000000002';
const U_APP1 = '0194cccc-0005-7000-8000-000000000003';
const U_APP2 = '0194cccc-0005-7000-8000-000000000004';
const U_PAY = '0194cccc-0005-7000-8000-000000000005';
const U_REC = '0194cccc-0005-7000-8000-000000000006';
const U_PLAT = '0194cccc-0005-7000-8000-000000000007';
const RC_ID = '0194cccc-0006-7000-8000-000000000001';
const WORKER_CONF = '0194cccc-0007-7000-8000-000000000001';
const REC_CONF = '0194cccc-0008-7000-8000-000000000001';
const TOTP = 'JBSWY3DPEHPK3PXP';

describe('Saathi Milestones 6–7 Integration & Load Suite', () => {
  const ownerPrisma = new PrismaClient({ datasources: { db: { url: OWNER_URL } } });
  const appPrisma = new PrismaClient({ datasources: { db: { url: APP_URL } } });
  const adapters = createAdaptersFromEnv();
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let simulator: Awaited<ReturnType<typeof buildApp>>['simulator'];
  const createdExtraAgencies: string[] = [];

  async function cleanup() {
    await ownerPrisma.payslip.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.changeRequest.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.query.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.consentRecord.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.bankDetails.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.personalDetails.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.onboardingRecord.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.conversation.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.workerAgencyLink.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.messageLog.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.processedWebhookMessage.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.clientDocumentRule.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.recruiterClient.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.client.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.company.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.whatsAppNumber.deleteMany({ where: { id: WANUM } });
    await ownerPrisma.session.deleteMany({ where: { userId: { in: [U_ADMIN, U_HR, U_APP1, U_APP2, U_PAY, U_REC, U_PLAT] } } });
    await ownerPrisma.otpChallenge.deleteMany({ where: { target: { startsWith: '+9193333' } } });
    await ownerPrisma.auditLog.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.user.deleteMany({ where: { id: { in: [U_ADMIN, U_HR, U_APP1, U_APP2, U_PAY, U_REC, U_PLAT] } } });
    await ownerPrisma.worker.deleteMany({ where: { phone: { startsWith: '+9193333' } } });
    await ownerPrisma.agency.deleteMany({ where: { id: { in: [AG, ...createdExtraAgencies] } } });
  }

  async function loginAs(mobile: string, needsTotp: boolean): Promise<string> {
    const reqRes = await app.inject({ method: 'POST', url: '/api/v1/auth/otp/request', payload: { mobile } });
    expect(reqRes.statusCode).toBe(200);
    const sms = adapters.sms as FakeSmsAdapter;
    const otp = sms.sent.find((m) => m.to.includes(mobile))?.body.match(/(\d{6})/)?.[1];
    expect(otp).toBeTruthy();

    const ver = await app.inject({ method: 'POST', url: '/api/v1/auth/otp/verify', payload: { mobile, code: otp } });
    expect(ver.statusCode).toBe(200);
    const cookie = (ver.headers['set-cookie'] as string).split(';')[0]!;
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
    await cleanup();
    await ownerPrisma.agency.create({
      data: { id: AG, name: 'OM M6M7', legalName: 'OM M6M7 Pvt Ltd', consentEntityName: 'OM M6M7' },
    });
    await ownerPrisma.whatsAppNumber.create({
      data: {
        id: WANUM,
        agencyId: AG,
        mode: 'own',
        wabaId: 'waba_m6m7',
        phoneNumberId: 'sim_phone_m6m7',
        displayNumber: '+91 93333 10000',
        displayName: 'OM M6M7 · Workforce',
        accessToken: encryptColumn('sim-token'),
      },
    });
    await ownerPrisma.company.create({ data: { id: COMP, agencyId: AG, name: 'OM Staffing' } });
    await ownerPrisma.user.createMany({
      data: [
        { id: U_ADMIN, agencyId: AG, name: 'Admin M6', mobile: '+919333300001', roles: ['admin'], mfaEnabled: true, totpSecret: encryptColumn(TOTP) },
        { id: U_HR, agencyId: AG, name: 'HR M6', mobile: '+919333300002', roles: ['hr'], mfaEnabled: false },
        { id: U_APP1, agencyId: AG, name: 'Ravi M6', mobile: '+919333300003', roles: ['approver'], mfaEnabled: true, totpSecret: encryptColumn(TOTP) },
        { id: U_APP2, agencyId: AG, name: 'Anita M6', mobile: '+919333300004', roles: ['approver'], mfaEnabled: true, totpSecret: encryptColumn(TOTP) },
        { id: U_PAY, agencyId: AG, name: 'Neha M6', mobile: '+919333300005', email: 'payroll@m6.example', roles: ['payroll'], mfaEnabled: true, totpSecret: encryptColumn(TOTP) },
        { id: U_REC, agencyId: AG, name: 'Manoj M6', mobile: '+919333300006', roles: ['recruiter'], clientScope: [CLI], mfaEnabled: false },
        { id: U_PLAT, agencyId: null, name: 'Platform M6', mobile: '+919333300007', roles: ['platform_admin'], mfaEnabled: true, totpSecret: encryptColumn(TOTP) },
      ],
    });
    await ownerPrisma.client.create({
      data: {
        id: CLI,
        agencyId: AG,
        companyId: COMP,
        name: 'Apex M6',
        location: 'Chakan',
        codePrefix: 'M6C',
        nextCodeNumber: 2,
        codePrefixLocked: true,
        payslipDay: 7,
        monthEndDay: 31,
        clientHrEmails: ['hr@apexm6.example'],
        payrollHeadUserId: U_PAY,
        approverStep1UserId: U_APP1,
        approverStep2UserId: U_APP2,
        googleSheetEnabled: true,
        sheetTabName: 'M6C Apex M6',
        reportingInfo: {},
      },
    });
    await ownerPrisma.clientDocumentRule.createMany({
      data: [
        { id: '0194cccc-0009-7000-8000-000000000001', agencyId: AG, clientId: CLI, docType: 'aadhaar', required: true, order: 1 },
        { id: '0194cccc-0009-7000-8000-000000000002', agencyId: AG, clientId: CLI, docType: 'bank', required: true, order: 2 },
      ],
    });
    await ownerPrisma.recruiterClient.create({
      data: { id: RC_ID, agencyId: AG, recruiterId: U_REC, clientId: CLI, shortCode: 'MS', qrToken: 'qr_m6c_ms' },
    });

    // Seed one confirmed worker M6C-0001
    await ownerPrisma.worker.create({ data: { id: WORKER_CONF, phone: '+919333344471', language: 'hi' } });
    await ownerPrisma.workerAgencyLink.create({
      data: { id: '0194cccc-0010-7000-8000-000000000001', agencyId: AG, workerId: WORKER_CONF, displayName: 'Sunil M6' },
    });
    await ownerPrisma.onboardingRecord.create({
      data: {
        id: REC_CONF,
        agencyId: AG,
        workerId: WORKER_CONF,
        clientId: CLI,
        recruiterId: U_REC,
        route: 'self',
        status: 'confirmed',
        currentStep: 'onboarded',
        employeeCode: 'M6C-0001',
        version: 1,
        confirmedAt: new Date(),
      },
    });
    await ownerPrisma.personalDetails.create({
      data: { id: '0194cccc-0011-7000-8000-000000000001', agencyId: AG, recordId: REC_CONF, version: 1, name: 'Sunil M6' },
    });
    await ownerPrisma.bankDetails.create({
      data: {
        id: '0194cccc-0012-7000-8000-000000000001',
        agencyId: AG,
        recordId: REC_CONF,
        version: 1,
        accountNumber: encryptColumn('381920456112'),
        last4: '6112',
        ifsc: 'SBIN0007312',
        bankName: 'State Bank of India',
        branch: 'Chakan',
        holderNameTyped: 'Sunil M6',
        holderNameBank: 'SUNIL M6',
        pennydropStatus: 'success',
      },
    });

    // Seed sheet row so CR update can be asserted
    const sheets = adapters.sheets as FakeSheetsAdapter;
    await sheets.ensureTab(COMP, 'M6C Apex M6', ['Employee code', 'Bank (last 4)', 'IFSC']);
    await sheets.appendRow(COMP, 'M6C Apex M6', { 'Employee code': 'M6C-0001', 'Bank (last 4)': '6112', IFSC: 'SBIN0007312' });

    const built = await buildApp({ prisma: appPrisma, adapters, logger: false });
    app = built.app;
    simulator = built.simulator;
  });

  afterAll(async () => {
    await app.close();
    await cleanup();
    await appPrisma.$disconnect();
    await ownerPrisma.$disconnect();
  });

  it('Dashboard S29 + CSV export + Change Request v1->v2 + Queries + Payslips S30/S31 + Platform Admin', async () => {
    const adminCookie = await loginAs('+919333300001', true);
    const hrCookie = await loginAs('+919333300002', false);
    const app1Cookie = await loginAs('+919333300003', true);
    const payCookie = await loginAs('+919333300005', true);
    const platCookie = await loginAs('+919333300007', true);

    // 1. Dashboard S29 KPIs & CSV
    const dashRes = await app.inject({ method: 'GET', url: '/api/v1/dashboard', headers: { cookie: adminCookie } });
    expect(dashRes.statusCode).toBe(200);
    expect(dashRes.json().kpis.confirmed).toBeGreaterThanOrEqual(1);

    const csvRes = await app.inject({ method: 'GET', url: '/api/v1/exports/records.csv', headers: { cookie: adminCookie } });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.body).toContain('M6C-0001');

    // 2. Worker initiates Bank Change Request via WhatsApp Menu (S32)
    const sendWa = (payload: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/dev/simulator/inbound',
        payload: { phoneNumberId: 'sim_phone_m6m7', fromPhone: '+919333344471', ...payload },
      });

    await sendWa({ kind: 'text', text: 'मेनू' });
    let wa = await sendWa({ kind: 'list_reply', id: 'menu:change', title: 'मेरी जानकारी बदलें' });
    expect(wa.json().step).toBe('change:pick');
    wa = await sendWa({ kind: 'list_reply', id: 'cr:bank', title: 'बैंक खाता' });
    expect(wa.json().step).toBe('change:value');
    wa = await sendWa({ kind: 'text', text: '998877665544 HDFC0001234 Sunil M6' });
    expect(wa.json().step).toBe('idle');

    // Approve CR Step 1 (Ravi) -> Step 2 (Payroll Neha) -> creates version 2!
    const crList = await app.inject({ method: 'GET', url: '/api/v1/change-requests', headers: { cookie: app1Cookie } });
    expect(crList.statusCode).toBe(200);
    const crId = crList.json().items[0].id as string;

    const crStep1 = await app.inject({
      method: 'POST',
      url: `/api/v1/change-requests/${crId}/approve`,
      headers: { cookie: app1Cookie },
      payload: { step: 1 },
    });
    expect(crStep1.statusCode).toBe(200);
    expect(crStep1.json().status).toBe('pending_2');

    const crStep2 = await app.inject({
      method: 'POST',
      url: `/api/v1/change-requests/${crId}/approve`,
      headers: { cookie: payCookie },
      payload: { step: 2 },
    });
    expect(crStep2.statusCode).toBe(200);
    expect(crStep2.json().resultingVersion).toBe(2);

    // Verify email sent & Google Sheet row updated with new last 4 (5544)
    const emailAdapter = adapters.email as FakeEmailAdapter;
    expect(emailAdapter.sent.some((e) => e.subject?.includes('Record changed: M6C-0001'))).toBe(true);
    const sheetTab = (adapters.sheets as FakeSheetsAdapter).tabs.get(`${COMP}::M6C Apex M6`);
    expect(sheetTab?.rows[0]?.['Bank (last 4)']).toBe('5544');

    // 3. Worker opens Query via "Talk to OM" -> HR replies on WhatsApp & closes (US-901)
    await sendWa({ kind: 'list_reply', id: 'menu:talk', title: 'OM से बात करें' });
    const qList = await app.inject({ method: 'GET', url: '/api/v1/queries', headers: { cookie: hrCookie } });
    expect(qList.statusCode).toBe(200);
    const qId = qList.json().items[0].id as string;

    const qReply = await app.inject({
      method: 'POST',
      url: `/api/v1/queries/${qId}/reply`,
      headers: { cookie: hrCookie },
      payload: { text: 'Your new bank will apply from next month.' },
    });
    expect(qReply.statusCode).toBe(200);
    const thread = simulator.getThread('sim_phone_m6m7', '+919333344471');
    expect(thread.some((m) => m.outbound?.kind === 'text' && m.outbound.body.includes('next month'))).toBe(true);

    const qClose = await app.inject({ method: 'POST', url: `/api/v1/queries/${qId}/close`, headers: { cookie: hrCookie } });
    expect(qClose.statusCode).toBe(200);

    // 4. Payslips upload (1 matched M6C-0001, 1 typo M6C-0002 -> 1-char suggestion M6C-0001) & send-due
    const psUpload = await app.inject({
      method: 'POST',
      url: '/api/v1/payslips/upload',
      headers: { cookie: payCookie },
      payload: {
        clientId: CLI,
        month: '2027-01',
        files: [
          { filename: 'M6C-0001_Jan2027.pdf', contentBase64: Buffer.from('%PDF Net Pay: ₹16,500').toString('base64') },
          { filename: 'M6C-0002_Jan2027.pdf', contentBase64: Buffer.from('%PDF typo').toString('base64') },
        ],
      },
    });
    expect(psUpload.statusCode).toBe(201);
    expect(psUpload.json().matchedCount).toBe(1);
    expect(psUpload.json().unmatchedCount).toBe(1);
    expect(psUpload.json().items[1].suggestedCode).toBe('M6C-0001');

    // send-due sends ONLY the 1 matched payslip (never unmatched!)
    const psSend = await app.inject({
      method: 'POST',
      url: '/api/v1/payslips/send-due',
      headers: { cookie: payCookie },
      payload: { clientId: CLI, month: '2027-01' },
    });
    expect(psSend.statusCode).toBe(200);
    expect(psSend.json().sentCount).toBe(1);

    // 5. Platform admin provisions a 2nd agency via config only (Section 5)
    const newAgRes = await app.inject({
      method: 'POST',
      url: '/api/v1/platform/agencies',
      headers: { cookie: platCookie },
      payload: { name: 'Second Agency', legalName: 'Second Staffing Pvt Ltd', consentEntityName: 'Second Agency' },
    });
    expect(newAgRes.statusCode).toBe(201);
    createdExtraAgencies.push(newAgRes.json().id as string);
  });

  it('Load test (SPEC Section 18): handles 50 concurrent simulated workers cleanly', async () => {
    const start = Date.now();
    const workers = Array.from({ length: 50 }, (_, i) => `+9193333${String(50000 + i)}`);

    const responses = await Promise.all(
      workers.map((phone) =>
        app.inject({
          method: 'POST',
          url: '/api/v1/dev/simulator/inbound',
          payload: { phoneNumberId: 'sim_phone_m6m7', fromPhone: phone, kind: 'text', text: 'JOIN M6C-MS' },
        }),
      ),
    );

    const elapsedMs = Date.now() - start;
    expect(responses.every((r) => r.statusCode === 200 && r.json().step === 'choose_language')).toBe(true);
    expect(elapsedMs).toBeLessThan(20_000);
  });
});
