import { maskMobile } from '@saathi/core';
import type { PrismaClient } from '@saathi/db';
import { withAgencyTx } from '@saathi/db';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getClientIp, writeAuditLog } from '../audit.js';
import { requirePermission } from '../authMiddleware.js';

function monthBounds(month?: string): { gte?: Date; lt?: Date } {
  if (!month || !/^\d{4}-\d{2}$/.test(month)) return {};
  const [y, m] = month.split('-').map(Number);
  return {
    gte: new Date(Date.UTC(y!, m! - 1, 1)),
    lt: new Date(Date.UTC(y!, m!, 1)),
  };
}

function csvCell(v: unknown): string {
  const s = String(v ?? '');
  return `"${s.replace(/"/g, '""')}"`;
}

export function registerDashboardRoutes(app: FastifyInstance, prisma: PrismaClient) {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // -------------------------------------------------------------------------
  // S29 · GET /api/v1/dashboard?companyId=&clientId=&recruiterId=&month= (US-507)
  // -------------------------------------------------------------------------
  typed.get(
    '/api/v1/dashboard',
    {
      preHandler: [requirePermission('dashboard:view')],
      schema: {
        querystring: z.object({
          companyId: z.string().optional(),
          clientId: z.string().optional(),
          recruiterId: z.string().optional(),
          month: z.string().optional(),
        }),
      },
    },
    async (req) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      const range = monthBounds(req.query.month);

      // Scope recruiter managers to their team, client_hr to their client
      let scopedRecruiterIds: string[] | undefined;
      if (actor.roles.includes('recruiter') && !actor.roles.includes('admin') && !actor.roles.includes('hr') && !actor.roles.includes('payroll')) {
        const team = actor.managesTeam
          ? await prisma.user.findMany({ where: { agencyId, managerId: actor.id }, select: { id: true } })
          : [];
        scopedRecruiterIds = [actor.id, ...team.map((t) => t.id)];
      }
      const forcedClientId = actor.roles.includes('client_hr') && actor.clientId ? actor.clientId : req.query.clientId;

      const data = await withAgencyTx(prisma, agencyId, async (tx) => {
        const clients = await tx.client.findMany({
          where: {
            ...(req.query.companyId ? { companyId: req.query.companyId } : {}),
            ...(forcedClientId ? { id: forcedClientId } : {}),
          },
          select: { id: true, name: true, codePrefix: true, companyId: true, monthEndDay: true },
        });
        const clientIds = clients.map((c) => c.id);

        const records = await tx.onboardingRecord.findMany({
          where: {
            clientId: { in: clientIds },
            ...(req.query.recruiterId ? { recruiterId: req.query.recruiterId } : {}),
            ...(scopedRecruiterIds ? { recruiterId: { in: scopedRecruiterIds } } : {}),
            ...(range.gte ? { createdAt: { gte: range.gte, lt: range.lt } } : {}),
          },
          include: {
            client: { select: { id: true, name: true, codePrefix: true, monthEndDay: true } },
            worker: { select: { phone: true } },
            personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true } },
          },
        });

        return { clients, records };
      });

      const recs = data.records;
      const started = recs.length;
      const confirmedRecs = recs.filter((r) => r.status === 'confirmed');
      const confirmed = confirmedRecs.length;
      const pending = recs.filter((r) => r.status !== 'confirmed' && r.status !== 'closed').length;
      const notReplyingRecs = recs.filter((r) => Boolean(r.notReplyingSince) && r.status !== 'confirmed' && r.status !== 'closed');

      const confirmDurationsHours = confirmedRecs
        .filter((r) => r.confirmedAt)
        .map((r) => (r.confirmedAt!.getTime() - r.createdAt.getTime()) / (3600 * 1000));
      const avgHoursToConfirm =
        confirmDurationsHours.length > 0
          ? Number((confirmDurationsHours.reduce((a, b) => a + b, 0) / confirmDurationsHours.length).toFixed(1))
          : 0;

      // Funnel stages
      const stageOrder = [
        { key: 'joining', label: 'Joining & consent', statuses: ['started', 'identity_confirmed', 'consent_pending_review'] },
        { key: 'docs', label: 'Documents & bank', statuses: ['collecting_documents', 'in_review'] },
        { key: 'forms', label: 'Joining forms', statuses: ['forms_pending'] },
        { key: 'approvals', label: 'Approvals (Step 1 & 2)', statuses: ['awaiting_approval_1', 'awaiting_approval_2', 'sent_back'] },
        { key: 'summary', label: 'Worker summary', statuses: ['awaiting_worker_confirmation', 'worker_correcting'] },
        { key: 'confirmed', label: 'Confirmed', statuses: ['confirmed'] },
      ];
      const funnel = stageOrder.map((st) => ({
        key: st.key,
        label: st.label,
        count: recs.filter((r) => st.statuses.includes(r.status)).length,
      }));

      // By-client breakdown
      const byClient = data.clients.map((cl) => {
        const clRecs = recs.filter((r) => r.clientId === cl.id);
        return {
          clientId: cl.id,
          codePrefix: cl.codePrefix,
          clientName: cl.name,
          started: clRecs.length,
          confirmed: clRecs.filter((r) => r.status === 'confirmed').length,
          pending: clRecs.filter((r) => r.status !== 'confirmed' && r.status !== 'closed').length,
          notReplying: clRecs.filter((r) => Boolean(r.notReplyingSince) && r.status !== 'confirmed' && r.status !== 'closed').length,
        };
      });

      const now = Date.now();
      const closingAtMonthEnd = notReplyingRecs.map((r) => ({
        recordId: r.id,
        workerName: r.personalDetails[0]?.name ?? maskMobile(r.worker.phone),
        clientName: r.client.name,
        codePrefix: r.client.codePrefix,
        currentStep: r.currentStep,
        silentDays: r.notReplyingSince ? Math.max(3, Math.floor((now - r.notReplyingSince.getTime()) / (86400 * 1000))) : 3,
        monthEndDay: r.client.monthEndDay,
      }));

      return {
        kpis: {
          started,
          confirmed,
          pending,
          notReplying: notReplyingRecs.length,
          avgHoursToConfirm,
        },
        funnel,
        byClient,
        closingAtMonthEnd,
      };
    },
  );

  // -------------------------------------------------------------------------
  // GET /api/v1/exports/records.csv (US-507: admin & payroll)
  // -------------------------------------------------------------------------
  typed.get(
    '/api/v1/exports/records.csv',
    {
      preHandler: [requirePermission('exports:excel')],
      schema: {
        querystring: z.object({
          clientId: z.string().optional(),
          month: z.string().optional(),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      if (!actor.roles.includes('admin') && !actor.roles.includes('payroll')) {
        return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'CSV export requires admin or payroll role.' } });
      }
      const agencyId = actor.agencyId!;
      const range = monthBounds(req.query.month);

      const records = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.onboardingRecord.findMany({
          where: {
            ...(req.query.clientId ? { clientId: req.query.clientId } : {}),
            ...(range.gte ? { createdAt: { gte: range.gte, lt: range.lt } } : {}),
          },
          include: {
            client: { select: { name: true, codePrefix: true } },
            worker: { select: { phone: true } },
            personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true, panMasked: true, uan: true, esicNumber: true } },
            bankDetails: { orderBy: { version: 'desc' }, take: 1, select: { bankName: true, ifsc: true, last4: true } },
          },
          orderBy: { createdAt: 'desc' },
        }),
      );

      const header = [
        'Employee Code',
        'Name',
        'Mobile (masked)',
        'Client',
        'Status',
        'Route',
        'PAN (masked)',
        'Bank',
        'IFSC',
        'Account Last 4',
        'UAN',
        'ESIC',
        'Confirmed At',
      ];
      const lines = [header.map(csvCell).join(',')];
      for (const r of records) {
        const pd = r.personalDetails[0];
        const bd = r.bankDetails[0];
        lines.push(
          [
            r.employeeCode ?? '',
            pd?.name ?? '',
            maskMobile(r.worker.phone),
            `${r.client.codePrefix} ${r.client.name}`,
            r.status,
            r.route,
            pd?.panMasked ?? '',
            bd?.bankName ?? '',
            bd?.ifsc ?? '',
            bd?.last4 ?? '',
            pd?.uan ?? '',
            pd?.esicNumber ?? '',
            r.confirmedAt?.toISOString().slice(0, 10) ?? '',
          ]
            .map(csvCell)
            .join(','),
        );
      }

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: 'export.records_csv_downloaded',
        entity: 'OnboardingRecord',
        after: { rowCount: records.length },
        ip: getClientIp(req),
      });

      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', 'attachment; filename="saathi-records.csv"')
        .send(lines.join('\n') + '\n');
    },
  );
}
