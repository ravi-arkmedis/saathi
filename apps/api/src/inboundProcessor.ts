import type { AdapterRegistry } from '@saathi/adapters';
import { handleBotTurn } from '@saathi/bot';
import type { BotSessionState, ClientFormStepInfo, JoinCodeResolution } from '@saathi/bot';
import type { Lang, NormalizedInboundMessage, WhatsAppChannelAdapter } from '@saathi/channels';
import {
  encryptColumn,
  generateOtpCode,
  generateSecureToken,
  hashLookupToken,
  hashSaltedSecret,
  maskMobile,
  uuidv7,
  verifySaltedSecret,
} from '@saathi/core';
import type { PrismaClient } from '@saathi/db';
import { withAgencyTx } from '@saathi/db';
import { confirmOnboardingRecord } from './services/confirmation.js';
import { appendOtpAcceptanceCertificate, generateMergedFormPdf } from './services/pdf.js';

const DOC_LABELS_HI: Record<string, string> = {
  aadhaar: 'आधार',
  pan: 'PAN',
  marksheet_10: '10वीं मार्कशीट',
  marksheet_12: '12वीं मार्कशीट',
  bank: 'बैंक खाता',
  photo: 'फ़ोटो',
  driving_licence: 'ड्राइविंग लाइसेंस',
};

const NUMBER_EMOJIS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣'];

export interface InboundProcessorDeps {
  prisma: PrismaClient;
  channel: WhatsAppChannelAdapter;
  adapters: AdapterRegistry;
  uidaiCertPem?: string;
  signBaseUrl?: string;
}

/**
 * Shared inbound WhatsApp processor for BOTH Meta Cloud API webhooks and the Simulator.
 * Persists all E2–E4 domain events (records, consents, personal/bank encrypted fields,
 * review cases, form acceptances, signing links, and confirmation) inside RLS transactions.
 */
