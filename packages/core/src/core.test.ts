import { authenticator } from 'otplib';
import { describe, expect, it } from 'vitest';
import {
  BANK_NAME_MATCH_PASS_THRESHOLD,
  InvalidTransitionError,
  assertDistinctApprovers,
  decryptColumn,
  encryptColumn,
  extractEmployeeCodeFromPayslip,
  extractNetPayFromText,
  formatEmployeeCode,
  generateOtpCode,
  generateTotpSecret,
  hasPermission,
  hashSaltedSecret,
  isQuietHoursIst,
  isValidEsicNumber,
  isValidIfsc,
  isValidPan,
  isValidUan,
  maskAadhaarLast4,
  maskAccountNumber,
  maskMobile,
  maskPan,
  matchPayslipCode,
  nextAllowedSendTimeIst,
  normaliseIndianMobile,
  parseBankDetailsMessage,
  requiresTotpMfa,
  scoreNameMatch,
  transition,
  uuidv7,
  verifySaltedSecret,
  verifyTotpCode,
} from './index.js';
import type { AuthActor, RecordStateSnapshot } from './index.js';

describe('@saathi/core — Crypto, IDs, Masking & TOTP', () => {
  it('generates monotonic RFC 9562 UUID v7 IDs', () => {
    const a = uuidv7(1700000000000);
    const b = uuidv7(1700000001000);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a < b).toBe(true);
  });

  it('encrypts & decrypts columns with AES-256-GCM and supports key rotation', () => {
    const ringV1 = {
      currentKeyId: 'v1',
      keys: { v1: Buffer.alloc(32, 1), v2: Buffer.alloc(32, 2) },
    };
    const ringV2 = {
      currentKeyId: 'v2',
      keys: { v1: Buffer.alloc(32, 1), v2: Buffer.alloc(32, 2) },
    };

    const ct = encryptColumn('381920456112', ringV1);
    expect(ct.startsWith('v1:')).toBe(true);
    expect(ct).not.toContain('381920456112');
    expect(decryptColumn(ct, ringV2)).toBe('381920456112');

    const ct2 = encryptColumn('ABXPY1234K', ringV2);
    expect(ct2.startsWith('v2:')).toBe(true);
    expect(decryptColumn(ct2, ringV2)).toBe('ABXPY1234K');
  });

  it('hashes OTPs with per-value salt and verifies in constant time', () => {
    const otp = generateOtpCode();
    expect(otp).toMatch(/^\d{6}$/);
    const h1 = hashSaltedSecret(otp);
    const h2 = hashSaltedSecret(otp);
    expect(h1).not.toBe(h2);
    expect(h1).not.toContain(otp);
    expect(verifySaltedSecret(otp, h1)).toBe(true);
    expect(verifySaltedSecret('000000', h1)).toBe(false);
  });

  it('generates and verifies TOTP codes and enforces MFA role policy', () => {
    const secret = generateTotpSecret();
    const token = authenticator.generate(secret);
    expect(verifyTotpCode(token, secret)).toBe(true);
    expect(verifyTotpCode('000000', secret)).toBe(false);

    expect(requiresTotpMfa(['admin'])).toBe(true);
    expect(requiresTotpMfa(['payroll'])).toBe(true);
    expect(requiresTotpMfa(['approver'])).toBe(true);
    expect(requiresTotpMfa(['platform_admin'])).toBe(true);
    expect(requiresTotpMfa(['hr'])).toBe(false);
    expect(requiresTotpMfa(['recruiter'])).toBe(false);
    expect(requiresTotpMfa(['client_hr'])).toBe(false);
  });

  it('masks sensitive identifiers properly', () => {
    expect(maskMobile('+919876544471')).toBe('••••••4471');
    expect(maskPan('ABXPY1234K')).toBe('ABXPY••••K');
    expect(maskAccountNumber('381920456112')).toBe('••••6112');
    expect(maskAadhaarLast4('4471')).toBe('XXXX XXXX 4471');
  });
});

