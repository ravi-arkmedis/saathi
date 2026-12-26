// ---------------------------------------------------------------------------
// Pure Record State Machine (SPEC Section 10.1 & 10.2)
// ---------------------------------------------------------------------------

export type RecordStatus =
  | 'started'
  | 'identity_confirmed'
  | 'consent_pending_review'
  | 'collecting_documents'
  | 'in_review'
  | 'forms_pending'
  | 'awaiting_approval_1'
  | 'awaiting_approval_2'
  | 'sent_back'
  | 'awaiting_worker_confirmation'
  | 'worker_correcting'
  | 'confirmed'
  | 'closed';

export interface RecordStateSnapshot {
  id: string;
  agencyId: string;
  clientId: string;
  workerId: string;
  status: RecordStatus;
  currentStep: string;
  version: number;
  openReviewCaseCount: number;
  allDocsVerified: boolean;
  allFormsAccepted: boolean;
  voiceConsentAccepted: boolean;
  assistedViaRecruiterPhone: boolean;
  step1ApprovedByUserId?: string | null;
  closedReason?: string | null;
  confirmedAt?: Date | null;
}

export type DomainEffect =
  | {
      type: 'audit';
      action: string;
      beforeStatus: RecordStatus;
      afterStatus: RecordStatus;
      meta?: Record<string, unknown>;
    }
  | {
      type: 'notify_worker';
      templateOrStep: string;
      params?: Record<string, string>;
    }
  | {
      type: 'notify_recruiter';
      reason: string;
    }
  | {
      type: 'notify_hr';
      reason: string;
    }
  | {
      type: 'issue_employee_code';
      recordId: string;
      clientId: string;
    }
  | {
      type: 'send_confirmation_email';
      recordId: string;
    }
  | {
      type: 'sync_google_sheet';
      recordId: string;
      mode: 'append' | 'update';
    }
  | {
      type: 'schedule_data_deletion';
      recordId: string;
      withinDays: number;
    };

export type RecordEvent =
  | { type: 'IDENTITY_CONFIRMED' }
  | { type: 'VOICE_CONSENT_SUBMITTED' }
  | { type: 'VOICE_CONSENT_DECIDED'; accepted: boolean; reason?: string }
  | { type: 'CONSENT_GIVEN' }
  | { type: 'CONSENT_DECLINED' }
  | { type: 'REVIEW_CASE_OPENED'; caseType: string }
  | {
      type: 'REVIEW_CASE_RESOLVED';
      remainingOpenCases: number;
      allDocsVerified: boolean;
    }
  | { type: 'ALL_DOCS_VERIFIED' }
  | { type: 'ALL_FORMS_ACCEPTED' }
  | { type: 'APPROVE_STEP_1'; approverUserId: string }
  | { type: 'APPROVE_STEP_2'; approverUserId: string }
  | { type: 'SEND_BACK'; approverUserId: string; step: 1 | 2; field: string; note: string }
  | { type: 'SENT_BACK_FIXED'; field: string }
  | { type: 'WORKER_CONFIRMED'; now: Date }
  | { type: 'WORKER_REQUESTED_FIX' }
  | { type: 'WORKER_FIXED_FIELD'; field: 'bank' | 'name' | 'dob' | 'minor' }
  | { type: 'CHANGE_REQUEST_APPROVED'; newVersion: number }
  | { type: 'MONTH_END_AUTO_CLOSE' }
  | { type: 'CONSENT_WITHDRAWN' }
  | { type: 'HR_CLOSED'; reason: string };

export class InvalidTransitionError extends Error {
  readonly code = 'INVALID_STATE_TRANSITION';
  constructor(message: string) {
    super(message);
    this.name = 'InvalidTransitionError';
  }
}

export interface TransitionResult {
  record: RecordStateSnapshot;
  effects: DomainEffect[];
}

const MAJOR_REAPPROVAL_FIELDS = new Set(['bank', 'name', 'dob']);

/**
 * Pure state machine transition function (SPEC Section 10.1).
 * Callers persist `result.record` and enqueue `result.effects` into the Outbox
 * inside the same database transaction.
 */
