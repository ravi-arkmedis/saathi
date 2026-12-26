import type { AdapterRegistry } from '@saathi/adapters';
import { renderTemplateBody } from '@saathi/bot';
import type { Lang, WhatsAppChannelAdapter } from '@saathi/channels';
import { decryptColumn, encryptColumn, maskMobile, uuidv7 } from '@saathi/core';
import type { PrismaClient } from '@saathi/db';
import { withAgencyTx } from '@saathi/db';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getClientIp, writeAuditLog } from '../audit.js';
import { requirePermission } from '../authMiddleware.js';

function safeDecryptJson(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(decryptColumn(raw)) as Record<string, unknown>;
  } catch {
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
}

function maskChangePayload(fieldGroup: string, data: Record<string, unknown>): Record<string, unknown> {
  if (fieldGroup === 'bank') {
    return {
      bankName: data.bankName ?? '',
      ifsc: data.ifsc ?? '',
      last4: data.last4 ?? (typeof data.accountNumber === 'string' ? data.accountNumber.slice(-4) : ''),
      holderNameBank: data.holderNameBank ?? '',
      matchScore: data.matchScore ?? null,
    };
  }
  if (fieldGroup === 'mobile' && typeof data.phone === 'string') {
    return { phoneMasked: maskMobile(data.phone) };
  }
  return data;
}

