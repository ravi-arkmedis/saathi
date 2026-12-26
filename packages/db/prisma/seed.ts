import crypto from 'node:crypto';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

// Deterministic synthetic IDs for idempotent seeding (UUID v7 shaped)
export const SEED_IDS = {
  agencyOm: '01940000-0001-7000-8000-000000000001',
  waNumberOm: '01940000-0002-7000-8000-000000000001',

  companyStaffing: '01940000-0003-7000-8000-000000000001',
  companyFacility: '01940000-0003-7000-8000-000000000002',
  companyIndustrial: '01940000-0003-7000-8000-000000000003',

  clientApex: '01940000-0004-7000-8000-000000000001',
  clientKaveri: '01940000-0004-7000-8000-000000000002',
  clientNova: '01940000-0004-7000-8000-000000000003',
  clientSundaram: '01940000-0004-7000-8000-000000000004',
  clientDelta: '01940000-0004-7000-8000-000000000005',

  userPlatformAdmin: '01940000-0005-7000-8000-000000000000',
  userOmAdmin: '01940000-0005-7000-8000-000000000001',
  userHrReviewer: '01940000-0005-7000-8000-000000000002',
  userRaviSingh: '01940000-0005-7000-8000-000000000003', // Step-1 approver
  userAnitaSharma: '01940000-0005-7000-8000-000000000004', // Step-2 approver
  userNehaGupta: '01940000-0005-7000-8000-000000000005', // Payroll head
  userKavyaRao: '01940000-0005-7000-8000-000000000006', // Client HR (Apex CLI01)
  userPriyaNair: '01940000-0005-7000-8000-000000000007', // Recruiter Manager
  userArunPillai: '01940000-0005-7000-8000-000000000008', // Recruiter Manager
  userManojSharma: '01940000-0005-7000-8000-000000000009', // Recruiter MS
  userSameerKhan: '01940000-0005-7000-8000-000000000010',
  userLakshmiR: '01940000-0005-7000-8000-000000000011',
  userDeepakVerma: '01940000-0005-7000-8000-000000000012',
  userIrfanAli: '01940000-0005-7000-8000-000000000013',

  formAppointment: '01940000-0006-7000-8000-000000000001',
  formPf11: '01940000-0006-7000-8000-000000000002',
  formEsicDecl: '01940000-0006-7000-8000-000000000003',
  formCompanyRules: '01940000-0006-7000-8000-000000000004',
};