describe('@saathi/core — Validators, Bank Parser, Name Match & Quiet Hours (SPEC 10.2)', () => {
  it('validates PAN, IFSC, UAN, ESIC, Indian mobile, and employee code', () => {
    expect(isValidPan('ABXPY1234K')).toBe(true);
    expect(isValidPan('INVALID123')).toBe(false);
    expect(isValidIfsc('SBIN0007312')).toBe(true);
    expect(isValidIfsc('SBIN1007312')).toBe(false);
    expect(isValidUan('101234567890')).toBe(true);
    expect(isValidUan('12345')).toBe(false);
    expect(isValidEsicNumber('3109876543')).toBe(true);
    expect(isValidEsicNumber('31098')).toBe(false);
    expect(normaliseIndianMobile('98765 44471')).toBe('+919876544471');
    expect(normaliseIndianMobile('+91 9876544471')).toBe('+919876544471');
    expect(normaliseIndianMobile('1234567890')).toBeNull();
    expect(formatEmployeeCode('CLI01', 147)).toBe('CLI01-0147');
  });

  it('parses bank details regardless of field order (US-308)', () => {
    const a = parseBankDetailsMessage('381920456112 SBIN0007312 Sunil Yadav');
    expect(a).toEqual({
      accountNumber: '381920456112',
      ifsc: 'SBIN0007312',
      holderName: 'Sunil Yadav',
    });

    const b = parseBankDetailsMessage('Sunil Yadav, SBIN0007312, 381920456112');
    expect(b).toEqual({
      accountNumber: '381920456112',
      ifsc: 'SBIN0007312',
      holderName: 'Sunil Yadav',
    });

    expect(parseBankDetailsMessage('missing ifsc 381920456112 Sunil')).toBeNull();
  });

  it('scores Indian name variants accurately (Rule 10.2.9)', () => {
    expect(scoreNameMatch('Sunil Yadav', 'SUNIL YADAV')).toBe(100);
    // ee/i + optional middle name -> passes >= 90
    expect(scoreNameMatch('Sunil Yadav', 'SUNEEL KUMAR YADAV')).toBeGreaterThanOrEqual(
      BANK_NAME_MATCH_PASS_THRESHOLD,
    );
    // Honorific + v/w variant
    expect(scoreNameMatch('Mr. Vivek Sharma', 'Wivek Sarma')).toBeGreaterThanOrEqual(
      BANK_NAME_MATCH_PASS_THRESHOLD,
    );
    // Completely different person fails clearly
    expect(scoreNameMatch('Sunil Yadav', 'Rajesh Kulkarni')).toBeLessThan(50);
  });

  it('detects IST quiet hours (21:00–08:00 IST) and computes next 08:00 IST release', () => {
    // 22:30 IST = 17:00 UTC
    const night = new Date('2026-12-28T17:00:00Z');
    expect(isQuietHoursIst(night)).toBe(true);
    const release = nextAllowedSendTimeIst(night);
    // Next morning 08:00 IST = 02:30 UTC on Dec 29
    expect(release.toISOString()).toBe('2026-12-29T02:30:00.000Z');

    // 11:00 IST = 05:30 UTC
    const daytime = new Date('2026-12-28T05:30:00Z');
    expect(isQuietHoursIst(daytime)).toBe(false);
    expect(nextAllowedSendTimeIst(daytime).toISOString()).toBe(daytime.toISOString());
  });

  it('extracts payslip employee codes, net pay, and 1-char typo suggestions (US-509/510)', () => {
    expect(extractEmployeeCodeFromPayslip('CLI01-0147_Jan2027.pdf', '', 'CLI01')).toBe('CLI01-0147');
    expect(extractEmployeeCodeFromPayslip('slip.pdf', 'Employee Code: CLI01-0147 Net Pay: ₹16,500', 'CLI01')).toBe('CLI01-0147');
    expect(extractNetPayFromText('Net Pay: ₹16,500.00')).toBe('₹16,500.00');

    const exact = matchPayslipCode('CLI01-0147', ['CLI01-0147', 'CLI01-0148']);
    expect(exact.matchedCode).toBe('CLI01-0147');

    const typo = matchPayslipCode('CLI01-0149', ['CLI01-0147', 'CLI01-0148']);
    expect(typo.matchedCode).toBeNull();
    expect(typo.suggestedCode).toBe('CLI01-0147');
  });
});