export async function processInboundWhatsAppMessage(
  msg: NormalizedInboundMessage,
  deps: InboundProcessorDeps,
): Promise<{ duplicate: boolean; agencyId?: string; step?: string; recordId?: string }> {
  const { prisma, channel, adapters } = deps;
  const signBaseUrl = deps.signBaseUrl ?? process.env.SIGN_BASE_URL ?? 'http://localhost:5174';

  // 1. Deduplicate by waMessageId (7-day window per SPEC 7.1)
  const existing = await prisma.processedWebhookMessage.findUnique({ where: { id: msg.waMessageId } });
  if (existing) return { duplicate: true };

  // 2. Route phone_number_id -> WhatsAppNumber -> Agency
  const waNum = await prisma.whatsAppNumber.findUnique({
    where: { phoneNumberId: msg.phoneNumberId },
    include: { agency: true },
  });
  if (!waNum || !waNum.agencyId || !waNum.agency) return { duplicate: false };

  const agencyId = waNum.agencyId;
  const agencyName = waNum.agency.name;

  await prisma.processedWebhookMessage.create({ data: { id: msg.waMessageId, agencyId } });

  // 3. Upsert global Worker row
  const worker = await prisma.worker.upsert({
    where: { phone: msg.fromPhone },
    update: {},
    create: { id: uuidv7(), phone: msg.fromPhone, language: waNum.agency.defaultLanguage },
  });

  let triggerConfirmationRecordId: string | null = null;
  let activeRecordId: string | undefined;

  // 4. Inside an RLS-enforced agency transaction, run bot engine & persist domain events
  const result = await withAgencyTx(prisma, agencyId, async (tx) => {
    await tx.workerAgencyLink.upsert({
      where: { agencyId_workerId: { agencyId, workerId: worker.id } },
      update: { lastInboundAt: msg.timestamp },
      create: { id: uuidv7(), agencyId, workerId: worker.id, displayName: msg.fromPhone, lastInboundAt: msg.timestamp },
    });

    const conv = await tx.conversation.findUnique({
      where: { agencyId_workerId_numberId: { agencyId, workerId: worker.id, numberId: waNum.id } },
    });

    activeRecordId = conv?.recordId ?? undefined;

    const currentState: BotSessionState = {
      agencyId,
      agencyName,
      workerPhone: msg.fromPhone,
      lang: (worker.language ?? waNum.agency!.defaultLanguage) as Lang,
      replyMode: worker.replyMode ?? undefined,
      step: conv?.step ?? 'idle',
      stepData: (conv?.stepData as Record<string, unknown>) ?? {},
    };

    const resolveJoinCode = async (_aid: string, code: string): Promise<JoinCodeResolution | null> => {
      const [prefix, shortCode] = code.split('-');
      if (!prefix || !shortCode) return null;
      const client = await tx.client.findFirst({
        where: { agencyId, codePrefix: prefix, status: 'active' },
        include: { documentRules: { where: { required: true }, orderBy: { order: 'asc' } } },
      });
      if (!client) return null;
      const rc = await tx.recruiterClient.findFirst({
        where: { agencyId, clientId: client.id, shortCode, active: true },
        include: { recruiter: true },
      });
      if (!rc) return null;
      return {
        clientId: client.id,
        clientName: client.name,
        location: client.location,
        recruiterId: rc.recruiterId,
        recruiterName: rc.recruiter.name,
        requiredDocs: client.documentRules.map(
          (r, i) => `${NUMBER_EMOJIS[i] ?? `${i + 1}.`} ${DOC_LABELS_HI[r.docType] ?? r.docType}`,
        ),
        requiredDocTypes: client.documentRules.map((r) => r.docType),
      };
    };

    const verifyAssistOtp = async (phone: string, code: string) => {
      const openAssisted = await tx.onboardingRecord.findFirst({
        where: { workerId: worker.id, route: 'assisted', status: 'started' },
        include: {
          client: { include: { documentRules: { where: { required: true }, orderBy: { order: 'asc' } } } },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (!openAssisted) return { matched: false };

      const target = `${openAssisted.id}:${phone}`;
      const challenge = await tx.otpChallenge.findFirst({
        where: { agencyId, purpose: 'assist', target, consumedAt: null },
        orderBy: { createdAt: 'desc' },
      });
      if (!challenge) return { matched: false };

      const now = Date.now();
      if (challenge.lockedUntil && challenge.lockedUntil.getTime() > now) {
        return { matched: false, locked: true };
      }
      if (challenge.expiresAt.getTime() <= now) return { matched: false };

      if (!verifySaltedSecret(code, challenge.codeHash)) {
        const nextAttempts = challenge.attempts + 1;
        const lockedUntil = nextAttempts >= 3 ? new Date(now + 30 * 60 * 1000) : null;
        await tx.otpChallenge.update({
          where: { id: challenge.id },
          data: { attempts: nextAttempts, lockedUntil },
        });
        return { matched: false, locked: Boolean(lockedUntil) };
      }

      await tx.otpChallenge.update({ where: { id: challenge.id }, data: { consumedAt: new Date(now) } });
      await tx.onboardingRecord.update({
        where: { id: openAssisted.id },
        data: { status: 'identity_confirmed', currentStep: 'choose_language', lastWorkerReplyAt: msg.timestamp },
      });
      const recUser = openAssisted.recruiterId
        ? await tx.user.findUnique({ where: { id: openAssisted.recruiterId }, select: { name: true } })
        : null;

      activeRecordId = openAssisted.id;
      return {
        matched: true,
        recordId: openAssisted.id,
        join: {
          clientId: openAssisted.clientId,
          clientName: openAssisted.client.name,
          location: openAssisted.client.location,
          recruiterId: openAssisted.recruiterId ?? '',
          recruiterName: recUser?.name ?? 'Recruiter',
          requiredDocs: openAssisted.client.documentRules.map(
            (r, i) => `${NUMBER_EMOJIS[i] ?? `${i + 1}.`} ${DOC_LABELS_HI[r.docType] ?? r.docType}`,
          ),
          requiredDocTypes: openAssisted.client.documentRules.map((r) => r.docType),
        },
      };
    };

    const getClientForms = async (clientId: string): Promise<ClientFormStepInfo[]> => {
      const rules = await tx.clientFormRule.findMany({
        where: { clientId },
        include: { formTemplate: true },
        orderBy: { order: 'asc' },
      });
      return rules.map((r) => ({
        formTemplateId: r.formTemplateId,
        formVersion: r.formTemplate.version,
        formName: r.formTemplate.name,
        method: r.consentMethod,
      }));
    };

    const ensurePersonalDraft = async (recordId: string, defaultName = 'Worker') => {
      const existingPd = await tx.personalDetails.findUnique({
        where: { recordId_version: { recordId, version: 0 } },
      });
      if (existingPd) return existingPd;
      return tx.personalDetails.create({
        data: { id: uuidv7(), agencyId, recordId, version: 0, name: defaultName, workerStatedFields: [] },
      });
    };

    const issueFormOtp = async (form: ClientFormStepInfo) => {
      const code = generateOtpCode();
      const target = `${activeRecordId ?? worker.id}:${form.formTemplateId}`;
      await tx.otpChallenge.create({
        data: {
          id: uuidv7(),
          agencyId,
          purpose: 'form',
          target,
          codeHash: hashSaltedSecret(code),
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        },
      });
      if (activeRecordId) {
        const existsFa = await tx.formAcceptance.findFirst({
          where: { recordId: activeRecordId, formTemplateId: form.formTemplateId },
        });
        if (!existsFa) {
          await tx.formAcceptance.create({
            data: {
              id: uuidv7(),
              agencyId,
              recordId: activeRecordId,
              formTemplateId: form.formTemplateId,
              formVersion: form.formVersion,
              method: 'otp',
              status: 'pending',
            },
          });
        }
      }
      return { code };
    };

    const verifyFormOtp = async (formTemplateId: string, code: string) => {
      const target = `${activeRecordId ?? worker.id}:${formTemplateId}`;
      const ch = await tx.otpChallenge.findFirst({
        where: { agencyId, purpose: 'form', target, consumedAt: null },
        orderBy: { createdAt: 'desc' },
      });
      if (!ch || ch.expiresAt.getTime() <= Date.now()) return false;
      const ok = verifySaltedSecret(code, ch.codeHash);
      if (ok) {
        await tx.otpChallenge.update({ where: { id: ch.id }, data: { consumedAt: new Date() } });
      }
      return ok;
    };

    const issueSigningLink = async (form: ClientFormStepInfo) => {
      const rawToken = generateSecureToken(24);
      const tokenHash = hashLookupToken(rawToken);
      const faId = uuidv7();
      if (activeRecordId) {
        await tx.formAcceptance.create({
          data: {
            id: faId,
            agencyId,
            recordId: activeRecordId,
            formTemplateId: form.formTemplateId,
            formVersion: form.formVersion,
            method: form.method === 'aadhaar_esign' ? 'aadhaar_esign' : 'drawn_signature',
            status: 'pending',
          },
        });
        await tx.signingLink.create({
          data: {
            id: uuidv7(),
            agencyId,
            recordId: activeRecordId,
            formAcceptanceId: faId,
            tokenHash,
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          },
        });
      }
      return { url: `${signBaseUrl}/s/${rawToken}`, formAcceptanceId: faId };
    };

    const turn = await handleBotTurn(currentState, msg.content, {
      resolveJoinCode,
      verifyAssistOtp,
      downloadMedia: (mediaId) =>
        channel.downloadMedia(mediaId, { phoneNumberId: msg.phoneNumberId, agencyId }),
      uidaiCertPem: deps.uidaiCertPem,
      ocrPan: (buf, hint) => adapters.ocr.readPan(buf, hint),
      ocrMarksheet: (buf, hint) => adapters.ocr.readMarksheet(buf, hint),
      transcribeAudio: (buf, lang, hint) => adapters.stt.transcribe(buf, lang, hint),
      lookupIfsc: (ifsc) => adapters.ifscLookup.lookup(ifsc),
      pennyDrop: (req) => adapters.pennyDrop.verify(req),
      getClientForms,
      issueFormOtp,
      verifyFormOtp,
      issueSigningLink,
    });

    // Persist emitted domain events in the same RLS transaction
    for (const ev of turn.domainEvents) {
      const p = ev.payload ?? {};

      if (ev.type === 'RECORD_SELF_STARTED') {
        const clientId = String(p.clientId);
        const recruiterId = p.recruiterId ? String(p.recruiterId) : null;
        // Rule 10.2.1: One active record per (agency, worker, client)
        const openRec = await tx.onboardingRecord.findFirst({
          where: { workerId: worker.id, clientId, status: { notIn: ['closed'] } },
        });
        if (openRec) {
          activeRecordId = openRec.id;
        } else {
          const rec = await tx.onboardingRecord.create({
            data: {
              id: uuidv7(),
              agencyId,
              workerId: worker.id,
              clientId,
              recruiterId,
              route: 'self',
              status: 'identity_confirmed',
              currentStep: 'choose_language',
              lastWorkerReplyAt: msg.timestamp,
            },
          });
          activeRecordId = rec.id;
        }
      } else if (ev.type === 'CONSENT_GIVEN' && activeRecordId) {
        await tx.consentRecord.create({
          data: {
            id: uuidv7(),
            agencyId,
            recordId: activeRecordId,
            type: 'data_use',
            method: 'whatsapp_button',
            textVersion: String(p.textVersion ?? 'v1.1'),
            evidence: { waMessageId: msg.waMessageId, phone: maskMobile(msg.fromPhone) },
          },
        });
        await tx.onboardingRecord.update({
          where: { id: activeRecordId },
          data: { status: 'collecting_documents', currentStep: turn.nextState.step, lastWorkerReplyAt: msg.timestamp },
        });
      } else if (ev.type === 'CONSENT_DECLINED' && activeRecordId) {
        await tx.onboardingRecord.update({
          where: { id: activeRecordId },
          data: { status: 'closed', closedReason: String(p.reason ?? 'consent_declined'), currentStep: 'closed' },
        });
      } else if (ev.type === 'AADHAAR_CONFIRMED' && activeRecordId) {
        const f = p.fields as {
          name: string;
          dob: string;
          gender: string;
          address: { formatted: string };
          aadhaarLast4: string;
        };
        const pd = await ensurePersonalDraft(activeRecordId, f.name);
        await tx.personalDetails.update({
          where: { id: pd.id },
          data: {
            name: f.name,
            dob: encryptColumn(f.dob),
            gender: f.gender,
            address: encryptColumn(JSON.stringify(f.address)),
            aadhaarLast4: f.aadhaarLast4,
            aadhaarVerifiedAt: msg.timestamp,
            aadhaarMethod: String(p.method ?? 'qr'),
          },
        });
        await tx.workerAgencyLink.update({
          where: { agencyId_workerId: { agencyId, workerId: worker.id } },
          data: { displayName: f.name },
        });
        await tx.documentItem.upsert({
          where: { recordId_docType: { recordId: activeRecordId, docType: 'aadhaar' } },
          update: { status: 'verified', confirmedAt: msg.timestamp },
          create: { id: uuidv7(), agencyId, recordId: activeRecordId, docType: 'aadhaar', order: 1, status: 'verified', confirmedAt: msg.timestamp },
        });
      } else if (ev.type === 'PAN_CONFIRMED' && activeRecordId) {
        const pan = p.pan as { name?: string; pan: string; panMasked: string };
        const pd = await ensurePersonalDraft(activeRecordId, pan.name ?? 'Worker');
        await tx.personalDetails.update({
          where: { id: pd.id },
          data: { panMasked: pan.panMasked, panEnc: encryptColumn(pan.pan), panName: pan.name ?? null },
        });
        await tx.documentItem.upsert({
          where: { recordId_docType: { recordId: activeRecordId, docType: 'pan' } },
          update: { status: 'verified', confirmedAt: msg.timestamp },
          create: { id: uuidv7(), agencyId, recordId: activeRecordId, docType: 'pan', order: 2, status: 'verified', confirmedAt: msg.timestamp },
        });
      } else if (ev.type === 'MARKSHEET_CONFIRMED' && activeRecordId) {
        const pd = await ensurePersonalDraft(activeRecordId);
        await tx.personalDetails.update({
          where: { id: pd.id },
          data: { marksheets: [p.marksheet] as object },
        });
        await tx.documentItem.upsert({
          where: { recordId_docType: { recordId: activeRecordId, docType: 'marksheet_10' } },
          update: { status: 'verified', confirmedAt: msg.timestamp },
          create: { id: uuidv7(), agencyId, recordId: activeRecordId, docType: 'marksheet_10', order: 3, status: 'verified', confirmedAt: msg.timestamp },
        });
      } else if (ev.type === 'FATHER_CONFIRMED' && activeRecordId) {
        const pd = await ensurePersonalDraft(activeRecordId);
        await tx.personalDetails.update({
          where: { id: pd.id },
          data: { fatherName: encryptColumn(String(p.fatherName)) },
        });
      } else if (ev.type === 'NOMINEE_CONFIRMED' && activeRecordId) {
        const pd = await ensurePersonalDraft(activeRecordId);
        await tx.personalDetails.update({
          where: { id: pd.id },
          data: { nominee: encryptColumn(JSON.stringify(p.nominee)) },
        });
      } else if (ev.type === 'FAMILY_CONFIRMED' && activeRecordId) {
        const pd = await ensurePersonalDraft(activeRecordId);
        await tx.personalDetails.update({
          where: { id: pd.id },
          data: { family: encryptColumn(JSON.stringify(p.family)) },
        });
      } else if (ev.type === 'ESIC_IP_RECORDED' && activeRecordId) {
        const pd = await ensurePersonalDraft(activeRecordId);
        await tx.personalDetails.update({
          where: { id: pd.id },
          data: { esicIpNumber: String(p.esicIpNumber) },
        });
      } else if ((ev.type === 'BANK_VERIFIED' || ev.type === 'BANK_MISMATCH_SAVED') && activeRecordId) {
        const b = p.bank as {
          accountNumber: string;
          last4: string;
          ifsc: string;
          bankName: string;
          branch: string;
          holderNameTyped: string;
          holderNameBank: string;
          pennydropStatus: string;
          pennydropRef: string;
          matchScore: number;
          source: string;
        };
        await tx.bankDetails.upsert({
          where: { recordId_version: { recordId: activeRecordId, version: 0 } },
          update: {
            accountNumber: encryptColumn(b.accountNumber),
            last4: b.last4,
            ifsc: b.ifsc,
            bankName: b.bankName,
            branch: b.branch,
            holderNameTyped: b.holderNameTyped,
            holderNameBank: b.holderNameBank,
            pennydropStatus: b.pennydropStatus,
            pennydropRef: b.pennydropRef,
            matchScore: b.matchScore,
            source: b.source,
          },
          create: {
            id: uuidv7(),
            agencyId,
            recordId: activeRecordId,
            version: 0,
            accountNumber: encryptColumn(b.accountNumber),
            last4: b.last4,
            ifsc: b.ifsc,
            bankName: b.bankName,
            branch: b.branch,
            holderNameTyped: b.holderNameTyped,
            holderNameBank: b.holderNameBank,
            pennydropStatus: b.pennydropStatus,
            pennydropRef: b.pennydropRef,
            matchScore: b.matchScore,
            source: b.source,
          },
        });
        await tx.documentItem.upsert({
          where: { recordId_docType: { recordId: activeRecordId, docType: 'bank' } },
          update: { status: ev.type === 'BANK_VERIFIED' ? 'verified' : 'in_review', confirmedAt: msg.timestamp },
          create: {
            id: uuidv7(),
            agencyId,
            recordId: activeRecordId,
            docType: 'bank',
            order: 4,
            status: ev.type === 'BANK_VERIFIED' ? 'verified' : 'in_review',
            confirmedAt: msg.timestamp,
          },
        });
      } else if (ev.type === 'REVIEW_CASE_OPENED' && activeRecordId) {
        await tx.reviewCase.create({
          data: {
            id: uuidv7(),
            agencyId,
            recordId: activeRecordId,
            type: String(p.caseType) as 'bank_name_mismatch' | 'unreadable_document' | 'aadhaar_unverified' | 'voice_consent',
            payload: p as object,
          },
        });
        await tx.onboardingRecord.update({
          where: { id: activeRecordId },
          data: { status: 'in_review' },
        });
      } else if (ev.type === 'ALL_DOCS_VERIFIED' && activeRecordId) {
        await tx.onboardingRecord.update({
          where: { id: activeRecordId },
          data: { status: 'forms_pending', currentStep: turn.nextState.step },
        });
      } else if (ev.type === 'FORM_OTP_ACCEPTED' && activeRecordId) {
        const fa = await tx.formAcceptance.findFirst({
          where: { recordId: activeRecordId, formTemplateId: String(p.formTemplateId) },
        });
        const rec = await tx.onboardingRecord.findUnique({
          where: { id: activeRecordId },
          include: { client: true, personalDetails: { orderBy: { version: 'desc' }, take: 1 } },
        });
        const tpl = await tx.formTemplate.findUnique({ where: { id: String(p.formTemplateId) } });
        if (fa && rec && tpl) {
          const { pdf, sha256 } = await generateMergedFormPdf({
            agencyName,
            clientName: rec.client.name,
            formName: tpl.name,
            formVersion: fa.formVersion,
            workerName: rec.personalDetails[0]?.name ?? 'Worker',
            mobileMasked: maskMobile(msg.fromPhone),
            joiningDate: msg.timestamp.toISOString().slice(0, 10),
          });
          const certified = await appendOtpAcceptanceCertificate(pdf, {
            workerName: rec.personalDetails[0]?.name ?? 'Worker',
            mobileMasked: maskMobile(msg.fromPhone),
            acceptedAtIso: msg.timestamp.toISOString(),
            method: 'otp',
            formSha256: sha256,
          });
          const pdfKey = `signed-forms/${agencyId}/${activeRecordId}/${fa.id}.pdf`;
          await adapters.storage.put(pdfKey, certified, 'application/pdf');
          await tx.formAcceptance.update({
            where: { id: fa.id },
            data: { status: 'accepted', acceptedAt: msg.timestamp, signedPdfKey: pdfKey },
          });
        }
      } else if (ev.type === 'ALL_FORMS_ACCEPTED' && activeRecordId) {
        await tx.onboardingRecord.update({
          where: { id: activeRecordId },
          data: { status: 'awaiting_approval_1', currentStep: 'wait:approval' },
        });
      } else if (ev.type === 'SENT_BACK_FIXED' && activeRecordId) {
        await tx.onboardingRecord.update({
          where: { id: activeRecordId },
          data: { status: 'awaiting_approval_1', currentStep: 'wait:approval' },
        });
      } else if (ev.type === 'WORKER_REQUESTED_FIX' && activeRecordId) {
        await tx.onboardingRecord.update({
          where: { id: activeRecordId },
          data: { status: 'worker_correcting', currentStep: 'summary_fix_pick' },
        });
      } else if (ev.type === 'WORKER_FIXED_FIELD' && activeRecordId) {
        const major = p.field === 'bank' || p.field === 'name' || p.field === 'dob';
        await tx.onboardingRecord.update({
          where: { id: activeRecordId },
          data: {
            status: major ? 'awaiting_approval_1' : 'awaiting_worker_confirmation',
            currentStep: major ? 'wait:approval' : 'summary',
          },
        });
      } else if (ev.type === 'WORKER_CONFIRMED' && activeRecordId) {
        triggerConfirmationRecordId = activeRecordId;
      } else if (ev.type === 'CONSENT_WITHDRAWN' && activeRecordId) {
        const rec = await tx.onboardingRecord.findUnique({ where: { id: activeRecordId } });
        await tx.consentRecord.create({
          data: {
            id: uuidv7(),
            agencyId,
            recordId: activeRecordId,
            type: 'withdrawal',
            method: 'whatsapp_menu',
            textVersion: 'v1.1',
            evidence: { waMessageId: msg.waMessageId, statusAtWithdrawal: rec?.status ?? 'unknown' },
          },
        });
        if (rec && rec.status !== 'confirmed') {
          // Rule 10.2.22: pre-confirmation -> close + schedule deletion within 7 days
          await tx.onboardingRecord.update({
            where: { id: activeRecordId },
            data: { status: 'closed', closedReason: 'consent_withdrawn', currentStep: 'closed' },
          });
        } else if (rec && rec.status === 'confirmed') {
          // Rule 10.2.22: post-confirmation -> alert HR via Query, nothing auto-deleted
          await tx.query.create({
            data: {
              id: uuidv7(),
              agencyId,
              recordId: rec.id,
              workerId: worker.id,
              topic: 'other',
              status: 'open',
              messages: [{ by: 'worker', text: 'Confirmed worker requested consent withdrawal (manual HR review required).', at: msg.timestamp.toISOString() }] as unknown as object,
            },
          });
        }
      } else if (ev.type === 'QUERY_OPENED') {
        await tx.query.create({
          data: {
            id: uuidv7(),
            agencyId,
            recordId: activeRecordId ?? null,
            workerId: worker.id,
            topic: String(p.topic ?? 'other'),
            status: 'open',
            messages: [
              { by: 'worker', text: String(p.text ?? 'Worker requested assistance'), at: msg.timestamp.toISOString() },
            ] as unknown as object,
          },
        });
      } else if (ev.type === 'CHANGE_REQUEST_CREATED') {
        const confirmedRec = await tx.onboardingRecord.findFirst({
          where: { workerId: worker.id, status: 'confirmed' },
          include: {
            personalDetails: { orderBy: { version: 'desc' }, take: 1 },
            bankDetails: { orderBy: { version: 'desc' }, take: 1 },
          },
          orderBy: { confirmedAt: 'desc' },
        });
        if (confirmedRec) {
          const latestCr = await tx.changeRequest.findFirst({
            where: { agencyId },
            orderBy: { number: 'desc' },
            select: { number: true },
          });
          const nextNum = (latestCr?.number ?? 0) + 1;
          const fg = String(p.fieldGroup ?? 'address');
          const oldVal =
            fg === 'bank'
              ? { last4: confirmedRec.bankDetails[0]?.last4 ?? '', ifsc: confirmedRec.bankDetails[0]?.ifsc ?? '' }
              : fg === 'mobile'
                ? { phone: msg.fromPhone }
                : { previousVersion: confirmedRec.version };

          await tx.changeRequest.create({
            data: {
              id: uuidv7(),
              agencyId,
              recordId: confirmedRec.id,
              number: nextNum,
              fieldGroup: fg,
              oldValue: encryptColumn(JSON.stringify(oldVal)),
              newValue: encryptColumn(JSON.stringify(p.newValue ?? {})),
              status: 'pending_1',
              createdBy: worker.id,
            },
          });
        }
      } else if (ev.type === 'ATTENDANCE_LOGGED') {
        const confirmedRec = await tx.onboardingRecord.findFirst({
          where: { workerId: worker.id, status: 'confirmed' },
          orderBy: { confirmedAt: 'desc' },
        });
        if (confirmedRec) {
          const istDate = new Date(msg.timestamp.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
          const action = String(p.action ?? 'checkin');
          const shift = String(p.shift ?? 'general');
          await tx.attendanceLog.upsert({
            where: { recordId_workDate: { recordId: confirmedRec.id, workDate: istDate } },
            update: action === 'checkout' ? { checkOutAt: msg.timestamp } : { shift, checkInAt: msg.timestamp, status: 'present' },
            create: {
              id: uuidv7(),
              agencyId,
              recordId: confirmedRec.id,
              clientId: confirmedRec.clientId,
              workerId: worker.id,
              workDate: istDate,
              shift,
              checkInAt: action === 'checkout' ? null : msg.timestamp,
              checkOutAt: action === 'checkout' ? msg.timestamp : null,
              status: 'present',
              source: 'whatsapp',
              createdBy: worker.id,
            },
          });
        }
      } else if (ev.type === 'LEAVE_REQUESTED') {
        const confirmedRec = await tx.onboardingRecord.findFirst({
          where: { workerId: worker.id, status: 'confirmed' },
          orderBy: { confirmedAt: 'desc' },
        });
        if (confirmedRec) {
          await tx.leaveRequest.create({
            data: {
              id: uuidv7(),
              agencyId,
              recordId: confirmedRec.id,
              clientId: confirmedRec.clientId,
              workerId: worker.id,
              fromDate: String(p.fromDate ?? msg.timestamp.toISOString().slice(0, 10)),
              toDate: String(p.toDate ?? p.fromDate ?? msg.timestamp.toISOString().slice(0, 10)),
              leaveType: String(p.leaveType ?? 'casual'),
              reason: String(p.reason ?? 'Personal leave'),
              status: 'pending',
              createdBy: worker.id,
            },
          });
        }
      } else if (ev.type === 'GRIEVANCE_OPENED') {
        const rec = await tx.onboardingRecord.findFirst({
          where: { workerId: worker.id },
          orderBy: { createdAt: 'desc' },
        });
        if (rec) {
          const count = await tx.grievanceCase.count();
          const isPosh = Boolean(p.isPosh);
          const slaHours = isPosh ? 24 : 48;
          await tx.grievanceCase.create({
            data: {
              id: uuidv7(),
              agencyId,
              recordId: rec.id,
              clientId: rec.clientId,
              workerId: worker.id,
              ticketNumber: `GRV-${String(count + 1).padStart(4, '0')}`,
              category: String(p.category ?? 'other'),
              isPosh,
              anonymous: Boolean(p.anonymous),
              description: String(p.description ?? ''),
              status: 'open',
              slaDueAt: new Date(msg.timestamp.getTime() + slaHours * 3600 * 1000),
              createdBy: worker.id,
            },
          });
        }
      } else if (ev.type === 'PF_ESIC_STATUS_REQUESTED') {
        const confirmedRec = await tx.onboardingRecord.findFirst({
          where: { workerId: worker.id, status: 'confirmed' },
          include: {
            client: { select: { name: true } },
            personalDetails: { orderBy: { version: 'desc' }, take: 1 },
          },
          orderBy: { confirmedAt: 'desc' },
        });
        const pd = confirmedRec?.personalDetails[0];
        turn.outbound.push({
          kind: 'text',
          body: confirmedRec
            ? `📋 PF / ESIC स्थिति (${confirmedRec.client.name})\n• कर्मचारी कोड: ${confirmedRec.employeeCode ?? '—'}\n• PF UAN: ${pd?.uan ?? 'अभी पंजीकरण प्रक्रिया में'}\n• ESIC नंबर: ${pd?.esicNumber ?? pd?.esicIpNumber ?? 'अभी पंजीकरण प्रक्रिया में'}`
            : 'आपकी जॉइनिंग कन्फ़र्म होने के बाद यहाँ PF/ESIC स्थिति दिखेगी।',
        });
      } else if (ev.type === 'CHECKIN_COMPLETED') {
        const surveyId = p.surveyId ? String(p.surveyId) : null;
        if (surveyId) {
          await tx.checkInSurvey.updateMany({
            where: { id: surveyId, workerId: worker.id },
            data: {
              status: 'completed',
              completedAt: msg.timestamp,
              ...(typeof p.rating === 'number' ? { rating: p.rating } : {}),
              ...(typeof p.safetyScore === 'number' ? { safetyScore: p.safetyScore } : {}),
            },
          });
        }
      }
    }

    // Update lastWorkerReplyAt & currentStep on active record
    if (activeRecordId && !triggerConfirmationRecordId) {
      await tx.onboardingRecord.updateMany({
        where: { id: activeRecordId, status: { notIn: ['confirmed', 'closed'] } },
        data: { currentStep: turn.nextState.step, lastWorkerReplyAt: msg.timestamp, notReplyingSince: null },
      });
    }

    // Persist updated conversation state
    if (conv) {
      await tx.conversation.update({
        where: { id: conv.id },
        data: {
          recordId: activeRecordId ?? conv.recordId,
          step: turn.nextState.step,
          stepData: turn.nextState.stepData as object,
        },
      });
    } else {
      await tx.conversation.create({
        data: {
          id: uuidv7(),
          agencyId,
          workerId: worker.id,
          recordId: activeRecordId ?? null,
          numberId: waNum.id,
          step: turn.nextState.step,
          stepData: turn.nextState.stepData as object,
        },
      });
    }

    if (turn.nextState.lang !== worker.language || turn.nextState.replyMode !== worker.replyMode) {
      await tx.worker.update({
        where: { id: worker.id },
        data: { language: turn.nextState.lang, replyMode: turn.nextState.replyMode ?? worker.replyMode },
      });
    }

    await tx.messageLog.create({
      data: {
        id: uuidv7(),
        agencyId,
        recordId: activeRecordId ?? null,
        direction: 'inbound',
        kind: msg.content.kind,
        waMessageId: msg.waMessageId,
        status: 'received',
      },
    });

    return turn;
  });

  // 5. Run atomic confirmation outside inner tx if worker tapped "All correct"
  if (triggerConfirmationRecordId) {
    await confirmOnboardingRecord({
      prisma,
      agencyId,
      recordId: triggerConfirmationRecordId,
      adapters,
      channel,
      actorType: 'worker',
      actorId: worker.id,
    });
  }

  // 6. Dispatch outbound bot messages
  for (const outbound of result.outbound) {
    const sent = await channel.send(msg.fromPhone, outbound, { phoneNumberId: msg.phoneNumberId, agencyId });
    await prisma.messageLog.create({
      data: {
        id: uuidv7(),
        agencyId,
        recordId: activeRecordId ?? null,
        direction: 'outbound',
        kind: outbound.kind,
        templateName: outbound.kind === 'template' ? outbound.name : null,
        waMessageId: sent.waMessageId,
        status: sent.status,
      },
    });
  }

  return { duplicate: false, agencyId, step: result.nextState.step, recordId: activeRecordId };
}
