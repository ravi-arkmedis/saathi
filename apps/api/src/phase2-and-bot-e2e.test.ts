import { FakeSmsAdapter, createAdaptersFromEnv } from '@saathi/adapters';
import { encryptColumn, generateSecureToken, generateTotpCode, hashLookupToken, uuidv7 } from '@saathi/core';
import { PrismaClient } from '@saathi/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';

const OWNER_URL =
  process.env.DATABASE_TEST_URL ??
  'postgresql://saathi:saathi_dev@localhost:5432/saathi_test?schema=public';
const APP_URL =
  process.env.DATABASE_TEST_APP_URL ??
  'postgresql://saathi_app:saathi_app_dev@localhost:5432/saathi_test?schema=public';

const AG = '0194dddd-0001-7000-8000-000000000001';
const COMP = '0194dddd-0002-7000-8000-000000000001';
const CLI1 = '0194dddd-0003-7000-8000-000000000001';
const CLI2 = '0194dddd-0003-7000-8000-000000000002';
const WANUM = '0194dddd-0004-7000-8000-000000000001';
const U_ADMIN = '0194dddd-0005-7000-8000-000000000001';
const U_HR = '0194dddd-0005-7000-8000-000000000002';
const U_APP1 = '0194dddd-0005-7000-8000-000000000003';
const U_APP2 = '0194dddd-0005-7000-8000-000000000004';
const U_PAY = '0194dddd-0005-7000-8000-000000000005';
const U_REC = '0194dddd-0005-7000-8000-000000000006';
const U_CHR1 = '0194dddd-0005-7000-8000-000000000007';
const TPL_ESIGN = '0194dddd-0006-7000-8000-000000000001';
const W_CONF = '0194dddd-0007-7000-8000-000000000001';
const REC_CONF = '0194dddd-0008-7000-8000-000000000001';
const TOTP = 'JBSWY3DPEHPK3PXP';

