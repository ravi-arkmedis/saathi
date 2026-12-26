import type { AdapterRegistry } from '@saathi/adapters';
import type { WhatsAppChannelAdapter } from '@saathi/channels';
import { decryptColumn, isValidEsicNumber, isValidUan, uuidv7 } from '@saathi/core';
import type { PrismaClient } from '@saathi/db';
import { withAgencyTx } from '@saathi/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getClientIp, writeAuditLog } from '../audit.js';
import { requirePermission } from '../authMiddleware.js';
import { buildClientMonthExcel } from '../services/excel.js';
import type { ExportWorkerRow } from '../services/excel.js';

const STAGE_PLAIN_WORDS: Record<string, string> = {
  started: 'Starting joining',
  identity_confirmed: 'Confirming consent',
  consent_pending_review: 'Consent under review',
  collecting_documents: 'Submitting documents',
  in_review: 'Agency verification in progress',
  forms_pending: 'Signing joining forms',
  awaiting_approval_1: 'Agency approval (step 1)',
  awaiting_approval_2: 'Agency approval (step 2)',
  sent_back: 'Worker fixing one detail',
  awaiting_worker_confirmation: 'Final worker confirmation',
  worker_correcting: 'Worker updating detail',
};

function safeDecrypt(val: string | null | undefined): string | null {
  if (!val) return null;
  try {
    return decryptColumn(val);
  } catch {
    return val;
  }
}

async function requireClientHr(req: FastifyRequest, reply: FastifyReply) {
  if (!req.auth) {
    return reply.status(401).send({ error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } });
  }
  if (!req.auth.actor.roles.includes('client_hr') || !req.auth.actor.clientId) {
    return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Client HR account required.' } });
  }
}

function monthRange(month?: string): { gte?: Date; lt?: Date } {
  if (!month || !/^\d{4}-\d{2}$/.test(month)) return {};
  const [y, m] = month.split('-').map(Number);
  const gte = new Date(Date.UTC(y!, m! - 1, 1));
  const lt = new Date(Date.UTC(y!, m!, 1));
  return { gte, lt };
}

