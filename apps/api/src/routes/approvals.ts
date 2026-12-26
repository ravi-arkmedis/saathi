import { renderTemplateBody } from '@saathi/bot';
import type { Lang, WhatsAppChannelAdapter } from '@saathi/channels';
import { decryptColumn, maskMobile, uuidv7 } from '@saathi/core';
import type { PrismaClient } from '@saathi/db';
import { withAgencyTx } from '@saathi/db';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getClientIp, writeAuditLog } from '../audit.js';
import { requirePermission } from '../authMiddleware.js';

function safeDecrypt(val: string | null | undefined): string | null {
  if (!val) return null;
  try {
    return decryptColumn(val);
  } catch {
    return val;
  }
}

export function registerApprovalAndRecordRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  channel: WhatsAppChannelAdapter,
) {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // -------------------------------------------------------------------------
  // GET /api/v1/approvals?mine=true (S20, US-405)
  // -------------------------------------------------------------------------
  typed.get(
    '/api/v1/approvals',
    {
      preHandler: [requirePermission('records:view_in_progress')],
      schema: { querystring: z.object({ mine: z.string().optional() }) },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      const allowed =
        actor.roles.includes('approver') || actor.roles.includes('admin') || actor.roles.includes('hr');
      if (!allowed) {
        return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Not authorised for approvals queue.' } });
      }

      const records = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.onboardingRecord.findMany({
          where: {
            status: { in: ['awaiting_approval_1', 'awaiting_approval_2', 'sent_back'] },
          },
          include: {
            client: true,
            worker: { select: { phone: true } },
            personalDetails: { orderBy: { version: 'desc' }, take: 1 },
            bankDetails: { orderBy: { version: 'desc' }, take: 1 },
            documentItems: { orderBy: { order: 'asc' } },
            formAcceptances: { orderBy: { createdAt: 'asc' } },
            approvals: { orderBy: { decidedAt: 'desc' } },
          },
          orderBy: { updatedAt: 'asc' },
        }),
      );

      const userIds = new Set<string>();
      for (const r of records) {
        userIds.add(r.client.approverStep1UserId);
        userIds.add(r.client.approverStep2UserId);
      }
      const approverUsers = await prisma.user.findMany({
        where: { id: { in: [...userIds] } },
        select: { id: true, name: true },
      });
      const userNameMap = new Map(approverUsers.map((u) => [u.id, u.name]));

      const mineOnly = req.query.mine === 'true';
      const items = records
        .filter((r) => {
          if (!mineOnly) return true;
          if (r.status === 'awaiting_approval_1') return r.client.approverStep1UserId === actor.id;
          if (r.status === 'awaiting_approval_2') return r.client.approverStep2UserId === actor.id;
          return false;
        })
        .map((r) => {
          const pd = r.personalDetails[0];
          const bd = r.bankDetails[0];
          const step1App = r.approvals.find((a) => a.step === 1 && a.decision === 'approved');
          return {
            id: r.id,
            workerName: pd?.name ?? maskMobile(r.worker.phone),
            clientId: r.clientId,
            clientName: r.client.name,
            codePrefix: r.client.codePrefix,
            status: r.status,
            readySince: r.updatedAt.toISOString(),
            step1ApproverId: r.client.approverStep1UserId,
            step1ApproverName: userNameMap.get(r.client.approverStep1UserId) ?? 'Step 1 Approver',
            step2ApproverId: r.client.approverStep2UserId,
            step2ApproverName: userNameMap.get(r.client.approverStep2UserId) ?? 'Step 2 Approver',
            step1ApprovedAt: step1App?.decidedAt.toISOString() ?? null,
            waitingForMe:
              (r.status === 'awaiting_approval_1' && r.client.approverStep1UserId === actor.id) ||
              (r.status === 'awaiting_approval_2' && r.client.approverStep2UserId === actor.id),
            workerStatedFields: pd?.workerStatedFields ?? [],
            checklist: {
              aadhaarVerified: Boolean(pd?.aadhaarVerifiedAt),
              aadhaarLast4: pd?.aadhaarLast4 ?? null,
              panMasked: pd?.panMasked ?? null,
              bank: bd
                ? { bankName: bd.bankName, branch: bd.branch, last4: bd.last4, matchScore: bd.matchScore }
                : null,
              formsAccepted: r.formAcceptances.filter((f) => f.status === 'accepted').length,
              totalForms: r.formAcceptances.length,
            },
          };
        });

      return { items };
    },
  );

  // -------------------------------------------------------------------------
  // POST /api/v1/records/:id/approve { step: 1 | 2 } (US-405, Rule 10.2.12)
  // -------------------------------------------------------------------------
  typed.post(
    '/api/v1/records/:id/approve',
    {
      preHandler: [requirePermission('records:view_in_progress')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({ step: z.union([z.literal(1), z.literal(2)]) }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      const step = req.body.step;

      if (!actor.roles.includes('approver')) {
        return reply.status(403).send({
          error: { code: 'FORBIDDEN', message: 'Only users with the approver role can approve records.' },
        });
      }

      const outcome = await withAgencyTx(prisma, agencyId, async (tx) => {
        const record = await tx.onboardingRecord.findUnique({
          where: { id: req.params.id },
          include: {
            client: true,
            worker: true,
            personalDetails: { orderBy: { version: 'desc' }, take: 1 },
            bankDetails: { orderBy: { version: 'desc' }, take: 1 },
            approvals: { orderBy: { decidedAt: 'desc' } },
            reviewCases: { where: { type: 'voice_consent' } },
          },
        });
        if (!record) return { error: { status: 404, code: 'NOT_FOUND', message: 'Record not found.' } };

        // Rule 10.2.21: Voice consent records cannot reach approval until HR accepts the recording
        if (record.route === 'voice_consent') {
          const acceptedVoice = record.reviewCases.some((c) => c.decision === 'accept' && c.decidedAt !== null);
          if (!acceptedVoice) {
            return {
              error: {
                status: 409,
                code: 'VOICE_CONSENT_UNACCEPTED',
                message: 'Voice consent recording must be accepted by HR before approval (Rule 10.2.21).',
              },
            };
          }
        }

        if (step === 1) {
          if (record.status !== 'awaiting_approval_1') {
            return {
              error: { status: 400, code: 'INVALID_STATUS', message: `Record is in status ${record.status}, not awaiting_approval_1.` },
            };
          }
          if (record.client.approverStep1UserId !== actor.id) {
            return {
              error: { status: 403, code: 'WRONG_APPROVER', message: 'You are not assigned as Step-1 approver for this client.' },
            };
          }
          await tx.approval.create({
            data: { id: uuidv7(), agencyId, recordId: record.id, step: 1, userId: actor.id, decision: 'approved' },
          });
          await tx.onboardingRecord.update({
            where: { id: record.id },
            data: { status: 'awaiting_approval_2' },
          });
          return { record, nextStatus: 'awaiting_approval_2' as const };
        }

        // Step 2
        if (record.status !== 'awaiting_approval_2') {
          return {
            error: { status: 400, code: 'INVALID_STATUS', message: `Record is in status ${record.status}, not awaiting_approval_2.` },
          };
        }
        if (record.client.approverStep2UserId !== actor.id) {
          return {
            error: { status: 403, code: 'WRONG_APPROVER', message: 'You are not assigned as Step-2 approver for this client.' },
          };
        }
        // Re-check same user never gave step-1 approval (SPEC 3.1 & 10.2.12)
        const latestStep1 = record.approvals.find((a) => a.step === 1 && a.decision === 'approved');
        if (latestStep1?.userId === actor.id) {
          return {
            error: {
              status: 403,
              code: 'DUPLICATE_APPROVER',
              message: 'The same user can never give both step-1 and step-2 approvals on one record.',
            },
          };
        }

        await tx.approval.create({
          data: { id: uuidv7(), agencyId, recordId: record.id, step: 2, userId: actor.id, decision: 'approved' },
        });
        await tx.onboardingRecord.update({
          where: { id: record.id },
          data: { status: 'awaiting_worker_confirmation', currentStep: 'summary' },
        });

        // Advance active Conversation to `summary` so worker can tap "All correct"
        await tx.conversation.updateMany({
          where: { workerId: record.workerId },
          data: { step: 'summary', recordId: record.id },
        });

        return { record, nextStatus: 'awaiting_worker_confirmation' as const };
      });

      if ('error' in outcome && outcome.error) {
        return reply.status(outcome.error.status).send({
          error: { code: outcome.error.code, message: outcome.error.message },
        });
      }

      // After Step 2 approval -> send S21 Worker Final Summary on WhatsApp (US-407)
      if (outcome.nextStatus === 'awaiting_worker_confirmation') {
        const { record } = outcome;
        const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId, status: 'active' } });
        if (waNum) {
          const pd = record.personalDetails[0];
          const bd = record.bankDetails[0];
          const name = pd?.name ?? 'Worker';
          const father = safeDecrypt(pd?.fatherName) ?? '—';
          const dob = safeDecrypt(pd?.dob) ?? '—';
          const summaryBody =
            `📋 आपकी पूरी जानकारी · एक बार देख लें (दोनों स्वीकृतियाँ पूरी ✓)\n` +
            `नाम: ${name}\n` +
            `पिता: ${father}\n` +
            `जन्म तिथि: ${dob}\n` +
            `मोबाइल: ${maskMobile(record.worker.phone)}\n` +
            `बैंक: ${bd ? `${bd.bankName} ••••${bd.last4}` : '—'}\n` +
            `क्लाइंट: ${record.client.name}, ${record.client.location}`;

          await channel.send(
            record.worker.phone,
            {
              kind: 'buttons',
              body: summaryBody,
              buttons: [
                { id: 'summary:confirm', title: '✓ सब सही है' },
                { id: 'summary:fix', title: '✎ कुछ गलत है' },
              ],
            },
            { phoneNumberId: waNum.phoneNumberId, agencyId },
          );
        }
      }

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: `approval.step${step}_approved`,
        entity: 'OnboardingRecord',
        entityId: req.params.id,
        after: { step, nextStatus: outcome.nextStatus },
        ip: getClientIp(req),
      });

      return { ok: true, recordId: req.params.id, step, status: outcome.nextStatus };
    },
  );

  // -------------------------------------------------------------------------
  // POST /api/v1/records/:id/send-back { step, field, note } (US-406)
  // -------------------------------------------------------------------------
  typed.post(
    '/api/v1/records/:id/send-back',
    {
      preHandler: [requirePermission('records:view_in_progress')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({
          step: z.union([z.literal(1), z.literal(2)]),
          field: z.string().min(1).max(60),
          note: z.string().min(2).max(200),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      if (!actor.roles.includes('approver')) {
        return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Approver role required.' } });
      }

      const result = await withAgencyTx(prisma, agencyId, async (tx) => {
        const record = await tx.onboardingRecord.findUnique({
          where: { id: req.params.id },
          include: {
            client: true,
            worker: true,
            personalDetails: { orderBy: { version: 'desc' }, take: 1 },
          },
        });
        if (!record) return null;

        const expectedApprover =
          req.body.step === 1 ? record.client.approverStep1UserId : record.client.approverStep2UserId;
        if (expectedApprover !== actor.id) {
          throw new Error('NOT_ASSIGNED_APPROVER');
        }

        await tx.approval.create({
          data: {
            id: uuidv7(),
            agencyId,
            recordId: record.id,
            step: req.body.step,
            userId: actor.id,
            decision: 'sent_back',
            fieldToFix: req.body.field,
            note: req.body.note,
          },
        });

        await tx.onboardingRecord.update({
          where: { id: record.id },
          data: { status: 'sent_back', currentStep: 'sent_back_fix' },
        });

        await tx.conversation.updateMany({
          where: { workerId: record.workerId },
          data: {
            step: 'sent_back_fix',
            recordId: record.id,
            stepData: { sentBackField: req.body.field, sentBackNote: req.body.note } as object,
          },
        });

        return record;
      });

      if (!result) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Record not found.' } });
      }

      const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId, status: 'active' } });
      if (waNum) {
        const lang = (result.worker.language ?? 'hi') as Lang;
        const params = {
          name: result.personalDetails[0]?.name ?? 'Worker',
          field: req.body.field,
          note: req.body.note,
        };
        await channel.send(
          result.worker.phone,
          {
            kind: 'template',
            name: 'sent_back',
            language: lang,
            params,
            renderedText: renderTemplateBody('sent_back', lang, params),
          },
          { phoneNumberId: waNum.phoneNumberId, agencyId },
        );
      }

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: 'approval.sent_back',
        entity: 'OnboardingRecord',
        entityId: req.params.id,
        after: { step: req.body.step, field: req.body.field, note: req.body.note },
        ip: getClientIp(req),
      });

      return { ok: true, recordId: req.params.id, status: 'sent_back' };
    },
  );

  // -------------------------------------------------------------------------
  // Records List & Record Detail Page (US-706)
  // -------------------------------------------------------------------------
  typed.get(
    '/api/v1/records',
    {
      preHandler: [requirePermission('records:view_in_progress')],
      schema: {
        querystring: z.object({
          status: z.string().optional(),
          clientId: z.string().optional(),
          recruiterId: z.string().optional(),
          q: z.string().optional(),
          limit: z.coerce.number().int().min(1).max(100).default(50),
        }),
      },
    },
    async (req) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;

      const records = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.onboardingRecord.findMany({
          where: {
            ...(req.query.status ? { status: req.query.status as never } : {}),
            ...(req.query.clientId ? { clientId: req.query.clientId } : {}),
            ...(req.query.recruiterId ? { recruiterId: req.query.recruiterId } : {}),
            ...(actor.roles.includes('client_hr') && actor.clientId ? { clientId: actor.clientId } : {}),
          },
          include: {
            client: { select: { id: true, name: true, codePrefix: true } },
            worker: { select: { phone: true } },
            personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true, uan: true, esicNumber: true } },
          },
          orderBy: { updatedAt: 'desc' },
          take: req.query.limit,
        }),
      );

      const q = req.query.q?.toLowerCase();
      const items = records
        .map((r) => ({
          id: r.id,
          workerName: r.personalDetails[0]?.name ?? maskMobile(r.worker.phone),
          mobileMasked: maskMobile(r.worker.phone),
          clientId: r.clientId,
          clientName: r.client.name,
          codePrefix: r.client.codePrefix,
          employeeCode: r.employeeCode,
          status: r.status,
          currentStep: r.currentStep,
          route: r.route,
          notReplying: Boolean(r.notReplyingSince),
          confirmedAt: r.confirmedAt?.toISOString() ?? null,
          updatedAt: r.updatedAt.toISOString(),
        }))
        .filter((item) =>
          !q
            ? true
            : item.workerName.toLowerCase().includes(q) ||
              (item.employeeCode?.toLowerCase().includes(q) ?? false) ||
              item.clientName.toLowerCase().includes(q),
        );

      return { items };
    },
  );

  typed.get(
    '/api/v1/records/:id',
    {
      preHandler: [requirePermission('records:view_sensitive')],
      schema: { params: z.object({ id: z.string() }) },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      const record = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.onboardingRecord.findUnique({
          where: { id: req.params.id },
          include: {
            client: true,
            worker: { select: { phone: true, language: true, replyMode: true } },
            personalDetails: { orderBy: { version: 'desc' } },
            bankDetails: { orderBy: { version: 'desc' } },
            documentItems: { orderBy: { order: 'asc' } },
            formAcceptances: { orderBy: { createdAt: 'asc' } },
            approvals: { orderBy: { decidedAt: 'asc' } },
            reviewCases: { orderBy: { openedAt: 'asc' } },
            consentRecords: { orderBy: { at: 'asc' } },
            changeRequests: { orderBy: { number: 'desc' } },
          },
        }),
      );

      if (!record) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Record not found.' } });
      }

      const canSeeFullBank = actor.roles.includes('admin') || actor.roles.includes('payroll');

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: 'record.sensitive_viewed',
        entity: 'OnboardingRecord',
        entityId: record.id,
        ip: getClientIp(req),
      });

      return {
        id: record.id,
        employeeCode: record.employeeCode,
        status: record.status,
        currentStep: record.currentStep,
        version: record.version,
        route: record.route,
        client: { id: record.client.id, name: record.client.name, codePrefix: record.client.codePrefix },
        mobileMasked: maskMobile(record.worker.phone),
        position: record.position,
        monthlySalary: record.monthlySalary,
        confirmedAt: record.confirmedAt?.toISOString() ?? null,
        personalVersions: record.personalDetails.map((p) => ({
          version: p.version,
          name: p.name,
          fatherName: safeDecrypt(p.fatherName),
          dob: safeDecrypt(p.dob),
          gender: p.gender,
          address: safeDecrypt(p.address),
          aadhaarLast4: p.aadhaarLast4,
          aadhaarVerifiedAt: p.aadhaarVerifiedAt?.toISOString() ?? null,
          panMasked: p.panMasked,
          marksheets: p.marksheets,
          esicIpNumber: p.esicIpNumber,
          uan: p.uan,
          esicNumber: p.esicNumber,
          workerStatedFields: p.workerStatedFields,
        })),
        bankVersions: record.bankDetails.map((b) => ({
          version: b.version,
          last4: b.last4,
          accountNumber: canSeeFullBank ? safeDecrypt(b.accountNumber) : undefined,
          ifsc: b.ifsc,
          bankName: b.bankName,
          branch: b.branch,
          holderNameTyped: b.holderNameTyped,
          holderNameBank: b.holderNameBank,
          pennydropStatus: b.pennydropStatus,
          matchScore: b.matchScore,
          source: b.source,
        })),
        documents: record.documentItems,
        forms: record.formAcceptances,
        approvals: record.approvals,
        reviewCases: record.reviewCases,
        consents: record.consentRecords,
        changeRequests: record.changeRequests.map((c) => ({
          id: c.id,
          number: `CR-${String(c.number).padStart(4, '0')}`,
          fieldGroup: c.fieldGroup,
          status: c.status,
          rejectReason: c.rejectReason,
          resultingVersion: c.resultingVersion,
        })),
      };
    },
  );

  // HR/Admin actions on Record page: reset-step / reassign / close (US-207, US-706)
  typed.post(
    '/api/v1/records/:id/reset-step',
    {
      preHandler: [requirePermission('review:decide')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({ step: z.string().min(2) }),
      },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const updated = await withAgencyTx(prisma, agencyId, async (tx) => {
        const rec = await tx.onboardingRecord.findUnique({ where: { id: req.params.id } });
        if (!rec || rec.status === 'confirmed') return null;
        const r = await tx.onboardingRecord.update({
          where: { id: rec.id },
          data: { currentStep: req.body.step },
        });
        await tx.conversation.updateMany({ where: { workerId: rec.workerId }, data: { step: req.body.step } });
        return r;
      });
      if (!updated) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Open record not found.' } });
      return { ok: true, id: updated.id, currentStep: updated.currentStep };
    },
  );

  typed.post(
    '/api/v1/records/:id/close',
    {
      preHandler: [requirePermission('review:decide')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({ reason: z.string().min(2).max(200) }),
      },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const updated = await withAgencyTx(prisma, agencyId, async (tx) => {
        const rec = await tx.onboardingRecord.findUnique({ where: { id: req.params.id } });
        if (!rec || rec.status === 'confirmed') return null;
        return tx.onboardingRecord.update({
          where: { id: rec.id },
          data: { status: 'closed', closedReason: req.body.reason, currentStep: 'closed' },
        });
      });
      if (!updated) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Open record not found.' } });
      return { ok: true, id: updated.id, status: updated.status };
    },
  );
}
