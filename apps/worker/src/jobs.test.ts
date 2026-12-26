import { createAdaptersFromEnv } from '@saathi/adapters';
import { SimulatorChannelAdapter } from '@saathi/channels';
import { encryptColumn } from '@saathi/core';
import { PrismaClient } from '@saathi/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  runApproverDigestJob,
  runManagerRollupJob,
  runMonthEndCloseJob,
  runPayslipsSendJob,
  runPurgePhotosJob,
  runRecruiterAlertsJob,
  runRetentionPurgeJob,
  runWorkerRemindersJob,
} from './jobs.js';

const OWNER_URL =
  process.env.DATABASE_TEST_URL ??
  'postgresql://saathi:saathi_dev@localhost:5432/saathi_test?schema=public';
const APP_URL =
  process.env.DATABASE_TEST_APP_URL ??
  'postgresql://saathi_app:saathi_app_dev@localhost:5432/saathi_test?schema=public';

const AG = '0194dddd-0001-7000-8000-000000000001';
const COMP = '0194dddd-0002-7000-8000-000000000001';
const CLI = '0194dddd-0003-7000-8000-000000000001';
const WANUM = '0194dddd-0004-7000-8000-000000000001';
const U_MGR = '0194dddd-0005-7000-8000-000000000001';
const U_REC = '0194dddd-0005-7000-8000-000000000002';
const U_APP1 = '0194dddd-0005-7000-8000-000000000003';
const U_APP2 = '0194dddd-0005-7000-8000-000000000004';
const W_SILENT = '0194dddd-0006-7000-8000-000000000001';
const W_WITHDRAWN = '0194dddd-0006-7000-8000-000000000002';
const W_CONF = '0194dddd-0006-7000-8000-000000000003';
const R_SILENT = '0194dddd-0007-7000-8000-000000000001';
const R_WITHDRAWN = '0194dddd-0007-7000-8000-000000000002';
const R_CONF = '0194dddd-0007-7000-8000-000000000003';