function encryptDevField(plaintext: string): string {
  const keysJson = process.env.ENC_KEYS ?? '{"v1":"MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY="}';
  const keyId = process.env.ENC_KEY_CURRENT ?? 'v1';
  const keys = JSON.parse(keysJson) as Record<string, string>;
  const keyBuf = Buffer.from(keys[keyId]!, 'base64');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${keyId}:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

async function seed() {
  console.log('Seeding Saathi database with synthetic OM Group data (SPEC 19.3)...');

  // 1. Agency #1: OM Group
  await prisma.agency.upsert({
    where: { id: SEED_IDS.agencyOm },
    update: {},
    create: {
      id: SEED_IDS.agencyOm,
      name: 'OM Group',
      legalName: 'OM Group Staffing Solutions Pvt. Ltd.',
      status: 'active',
      consentEntityName: 'OM Group',
      defaultLanguage: 'hi',
    },
  });

  // 2. WhatsApp Number (Simulator / Dev number for OM Group)
  await prisma.whatsAppNumber.upsert({
    where: { id: SEED_IDS.waNumberOm },
    update: {},
    create: {
      id: SEED_IDS.waNumberOm,
      agencyId: SEED_IDS.agencyOm,
      mode: 'own',
      wabaId: 'sim_waba_om_001',
      phoneNumberId: 'sim_phone_om_001',
      displayNumber: '+91 90000 10000',
      displayName: 'OM Group · Workforce',
      accessToken: encryptDevField('sim-dev-token-not-live'),
      status: 'active',
    },
  });

  // 3. Companies (3 companies under OM Group)
  const companies = [
    { id: SEED_IDS.companyStaffing, name: 'OM Staffing Services' },
    { id: SEED_IDS.companyFacility, name: 'OM Facility Services' },
    { id: SEED_IDS.companyIndustrial, name: 'OM Industrial Manpower' },
  ];
  for (const c of companies) {
    await prisma.company.upsert({
      where: { id: c.id },
      update: {},
      create: { id: c.id, agencyId: SEED_IDS.agencyOm, name: c.name, status: 'active' },
    });
  }

  // 4. Users (Reserved test phone range +9190000000XX, .example emails)
  const users = [
    {
      id: SEED_IDS.userPlatformAdmin,
      agencyId: null,
      name: 'Vishal (Saathi Platform)',
      mobile: '+919000000000',
      email: 'vishal@saathi.example',
      roles: ['platform_admin'] as const,
      mfaEnabled: true,
      totpSecret: encryptDevField('JBSWY3DPEHPK3PXP'),
    },
    {
      id: SEED_IDS.userOmAdmin,
      agencyId: SEED_IDS.agencyOm,
      name: 'Om Prakash Admin',
      mobile: '+919000000001',
      email: 'admin@omgroup.example',
      roles: ['admin'] as const,
      mfaEnabled: true,
      totpSecret: encryptDevField('JBSWY3DPEHPK3PXP'),
    },
    {
      id: SEED_IDS.userHrReviewer,
      agencyId: SEED_IDS.agencyOm,
      name: 'Sunita Deshmukh',
      mobile: '+919000000002',
      email: 'hr@omgroup.example',
      roles: ['hr'] as const,
      mfaEnabled: false,
    },
    {
      id: SEED_IDS.userRaviSingh,
      agencyId: SEED_IDS.agencyOm,
      name: 'Ravi Singh',
      mobile: '+919000000003',
      email: 'ravi.singh@omgroup.example',
      roles: ['approver'] as const,
      clientScope: [SEED_IDS.clientApex, SEED_IDS.clientKaveri, SEED_IDS.clientNova, SEED_IDS.clientSundaram, SEED_IDS.clientDelta],
      mfaEnabled: true,
      totpSecret: encryptDevField('JBSWY3DPEHPK3PXP'),
    },
    {
      id: SEED_IDS.userAnitaSharma,
      agencyId: SEED_IDS.agencyOm,
      name: 'Anita Sharma',
      mobile: '+919000000004',
      email: 'anita.sharma@omgroup.example',
      roles: ['approver'] as const,
      clientScope: [SEED_IDS.clientApex, SEED_IDS.clientKaveri, SEED_IDS.clientNova, SEED_IDS.clientSundaram, SEED_IDS.clientDelta],
      mfaEnabled: true,
      totpSecret: encryptDevField('JBSWY3DPEHPK3PXP'),
    },
    {
      id: SEED_IDS.userNehaGupta,
      agencyId: SEED_IDS.agencyOm,
      name: 'Neha Gupta',
      mobile: '+919000000005',
      email: 'neha.gupta@omgroup.example',
      roles: ['payroll'] as const,
      mfaEnabled: true,
      totpSecret: encryptDevField('JBSWY3DPEHPK3PXP'),
    },
    {
      id: SEED_IDS.userKavyaRao,
      agencyId: SEED_IDS.agencyOm,
      name: 'Kavya Rao',
      mobile: '+919000000006',
      email: 'kavya@apexautoparts.example',
      roles: ['client_hr'] as const,
      clientScope: [SEED_IDS.clientApex],
      clientId: SEED_IDS.clientApex,
      mfaEnabled: false,
    },
    {
      id: SEED_IDS.userPriyaNair,
      agencyId: SEED_IDS.agencyOm,
      name: 'Priya Nair',
      mobile: '+919000000007',
      email: 'priya.nair@omgroup.example',
      roles: ['recruiter'] as const,
      managesTeam: true,
      mfaEnabled: false,
    },
    {
      id: SEED_IDS.userArunPillai,
      agencyId: SEED_IDS.agencyOm,
      name: 'Arun Pillai',
      mobile: '+919000000008',
      email: 'arun.pillai@omgroup.example',
      roles: ['recruiter'] as const,
      managesTeam: true,
      mfaEnabled: false,
    },
    {
      id: SEED_IDS.userManojSharma,
      agencyId: SEED_IDS.agencyOm,
      name: 'Manoj Sharma',
      mobile: '+919000000009',
      email: 'manoj.sharma@omgroup.example',
      roles: ['recruiter'] as const,
      managerId: SEED_IDS.userPriyaNair,
      clientScope: [SEED_IDS.clientApex, SEED_IDS.clientDelta],
      mfaEnabled: false,
      language: 'hi' as const,
    },
    {
      id: SEED_IDS.userSameerKhan,
      agencyId: SEED_IDS.agencyOm,
      name: 'Sameer Khan',
      mobile: '+919000000010',
      email: 'sameer.khan@omgroup.example',
      roles: ['recruiter'] as const,
      managerId: SEED_IDS.userPriyaNair,
      clientScope: [SEED_IDS.clientApex, SEED_IDS.clientNova],
      mfaEnabled: false,
    },
    {
      id: SEED_IDS.userLakshmiR,
      agencyId: SEED_IDS.agencyOm,
      name: 'Lakshmi R',
      mobile: '+919000000011',
      email: 'lakshmi.r@omgroup.example',
      roles: ['recruiter'] as const,
      managerId: SEED_IDS.userArunPillai,
      clientScope: [SEED_IDS.clientKaveri, SEED_IDS.clientSundaram],
      mfaEnabled: false,
    },
    {
      id: SEED_IDS.userDeepakVerma,
      agencyId: SEED_IDS.agencyOm,
      name: 'Deepak Verma',
      mobile: '+919000000012',
      email: 'deepak.verma@omgroup.example',
      roles: ['recruiter'] as const,
      managerId: SEED_IDS.userArunPillai,
      clientScope: [SEED_IDS.clientNova],
      mfaEnabled: false,
    },
    {
      id: SEED_IDS.userIrfanAli,
      agencyId: SEED_IDS.agencyOm,
      name: 'Irfan Ali',
      mobile: '+919000000013',
      email: 'irfan.ali@omgroup.example',
      roles: ['recruiter'] as const,
      managerId: SEED_IDS.userPriyaNair,
      status: 'invited' as const,
      mfaEnabled: false,
    },
  ];

  for (const u of users) {
    await prisma.user.upsert({
      where: { id: u.id },
      update: {},
      create: {
        id: u.id,
        agencyId: u.agencyId,
        name: u.name,
        mobile: u.mobile,
        email: u.email,
        roles: [...u.roles],
        clientScope: u.clientScope ?? [],
        clientId: u.clientId ?? null,
        managesTeam: u.managesTeam ?? false,
        managerId: u.managerId ?? null,
        mfaEnabled: u.mfaEnabled,
        totpSecret: u.totpSecret ?? null,
        status: u.status ?? 'active',
        language: u.language ?? 'en',
      },
    });
  }

  // 5. Clients (CLI01..CLI05)
  const clients = [
    {
      id: SEED_IDS.clientApex,
      companyId: SEED_IDS.companyStaffing,
      name: 'Apex Auto Parts',
      location: 'Chakan',
      codePrefix: 'CLI01',
      nextCodeNumber: 148, // CLI01-0147 issued to Sunil Yadav
      codePrefixLocked: true,
      payslipDay: 7,
      monthEndDay: 31,
      clientHrEmails: ['hr@apexautoparts.example', 'kavya@apexautoparts.example'],
      googleSheetEnabled: true,
      salaryStructureEnabled: true,
      sheetTabName: 'CLI01 Apex Auto Parts',
      reportingInfo: {
        gate: 'Gate 2, Chakan MIDC Phase II',
        time: '08:30 AM',
        supervisor: 'Rajesh Kulkarni',
        contact: '+91 90000 20001',
      },
    },
    {
      id: SEED_IDS.clientKaveri,
      companyId: SEED_IDS.companyStaffing,
      name: 'Kaveri Textiles',
      location: 'Tiruppur',
      codePrefix: 'CLI02',
      nextCodeNumber: 1,
      codePrefixLocked: false,
      payslipDay: 5,
      monthEndDay: 30,
      clientHrEmails: ['hr@kaveritextiles.example'],
      googleSheetEnabled: false,
      salaryStructureEnabled: false,
      sheetTabName: 'CLI02 Kaveri Textiles',
      reportingInfo: { gate: 'Main Gate, Avinashi Road', time: '09:00 AM', supervisor: 'Senthil K' },
    },
    {
      id: SEED_IDS.clientNova,
      companyId: SEED_IDS.companyFacility,
      name: 'Nova Foods',
      location: 'Sri City',
      codePrefix: 'CLI03',
      nextCodeNumber: 1,
      codePrefixLocked: false,
      payslipDay: 10,
      monthEndDay: 31,
      clientHrEmails: ['hr@novafoods.example'],
      googleSheetEnabled: false,
      salaryStructureEnabled: true,
      sheetTabName: 'CLI03 Nova Foods',
      reportingInfo: { gate: 'North Gate, Sri City', time: '08:00 AM', supervisor: 'Prakash Rao' },
    },
    {
      id: SEED_IDS.clientSundaram,
      companyId: SEED_IDS.companyIndustrial,
      name: 'Sundaram Packaging',
      location: 'Hosur',
      codePrefix: 'CLI04',
      nextCodeNumber: 1,
      codePrefixLocked: false,
      payslipDay: 7,
      monthEndDay: 31,
      clientHrEmails: ['hr@sundarampackaging.example'],
      googleSheetEnabled: false,
      salaryStructureEnabled: false,
      sheetTabName: 'CLI04 Sundaram Packaging',
      reportingInfo: { gate: 'SIPCO Gate 1, Hosur', time: '08:30 AM', supervisor: 'Karthik M' },
    },
    {
      id: SEED_IDS.clientDelta,
      companyId: SEED_IDS.companyIndustrial,
      name: 'Delta Warehousing',
      location: 'Bhiwandi',
      codePrefix: 'CLI05',
      nextCodeNumber: 1,
      codePrefixLocked: false,
      payslipDay: 1,
      monthEndDay: 31,
      clientHrEmails: ['hr@deltawarehousing.example'],
      googleSheetEnabled: true,
      salaryStructureEnabled: false,
      sheetTabName: 'CLI05 Delta Warehousing',
      reportingInfo: { gate: 'Bay 4, Bhiwandi Hub', time: '09:00 AM', supervisor: 'Sandeep Patil' },
    },
  ];

  for (const cl of clients) {
    await prisma.client.upsert({
      where: { id: cl.id },
      update: {},
      create: {
        ...cl,
        agencyId: SEED_IDS.agencyOm,
        payrollHeadUserId: SEED_IDS.userNehaGupta,
        approverStep1UserId: SEED_IDS.userRaviSingh,
        approverStep2UserId: SEED_IDS.userAnitaSharma,
        status: 'active',
      },
    });
  }

  // 6. Client Document Rules for Apex Auto Parts (CLI01): Aadhaar, PAN, 10th, Bank
  const apexDocRules = [
    { docType: 'aadhaar' as const, required: true, order: 1 },
    { docType: 'pan' as const, required: true, order: 2 },
    { docType: 'marksheet_10' as const, required: true, order: 3, extraQuestions: { askYearAndPercent: true } },
    { docType: 'bank' as const, required: true, order: 4 },
  ];
  for (const r of apexDocRules) {
    await prisma.clientDocumentRule.upsert({
      where: { clientId_docType: { clientId: SEED_IDS.clientApex, docType: r.docType } },
      update: {},
      create: {
        id: `01940000-0007-7000-8000-00000000000${r.order}`,
        agencyId: SEED_IDS.agencyOm,
        clientId: SEED_IDS.clientApex,
        docType: r.docType,
        required: r.required,
        order: r.order,
        extraQuestions: r.extraQuestions ?? undefined,
      },
    });
  }

  // 7. Form Templates & Apex Form Rules
  const templates = [
    { id: SEED_IDS.formAppointment, name: 'Appointment Letter', method: 'otp' as const, order: 1 },
    { id: SEED_IDS.formPf11, name: 'PF Form 11', method: 'drawn_signature' as const, order: 2 },
    { id: SEED_IDS.formEsicDecl, name: 'ESIC Declaration', method: 'otp' as const, order: 3 },
    { id: SEED_IDS.formCompanyRules, name: 'Company Rules & Safety', method: 'otp' as const, order: 4 },
  ];
  for (const t of templates) {
    await prisma.formTemplate.upsert({
      where: { id: t.id },
      update: {},
      create: {
        id: t.id,
        agencyId: SEED_IDS.agencyOm,
        name: t.name,
        version: 1,
        files: {
          hi: { pdfKey: `templates/${t.id}/hi.pdf`, audioKey: `templates/${t.id}/hi.ogg` },
          or: { pdfKey: `templates/${t.id}/or.pdf`, audioKey: `templates/${t.id}/or.ogg` },
          bn: { pdfKey: `templates/${t.id}/bn.pdf`, audioKey: `templates/${t.id}/bn.ogg` },
          en: { pdfKey: `templates/${t.id}/en.pdf`, audioKey: `templates/${t.id}/en.ogg` },
        },
        mergeFields: ['name', 'fatherName', 'dob', 'clientName', 'joiningDate'],
        active: true,
      },
    });

    await prisma.clientFormRule.upsert({
      where: { clientId_formTemplateId: { clientId: SEED_IDS.clientApex, formTemplateId: t.id } },
      update: {},
      create: {
        id: `01940000-0008-7000-8000-00000000000${t.order}`,
        agencyId: SEED_IDS.agencyOm,
        clientId: SEED_IDS.clientApex,
        formTemplateId: t.id,
        consentMethod: t.method,
        order: t.order,
      },
    });
  }

  // 8. Recruiter-Client QR mappings (Manoj Sharma -> CLI01-MS, CLI05-MS)
  const rcMappings = [
    {
      id: '01940000-0009-7000-8000-000000000001',
      recruiterId: SEED_IDS.userManojSharma,
      clientId: SEED_IDS.clientApex,
      shortCode: 'MS',
      qrToken: 'qr_cli01_ms_v1',
    },
    {
      id: '01940000-0009-7000-8000-000000000002',
      recruiterId: SEED_IDS.userManojSharma,
      clientId: SEED_IDS.clientDelta,
      shortCode: 'MS',
      qrToken: 'qr_cli05_ms_v1',
    },
    {
      id: '01940000-0009-7000-8000-000000000003',
      recruiterId: SEED_IDS.userSameerKhan,
      clientId: SEED_IDS.clientApex,
      shortCode: 'SK',
      qrToken: 'qr_cli01_sk_v1',
    },
  ];
  for (const rc of rcMappings) {
    await prisma.recruiterClient.upsert({
      where: { id: rc.id },
      update: {},
      create: { ...rc, agencyId: SEED_IDS.agencyOm, active: true },
    });
  }

  // 9. Synthetic Workers at various onboarding stages (SPEC 19.3)
  const now = new Date();
  const daysAgo = (d: number) => new Date(now.getTime() - d * 24 * 60 * 60 * 1000);

  const seedWorkers = [
    {
      idx: '01',
      name: 'Sunil Yadav',
      phone: '+919000044471',
      status: 'confirmed' as const,
      step: 'onboarded',
      employeeCode: 'CLI01-0147',
      position: 'Assembly Operator',
      monthlySalary: 16500,
      version: 1,
      confirmedAt: daysAgo(2),
      aadhaarLast4: '4471',
    },
    {
      idx: '02',
      name: 'Arjun Patel',
      phone: '+919000044472',
      status: 'awaiting_approval_2' as const,
      step: 'wait:approval',
      aadhaarLast4: '5512',
    },
    {
      idx: '03',
      name: 'Rakesh Paswan',
      phone: '+919000044473',
      status: 'in_review' as const,
      step: 'doc:eaadhaar_pdf',
      reviewType: 'aadhaar_unverified' as const,
    },
    {
      idx: '04',
      name: 'Gopal Das',
      phone: '+919000044474',
      status: 'collecting_documents' as const,
      step: 'doc:pan_photo',
      notReplyingSince: daysAgo(6),
      lastWorkerReplyAt: daysAgo(6),
    },
    {
      idx: '05',
      name: 'Bablu Maurya',
      phone: '+919000044475',
      status: 'in_review' as const,
      step: 'doc:marksheet_photo',
      reviewType: 'unreadable_document' as const,
    },
    {
      idx: '06',
      name: 'Meena Kumari',
      phone: '+919000044476',
      status: 'awaiting_approval_1' as const,
      step: 'wait:approval',
      aadhaarLast4: '8820',
    },
    {
      idx: '07',
      name: 'Raju Gond',
      phone: '+919000044477',
      status: 'sent_back' as const,
      step: 'sent_back_fix',
      aadhaarLast4: '3319',
    },
    {
      idx: '08',
      name: 'Pooja Sahu',
      phone: '+919000044478',
      status: 'forms_pending' as const,
      step: 'forms:send',
      aadhaarLast4: '6204',
    },
    {
      idx: '09',
      name: 'Imran Shaikh',
      phone: '+919000044479',
      status: 'collecting_documents' as const,
      step: 'bank:details',
      aadhaarLast4: '7190',
    },
    {
      idx: '10',
      name: 'Bhola Ram',
      phone: '+919000044480',
      status: 'awaiting_worker_confirmation' as const,
      step: 'summary',
      aadhaarLast4: '2918',
    },
    {
      idx: '11',
      name: 'Arvind Kumar',
      phone: '+919000044481',
      status: 'identity_confirmed' as const,
      step: 'consent',
    },
  ];

  let sunilRecordId = '';

  for (const sw of seedWorkers) {
    const workerId = `01940000-0010-7000-8000-0000000000${sw.idx}`;
    const recordId = `01940000-0011-7000-8000-0000000000${sw.idx}`;
    if (sw.idx === '01') sunilRecordId = recordId;

    await prisma.worker.upsert({
      where: { id: workerId },
      update: {},
      create: { id: workerId, phone: sw.phone, language: 'hi', replyMode: 'voice' },
    });

    await prisma.workerAgencyLink.upsert({
      where: { agencyId_workerId: { agencyId: SEED_IDS.agencyOm, workerId } },
      update: {},
      create: {
        id: `01940000-0012-7000-8000-0000000000${sw.idx}`,
        agencyId: SEED_IDS.agencyOm,
        workerId,
        displayName: sw.name,
        lastInboundAt: sw.lastWorkerReplyAt ?? daysAgo(1),
      },
    });

    await prisma.onboardingRecord.upsert({
      where: { id: recordId },
      update: {},
      create: {
        id: recordId,
        agencyId: SEED_IDS.agencyOm,
        workerId,
        clientId: SEED_IDS.clientApex,
        recruiterId: SEED_IDS.userManojSharma,
        route: 'self',
        status: sw.status,
        currentStep: sw.step,
        employeeCode: sw.employeeCode ?? null,
        joiningDate: sw.confirmedAt ?? daysAgo(0),
        position: sw.position ?? null,
        monthlySalary: sw.monthlySalary ?? null,
        version: sw.version ?? 0,
        confirmedAt: sw.confirmedAt ?? null,
        lastWorkerReplyAt: sw.lastWorkerReplyAt ?? daysAgo(1),
        notReplyingSince: sw.notReplyingSince ?? null,
      },
    });

    if (sw.aadhaarLast4) {
      await prisma.personalDetails.upsert({
        where: { recordId_version: { recordId, version: sw.version ?? 0 } },
        update: {},
        create: {
          id: `01940000-0013-7000-8000-0000000000${sw.idx}`,
          agencyId: SEED_IDS.agencyOm,
          recordId,
          version: sw.version ?? 0,
          name: sw.name,
          fatherName: encryptDevField('Ramnath Yadav'),
          dob: encryptDevField('12-03-1998'),
          gender: 'M',
          address: encryptDevField(JSON.stringify({ formatted: 'Barhaj, Deoria, UP 274601' })),
          aadhaarLast4: sw.aadhaarLast4,
          aadhaarVerifiedAt: daysAgo(3),
          aadhaarMethod: 'qr',
          panMasked: 'ABXPY••••K',
          workerStatedFields: [],
        },
      });
    }

    if (sw.idx === '01') {
      await prisma.bankDetails.upsert({
        where: { recordId_version: { recordId, version: 1 } },
        update: {},
        create: {
          id: '01940000-0014-7000-8000-000000000001',
          agencyId: SEED_IDS.agencyOm,
          recordId,
          version: 1,
          accountNumber: encryptDevField('381920456112'),
          last4: '6112',
          ifsc: 'SBIN0007312',
          bankName: 'State Bank of India',
          branch: 'Chakan MIDC',
          holderNameTyped: 'Sunil Yadav',
          holderNameBank: 'SUNIL YADAV',
          pennydropStatus: 'success',
          pennydropRef: 'PD_SEED_001',
          matchScore: 100,
          source: 'own',
        },
      });
    }

    if (sw.reviewType) {
      await prisma.reviewCase.upsert({
        where: { id: `01940000-0015-7000-8000-0000000000${sw.idx}` },
        update: {},
        create: {
          id: `01940000-0015-7000-8000-0000000000${sw.idx}`,
          agencyId: SEED_IDS.agencyOm,
          recordId,
          type: sw.reviewType,
          payload: { reason: sw.reviewType, workerName: sw.name },
        },
      });
    }
  }

  // 10. Seed Change Requests CR-0029 (rejected), CR-0030 (approved), CR-0031 (pending payroll)
  const changeRequests = [
    {
      id: '01940000-0016-7000-8000-000000000029',
      number: 29,
      fieldGroup: 'address',
      status: 'rejected',
      step1UserId: SEED_IDS.userRaviSingh,
      step1At: daysAgo(5),
      rejectReason: 'Incomplete pin code',
    },
    {
      id: '01940000-0016-7000-8000-000000000030',
      number: 30,
      fieldGroup: 'nominee',
      status: 'approved',
      step1UserId: SEED_IDS.userRaviSingh,
      step1At: daysAgo(4),
      step2UserId: SEED_IDS.userNehaGupta,
      step2At: daysAgo(3),
      resultingVersion: 2,
    },
    {
      id: '01940000-0016-7000-8000-000000000031',
      number: 31,
      fieldGroup: 'bank',
      status: 'pending_2',
      step1UserId: SEED_IDS.userRaviSingh,
      step1At: daysAgo(1),
    },
  ];

  for (const cr of changeRequests) {
    await prisma.changeRequest.upsert({
      where: { agencyId_number: { agencyId: SEED_IDS.agencyOm, number: cr.number } },
      update: {},
      create: {
        id: cr.id,
        agencyId: SEED_IDS.agencyOm,
        recordId: sunilRecordId,
        number: cr.number,
        fieldGroup: cr.fieldGroup,
        oldValue: encryptDevField(JSON.stringify({ last4: '6112', ifsc: 'SBIN0007312' })),
        newValue: encryptDevField(JSON.stringify({ last4: '8841', ifsc: 'HDFC0001234' })),
        status: cr.status,
        step1UserId: cr.step1UserId ?? null,
        step1At: cr.step1At ?? null,
        step2UserId: cr.step2UserId ?? null,
        step2At: cr.step2At ?? null,
        rejectReason: cr.rejectReason ?? null,
        resultingVersion: cr.resultingVersion ?? null,
      },
    });
  }

  console.log('Seed complete: OM Group, 3 companies, 5 clients, 14 users, 11 workers, 3 CRs.');
}

seed()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