describe('@saathi/core — RBAC Matrix (SPEC Section 3.1)', () => {
  const agencyId = 'ag-1';
  const client1 = 'cli-1';
  const client2 = 'cli-2';

  const admin: AuthActor = { id: 'u-admin', agencyId, roles: ['admin'], clientScope: [], clientId: null, managesTeam: false };
  const hr: AuthActor = { id: 'u-hr', agencyId, roles: ['hr'], clientScope: [], clientId: null, managesTeam: false };
  const approver1: AuthActor = { id: 'u-app1', agencyId, roles: ['approver'], clientScope: [client1], clientId: null, managesTeam: false };
  const payroll: AuthActor = { id: 'u-pay', agencyId, roles: ['payroll'], clientScope: [], clientId: null, managesTeam: false };
  const recruiter: AuthActor = { id: 'u-rec', agencyId, roles: ['recruiter'], clientScope: [client1], clientId: null, managesTeam: false };
  const manager: AuthActor = { id: 'u-mgr', agencyId, roles: ['recruiter'], clientScope: [client1], clientId: null, managesTeam: true };
  const clientHr: AuthActor = { id: 'u-chr', agencyId, roles: ['client_hr'], clientScope: [client1], clientId: client1, managesTeam: false };
  const platformAdmin: AuthActor = { id: 'u-plat', agencyId: null, roles: ['platform_admin'], clientScope: [], clientId: null, managesTeam: false };

  it('enforces Client HR single-client and confirmed-only sensitive data rules', () => {
    expect(hasPermission(clientHr, 'records:view_in_progress', { targetAgencyId: agencyId, clientId: client1 })).toBe(true);
    expect(hasPermission(clientHr, 'records:view_in_progress', { targetAgencyId: agencyId, clientId: client2 })).toBe(false);
    expect(hasPermission(clientHr, 'records:view_sensitive', { targetAgencyId: agencyId, clientId: client1, recordStatus: 'collecting_documents' })).toBe(false);
    expect(hasPermission(clientHr, 'records:view_sensitive', { targetAgencyId: agencyId, clientId: client1, recordStatus: 'confirmed' })).toBe(true);
    expect(hasPermission(clientHr, 'statutory:enter_uan_esic', { targetAgencyId: agencyId, clientId: client1 })).toBe(true);
    expect(hasPermission(clientHr, 'statutory:enter_uan_esic', { targetAgencyId: agencyId, clientId: client2 })).toBe(false);
    expect(hasPermission(clientHr, 'review:decide', { targetAgencyId: agencyId, clientId: client1 })).toBe(false);
  });

  it('blocks platform_admin from worker/agency records and enforces distinct approvers', () => {
    expect(hasPermission(platformAdmin, 'platform:manage')).toBe(true);
    expect(hasPermission(platformAdmin, 'records:view_sensitive', { targetAgencyId: agencyId })).toBe(false);
    expect(hasPermission(admin, 'platform:manage')).toBe(false);

    expect(() => assertDistinctApprovers('u-app1', 'u-app1')).toThrow();
    expect(() => assertDistinctApprovers('u-app1', 'u-app2')).not.toThrow();

    expect(
      hasPermission(approver1, 'approval:approve', {
        targetAgencyId: agencyId,
        approvalStep: 1,
        clientApproverStep1UserId: 'u-app1',
        clientApproverStep2UserId: 'u-app2',
      }),
    ).toBe(true);
    expect(
      hasPermission(approver1, 'approval:approve', {
        targetAgencyId: agencyId,
        approvalStep: 2,
        clientApproverStep1UserId: 'u-app1',
        clientApproverStep2UserId: 'u-app1',
      }),
    ).toBe(false);
  });

  it('enforces team view for recruiter manager vs single recruiter, plus HR/Payroll/Admin splits', () => {
    expect(hasPermission(recruiter, 'recruiter:view_recruits', { recruiterId: 'u-rec' })).toBe(true);
    expect(hasPermission(recruiter, 'recruiter:view_recruits', { recruiterId: 'u-other' })).toBe(false);
    expect(hasPermission(manager, 'recruiter:view_recruits', { recruiterId: 'u-rec', teamRecruiterIds: ['u-rec'] })).toBe(true);
    expect(hasPermission(hr, 'review:decide', { targetAgencyId: agencyId })).toBe(true);
    expect(hasPermission(hr, 'payslips:manage', { targetAgencyId: agencyId })).toBe(false);
    expect(hasPermission(payroll, 'payslips:manage', { targetAgencyId: agencyId })).toBe(true);
    expect(hasPermission(payroll, 'change_request:step2', { targetAgencyId: agencyId })).toBe(true);
    expect(hasPermission(admin, 'audit:view', { targetAgencyId: agencyId })).toBe(true);
    expect(hasPermission(hr, 'audit:view', { targetAgencyId: agencyId })).toBe(false);
  });
});