export function registerChangeRequestRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  adapters: AdapterRegistry,
  channel: WhatsAppChannelAdapter,
) {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // GET /api/v1/change-requests (S33, US-602)
  typed.get(
    '/api/v1/change-requests',
    {
      preHandler: [requirePermission('records:view_in_progress')],
      schema: { querystring: z.object({ status: z.string().optional() }) },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const allowed =
        actor.roles.includes('approver') ||
        actor.roles.includes('payroll') ||
        actor.roles.includes('admin') ||
        actor.roles.includes('hr');
      if (!allowed) {
        return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Not authorised for change requests.' } });
      }

      const agencyId = actor.agencyId!;
      const crs = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.changeRequest.findMany({
          where: { ...(req.query.status ? { status: req.query.status } : {}) },
          include: {
            record: {
              include: {
                client: { select: { id: true, name: true, codePrefix: true, approverStep1UserId: true } },
                personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true } },
              },
            },
          },
          orderBy: { number: 'desc' },
        }),
      );

      return {
        items: crs.map((cr) => ({
          id: cr.id,
          number: `CR-${String(cr.number).padStart(4, '0')}`,
          recordId: cr.recordId,
          employeeCode: cr.record.employeeCode,
          workerName: cr.record.personalDetails[0]?.name ?? 'Worker',
          clientName: cr.record.client.name,
          codePrefix: cr.record.client.codePrefix,
          fieldGroup: cr.fieldGroup,
          status: cr.status,
          oldValue: maskChangePayload(cr.fieldGroup, safeDecryptJson(cr.oldValue)),
          newValue: maskChangePayload(cr.fieldGroup, safeDecryptJson(cr.newValue)),
          step1ApproverUserId: cr.record.client.approverStep1UserId,
          step1At: cr.step1At?.toISOString() ?? null,
          step2At: cr.step2At?.toISOString() ?? null,
          rejectReason: cr.rejectReason,
          resultingVersion: cr.resultingVersion,
          createdAt: cr.createdAt.toISOString(),
        })),
      };
    },
  );

  // GET /api/v1/change-requests/:id
  typed.get(
    '/api/v1/change-requests/:id',
    {
      preHandler: [requirePermission('records:view_in_progress')],
      schema: { params: z.object({ id: z.string() }) },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const cr = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.changeRequest.findUnique({
          where: { id: req.params.id },
          include: {
            record: {
              include: {
                client: true,
                personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true } },
              },
            },
          },
        }),
      );
      if (!cr) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Change request not found.' } });

      return {
        id: cr.id,
        number: `CR-${String(cr.number).padStart(4, '0')}`,
        recordId: cr.recordId,
        employeeCode: cr.record.employeeCode,
        workerName: cr.record.personalDetails[0]?.name ?? 'Worker',
        clientName: cr.record.client.name,
        fieldGroup: cr.fieldGroup,
        status: cr.status,
        oldValue: maskChangePayload(cr.fieldGroup, safeDecryptJson(cr.oldValue)),
        newValue: maskChangePayload(cr.fieldGroup, safeDecryptJson(cr.newValue)),
        rejectReason: cr.rejectReason,
        resultingVersion: cr.resultingVersion,
      };
    },
  );

  // POST /api/v1/change-requests/:id/approve { step: 1 | 2 } (US-602, US-603, US-604)
  typed.post(
    '/api/v1/change-requests/:id/approve',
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
      const now = new Date();

      const outcome = await withAgencyTx(prisma, agencyId, async (tx) => {
        const cr = await tx.changeRequest.findUnique({
          where: { id: req.params.id },
          include: {
            record: {
              include: {
                client: true,
                worker: true,
                personalDetails: { orderBy: { version: 'desc' }, take: 1 },
                bankDetails: { orderBy: { version: 'desc' }, take: 1 },
              },
            },
          },
        });
        if (!cr) return { error: { status: 404, code: 'NOT_FOUND', message: 'Change request not found.' } };

        if (step === 1) {
          if (cr.status !== 'pending_1') {
            return { error: { status: 400, code: 'INVALID_STATUS', message: `Change request is ${cr.status}, not pending_1.` } };
          }
          if (!actor.roles.includes('approver') || cr.record.client.approverStep1UserId !== actor.id) {
            return {
              error: { status: 403, code: 'WRONG_APPROVER', message: 'Step 1 requires the client step-1 approver.' },
            };
          }
          await tx.changeRequest.update({
            where: { id: cr.id },
            data: { status: 'pending_2', step1UserId: actor.id, step1At: now },
          });
          return { cr, status: 'pending_2' as const, newVersion: null as number | null };
        }

        // Step 2: Payroll only (SPEC Section 3.1, US-602)
        if (cr.status !== 'pending_2') {
          return { error: { status: 400, code: 'INVALID_STATUS', message: `Change request is ${cr.status}, not pending_2.` } };
        }
        if (!actor.roles.includes('payroll')) {
          return { error: { status: 403, code: 'PAYROLL_REQUIRED', message: 'Step 2 approval requires the payroll role.' } };
        }

        // Write version N+1 cleanly (old versions remain read-only per US-603!)
        const nextVersion = cr.record.version + 1;
        const newPayload = safeDecryptJson(cr.newValue);
        const latestPd = cr.record.personalDetails[0];
        const latestBd = cr.record.bankDetails[0];

        if (latestPd) {
          await tx.personalDetails.create({
            data: {
              id: uuidv7(),
              agencyId,
              recordId: cr.recordId,
              version: nextVersion,
              name: latestPd.name,
              fatherName: latestPd.fatherName,
              dob: latestPd.dob,
              gender: latestPd.gender,
              address:
                cr.fieldGroup === 'address'
                  ? encryptColumn(JSON.stringify({ formatted: String(newPayload.formatted ?? '') }))
                  : latestPd.address,
              aadhaarLast4: latestPd.aadhaarLast4,
              aadhaarVerifiedAt: latestPd.aadhaarVerifiedAt,
              aadhaarMethod: latestPd.aadhaarMethod,
              panMasked: latestPd.panMasked,
              panEnc: latestPd.panEnc,
              panName: latestPd.panName,
              marksheets: latestPd.marksheets ?? undefined,
              nominee:
                cr.fieldGroup === 'nominee'
                  ? encryptColumn(JSON.stringify(newPayload))
                  : latestPd.nominee,
              family: latestPd.family,
              esicIpNumber: latestPd.esicIpNumber,
              uan: latestPd.uan,
              esicNumber: latestPd.esicNumber,
              workerStatedFields: latestPd.workerStatedFields,
              createdBy: actor.id,
            },
          });
        }

        if (cr.fieldGroup === 'bank') {
          const accNum = String(newPayload.accountNumber ?? '');
          await tx.bankDetails.create({
            data: {
              id: uuidv7(),
              agencyId,
              recordId: cr.recordId,
              version: nextVersion,
              accountNumber: encryptColumn(accNum),
              last4: String(newPayload.last4 ?? accNum.slice(-4)),
              ifsc: String(newPayload.ifsc ?? latestBd?.ifsc ?? ''),
              bankName: String(newPayload.bankName ?? latestBd?.bankName ?? ''),
              branch: String(newPayload.branch ?? latestBd?.branch ?? ''),
              holderNameTyped: String(newPayload.holderNameTyped ?? latestBd?.holderNameTyped ?? ''),
              holderNameBank: String(newPayload.holderNameBank ?? ''),
              pennydropStatus: 'success',
              pennydropRef: String(newPayload.pennydropRef ?? 'CR_PD'),
              matchScore: Number(newPayload.matchScore ?? 100),
              source: 'own',
              createdBy: actor.id,
            },
          });
        } else if (cr.fieldGroup === 'mobile' && typeof newPayload.phone === 'string') {
          await tx.worker.update({
            where: { id: cr.record.workerId },
            data: { phone: newPayload.phone },
          });
        }

        await tx.onboardingRecord.update({
          where: { id: cr.recordId },
          data: { version: nextVersion },
        });
        await tx.changeRequest.update({
          where: { id: cr.id },
          data: {
            status: 'approved',
            step2UserId: actor.id,
            step2At: now,
            resultingVersion: nextVersion,
          },
        });

        return { cr, status: 'approved' as const, newVersion: nextVersion, newPayload };
      });

      if ('error' in outcome && outcome.error) {
        return reply.status(outcome.error.status).send({
          error: { code: outcome.error.code, message: outcome.error.message },
        });
      }

      const crCode = `CR-${String(outcome.cr.number).padStart(4, '0')}`;

      // On final approval: notify worker (S34), email HR + payroll (US-603), update Google Sheet!
      if (outcome.status === 'approved') {
        const rec = outcome.cr.record;
        const maskedOld = maskChangePayload(outcome.cr.fieldGroup, safeDecryptJson(outcome.cr.oldValue));
        const maskedNew = maskChangePayload(outcome.cr.fieldGroup, outcome.newPayload ?? {});

        const payrollHead = await prisma.user.findUnique({ where: { id: rec.client.payrollHeadUserId } });
        const recipients = new Set<string>(rec.client.clientHrEmails);
        if (payrollHead?.email) recipients.add(payrollHead.email);

        if (recipients.size > 0) {
          await adapters.email.send({
            to: [...recipients],
            subject: `Record changed: ${rec.employeeCode ?? rec.id} (${crCode})`,
            html: `<p>Change request <b>${crCode}</b> (${outcome.cr.fieldGroup}) approved — record is now <b>version ${outcome.newVersion}</b>.</p>
                   <p>Old: <code>${JSON.stringify(maskedOld)}</code></p>
                   <p>New: <code>${JSON.stringify(maskedNew)}</code></p>`,
          });
        }

        if (rec.client.googleSheetEnabled && rec.employeeCode && rec.client.sheetTabName && outcome.cr.fieldGroup === 'bank') {
          await adapters.sheets.updateRowByKey(
            rec.client.companyId,
            rec.client.sheetTabName,
            'Employee code',
            rec.employeeCode,
            {
              'Bank (last 4)': String(maskedNew.last4 ?? ''),
              IFSC: String(maskedNew.ifsc ?? ''),
            },
          );
        }

        const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId, status: 'active' } });
        if (waNum) {
          const lang = (rec.worker.language ?? 'hi') as Lang;
          const params = {
            cr_number: crCode,
            outcome: 'स्वीकृत ✓ (Approved)',
            detail: `${outcome.cr.fieldGroup} अगले वेतन माह से लागू होगा (v${outcome.newVersion})`,
          };
          await channel.send(
            rec.worker.phone,
            {
              kind: 'template',
              name: 'change_result',
              language: lang,
              params,
              renderedText: renderTemplateBody('change_result', lang, params),
            },
            { phoneNumberId: waNum.phoneNumberId, agencyId },
          );
        }
      }

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: `change_request.step${step}_approved`,
        entity: 'ChangeRequest',
        entityId: outcome.cr.id,
        after: { crCode, status: outcome.status, resultingVersion: outcome.newVersion },
        ip: getClientIp(req),
      });

      return { ok: true, number: crCode, status: outcome.status, resultingVersion: outcome.newVersion };
    },
  );

  // POST /api/v1/change-requests/:id/reject { step, reason } (US-602, US-604)
  typed.post(
    '/api/v1/change-requests/:id/reject',
    {
      preHandler: [requirePermission('records:view_in_progress')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({
          step: z.union([z.literal(1), z.literal(2)]),
          reason: z.string().min(2).max(200),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      const now = new Date();

      const cr = await withAgencyTx(prisma, agencyId, async (tx) => {
        const existing = await tx.changeRequest.findUnique({
          where: { id: req.params.id },
          include: { record: { include: { client: true, worker: true } } },
        });
        if (!existing) return null;

        if (req.body.step === 1 && (!actor.roles.includes('approver') || existing.record.client.approverStep1UserId !== actor.id)) {
          throw new Error('FORBIDDEN_APPROVER');
        }
        if (req.body.step === 2 && !actor.roles.includes('payroll')) {
          throw new Error('FORBIDDEN_PAYROLL');
        }

        await tx.changeRequest.update({
          where: { id: existing.id },
          data: {
            status: 'rejected',
            rejectReason: req.body.reason.trim(),
            ...(req.body.step === 1 ? { step1UserId: actor.id, step1At: now } : { step2UserId: actor.id, step2At: now }),
          },
        });
        return existing;
      });

      if (!cr) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Change request not found.' } });

      const crCode = `CR-${String(cr.number).padStart(4, '0')}`;
      const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId, status: 'active' } });
      if (waNum) {
        const lang = (cr.record.worker.language ?? 'hi') as Lang;
        const params = {
          cr_number: crCode,
          outcome: 'अस्वीकृत (Rejected)',
          detail: req.body.reason.trim(),
        };
        await channel.send(
          cr.record.worker.phone,
          {
            kind: 'template',
            name: 'change_result',
            language: lang,
            params,
            renderedText: renderTemplateBody('change_result', lang, params),
          },
          { phoneNumberId: waNum.phoneNumberId, agencyId },
        );
      }

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: 'change_request.rejected',
        entity: 'ChangeRequest',
        entityId: cr.id,
        after: { crCode, reason: req.body.reason.trim() },
        ip: getClientIp(req),
      });

      return { ok: true, number: crCode, status: 'rejected' };
    },
  );
}