export function transition(
  record: RecordStateSnapshot,
  event: RecordEvent,
): TransitionResult {
  const effects: DomainEffect[] = [];

  const next = (
    patch: Partial<RecordStateSnapshot>,
    action: string,
    extraEffects: DomainEffect[] = [],
  ): TransitionResult => {
    const updated: RecordStateSnapshot = { ...record, ...patch };
    effects.push({
      type: 'audit',
      action,
      beforeStatus: record.status,
      afterStatus: updated.status,
    });
    effects.push(...extraEffects);
    return { record: updated, effects };
  };

  // Universal events allowed on non-closed states
  if (event.type === 'CONSENT_WITHDRAWN') {
    if (record.status === 'closed') {
      throw new InvalidTransitionError('Cannot withdraw consent on an already closed record.');
    }
    // Rule 10.2.22: before confirmation -> close + delete within 7 days; after confirmation -> alert HR, nothing auto-deleted
    if (record.status === 'confirmed') {
      return next({}, 'consent.withdrawal_requested_post_confirm', [
        { type: 'notify_hr', reason: 'confirmed_worker_consent_withdrawal' },
      ]);
    }
    return next(
      { status: 'closed', closedReason: 'consent_withdrawn', currentStep: 'closed' },
      'consent.withdrawn_pre_confirm',
      [
        { type: 'schedule_data_deletion', recordId: record.id, withinDays: 7 },
        { type: 'notify_recruiter', reason: 'consent_withdrawn' },
      ],
    );
  }

  if (event.type === 'MONTH_END_AUTO_CLOSE') {
    if (record.status === 'confirmed' || record.status === 'closed') {
      throw new InvalidTransitionError(
        `Cannot month-end auto-close a record in status "${record.status}".`,
      );
    }
    return next(
      { status: 'closed', closedReason: 'no_reply_month_end', currentStep: 'closed' },
      'record.month_end_closed',
      [
        { type: 'notify_worker', templateOrStep: 'month_end_closed' },
        { type: 'notify_recruiter', reason: 'no_reply_month_end' },
      ],
    );
  }

  if (event.type === 'HR_CLOSED') {
    if (record.status === 'confirmed' || record.status === 'closed') {
      throw new InvalidTransitionError(`Cannot HR-close a record in status "${record.status}".`);
    }
    return next(
      { status: 'closed', closedReason: event.reason, currentStep: 'closed' },
      'record.hr_closed',
    );
  }

  switch (event.type) {
    case 'IDENTITY_CONFIRMED': {
      if (record.status !== 'started') {
        throw new InvalidTransitionError(
          `IDENTITY_CONFIRMED requires status "started", got "${record.status}".`,
        );
      }
      return next(
        { status: 'identity_confirmed', currentStep: 'choose_language' },
        'record.identity_confirmed',
      );
    }

    case 'VOICE_CONSENT_SUBMITTED': {
      if (record.status !== 'started') {
        throw new InvalidTransitionError(
          `VOICE_CONSENT_SUBMITTED requires status "started", got "${record.status}".`,
        );
      }
      return next(
        {
          status: 'consent_pending_review',
          assistedViaRecruiterPhone: true,
          voiceConsentAccepted: false,
          currentStep: 'consent_review_wait',
        },
        'record.voice_consent_submitted',
        [{ type: 'notify_hr', reason: 'voice_consent_review' }],
      );
    }

    case 'VOICE_CONSENT_DECIDED': {
      if (record.status !== 'consent_pending_review') {
        throw new InvalidTransitionError(
          `VOICE_CONSENT_DECIDED requires status "consent_pending_review", got "${record.status}".`,
        );
      }
      if (!event.accepted) {
        return next(
          {
            status: 'closed',
            closedReason: event.reason ?? 'voice_consent_rejected',
            currentStep: 'closed',
          },
          'record.voice_consent_rejected',
          [{ type: 'notify_recruiter', reason: 'voice_consent_rejected' }],
        );
      }
      return next(
        {
          status: 'identity_confirmed',
          voiceConsentAccepted: true,
          currentStep: 'choose_language',
        },
        'record.voice_consent_accepted',
      );
    }

    case 'CONSENT_DECLINED': {
      if (record.status !== 'identity_confirmed' && record.status !== 'started') {
        throw new InvalidTransitionError(
          `CONSENT_DECLINED not valid from status "${record.status}".`,
        );
      }
      return next(
        { status: 'closed', closedReason: 'consent_declined', currentStep: 'closed' },
        'record.consent_declined',
        [{ type: 'notify_recruiter', reason: 'consent_declined' }],
      );
    }

    case 'CONSENT_GIVEN': {
      if (record.status !== 'identity_confirmed') {
        throw new InvalidTransitionError(
          `CONSENT_GIVEN requires status "identity_confirmed", got "${record.status}".`,
        );
      }
      return next(
        { status: 'collecting_documents', currentStep: 'doc_intro' },
        'record.consent_given',
      );
    }

    case 'REVIEW_CASE_OPENED': {
      if (record.status !== 'collecting_documents' && record.status !== 'in_review') {
        throw new InvalidTransitionError(
          `REVIEW_CASE_OPENED requires collecting_documents or in_review, got "${record.status}".`,
        );
      }
      return next(
        {
          status: 'in_review',
          openReviewCaseCount: record.openReviewCaseCount + 1,
        },
        'review.opened',
        [{ type: 'notify_hr', reason: `review_case:${event.caseType}` }],
      );
    }

    case 'REVIEW_CASE_RESOLVED': {
      if (record.status !== 'in_review') {
        throw new InvalidTransitionError(
          `REVIEW_CASE_RESOLVED requires status "in_review", got "${record.status}".`,
        );
      }
      if (event.remainingOpenCases > 0) {
        return next(
          {
            status: 'in_review',
            openReviewCaseCount: event.remainingOpenCases,
            allDocsVerified: event.allDocsVerified,
          },
          'review.case_resolved_more_open',
        );
      }
      if (event.allDocsVerified) {
        return next(
          {
            status: 'forms_pending',
            openReviewCaseCount: 0,
            allDocsVerified: true,
            currentStep: 'forms:send',
          },
          'review.all_resolved_to_forms',
          [{ type: 'notify_worker', templateOrStep: 'forms:send' }],
        );
      }
      return next(
        {
          status: 'collecting_documents',
          openReviewCaseCount: 0,
          allDocsVerified: false,
        },
        'review.resolved_back_to_docs',
        [{ type: 'notify_worker', templateOrStep: 'review_update' }],
      );
    }

    case 'ALL_DOCS_VERIFIED': {
      if (record.status !== 'collecting_documents') {
        throw new InvalidTransitionError(
          `ALL_DOCS_VERIFIED requires "collecting_documents", got "${record.status}".`,
        );
      }
      if (record.openReviewCaseCount > 0) {
        throw new InvalidTransitionError(
          'Cannot advance to forms_pending while review cases remain open.',
        );
      }
      return next(
        { status: 'forms_pending', allDocsVerified: true, currentStep: 'forms:send' },
        'docs.all_verified',
        [{ type: 'notify_worker', templateOrStep: 'forms:send' }],
      );
    }

    case 'ALL_FORMS_ACCEPTED': {
      if (record.status !== 'forms_pending') {
        throw new InvalidTransitionError(
          `ALL_FORMS_ACCEPTED requires "forms_pending", got "${record.status}".`,
        );
      }
      // Rule 10.2.21: voice consent records cannot reach approval until HR accepts the recording
      if (record.assistedViaRecruiterPhone && !record.voiceConsentAccepted) {
        throw new InvalidTransitionError(
          'Voice consent records cannot reach approval until HR accepts the recording.',
        );
      }
      return next(
        {
          status: 'awaiting_approval_1',
          allFormsAccepted: true,
          step1ApprovedByUserId: null,
          currentStep: 'wait:approval',
        },
        'forms.all_accepted',
      );
    }

    case 'APPROVE_STEP_1': {
      if (record.status !== 'awaiting_approval_1') {
        throw new InvalidTransitionError(
          `APPROVE_STEP_1 requires "awaiting_approval_1", got "${record.status}".`,
        );
      }
      return next(
        {
          status: 'awaiting_approval_2',
          step1ApprovedByUserId: event.approverUserId,
        },
        'approval.step1_approved',
      );
    }

    case 'APPROVE_STEP_2': {
      if (record.status !== 'awaiting_approval_2') {
        throw new InvalidTransitionError(
          `APPROVE_STEP_2 requires "awaiting_approval_2", got "${record.status}".`,
        );
      }
      // Rule 10.2.12: never the same user for step 1 and step 2
      if (record.step1ApprovedByUserId && record.step1ApprovedByUserId === event.approverUserId) {
        throw new InvalidTransitionError(
          'The same user cannot approve both step 1 and step 2 on the same record.',
        );
      }
      return next(
        {
          status: 'awaiting_worker_confirmation',
          currentStep: 'summary',
        },
        'approval.step2_approved',
        [{ type: 'notify_worker', templateOrStep: 'summary_ready' }],
      );
    }

    case 'SEND_BACK': {
      if (
        (event.step === 1 && record.status !== 'awaiting_approval_1') ||
        (event.step === 2 && record.status !== 'awaiting_approval_2')
      ) {
        throw new InvalidTransitionError(
          `SEND_BACK step ${event.step} not valid from status "${record.status}".`,
        );
      }
      if (!event.field.trim()) {
        throw new InvalidTransitionError('Send-back must specify exactly one field to fix.');
      }
      if (event.note.trim().length === 0 || event.note.length > 200) {
        throw new InvalidTransitionError('Send-back note must be 1–200 characters.');
      }
      return next(
        {
          status: 'sent_back',
          step1ApprovedByUserId: null,
          currentStep: 'sent_back_fix',
        },
        'approval.sent_back',
        [
          {
            type: 'notify_worker',
            templateOrStep: 'sent_back',
            params: { field: event.field, note: event.note },
          },
        ],
      );
    }

    case 'SENT_BACK_FIXED': {
      if (record.status !== 'sent_back') {
        throw new InvalidTransitionError(
          `SENT_BACK_FIXED requires "sent_back", got "${record.status}".`,
        );
      }
      // Rule 10.2.12: after the fix, approval restarts at step 1
      return next(
        {
          status: 'awaiting_approval_1',
          step1ApprovedByUserId: null,
          currentStep: 'wait:approval',
        },
        'record.sent_back_fixed',
      );
    }

    case 'WORKER_REQUESTED_FIX': {
      if (record.status !== 'awaiting_worker_confirmation') {
        throw new InvalidTransitionError(
          `WORKER_REQUESTED_FIX requires "awaiting_worker_confirmation", got "${record.status}".`,
        );
      }
      return next(
        { status: 'worker_correcting', currentStep: 'summary_fix' },
        'worker.requested_summary_fix',
      );
    }

    case 'WORKER_FIXED_FIELD': {
      if (record.status !== 'worker_correcting') {
        throw new InvalidTransitionError(
          `WORKER_FIXED_FIELD requires "worker_correcting", got "${record.status}".`,
        );
      }
      // Rule 10.2.13: bank/name/DOB restarts approvals; other fields return straight to summary
      if (MAJOR_REAPPROVAL_FIELDS.has(event.field)) {
        return next(
          {
            status: 'awaiting_approval_1',
            step1ApprovedByUserId: null,
            currentStep: 'wait:approval',
          },
          'worker.fixed_major_field_reapproval',
        );
      }
      return next(
        { status: 'awaiting_worker_confirmation', currentStep: 'summary' },
        'worker.fixed_minor_field',
      );
    }

    case 'WORKER_CONFIRMED': {
      if (record.status !== 'awaiting_worker_confirmation') {
        throw new InvalidTransitionError(
          `WORKER_CONFIRMED requires "awaiting_worker_confirmation", got "${record.status}".`,
        );
      }
      return next(
        {
          status: 'confirmed',
          version: Math.max(1, record.version + 1),
          confirmedAt: event.now,
          currentStep: 'onboarded',
        },
        'record.confirmed',
        [
          { type: 'issue_employee_code', recordId: record.id, clientId: record.clientId },
          { type: 'send_confirmation_email', recordId: record.id },
          { type: 'sync_google_sheet', recordId: record.id, mode: 'append' },
          { type: 'notify_worker', templateOrStep: 'onboarded' },
        ],
      );
    }

    case 'CHANGE_REQUEST_APPROVED': {
      if (record.status !== 'confirmed') {
        throw new InvalidTransitionError(
          `CHANGE_REQUEST_APPROVED requires "confirmed", got "${record.status}".`,
        );
      }
      if (event.newVersion !== record.version + 1) {
        throw new InvalidTransitionError(
          `Expected version ${record.version + 1}, got ${event.newVersion}.`,
        );
      }
      return next(
        { version: event.newVersion },
        'change_request.approved',
        [
          { type: 'sync_google_sheet', recordId: record.id, mode: 'update' },
          { type: 'notify_worker', templateOrStep: 'change_result' },
        ],
      );
    }
  }
}
