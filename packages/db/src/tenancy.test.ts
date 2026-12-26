import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PrismaClient,
  TenancyViolationError,
  createGuardedBasePrisma,
  createScopedPrisma,
  withAgencyTx,
  withPlatformTx,
} from './index.js';

const OWNER_URL =
  process.env.DATABASE_TEST_URL ??
  'postgresql://saathi:saathi_dev@localhost:5432/saathi_test?schema=public';
const APP_URL =
  process.env.DATABASE_TEST_APP_URL ??
  'postgresql://saathi_app:saathi_app_dev@localhost:5432/saathi_test?schema=public';

const AGENCY_A = '0194ffff-0001-7000-8000-00000000000a';
const AGENCY_B = '0194ffff-0001-7000-8000-00000000000b';
const COMP_A = '0194ffff-0002-7000-8000-00000000000a';
const COMP_B = '0194ffff-0002-7000-8000-00000000000b';
const CLIENT_A = '0194ffff-0003-7000-8000-00000000000a';
const CLIENT_B = '0194ffff-0003-7000-8000-00000000000b';
const WORKER_SHARED = '0194ffff-0004-7000-8000-000000000001';
const RECORD_A = '0194ffff-0005-7000-8000-00000000000a';
const RECORD_B = '0194ffff-0005-7000-8000-00000000000b';