describe('@saathi/core — Pure Record State Machine (SPEC Section 10.1 & 10.2)', () => {
  function baseRecord(overrides: Partial<RecordStateSnapshot> = {}): RecordStateSnapshot {
    return {
      id: 'rec-1',
      agencyId: 'ag-1',
      clientId: 'cli-1',
      workerId: 'w-1',
      status: 'started',
      currentStep: 'start',
      version: 0,
      openReviewCaseCount: 0,
      allDocsVerified: false,
      allFormsAccepted: false,
      voiceConsentAccepted: false,
      assistedViaRecruiterPhone: false,
      ...overrides,
    };
  }

  it('walks the complete happy path from started -> confirmed with outbox effects', () => {
    let r = baseRecord();
    r = transition(r, { type: 'IDENTITY_CONFIRMED' }).record;
    expect(r.status).toBe('identity_confirmed');

    r = transition(r, { type: 'CONSENT_GIVEN' }).record;
    expect(r.status).toBe('collecting_documents');

    r = transition(r, { type: 'ALL_DOCS_VERIFIED' }).record;
    expect(r.status).toBe('forms_pending');

    r = transition(r, { type: 'ALL_FORMS_ACCEPTED' }).record;
    expect(r.status).toBe('awaiting_approval_1');

    r = transition(r, { type: 'APPROVE_STEP_1', approverUserId: 'ravi' }).record;
    expect(r.status).toBe('awaiting_approval_2');

    // Same approver cannot approve step 2 (Rule 10.2.12)
    expect(() => transition(r, { type: 'APPROVE_STEP_2', approverUserId: 'ravi' })).toThrow(
      InvalidTransitionError,
    );

    r = transition(r, { type: 'APPROVE_STEP_2', approverUserId: 'anita' }).record;
    expect(r.status).toBe('awaiting_worker_confirmation');

    const confirmed = transition(r, { type: 'WORKER_CONFIRMED', now: new Date('2027-01-05T05:00:00Z') });
    expect(confirmed.record.status).toBe('confirmed');
    expect(confirmed.record.version).toBe(1);
    expect(confirmed.effects.map((e) => e.type)).toEqual(
      expect.arrayContaining([
        'issue_employee_code',
        'send_confirmation_email',
        'sync_google_sheet',
        'notify_worker',
      ]),
    );
  });

  it('restarts approval at step 1 after send-back or major summary fix, and stays on summary for minor fix', () => {
    const atStep2 = baseRecord({ status: 'awaiting_approval_2', step1ApprovedByUserId: 'ravi' });
    const sentBack = transition(atStep2, {
      type: 'SEND_BACK',
      approverUserId: 'anita',
      step: 2,
      field: 'nominee',
      note: 'Please add nominee DOB',
    }).record;
    expect(sentBack.status).toBe('sent_back');

    const fixed = transition(sentBack, { type: 'SENT_BACK_FIXED', field: 'nominee' }).record;
    expect(fixed.status).toBe('awaiting_approval_1');

    // Summary fix: minor field goes back to summary; bank/name/dob restarts step 1 (Rule 10.2.13)
    const atSummary = baseRecord({ status: 'awaiting_worker_confirmation' });
    const correcting = transition(atSummary, { type: 'WORKER_REQUESTED_FIX' }).record;
    expect(transition(correcting, { type: 'WORKER_FIXED_FIELD', field: 'minor' }).record.status).toBe(
      'awaiting_worker_confirmation',
    );
    expect(transition(correcting, { type: 'WORKER_FIXED_FIELD', field: 'bank' }).record.status).toBe(
      'awaiting_approval_1',
    );
  });

  it('handles consent withdrawal before vs after confirmation (Rule 10.2.22)', () => {
    const pre = transition(baseRecord({ status: 'collecting_documents' }), {
      type: 'CONSENT_WITHDRAWN',
    });
    expect(pre.record.status).toBe('closed');
    expect(pre.record.closedReason).toBe('consent_withdrawn');
    expect(pre.effects).toContainEqual({
      type: 'schedule_data_deletion',
      recordId: 'rec-1',
      withinDays: 7,
    });

    const post = transition(baseRecord({ status: 'confirmed', version: 1 }), {
      type: 'CONSENT_WITHDRAWN',
    });
    expect(post.record.status).toBe('confirmed');
    expect(post.effects).toContainEqual({
      type: 'notify_hr',
      reason: 'confirmed_worker_consent_withdrawal',
    });
  });

  it('blocks voice-consent records from reaching approval until HR accepts (Rule 10.2.21)', () => {
    const unacceptedVoice = baseRecord({
      status: 'forms_pending',
      assistedViaRecruiterPhone: true,
      voiceConsentAccepted: false,
    });
    expect(() => transition(unacceptedVoice, { type: 'ALL_FORMS_ACCEPTED' })).toThrow(
      InvalidTransitionError,
    );
  });
});