export function registerClientPortalRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  adapters: AdapterRegistry,
  channel?: WhatsAppChannelAdapter,
) {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // -------------------------------------------------------------------------
  // C01 · GET /api/v1/client/joiners (US-802: name, recruiter, stage, expected joining date ONLY)
  // -------------------------------------------------------------------------
  typed.get('/api/v1/client/joiners', { preHandler: [requireClientHr] }, async (req) => {
    const actor = req.auth!.actor;
    const agencyId = actor.agencyId!;
    const clientId = actor.clientId!;

    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    const data = await withAgencyTx(prisma, agencyId, async (tx) => {
      const client = await tx.client.findUnique({ where: { id: clientId }, select: { id: true, name: true, location: true } });
      const openRecords = await tx.onboardingRecord.findMany({
        where: { clientId, status: { notIn: ['confirmed', 'closed'] } },
        include: {
          personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true } },
        },
        orderBy: { updatedAt: 'desc' },
      });
      const confirmedThisMonth = await tx.onboardingRecord.count({
        where: { clientId, status: 'confirmed', confirmedAt: { gte: startOfMonth } },
      });
      const links = await tx.workerAgencyLink.findMany({
        where: { workerId: { in: openRecords.map((r) => r.workerId) } },
      });
      return { client, openRecords, confirmedThisMonth, links };
    });

    const agency = await prisma.agency.findUnique({ where: { id: agencyId }, select: { name: true } });
    const recIds = [...new Set(data.openRecords.map((r) => r.recruiterId).filter((x): x is string => Boolean(x)))];
    const recruiters = await prisma.user.findMany({ where: { id: { in: recIds } }, select: { id: true, name: true } });
    const recMap = new Map(recruiters.map((u) => [u.id, u.name]));
    const linkMap = new Map(data.links.map((l) => [l.workerId, l.displayName]));

    // STRICTLY NO phone, PAN, bank, DOB, or address before confirmation (SPEC 3.1, 13.3 C01, US-802)
    return {
      client: {
        id: data.client?.id,
        name: data.client?.name,
        location: data.client?.location,
        agencyName: agency?.name ?? 'OM Group',
      },
      counters: {
        inProgress: data.openRecords.length,
        confirmedThisMonth: data.confirmedThisMonth,
      },
      items: data.openRecords.map((r) => ({
        id: r.id,
        name: r.personalDetails[0]?.name ?? linkMap.get(r.workerId) ?? 'Joiner',
        recruiterName: r.recruiterId ? (recMap.get(r.recruiterId) ?? 'Recruiter') : 'Self-start',
        stage: STAGE_PLAIN_WORDS[r.status] ?? r.status,
        status: r.status,
        expectedJoiningDate: r.joiningDate?.toISOString().slice(0, 10) ?? null,
      })),
    };
  });

  // -------------------------------------------------------------------------
  // C02 · GET /api/v1/client/workers?month=&q= (US-803: confirmed workers of own client)
  // -------------------------------------------------------------------------
  typed.get(
    '/api/v1/client/workers',
    {
      preHandler: [requireClientHr],
      schema: {
        querystring: z.object({
          month: z.string().optional(),
          q: z.string().optional(),
        }),
      },
    },
    async (req) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      const clientId = actor.clientId!;
      const range = monthRange(req.query.month);

      const records = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.onboardingRecord.findMany({
          where: {
            clientId,
            status: 'confirmed',
            ...(range.gte ? { confirmedAt: { gte: range.gte, lt: range.lt } } : {}),
          },
          include: {
            personalDetails: { orderBy: { version: 'desc' }, take: 1 },
          },
          orderBy: { confirmedAt: 'desc' },
        }),
      );

      const q = req.query.q?.toLowerCase();
      return {
        items: records
          .map((r) => {
            const pd = r.personalDetails[0];
            return {
              id: r.id,
              employeeCode: r.employeeCode ?? '',
              name: pd?.name ?? 'Worker',
              joiningDate: r.joiningDate?.toISOString().slice(0, 10) ?? null,
              position: r.position,
              uan: pd?.uan ?? null,
              esicNumber: pd?.esicNumber ?? null,
              missingStatutory: !pd?.uan || !pd?.esicNumber,
              confirmedAt: r.confirmedAt?.toISOString() ?? null,
            };
          })
          .filter((item) =>
            !q
              ? true
              : item.name.toLowerCase().includes(q) || item.employeeCode.toLowerCase().includes(q),
          ),
      };
    },
  );

  // -------------------------------------------------------------------------
  // C03 · GET /api/v1/client/workers/:recordId (US-804: confirmed own-client detail, audited)
  // -------------------------------------------------------------------------
  typed.get(
    '/api/v1/client/workers/:recordId',
    {
      preHandler: [requireClientHr],
      schema: { params: z.object({ recordId: z.string() }) },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      const clientId = actor.clientId!;

      const record = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.onboardingRecord.findFirst({
          where: { id: req.params.recordId, clientId, status: 'confirmed' },
          include: {
            personalDetails: { orderBy: { version: 'desc' }, take: 1 },
            bankDetails: { orderBy: { version: 'desc' }, take: 1 },
            formAcceptances: { where: { status: 'accepted' } },
          },
        }),
      );

      if (!record) {
        return reply.status(404).send({
          error: { code: 'NOT_FOUND', message: 'Confirmed worker record not found for your client.' },
        });
      }

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: 'client_hr.worker_detail_viewed',
        entity: 'OnboardingRecord',
        entityId: record.id,
        ip: getClientIp(req),
      });

      const pd = record.personalDetails[0];
      const bd = record.bankDetails[0];
      return {
        id: record.id,
        employeeCode: record.employeeCode,
        name: pd?.name ?? 'Worker',
        fatherName: safeDecrypt(pd?.fatherName),
        dob: safeDecrypt(pd?.dob),
        gender: pd?.gender ?? null,
        panMasked: pd?.panMasked ?? null,
        bank: bd ? { bankName: bd.bankName, ifsc: bd.ifsc, last4: bd.last4 } : null,
        nominee: pd?.nominee ? JSON.parse(safeDecrypt(pd.nominee) || 'null') : null,
        family: pd?.family ? JSON.parse(safeDecrypt(pd.family) || '[]') : [],
        esicIpNumber: pd?.esicIpNumber ?? null,
        uan: pd?.uan ?? null,
        esicNumber: pd?.esicNumber ?? null,
        joiningDate: record.joiningDate?.toISOString().slice(0, 10) ?? null,
        confirmedAt: record.confirmedAt?.toISOString() ?? null,
        signedFormsCount: record.formAcceptances.length,
      };
    },
  );

  // -------------------------------------------------------------------------
  // C03 · PATCH /api/v1/client/workers/:recordId { uan, esicNumber } (US-804)
  // -------------------------------------------------------------------------
  typed.patch(
    '/api/v1/client/workers/:recordId',
    {
      preHandler: [requirePermission('statutory:enter_uan_esic')],
      schema: {
        params: z.object({ recordId: z.string() }),
        body: z.object({
          uan: z.string().optional(),
          esicNumber: z.string().optional(),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;

      if (req.body.uan !== undefined && req.body.uan !== '' && !isValidUan(req.body.uan)) {
        return reply.status(400).send({
          error: { code: 'INVALID_UAN', message: 'UAN must be exactly 12 digits.', field: 'uan' },
        });
      }
      if (req.body.esicNumber !== undefined && req.body.esicNumber !== '' && !isValidEsicNumber(req.body.esicNumber)) {
        return reply.status(400).send({
          error: { code: 'INVALID_ESIC', message: 'ESIC number must be exactly 10 digits.', field: 'esicNumber' },
        });
      }

      const result = await withAgencyTx(prisma, agencyId, async (tx) => {
        const record = await tx.onboardingRecord.findFirst({
          where: {
            id: req.params.recordId,
            ...(actor.roles.includes('client_hr') && actor.clientId ? { clientId: actor.clientId } : {}),
            status: 'confirmed',
          },
          include: {
            client: true,
            worker: { select: { phone: true } },
            personalDetails: { orderBy: { version: 'desc' }, take: 1 },
          },
        });
        if (!record || !record.personalDetails[0]) return null;

        const latestPd = record.personalDetails[0];
        const updatedPd = await tx.personalDetails.update({
          where: { id: latestPd.id },
          data: {
            ...(req.body.uan !== undefined ? { uan: req.body.uan || null } : {}),
            ...(req.body.esicNumber !== undefined ? { esicNumber: req.body.esicNumber || null } : {}),
          },
        });
        return { record, before: { uan: latestPd.uan, esicNumber: latestPd.esicNumber }, updatedPd };
      });

      if (!result) {
        return reply.status(404).send({
          error: { code: 'NOT_FOUND', message: 'Confirmed worker record not found.' },
        });
      }

      if (result.record.client.googleSheetEnabled && result.record.employeeCode && result.record.client.sheetTabName) {
        await adapters.sheets.updateRowByKey(
          result.record.client.companyId,
          result.record.client.sheetTabName,
          'Employee code',
          result.record.employeeCode,
          {
            UAN: result.updatedPd.uan ?? '',
            'ESIC no.': result.updatedPd.esicNumber ?? '',
          },
        );
      }

      // Phase 2 PF/ESIC status notification on WhatsApp
      if (channel && (result.updatedPd.uan || result.updatedPd.esicNumber)) {
        const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId, status: 'active' } });
        if (waNum) {
          const lines = [
            `📋 PF / ESIC अपडेट · ${result.record.client.name}`,
            ...(result.updatedPd.uan ? [`• PF UAN: ${result.updatedPd.uan}`] : []),
            ...(result.updatedPd.esicNumber ? [`• ESIC नंबर: ${result.updatedPd.esicNumber}`] : []),
            `यह जानकारी आपके रिकॉर्ड (${result.record.employeeCode ?? ''}) में सेव हो गई है।`,
          ];
          await channel.send(
            result.record.worker.phone,
            { kind: 'text', body: lines.join('\n') },
            { phoneNumberId: waNum.phoneNumberId, agencyId },
          );
        }
      }

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: 'statutory.uan_esic_updated',
        entity: 'PersonalDetails',
        entityId: result.updatedPd.id,
        before: result.before,
        after: { uan: result.updatedPd.uan, esicNumber: result.updatedPd.esicNumber },
        ip: getClientIp(req),
      });

      return {
        ok: true,
        recordId: result.record.id,
        uan: result.updatedPd.uan,
        esicNumber: result.updatedPd.esicNumber,
      };
    },
  );

  // -------------------------------------------------------------------------
  // C04 · GET /api/v1/client/exports/month.xlsx?month= (US-805, audited)
  // -------------------------------------------------------------------------
  typed.get(
    '/api/v1/client/exports/month.xlsx',
    {
      preHandler: [requireClientHr],
      schema: { querystring: z.object({ month: z.string().optional() }) },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      const clientId = actor.clientId!;
      const range = monthRange(req.query.month);

      const data = await withAgencyTx(prisma, agencyId, async (tx) => {
        const client = await tx.client.findUnique({ where: { id: clientId } });
        const records = await tx.onboardingRecord.findMany({
          where: {
            clientId,
            status: 'confirmed',
            ...(range.gte ? { confirmedAt: { gte: range.gte, lt: range.lt } } : {}),
          },
          include: {
            personalDetails: { orderBy: { version: 'desc' }, take: 1 },
            bankDetails: { orderBy: { version: 'desc' }, take: 1 },
          },
          orderBy: { employeeCode: 'asc' },
        });
        return { client, records };
      });

      const rows: ExportWorkerRow[] = data.records.map((r) => {
        const pd = r.personalDetails[0];
        const bd = r.bankDetails[0];
        return {
          employeeCode: r.employeeCode ?? '',
          name: pd?.name ?? 'Worker',
          joiningDate: r.joiningDate?.toISOString().slice(0, 10) ?? '',
          fatherNameEnc: pd?.fatherName,
          dobEnc: pd?.dob,
          gender: pd?.gender,
          panMasked: pd?.panMasked,
          bankName: bd?.bankName,
          ifsc: bd?.ifsc,
          accountLast4: bd?.last4,
          nomineeEnc: pd?.nominee,
          familyEnc: pd?.family,
          esicIpNumber: pd?.esicIpNumber,
          uan: pd?.uan,
          esicNumber: pd?.esicNumber,
          confirmedOn: r.confirmedAt?.toISOString().slice(0, 10) ?? '',
        };
      });

      const xlsx = await buildClientMonthExcel([
        { sheetName: data.client?.codePrefix ?? 'Workers', rows },
      ]);

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: 'export.client_excel_downloaded',
        entity: 'Client',
        entityId: clientId,
        after: { month: req.query.month ?? 'all', rowCount: rows.length },
        ip: getClientIp(req),
      });

      const filename = `${data.client?.codePrefix ?? 'client'}-${req.query.month ?? 'all'}.xlsx`;
      return reply
        .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .header('Content-Disposition', `attachment; filename="${filename}"`)
        .send(xlsx);
    },
  );

  // -------------------------------------------------------------------------
  // C05 · GET/PUT /api/v1/client/notification-emails (US-806)
  // -------------------------------------------------------------------------
  typed.get('/api/v1/client/notification-emails', { preHandler: [requireClientHr] }, async (req) => {
    const actor = req.auth!.actor;
    const items = await withAgencyTx(prisma, actor.agencyId!, (tx) =>
      tx.clientNotificationEmail.findMany({ where: { clientId: actor.clientId! }, orderBy: { email: 'asc' } }),
    );
    return { items };
  });

  typed.put(
    '/api/v1/client/notification-emails',
    {
      preHandler: [requireClientHr],
      schema: {
        body: z.object({
          emails: z
            .array(
              z.object({
                email: z.string().email(),
                events: z.array(z.enum(['confirmed', 'changed', 'monthly_export'])).min(1),
              }),
            )
            .max(5),
        }),
      },
    },
    async (req) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      const clientId = actor.clientId!;

      const saved = await withAgencyTx(prisma, agencyId, async (tx) => {
        await tx.clientNotificationEmail.deleteMany({ where: { clientId } });
        if (req.body.emails.length > 0) {
          await tx.clientNotificationEmail.createMany({
            data: req.body.emails.map((e) => ({
              id: uuidv7(),
              agencyId,
              clientId,
              email: e.email.toLowerCase(),
              events: e.events,
              createdBy: actor.id,
            })),
          });
        }
        return tx.clientNotificationEmail.findMany({ where: { clientId }, orderBy: { email: 'asc' } });
      });

      return { items: saved };
    },
  );

  // -------------------------------------------------------------------------
  // Agency Excel Export: GET /api/v1/exports/client-month.xlsx (US-902)
  // -------------------------------------------------------------------------
  typed.get(
    '/api/v1/exports/client-month.xlsx',
    {
      preHandler: [requirePermission('exports:excel')],
      schema: {
        querystring: z.object({
          clientId: z.string().optional(),
          companyId: z.string().optional(),
          month: z.string().optional(),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      // If client_hr hits agency export route, force their own clientId
      const targetClientId = actor.roles.includes('client_hr') ? (actor.clientId ?? '__none__') : req.query.clientId;
      const range = monthRange(req.query.month);

      const clients = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.client.findMany({
          where: {
            ...(targetClientId ? { id: targetClientId } : {}),
            ...(req.query.companyId ? { companyId: req.query.companyId } : {}),
          },
          include: {
            records: {
              where: {
                status: 'confirmed',
                ...(range.gte ? { confirmedAt: { gte: range.gte, lt: range.lt } } : {}),
              },
              include: {
                personalDetails: { orderBy: { version: 'desc' }, take: 1 },
                bankDetails: { orderBy: { version: 'desc' }, take: 1 },
              },
              orderBy: { employeeCode: 'asc' },
            },
          },
          orderBy: { codePrefix: 'asc' },
        }),
      );

      const sheets = clients.map((cl) => ({
        sheetName: `${cl.codePrefix} ${cl.name}`,
        rows: cl.records.map((r) => {
          const pd = r.personalDetails[0];
          const bd = r.bankDetails[0];
          return {
            employeeCode: r.employeeCode ?? '',
            name: pd?.name ?? 'Worker',
            joiningDate: r.joiningDate?.toISOString().slice(0, 10) ?? '',
            fatherNameEnc: pd?.fatherName,
            dobEnc: pd?.dob,
            gender: pd?.gender,
            panMasked: pd?.panMasked,
            bankName: bd?.bankName,
            ifsc: bd?.ifsc,
            accountLast4: bd?.last4,
            nomineeEnc: pd?.nominee,
            familyEnc: pd?.family,
            esicIpNumber: pd?.esicIpNumber,
            uan: pd?.uan,
            esicNumber: pd?.esicNumber,
            confirmedOn: r.confirmedAt?.toISOString().slice(0, 10) ?? '',
          };
        }),
      }));

      const xlsx = await buildClientMonthExcel(sheets.length > 0 ? sheets : [{ sheetName: 'Empty', rows: [] }]);

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: 'export.agency_excel_downloaded',
        entity: 'Client',
        entityId: targetClientId ?? req.query.companyId ?? null,
        after: { month: req.query.month ?? 'all', sheetCount: sheets.length },
        ip: getClientIp(req),
      });

      return reply
        .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .header('Content-Disposition', `attachment; filename="saathi-export-${req.query.month ?? 'all'}.xlsx"`)
        .send(xlsx);
    },
  );
}