describe('@saathi/db — Multi-Agency Tenancy Guard & PostgreSQL RLS (SPEC Section 5 & US-709)', () => {
  const ownerPrisma = new PrismaClient({ datasources: { db: { url: OWNER_URL } } });
  const appPrisma = new PrismaClient({ datasources: { db: { url: APP_URL } } });

  beforeAll(async () => {
    // Clean up any leftover rows from prior runs using owner role
    await ownerPrisma.personalDetails.deleteMany({ where: { id: { in: [RECORD_A, RECORD_B] } } });
    await ownerPrisma.onboardingRecord.deleteMany({ where: { id: { in: [RECORD_A, RECORD_B] } } });
    await ownerPrisma.workerAgencyLink.deleteMany({ where: { workerId: WORKER_SHARED } });
    await ownerPrisma.worker.deleteMany({ where: { id: WORKER_SHARED } });
    await ownerPrisma.client.deleteMany({ where: { id: { in: [CLIENT_A, CLIENT_B] } } });
    await ownerPrisma.company.deleteMany({ where: { id: { in: [COMP_A, COMP_B] } } });
    await ownerPrisma.agency.deleteMany({ where: { id: { in: [AGENCY_A, AGENCY_B] } } });

    // Create two completely separate agencies sharing the same Worker phone (SPEC Section 5 rule 2)
    await ownerPrisma.agency.createMany({
      data: [
        { id: AGENCY_A, name: 'Agency Alpha', legalName: 'Alpha Pvt Ltd', consentEntityName: 'Alpha' },
        { id: AGENCY_B, name: 'Agency Beta', legalName: 'Beta Pvt Ltd', consentEntityName: 'Beta' },
      ],
    });
    await ownerPrisma.company.createMany({
      data: [
        { id: COMP_A, agencyId: AGENCY_A, name: 'Alpha Staffing' },
        { id: COMP_B, agencyId: AGENCY_B, name: 'Beta Staffing' },
      ],
    });
    await ownerPrisma.client.createMany({
      data: [
        {
          id: CLIENT_A,
          agencyId: AGENCY_A,
          companyId: COMP_A,
          name: 'Alpha Factory',
          location: 'Pune',
          codePrefix: 'ALP',
          payslipDay: 7,
          clientHrEmails: ['hr@alpha.example'],
          payrollHeadUserId: 'u1',
          approverStep1UserId: 'u2',
          approverStep2UserId: 'u3',
          reportingInfo: {},
        },
        {
          id: CLIENT_B,
          agencyId: AGENCY_B,
          companyId: COMP_B,
          name: 'Beta Factory',
          location: 'Chennai',
          codePrefix: 'ALP', // Same prefix allowed in a different agency!
          payslipDay: 5,
          clientHrEmails: ['hr@beta.example'],
          payrollHeadUserId: 'u4',
          approverStep1UserId: 'u5',
          approverStep2UserId: 'u6',
          reportingInfo: {},
        },
      ],
    });
    await ownerPrisma.worker.create({
      data: { id: WORKER_SHARED, phone: '+919000099999', language: 'hi' },
    });
    await ownerPrisma.onboardingRecord.createMany({
      data: [
        {
          id: RECORD_A,
          agencyId: AGENCY_A,
          workerId: WORKER_SHARED,
          clientId: CLIENT_A,
          route: 'self',
          status: 'collecting_documents',
          currentStep: 'doc:pan_photo',
        },
        {
          id: RECORD_B,
          agencyId: AGENCY_B,
          workerId: WORKER_SHARED,
          clientId: CLIENT_B,
          route: 'self',
          status: 'confirmed',
          currentStep: 'onboarded',
        },
      ],
    });
    await ownerPrisma.personalDetails.createMany({
      data: [
        { id: RECORD_A, agencyId: AGENCY_A, recordId: RECORD_A, version: 0, name: 'Worker In Alpha' },
        { id: RECORD_B, agencyId: AGENCY_B, recordId: RECORD_B, version: 1, name: 'Worker In Beta' },
      ],
    });
  });

  afterAll(async () => {
    await ownerPrisma.personalDetails.deleteMany({ where: { id: { in: [RECORD_A, RECORD_B] } } });
    await ownerPrisma.onboardingRecord.deleteMany({ where: { id: { in: [RECORD_A, RECORD_B] } } });
    await ownerPrisma.worker.deleteMany({ where: { id: WORKER_SHARED } });
    await ownerPrisma.client.deleteMany({ where: { id: { in: [CLIENT_A, CLIENT_B] } } });
    await ownerPrisma.company.deleteMany({ where: { id: { in: [COMP_A, COMP_B] } } });
    await ownerPrisma.agency.deleteMany({ where: { id: { in: [AGENCY_A, AGENCY_B] } } });
    await appPrisma.$disconnect();
    await ownerPrisma.$disconnect();
  });

  it('Layer 1 (Prisma guard): blocks unscoped queries on agency-scoped models', async () => {
    const guarded = createGuardedBasePrisma(ownerPrisma);
    await expect(guarded.onboardingRecord.findMany()).rejects.toThrow(TenancyViolationError);
    await expect(guarded.client.findMany()).rejects.toThrow(TenancyViolationError);
  });

  it('Layer 1 (Scoped Prisma): isolates queries and rejects explicit cross-agency reads', async () => {
    const dbA = createScopedPrisma(ownerPrisma, AGENCY_A);
    const recordsA = await dbA.onboardingRecord.findMany();
    expect(recordsA.map((r) => r.id)).toEqual([RECORD_A]);

    // Attempting to fetch Agency B's record by unique ID returns null
    const crossUnique = await dbA.onboardingRecord.findUnique({ where: { id: RECORD_B } });
    expect(crossUnique).toBeNull();

    // Explicitly passing agencyId=AGENCY_B inside AGENCY_A throws TenancyViolationError
    await expect(
      dbA.onboardingRecord.findMany({ where: { agencyId: AGENCY_B } }),
    ).rejects.toThrow(TenancyViolationError);
  });

  it('Layer 2 (PostgreSQL RLS via saathi_app): enforces tenant isolation even on raw queries', async () => {
    // Without setting app.agency_id, RLS returns 0 rows
    const noContextRows = await appPrisma.onboardingRecord.findMany();
    expect(noContextRows).toHaveLength(0);

    // Inside Agency A transaction, ONLY Agency A rows are visible — even without a WHERE clause!
    const rowsA = await withAgencyTx(appPrisma, AGENCY_A, (tx) => tx.onboardingRecord.findMany());
    expect(rowsA.map((r) => r.id)).toEqual([RECORD_A]);

    // Inside Agency B transaction, ONLY Agency B rows are visible
    const rowsB = await withAgencyTx(appPrisma, AGENCY_B, (tx) => tx.onboardingRecord.findMany());
    expect(rowsB.map((r) => r.id)).toEqual([RECORD_B]);

    // Even querying directly by Agency B's primary key inside Agency A returns null via RLS
    const crossById = await withAgencyTx(appPrisma, AGENCY_A, (tx) =>
      tx.onboardingRecord.findUnique({ where: { id: RECORD_B } }),
    );
    expect(crossById).toBeNull();
  });

  it('Layer 2 (PostgreSQL RLS): platform_bypass cannot read worker personal data (SPEC Section 3 & 5)', async () => {
    const personalUnderPlatform = await withPlatformTx(appPrisma, (tx) =>
      tx.personalDetails.findMany(),
    );
    expect(personalUnderPlatform).toHaveLength(0);

    const recordsUnderPlatform = await withPlatformTx(appPrisma, (tx) =>
      tx.onboardingRecord.findMany(),
    );
    expect(recordsUnderPlatform).toHaveLength(0);

    // Platform CAN see agency org tables like companies when platform_bypass is on
    const companiesUnderPlatform = await withPlatformTx(appPrisma, (tx) => tx.company.findMany());
    expect(companiesUnderPlatform.length).toBeGreaterThanOrEqual(2);
  });
});
