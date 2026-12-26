import type { AdapterRegistry } from '@saathi/adapters';
import { renderTemplateBody } from '@saathi/bot';
import type { Lang, WhatsAppChannelAdapter } from '@saathi/channels';
import {
  extractEmployeeCodeFromPayslip,
  extractNetPayFromText,
  matchPayslipCode,
  uuidv7,
} from '@saathi/core';
import type { PrismaClient } from '@saathi/db';
import { withAgencyTx } from '@saathi/db';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getClientIp, writeAuditLog } from '../audit.js';
import { requirePermission } from '../authMiddleware.js';

/**
 * Computes 09:00 IST on `payslipDay` of `month` (YYYY-MM) as a UTC Date.
 */
function computePayslipSendAtIst(month: string, payslipDay: number): Date {
  const [y, m] = month.split('-').map(Number);
  // 09:00 IST = 03:30 UTC
  return new Date(Date.UTC(y!, m! - 1, Math.min(28, Math.max(1, payslipDay)), 3, 30, 0));
}

export function registerPayslipRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  adapters: AdapterRegistry,
  channel: WhatsAppChannelAdapter,
) {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // -------------------------------------------------------------------------
  // POST /api/v1/payslips/upload — Upload & match PDFs per client & month (S31, US-509)
  // -------------------------------------------------------------------------
  typed.post(
    '/api/v1/payslips/upload',
    {
      preHandler: [requirePermission('payslips:manage')],
      schema: {
        body: z.object({
          clientId: z.string(),
          month: z.string().regex(/^\d{4}-\d{2}$/, 'Month must be YYYY-MM'),
          files: z
            .array(
              z.object({
                filename: z.string().min(1),
                contentBase64: z.string().min(1),
                textHint: z.string().optional(),
              }),
            )
            .min(1)
            .max(500),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;

      const setup = await withAgencyTx(prisma, agencyId, async (tx) => {
        const client = await tx.client.findUnique({ where: { id: req.body.clientId } });
        if (!client) return null;
        const confirmedRecords = await tx.onboardingRecord.findMany({
          where: { clientId: client.id, status: 'confirmed', employeeCode: { not: null } },
          select: { id: true, employeeCode: true },
        });
        return { client, confirmedRecords };
      });

      if (!setup) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Client not found.' } });
      }

      const codeToRecord = new Map<string, string>();
      for (const r of setup.confirmedRecords) {
        if (r.employeeCode) codeToRecord.set(r.employeeCode.toUpperCase(), r.id);
      }
      const validCodes = [...codeToRecord.keys()];
      const sendAt = computePayslipSendAtIst(req.body.month, setup.client.payslipDay);

      const results: Array<{
        id: string;
        filename: string;
        parsedCode: string | null;
        matchStatus: 'matched' | 'unmatched';
        recordId: string | null;
        suggestedCode: string | null;
        reason: string | null;
      }> = [];

      for (const file of req.body.files) {
        const pdfBuf = Buffer.from(file.contentBase64, 'base64');
        const extractedText = file.textHint ?? pdfBuf.toString('latin1');
        const parsedCode = extractEmployeeCodeFromPayslip(file.filename, extractedText, setup.client.codePrefix);
        const match = matchPayslipCode(parsedCode, validCodes);
        const netPayText = extractNetPayFromText(extractedText);

        const payslipId = uuidv7();
        const fileKey = `payslips/${agencyId}/${setup.client.id}/${req.body.month}/${payslipId}.pdf`;
        await adapters.storage.put(fileKey, pdfBuf, 'application/pdf');

        const recordId = match.matchedCode ? (codeToRecord.get(match.matchedCode) ?? null) : null;
        const matchStatus: 'matched' | 'unmatched' = recordId ? 'matched' : 'unmatched';

        await withAgencyTx(prisma, agencyId, (tx) =>
          tx.payslip.create({
            data: {
              id: payslipId,
              agencyId,
              clientId: setup.client.id,
              month: req.body.month,
              fileKey,
              parsedCode,
              recordId,
              matchStatus,
              sendAt: matchStatus === 'matched' ? sendAt : null,
              netPayText,
              createdBy: actor.id,
            },
          }),
        );

        results.push({
          id: payslipId,
          filename: file.filename,
          parsedCode,
          matchStatus,
          recordId,
          suggestedCode: match.suggestedCode,
          reason: match.reason,
        });
      }

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: 'payslips.uploaded',
        entity: 'Client',
        entityId: setup.client.id,
        after: {
          month: req.body.month,
          total: results.length,
          matched: results.filter((r) => r.matchStatus === 'matched').length,
          unmatched: results.filter((r) => r.matchStatus === 'unmatched').length,
        },
        ip: getClientIp(req),
      });

      return reply.status(201).send({
        clientId: setup.client.id,
        month: req.body.month,
        sendAt: sendAt.toISOString(),
        matchedCount: results.filter((r) => r.matchStatus === 'matched').length,
        unmatchedCount: results.filter((r) => r.matchStatus === 'unmatched').length,
        items: results,
      });
    },
  );

  // -------------------------------------------------------------------------
  // GET /api/v1/payslips?clientId=&month= (S31)
  // -------------------------------------------------------------------------
  typed.get(
    '/api/v1/payslips',
    {
      preHandler: [requirePermission('payslips:manage')],
      schema: {
        querystring: z.object({
          clientId: z.string().optional(),
          month: z.string().optional(),
        }),
      },
    },
    async (req) => {
      const agencyId = req.auth!.actor.agencyId!;
      const data = await withAgencyTx(prisma, agencyId, async (tx) => {
        const clients = await tx.client.findMany({
          where: { ...(req.query.clientId ? { id: req.query.clientId } : {}) },
          select: { id: true, name: true, codePrefix: true, payslipDay: true },
          orderBy: { codePrefix: 'asc' },
        });
        const payslips = await tx.payslip.findMany({
          where: {
            ...(req.query.clientId ? { clientId: req.query.clientId } : {}),
            ...(req.query.month ? { month: req.query.month } : {}),
            matchStatus: { not: 'removed' },
          },
          include: {
            client: { select: { id: true, name: true, codePrefix: true } },
            record: {
              select: {
                id: true,
                employeeCode: true,
                personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true } },
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        });
        const confirmed = await tx.onboardingRecord.findMany({
          where: { status: 'confirmed', employeeCode: { not: null } },
          select: { id: true, clientId: true, employeeCode: true },
        });
        return { clients, payslips, confirmed };
      });

      const byClient = data.clients.map((cl) => {
        const rows = data.payslips.filter((p) => p.clientId === cl.id);
        return {
          clientId: cl.id,
          codePrefix: cl.codePrefix,
          clientName: cl.name,
          payslipDay: cl.payslipDay,
          uploaded: rows.length,
          matched: rows.filter((p) => p.matchStatus === 'matched').length,
          unmatched: rows.filter((p) => p.matchStatus === 'unmatched').length,
          sent: rows.filter((p) => Boolean(p.sentAt)).length,
        };
      });

      const unmatched = data.payslips
        .filter((p) => p.matchStatus === 'unmatched')
        .map((p) => {
          const validCodes = data.confirmed
            .filter((c) => c.clientId === p.clientId && c.employeeCode)
            .map((c) => c.employeeCode!.toUpperCase());
          const m = matchPayslipCode(p.parsedCode, validCodes);
          const suggestedRecord = m.suggestedCode
            ? data.confirmed.find((c) => c.clientId === p.clientId && c.employeeCode?.toUpperCase() === m.suggestedCode)
            : null;
          return {
            id: p.id,
            clientId: p.clientId,
            clientName: p.client.name,
            month: p.month,
            parsedCode: p.parsedCode,
            suggestedCode: m.suggestedCode,
            suggestedRecordId: suggestedRecord?.id ?? null,
            reason: m.reason,
          };
        });

      return {
        byClient,
        unmatched,
        items: data.payslips.map((p) => ({
          id: p.id,
          clientId: p.clientId,
          clientName: p.client.name,
          month: p.month,
          parsedCode: p.parsedCode,
          employeeCode: p.record?.employeeCode ?? null,
          workerName: p.record?.personalDetails[0]?.name ?? null,
          matchStatus: p.matchStatus,
          netPayText: p.netPayText,
          sendAt: p.sendAt?.toISOString() ?? null,
          sentAt: p.sentAt?.toISOString() ?? null,
          deliveryStatus: p.deliveryStatus,
        })),
      };
    },
  );

  // POST /api/v1/payslips/:id/assign { recordId } (US-509)
  typed.post(
    '/api/v1/payslips/:id/assign',
    {
      preHandler: [requirePermission('payslips:manage')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({ recordId: z.string() }),
      },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const updated = await withAgencyTx(prisma, agencyId, async (tx) => {
        const ps = await tx.payslip.findUnique({ where: { id: req.params.id }, include: { client: true } });
        if (!ps) return null;
        const rec = await tx.onboardingRecord.findFirst({
          where: { id: req.body.recordId, clientId: ps.clientId, status: 'confirmed' },
        });
        if (!rec) throw new Error('RECORD_NOT_CONFIRMED_FOR_CLIENT');
        return tx.payslip.update({
          where: { id: ps.id },
          data: {
            recordId: rec.id,
            parsedCode: rec.employeeCode,
            matchStatus: 'matched',
            sendAt: computePayslipSendAtIst(ps.month, ps.client.payslipDay),
          },
        });
      });
      if (!updated) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Payslip not found.' } });

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: req.auth!.actor.id,
        action: 'payslip.assigned',
        entity: 'Payslip',
        entityId: updated.id,
        after: { recordId: updated.recordId },
        ip: getClientIp(req),
      });

      return { ok: true, id: updated.id, matchStatus: updated.matchStatus, recordId: updated.recordId };
    },
  );

  // DELETE /api/v1/payslips/:id (marks removed — never sent)
  typed.delete(
    '/api/v1/payslips/:id',
    {
      preHandler: [requirePermission('payslips:manage')],
      schema: { params: z.object({ id: z.string() }) },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const updated = await withAgencyTx(prisma, agencyId, async (tx) => {
        const ps = await tx.payslip.findUnique({ where: { id: req.params.id } });
        if (!ps) return null;
        return tx.payslip.update({ where: { id: ps.id }, data: { matchStatus: 'removed', sendAt: null } });
      });
      if (!updated) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Payslip not found.' } });
      return { ok: true, id: updated.id, matchStatus: 'removed' };
    },
  );

  // POST /api/v1/payslips/send-due — Send matched payslips for a client & month (S30, US-510)
  typed.post(
    '/api/v1/payslips/send-due',
    {
      preHandler: [requirePermission('payslips:manage')],
      schema: {
        body: z.object({ clientId: z.string(), month: z.string().regex(/^\d{4}-\d{2}$/) }),
      },
    },
    async (req) => {
      const agencyId = req.auth!.actor.agencyId!;
      const due = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.payslip.findMany({
          where: {
            clientId: req.body.clientId,
            month: req.body.month,
            matchStatus: 'matched', // Rule 10.2.18: unmatched NEVER sent
            sentAt: null,
            recordId: { not: null },
          },
          include: {
            record: { include: { worker: true } },
          },
        }),
      );

      const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId, status: 'active' } });
      let sentCount = 0;

      for (const ps of due) {
        if (!waNum || !ps.record) continue;
        const lang = (ps.record.worker.language ?? 'hi') as Lang;
        const params = {
          month: ps.month,
          employee_code: ps.record.employeeCode ?? '',
          net_pay: ps.netPayText ?? 'See attached PDF',
        };
        await channel.send(
          ps.record.worker.phone,
          {
            kind: 'template',
            name: 'payslip',
            language: lang,
            params,
            documentKey: ps.fileKey,
            renderedText: renderTemplateBody('payslip', lang, params),
          },
          { phoneNumberId: waNum.phoneNumberId, agencyId },
        );
        await withAgencyTx(prisma, agencyId, (tx) =>
          tx.payslip.update({
            where: { id: ps.id },
            data: { sentAt: new Date(), deliveryStatus: 'sent' },
          }),
        );
        sentCount++;
      }

      return { ok: true, sentCount };
    },
  );
}