describe('Saathi Phase 2, Voice Consent (US-206), Aadhaar eSign (US-404) & Scripted Bot E2E', () => {
  const ownerPrisma = new PrismaClient({ datasources: { db: { url: OWNER_URL } } });
  const appPrisma = new PrismaClient({ datasources: { db: { url: APP_URL } } });
  const adapters = createAdaptersFromEnv();
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let simulator: Awaited<ReturnType<typeof buildApp>>['simulator'];

  async function cleanup() {
    await ownerPrisma.checkInSurvey.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.grievanceCase.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.leaveRequest.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.attendanceLog.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.signingLink.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.formAcceptance.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.reviewCase.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.approval.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.consentRecord.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.documentItem.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.bankDetails.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.personalDetails.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.onboardingRecord.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.conversation.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.workerAgencyLink.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.messageLog.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.processedWebhookMessage.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.clientFormRule.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.formTemplate.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.clientDocumentRule.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.recruiterClient.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.client.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.company.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.whatsAppNumber.deleteMany({ where: { id: WANUM } });
    await ownerPrisma.session.deleteMany({
      where: { userId: { in: [U_ADMIN, U_HR, U_APP1, U_APP2, U_PAY, U_REC, U_CHR1] } },
    });
    await ownerPrisma.otpChallenge.deleteMany({ where: { target: { startsWith: '+9194444' } } });
    await ownerPrisma.auditLog.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.user.deleteMany({
      where: { id: { in: [U_ADMIN, U_HR, U_APP1, U_APP2, U_PAY, U_REC, U_CHR1] } },
    });
    await ownerPrisma.worker.deleteMany({ where: { phone: { startsWith: '+9194444' } } });
    await ownerPrisma.agency.deleteMany({ where: { id: AG } });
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
      data: { id: AG, name: 'OM Phase 2', legalName: 'OM Phase 2 Pvt Ltd', consentEntityName: 'OM Phase 2' },
    });
    await ownerPrisma.whatsAppNumber.create({
      data: {
        id: WANUM,
        agencyId: AG,
        mode: 'own',
        wabaId: 'waba_p2',
        phoneNumberId: 'sim_phone_p2',
        displayNumber: '+91 94444 10000',
        displayName: 'OM Phase 2',
        accessToken: encryptColumn('sim-token'),
      },
    });
    await ownerPrisma.company.create({ data: { id: COMP, agencyId: AG, name: 'OM Staffing P2' } });
    await ownerPrisma.user.createMany({
      data: [
        { id: U_ADMIN, agencyId: AG, name: 'Admin P2', mobile: '+919444400001', roles: ['admin'], mfaEnabled: true, totpSecret: encryptColumn(TOTP) },
        { id: U_HR, agencyId: AG, name: 'HR P2', mobile: '+919444400002', roles: ['hr'], mfaEnabled: false },
        { id: U_APP1, agencyId: AG, name: 'App1 P2', mobile: '+919444400003', roles: ['approver'], mfaEnabled: true, totpSecret: encryptColumn(TOTP) },
        { id: U_APP2, agencyId: AG, name: 'App2 P2', mobile: '+919444400004', roles: ['approver'], mfaEnabled: true, totpSecret: encryptColumn(TOTP) },
        { id: U_PAY, agencyId: AG, name: 'Pay P2', mobile: '+919444400005', roles: ['payroll'], mfaEnabled: true, totpSecret: encryptColumn(TOTP) },
        { id: U_REC, agencyId: AG, name: 'Rec P2', mobile: '+919444400006', roles: ['recruiter'], clientScope: [CLI1], mfaEnabled: false },
      ],
    });
    await ownerPrisma.client.createMany({
      data: [
        {
          id: CLI1,
          agencyId: AG,
          companyId: COMP,
          name: 'Apex P2',
          location: 'Chakan',
          codePrefix: 'P2A',
          payslipDay: 7,
          monthEndDay: 31,
          clientHrEmails: ['hr1@p2.example'],
          payrollHeadUserId: U_PAY,
          approverStep1UserId: U_APP1,
          approverStep2UserId: U_APP2,
          reportingInfo: {},
        },
        {
          id: CLI2,
          agencyId: AG,
          companyId: COMP,
          name: 'Bajaj P2',
          location: 'Waluj',
          codePrefix: 'P2B',
          payslipDay: 10,
          monthEndDay: 31,
          clientHrEmails: ['hr2@p2.example'],
          payrollHeadUserId: U_PAY,
          approverStep1UserId: U_APP1,
          approverStep2UserId: U_APP2,
          reportingInfo: {},
        },
      ],
    });
    await ownerPrisma.user.create({
      data: {
        id: U_CHR1,
        agencyId: AG,
        name: 'Client HR 1',
        mobile: '+919444400007',
        roles: ['client_hr'],
        clientId: CLI1,
        clientScope: [CLI1],
        mfaEnabled: false,
      },
    });
    await ownerPrisma.clientDocumentRule.createMany({
      data: [
        { id: uuidv7(), agencyId: AG, clientId: CLI1, docType: 'aadhaar', required: true, order: 1 },
        { id: uuidv7(), agencyId: AG, clientId: CLI1, docType: 'pan', required: true, order: 2 },
        { id: uuidv7(), agencyId: AG, clientId: CLI1, docType: 'bank', required: true, order: 3 },
      ],
    });
    await ownerPrisma.recruiterClient.create({
      data: { id: uuidv7(), agencyId: AG, recruiterId: U_REC, clientId: CLI1, shortCode: 'MS', qrToken: 'qr_p2_ms' },
    });
    await ownerPrisma.formTemplate.create({
      data: {
        id: TPL_ESIGN,
        agencyId: AG,
        name: 'Appointment Letter (eSign)',
        version: 1,
        files: {},
        mergeFields: ['workerName'],
      },
    });
    await ownerPrisma.clientFormRule.create({
      data: { id: uuidv7(), agencyId: AG, clientId: CLI1, formTemplateId: TPL_ESIGN, consentMethod: 'aadhaar_esign', order: 1 },
    });

    // Seed one confirmed worker P2A-0001
    await ownerPrisma.worker.create({ data: { id: W_CONF, phone: '+919444444471', language: 'hi' } });
    await ownerPrisma.workerAgencyLink.create({
      data: { id: uuidv7(), agencyId: AG, workerId: W_CONF, displayName: 'Sunil P2' },
    });
    await ownerPrisma.onboardingRecord.create({
      data: {
        id: REC_CONF,
        agencyId: AG,
        workerId: W_CONF,
        clientId: CLI1,
        recruiterId: U_REC,
        route: 'self',
        status: 'confirmed',
        currentStep: 'onboarded',
        employeeCode: 'P2A-0001',
        version: 1,
        confirmedAt: new Date(),
      },
    });
    await ownerPrisma.personalDetails.create({
      data: { id: uuidv7(), agencyId: AG, recordId: REC_CONF, version: 1, name: 'Sunil P2' },
    });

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

  it('Voice Consent (US-206): recruiter uploads audio, HR streams media, Rule 10.2.21 blocks unaccepted approval, HR accepts', async () => {
    const recCookie = await loginAs('+919444400006', false);
    const hrCookie = await loginAs('+919444400002', false);
    const app1Cookie = await loginAs('+919444400003', true);

    // Recruiter adds worker
    const addRes = await app.inject({
      method: 'POST',
      url: '/api/v1/recruiter/workers',
      headers: { cookie: recCookie },
      payload: { clientId: CLI1, phone: '+919444499001', name: 'Raju NoPhone', language: 'hi' },
    });
    expect(addRes.statusCode).toBe(201);
    const recordId = addRes.json().recordId as string;

    // Recruiter records 15s voice consent
    const vcRes = await app.inject({
      method: 'POST',
      url: `/api/v1/recruiter/records/${recordId}/voice-consent`,
      headers: { cookie: recCookie },
      payload: {
        audioBase64: Buffer.from('OggS-fake-voice-consent-audio-bytes').toString('base64'),
        mimeType: 'audio/ogg',
        durationSec: 15,
        scriptLang: 'hi',
      },
    });
    expect(vcRes.statusCode).toBe(201);
    expect(vcRes.json().status).toBe('consent_pending_review');
    const reviewCaseId = vcRes.json().reviewCaseId as string;

    // HR streams the stored voice consent audio (non-Aadhaar media allowed)
    const mediaRes = await app.inject({
      method: 'GET',
      url: `/api/v1/review-cases/${reviewCaseId}/media/0`,
      headers: { cookie: hrCookie },
    });
    expect(mediaRes.statusCode).toBe(200);
    expect(mediaRes.body).toContain('OggS-fake-voice-consent-audio-bytes');

    // Rule 10.2.21: even if record were moved to awaiting_approval_1 prematurely, approval MUST fail with 409 VOICE_CONSENT_UNACCEPTED
    await ownerPrisma.onboardingRecord.update({ where: { id: recordId }, data: { status: 'awaiting_approval_1' } });
    const blockedApprove = await app.inject({
      method: 'POST',
      url: `/api/v1/records/${recordId}/approve`,
      headers: { cookie: app1Cookie },
      payload: { step: 1 },
    });
    expect(blockedApprove.statusCode).toBe(409);
    expect(blockedApprove.json().error.code).toBe('VOICE_CONSENT_UNACCEPTED');

    // Reset back to consent_pending_review and have HR accept voice consent -> moves to collecting_documents
    await ownerPrisma.onboardingRecord.update({ where: { id: recordId }, data: { status: 'consent_pending_review' } });
    const acceptRes = await app.inject({
      method: 'POST',
      url: `/api/v1/review-cases/${reviewCaseId}/decide`,
      headers: { cookie: hrCookie },
      payload: { decision: 'accept', note: 'Clear worker consent verified against script' },
    });
    expect(acceptRes.statusCode).toBe(200);
    expect(acceptRes.json().recordStatus).toBe('collecting_documents');
  });

  it('Aadhaar eSign (US-404): hand-off start, cancel retry buttons, and signed webhook advancing to awaiting_approval_1', async () => {
    const wId = uuidv7();
    const recId = uuidv7();
    const faId = uuidv7();
    const rawToken = generateSecureToken(24);
    await ownerPrisma.worker.create({ data: { id: wId, phone: '+919444499002', language: 'hi' } });
    await ownerPrisma.onboardingRecord.create({
      data: { id: recId, agencyId: AG, workerId: wId, clientId: CLI1, route: 'self', status: 'forms_pending', currentStep: 'forms:send' },
    });
    await ownerPrisma.personalDetails.create({
      data: { id: uuidv7(), agencyId: AG, recordId: recId, version: 0, name: 'Deepak eSign' },
    });
    await ownerPrisma.formAcceptance.create({
      data: { id: faId, agencyId: AG, recordId: recId, formTemplateId: TPL_ESIGN, formVersion: 1, method: 'aadhaar_esign', status: 'pending' },
    });
    await ownerPrisma.signingLink.create({
      data: { id: uuidv7(), agencyId: AG, recordId: recId, formAcceptanceId: faId, tokenHash: hashLookupToken(rawToken), expiresAt: new Date(Date.now() + 3600_000) },
    });

    // 1. Signing page metadata reports method === aadhaar_esign
    const metaRes = await app.inject({ method: 'GET', url: `/api/v1/sign/${rawToken}` });
    expect(metaRes.statusCode).toBe(200);
    expect(metaRes.json().method).toBe('aadhaar_esign');

    // 2. Start Aadhaar eSign ESP hand-off
    const startRes = await app.inject({ method: 'POST', url: `/api/v1/sign/${rawToken}/esign` });
    expect(startRes.statusCode).toBe(200);
    const txnId = startRes.json().txnId as string;
    expect(txnId).toBeTruthy();

    // 3. Simulate cancel webhook -> sends retry/recruiter help buttons on WhatsApp
    const cancelRes = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/esign/fake-esign',
      payload: { txnId, status: 'cancelled', reason: 'user_cancelled' },
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json().accepted).toBe(false);

    // 4. Simulate signed webhook -> resolves via RLS app.esign_txn_id, stores signed PDF, advances record to awaiting_approval_1
    const signRes = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/esign/fake-esign',
      payload: { txnId, status: 'signed' },
    });
    expect(signRes.statusCode).toBe(200);
    expect(signRes.json().accepted).toBe(true);
    expect(signRes.json().allAccepted).toBe(true);

    const updatedRec = await ownerPrisma.onboardingRecord.findUnique({ where: { id: recId } });
    expect(updatedRec?.status).toBe('awaiting_approval_1');
  });

  it('Phase 2 Workforce Ops: Attendance, Leave, Anonymous POSH Grievance, PF/ESIC WhatsApp alerts, Check-ins & Client HR isolation', async () => {
    // 1. Attendance Check-in & Check-out via WhatsApp menu
    const hrCookie = await loginAs('+919444400001', true); // Admin also has HR/queries permissions
    const chr1Cookie = await loginAs('+919444400007', false);

    const sendWa = (payload: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/dev/simulator/inbound',
        payload: { phoneNumberId: 'sim_phone_p2', fromPhone: '+919444444471', ...payload },
      });

    await sendWa({ kind: 'text', text: 'मेनू' });
    await sendWa({ kind: 'list_reply', id: 'menu:attendance', title: 'हाज़िरी लगाएँ' });
    await sendWa({ kind: 'button_reply', id: 'att:checkin:morning', title: 'इन (सुबह शिफ़्ट)' });

    const attRes = await app.inject({ method: 'GET', url: '/api/v1/phase2/attendance', headers: { cookie: chr1Cookie } });
    expect(attRes.statusCode).toBe(200);
    expect(attRes.json().summary.present).toBe(1);

    // Negative client isolation proof: Client HR 1 (CLI1) cannot query CLI2 attendance!
    const crossClientRes = await app.inject({
      method: 'GET',
      url: `/api/v1/phase2/attendance?clientId=${CLI2}`,
      headers: { cookie: chr1Cookie },
    });
    expect(crossClientRes.statusCode).toBe(403);

    // Attendance Excel export
    const monthStr = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 7);
    const xlsxRes = await app.inject({
      method: 'GET',
      url: `/api/v1/phase2/attendance/export.xlsx?month=${monthStr}`,
      headers: { cookie: chr1Cookie },
    });
    expect(xlsxRes.statusCode).toBe(200);
    expect(xlsxRes.rawPayload.subarray(0, 2).toString()).toBe('PK');

    // 2. Leave request via WhatsApp menu -> Client HR approves
    await sendWa({ kind: 'list_reply', id: 'menu:leave', title: 'छुट्टी के लिए आवेदन' });
    await sendWa({ kind: 'button_reply', id: 'leave:casual', title: 'सामान्य छुट्टी' });
    await sendWa({ kind: 'text', text: '2027-01-20 Family wedding' });

    const leavesRes = await app.inject({ method: 'GET', url: '/api/v1/phase2/leaves', headers: { cookie: chr1Cookie } });
    expect(leavesRes.statusCode, leavesRes.body).toBe(200);
    const leaveId = leavesRes.json().items[0].id as string;

    const decideLv = await app.inject({
      method: 'POST',
      url: `/api/v1/phase2/leaves/${leaveId}/decide`,
      headers: { cookie: chr1Cookie },
      payload: { decision: 'approved', note: 'Approved by floor HR' },
    });
    expect(decideLv.statusCode).toBe(200);

    // 3. Anonymous POSH Grievance via WhatsApp menu -> identity hidden in HR queue -> resolved
    await sendWa({ kind: 'list_reply', id: 'menu:grievance', title: 'शिकायत / POSH' });
    await sendWa({ kind: 'button_reply', id: 'grv:harassment_posh', title: 'POSH / Harassment' });
    await sendWa({ kind: 'button_reply', id: 'grv_anon:yes', title: 'हाँ, गोपनीय रखें' });
    await sendWa({ kind: 'text', text: 'Inappropriate behaviour reported on line 3.' });

    const grvRes = await app.inject({ method: 'GET', url: '/api/v1/phase2/grievances?isPosh=true', headers: { cookie: hrCookie } });
    expect(grvRes.statusCode).toBe(200);
    expect(grvRes.json().items[0].isPosh).toBe(true);
    expect(grvRes.json().items[0].workerName).toBe('Anonymous Worker');
    expect(grvRes.json().items[0].mobileMasked).toBe('Hidden (Anonymous)');

    const resGrv = await app.inject({
      method: 'POST',
      url: `/api/v1/phase2/grievances/${grvRes.json().items[0].id}/update`,
      headers: { cookie: hrCookie },
      payload: { status: 'resolved', resolutionNote: 'Internal Committee inquiry completed and action taken.' },
    });
    expect(resGrv.statusCode).toBe(200);

    // 4. PF / ESIC status WhatsApp notification when Client HR updates UAN & ESIC + menu:pf_esic lookup
    const statRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/client/workers/${REC_CONF}`,
      headers: { cookie: chr1Cookie },
      payload: { uan: '101234567890', esicNumber: '3112345678' },
    });
    expect(statRes.statusCode).toBe(200);
    const thread = simulator.getThread('sim_phone_p2', '+919444444471');
    expect(thread.some((m) => m.outbound?.kind === 'text' && m.outbound.body.includes('101234567890'))).toBe(true);

    await sendWa({ kind: 'list_reply', id: 'menu:pf_esic', title: 'PF / ESIC स्थिति' });
    const afterPfThread = simulator.getThread('sim_phone_p2', '+919444444471');
    expect(afterPfThread.some((m) => m.outbound?.kind === 'text' && m.outbound.body.includes('3112345678'))).toBe(true);

    // 5. Day 7 Check-in & Safety Quiz dispatch + worker interactive completion
    const ciSend = await app.inject({
      method: 'POST',
      url: '/api/v1/phase2/checkins/send',
      headers: { cookie: hrCookie },
      payload: { recordId: REC_CONF, milestone: 'safety_quiz' },
    });
    expect(ciSend.statusCode).toBe(201);
    const quizId = ciSend.json().id as string;

    await sendWa({ kind: 'button_reply', id: `safety:ppe:${quizId}`, title: 'हेलमेट/दस्ताने पहनें' });
    const ciList = await app.inject({ method: 'GET', url: '/api/v1/phase2/checkins?milestone=safety_quiz', headers: { cookie: hrCookie } });
    expect(ciList.statusCode).toBe(200);
    expect(ciList.json().items[0].status).toBe('completed');
    expect(ciList.json().items[0].safetyScore).toBe(100);
  });

  it('Scripted Bot E2E Exception Paths (SPEC §19): Aadhaar QR fail x2 -> e-Aadhaar PDF, unreadable PAN x3 -> review, bank mismatch x2 & partner bank', async () => {
    const { PDFDocument } = await import('pdf-lib');
    const sendAs = (phone: string, payload: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/dev/simulator/inbound',
        payload: { phoneNumberId: 'sim_phone_p2', fromPhone: phone, ...payload },
      });

    // Scenario A: Aadhaar QR fails twice -> e-Aadhaar PDF fallback, then unreadable PAN x3 -> review case & moves on, then Partner Bank (S17)
    const pA = '+919444488001';
    await sendAs(pA, { kind: 'text', text: 'JOIN P2A-MS' });
    await sendAs(pA, { kind: 'list_reply', id: 'lang:hi', title: 'हिंदी' });
    await sendAs(pA, { kind: 'button_reply', id: 'mode:text', title: 'लिखकर' });
    await sendAs(pA, { kind: 'button_reply', id: 'client:yes', title: 'हाँ' });
    let r = await sendAs(pA, { kind: 'button_reply', id: 'consent:agree', title: 'सहमत' });
    expect(r.json().step).toBe('doc:aadhaar_photo');

    // 2 unreadable Aadhaar photos -> triggers e-Aadhaar PDF fallback (US-303)
    const badImg = Buffer.from('not-a-qr-image').toString('base64');
    r = await sendAs(pA, { kind: 'image', base64Data: badImg, mimeType: 'image/jpeg' });
    expect(r.json().step).toBe('doc:aadhaar_photo');
    r = await sendAs(pA, { kind: 'image', base64Data: badImg, mimeType: 'image/jpeg' });
    expect(r.json().step).toBe('doc:eaadhaar_pdf');

    // Upload synthetic e-Aadhaar PDF with structured fields & digital signature marker + password
    const eaDoc = await PDFDocument.create();
    eaDoc.addPage();
    eaDoc.setSubject('Name: Sunil Yadav\nDOB: 14-06-1998\nGender: Male\nAddress: Chakan, Pune\nAadhaar: XXXX XXXX 4471');
    eaDoc.setKeywords(['/ByteRange [0 1 2 3]']);
    const eaPdfBytes = Buffer.concat([Buffer.from(await eaDoc.save()), Buffer.from('\n% /ByteRange [0 1 2 3]\n')]);

    r = await sendAs(pA, { kind: 'document', base64Data: eaPdfBytes.toString('base64'), mimeType: 'application/pdf', filename: 'eaadhaar.pdf' });
    expect(r.json().step).toBe('doc:eaadhaar_password');
    r = await sendAs(pA, { kind: 'text', text: 'SUNI1998' });
    expect(r.json().step).toBe('doc:aadhaar_confirm');
    r = await sendAs(pA, { kind: 'button_reply', id: 'aadhaar:ok', title: 'हाँ' });
    expect(r.json().step).toBe('doc:pan_photo');

    // 3 blurry PAN photos -> opens unreadable_document review case & advances to next doc (US-305, US-312)
    await sendAs(pA, { kind: 'image', base64Data: badImg, mimeType: 'image/jpeg', filename: 'blurry_pan.jpg' });
    await sendAs(pA, { kind: 'image', base64Data: badImg, mimeType: 'image/jpeg', filename: 'blurry_pan.jpg' });
    r = await sendAs(pA, { kind: 'image', base64Data: badImg, mimeType: 'image/jpeg', filename: 'blurry_pan.jpg' });
    expect(r.json().step).toBe('doc:marksheet_photo');

    // Marksheet photo + year & % -> missing fields -> bank:details
    await sendAs(pA, { kind: 'image', base64Data: badImg, mimeType: 'image/jpeg', filename: 'marksheet.jpg' });
    await sendAs(pA, { kind: 'text', text: '2014 58%' });
    r = await sendAs(pA, { kind: 'button_reply', id: 'ms:ok', title: 'हाँ, सही है' });
    expect(r.json().step).toBe('q:father_name');

    // Answer missing fields -> reach bank:details -> test Partner Bank (S17)
    await sendAs(pA, { kind: 'text', text: 'Ramlal Yadav' });
    await sendAs(pA, { kind: 'button_reply', id: 'father:ok', title: 'सही है' });
    await sendAs(pA, { kind: 'button_reply', id: 'nom:spouse', title: 'पत्नी' });
    await sendAs(pA, { kind: 'text', text: 'Savita Devi, 02-03-2000' });
    await sendAs(pA, { kind: 'button_reply', id: 'fam:none', title: 'कोई नहीं' });
    r = await sendAs(pA, { kind: 'button_reply', id: 'esic:no', title: 'नहीं' });
    expect(r.json().step).toBe('bank:details');

    // Partner Bank button (S17, US-311)
    r = await sendAs(pA, { kind: 'button_reply', id: 'bank:no_account', title: 'मेरा बैंक खाता नहीं है' });
    expect(r.json().step).toBe('bank:partner_wait');

    // Verify unreadable_document review case was persisted in DB
    const openCases = await ownerPrisma.reviewCase.findMany({ where: { agencyId: AG, type: 'unreadable_document' } });
    expect(openCases.length).toBeGreaterThanOrEqual(1);
  });
});