describe('@saathi/worker — Fake-Clock Scheduled Jobs & DPDP Purges (SPEC Section 15 & 18)', () => {
  const ownerPrisma = new PrismaClient({ datasources: { db: { url: OWNER_URL } } });
  const appPrisma = new PrismaClient({ datasources: { db: { url: APP_URL } } });
  const adapters = createAdaptersFromEnv();
  const channel = new SimulatorChannelAdapter();

  async function cleanup() {
    await ownerPrisma.payslip.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.documentItem.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.consentRecord.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.personalDetails.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.bankDetails.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.onboardingRecord.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.client.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.company.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.whatsAppNumber.deleteMany({ where: { id: WANUM } });
    await ownerPrisma.user.deleteMany({ where: { agencyId: AG } });
    await ownerPrisma.worker.deleteMany({ where: { id: { in: [W_SILENT, W_WITHDRAWN, W_CONF] } } });
    await ownerPrisma.agency.deleteMany({ where: { id: AG } });
  }

  beforeAll(async () => {
    await cleanup();
    const baseTime = new Date('2027-01-20T05:30:00Z'); // 11:00 IST

    await ownerPrisma.agency.create({
      data: { id: AG, name: 'OM Jobs', legalName: 'OM Jobs Pvt Ltd', consentEntityName: 'OM Jobs' },
    });
    await ownerPrisma.whatsAppNumber.create({
      data: {
        id: WANUM,
        agencyId: AG,
        mode: 'own',
        wabaId: 'waba_jobs',
        phoneNumberId: 'sim_phone_jobs',
        displayNumber: '+91 94444 10000',
        displayName: 'OM Jobs',
        accessToken: encryptColumn('tok'),
      },
    });
    await ownerPrisma.company.create({ data: { id: COMP, agencyId: AG, name: 'OM Jobs Co' } });
    await ownerPrisma.user.createMany({
      data: [
        { id: U_MGR, agencyId: AG, name: 'Priya Mgr', mobile: '+919444400001', roles: ['recruiter'], managesTeam: true },
        { id: U_REC, agencyId: AG, name: 'Manoj Rec', mobile: '+919444400002', roles: ['recruiter'], managerId: U_MGR },
        { id: U_APP1, agencyId: AG, name: 'Ravi App1', mobile: '+919444400003', roles: ['approver'] },
        { id: U_APP2, agencyId: AG, name: 'Anita App2', mobile: '+919444400004', roles: ['approver'] },
      ],
    });
    await ownerPrisma.client.create({
      data: {
        id: CLI,
        agencyId: AG,
        companyId: COMP,
        name: 'Jobs Factory',
        location: 'Pune',
        codePrefix: 'JBS',
        payslipDay: 7,
        monthEndDay: 31,
        clientHrEmails: ['hr@jobs.example'],
        payrollHeadUserId: U_APP1,
        approverStep1UserId: U_APP1,
        approverStep2UserId: U_APP2,
        reportingInfo: {},
      },
    });
    await ownerPrisma.worker.createMany({
      data: [
        { id: W_SILENT, phone: '+919444411111', language: 'hi' },
        { id: W_WITHDRAWN, phone: '+919444411112', language: 'hi' },
        { id: W_CONF, phone: '+919444411113', language: 'hi' },
      ],
    });

    // Silent worker (last reply 80 hours before Jan 25)
    await ownerPrisma.onboardingRecord.create({
      data: {
        id: R_SILENT,
        agencyId: AG,
        workerId: W_SILENT,
        clientId: CLI,
        recruiterId: U_REC,
        route: 'self',
        status: 'collecting_documents',
        currentStep: 'doc:pan_photo',
        lastWorkerReplyAt: baseTime,
      },
    });

    // Consent-withdrawn worker (closed 10 days before Jan 31)
    await ownerPrisma.onboardingRecord.create({
      data: {
        id: R_WITHDRAWN,
        agencyId: AG,
        workerId: W_WITHDRAWN,
        clientId: CLI,
        recruiterId: U_REC,
        route: 'self',
        status: 'closed',
        closedReason: 'consent_withdrawn',
        currentStep: 'closed',
        updatedAt: baseTime,
      },
    });
    await ownerPrisma.personalDetails.create({
      data: { id: '0194dddd-0008-7000-8000-000000000001', agencyId: AG, recordId: R_WITHDRAWN, version: 0, name: 'Withdrawn Worker' },
    });
    await ownerPrisma.consentRecord.create({
      data: {
        id: '0194dddd-0009-7000-8000-000000000001',
        agencyId: AG,
        recordId: R_WITHDRAWN,
        type: 'withdrawal',
        method: 'whatsapp_menu',
        textVersion: 'v1.1',
        evidence: {},
      },
    });

    // Confirmed worker with photo older than 24h & matched payslip due Feb 7 09:00 IST
    await ownerPrisma.onboardingRecord.create({
      data: {
        id: R_CONF,
        agencyId: AG,
        workerId: W_CONF,
        clientId: CLI,
        recruiterId: U_REC,
        route: 'self',
        status: 'confirmed',
        currentStep: 'onboarded',
        employeeCode: 'JBS-0001',
        version: 1,
        confirmedAt: baseTime,
      },
    });
    await adapters.storage.put('docs/pan_old.jpg', Buffer.from('fake-pan-img'));
    await ownerPrisma.documentItem.create({
      data: {
        id: '0194dddd-0010-7000-8000-000000000001',
        agencyId: AG,
        recordId: R_CONF,
        docType: 'pan',
        order: 2,
        status: 'verified',
        photoKey: 'docs/pan_old.jpg',
        confirmedAt: baseTime,
      },
    });
    await ownerPrisma.payslip.create({
      data: {
        id: '0194dddd-0011-7000-8000-000000000001',
        agencyId: AG,
        clientId: CLI,
        month: '2027-01',
        fileKey: 'payslips/jbs-0001.pdf',
        parsedCode: 'JBS-0001',
        recordId: R_CONF,
        matchStatus: 'matched',
        sendAt: new Date('2027-02-07T03:30:00Z'), // 09:00 IST
      },
    });
  });

  afterAll(async () => {
    await cleanup();
    await appPrisma.$disconnect();
    await ownerPrisma.$disconnect();
  });

  it('respects quiet hours (22:30 IST), flags notReplying at 72h, sends alerts, and auto-closes at month-end 23:59 IST', async () => {
    // 1. Quiet hours (22:30 IST = 17:00 UTC) -> 0 reminders sent
    const quiet = await runWorkerRemindersJob({
      prisma: appPrisma,
      channel,
      adapters,
      now: new Date('2027-01-24T17:00:00Z'),
    });
    expect(quiet.reminded).toBe(0);

    // 2. Daytime (Jan 24 11:00 IST = 96h silent) -> sends reminder & flags notReplyingSince!
    const day = await runWorkerRemindersJob({
      prisma: appPrisma,
      channel,
      adapters,
      now: new Date('2027-01-24T05:30:00Z'),
    });
    expect(day.flaggedNotReplying).toBeGreaterThanOrEqual(1);
    expect(day.reminded).toBeGreaterThanOrEqual(1);

    // 3. Recruiter & Manager alerts
    const recAlerts = await runRecruiterAlertsJob({ prisma: appPrisma, channel, adapters, now: new Date('2027-01-24T04:30:00Z') });
    expect(recAlerts.alertsSent).toBeGreaterThanOrEqual(1);
    const mgrRollups = await runManagerRollupJob({ prisma: appPrisma, channel, adapters });
    expect(mgrRollups.rollupsSent).toBeGreaterThanOrEqual(1);
    await runApproverDigestJob({ prisma: appPrisma, channel, adapters });

    // 4. Month-end auto-close at Jan 31 23:59 IST (18:29 UTC) -> closes R_SILENT, keeps R_CONF confirmed
    const closed = await runMonthEndCloseJob({
      prisma: appPrisma,
      channel,
      adapters,
      now: new Date('2027-01-31T18:29:00Z'),
    });
    expect(closed.closedCount).toBeGreaterThanOrEqual(1);
    const silentAfter = await ownerPrisma.onboardingRecord.findUnique({ where: { id: R_SILENT } });
    expect(silentAfter?.status).toBe('closed');
    expect(silentAfter?.closedReason).toBe('no_reply_month_end');
  });

  it('delivers matched payslips at 09:00 IST, purges 24h+ document photos, and purges withdrawn personal data after 7d (keeping ConsentRecord)', async () => {
    const ps = await runPayslipsSendJob({
      prisma: appPrisma,
      channel,
      adapters,
      now: new Date('2027-02-07T03:35:00Z'),
    });
    expect(ps.sentCount).toBeGreaterThanOrEqual(1);

    const photos = await runPurgePhotosJob({
      prisma: appPrisma,
      channel,
      adapters,
      now: new Date('2027-01-22T06:00:00Z'),
    });
    expect(photos.purgedCount).toBeGreaterThanOrEqual(1);
    expect(await adapters.storage.get('docs/pan_old.jpg')).toBeNull();

    // Update R_WITHDRAWN.updatedAt in DB directly to 10 days ago to test 7-day retention purge
    await ownerPrisma.$executeRaw`UPDATE onboarding_records SET updated_at = '2027-01-20T05:30:00Z' WHERE id = ${R_WITHDRAWN}`;
    const retention = await runRetentionPurgeJob({
      prisma: appPrisma,
      channel,
      adapters,
      now: new Date('2027-01-31T00:00:00Z'),
    });
    expect(retention.withdrawnPurged).toBeGreaterThanOrEqual(1);

    // PersonalDetails deleted, ConsentRecord preserved (SPEC Section 9.4)!
    const pdLeft = await ownerPrisma.personalDetails.count({ where: { recordId: R_WITHDRAWN } });
    const consentLeft = await ownerPrisma.consentRecord.count({ where: { recordId: R_WITHDRAWN } });
    expect(pdLeft).toBe(0);
    expect(consentLeft).toBe(1);
  });
});
