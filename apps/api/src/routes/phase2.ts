import type { WhatsAppChannelAdapter } from '@saathi/channels';
import { maskMobile, uuidv7 } from '@saathi/core';
import type { PrismaClient } from '@saathi/db';
import { withAgencyTx } from '@saathi/db';
import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getClientIp, writeAuditLog } from '../audit.js';
import { requireAuth, requirePermission } from '../authMiddleware.js';

function resolveClientScope(
  actor: { roles: string[]; clientId?: string | null },
  requestedClientId?: string,
): { clientId?: string; forbidden?: boolean } {
  if (actor.roles.includes('client_hr')) {
    if (!actor.clientId) return { forbidden: true };
    if (requestedClientId && requestedClientId !== actor.clientId) return { forbidden: true };
    return { clientId: actor.clientId };
  }
  return { clientId: requestedClientId };
}

export function registerPhase2Routes(
  app: FastifyInstance,
  prisma: PrismaClient,
  channel: WhatsAppChannelAdapter,
) {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // -------------------------------------------------------------------------
  // 1. Attendance & Shifts
  // -------------------------------------------------------------------------
  typed.get(
    '/api/v1/phase2/attendance',
    {
      preHandler: [requireAuth()],
      schema: {
        querystring: z.object({
          clientId: z.string().optional(),
          month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId;
      if (!agencyId) return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Agency context required.' } });

      const scope = resolveClientScope(actor, req.query.clientId);
      if (scope.forbidden) return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Client scope violation.' } });

      const logs = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.attendanceLog.findMany({
          where: {
            ...(scope.clientId ? { clientId: scope.clientId } : {}),
            ...(req.query.date ? { workDate: req.query.date } : {}),
            ...(req.query.month ? { workDate: { startsWith: req.query.month } } : {}),
          },
          include: {
            client: { select: { name: true, codePrefix: true } },
            record: {
              select: {
                employeeCode: true,
                personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true } },
              },
            },
          },
          orderBy: [{ workDate: 'desc' }, { createdAt: 'desc' }],
          take: 200,
        }),
      );

      const summary = {
        total: logs.length,
        present: logs.filter((l) => l.status === 'present').length,
        halfDay: logs.filter((l) => l.status === 'half_day').length,
        leave: logs.filter((l) => l.status === 'leave').length,
        absent: logs.filter((l) => l.status === 'absent').length,
      };

      return {
        summary,
        items: logs.map((l) => ({
          id: l.id,
          recordId: l.recordId,
          employeeCode: l.record.employeeCode ?? '—',
          workerName: l.record.personalDetails[0]?.name ?? 'Worker',
          clientName: l.client.name,
          workDate: l.workDate,
          shift: l.shift,
          status: l.status,
          source: l.source,
          checkInAt: l.checkInAt?.toISOString() ?? null,
          checkOutAt: l.checkOutAt?.toISOString() ?? null,
          locationText: l.locationText,
        })),
      };
    },
  );

  typed.post(
    '/api/v1/phase2/attendance',
    {
      preHandler: [requireAuth()],
      schema: {
        body: z.object({
          recordId: z.string(),
          workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          shift: z.enum(['general', 'morning', 'evening', 'night']).default('general'),
          status: z.enum(['present', 'absent', 'half_day', 'leave']).default('present'),
          locationText: z.string().max(120).optional(),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId;
      if (!agencyId) return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Agency context required.' } });

      const isAllowed = actor.roles.some((r) => ['admin', 'hr', 'client_hr'].includes(r));
      if (!isAllowed) return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Insufficient role.' } });

      const now = new Date();
      const saved = await withAgencyTx(prisma, agencyId, async (tx) => {
        const rec = await tx.onboardingRecord.findFirst({
          where: {
            id: req.body.recordId,
            status: 'confirmed',
            ...(actor.roles.includes('client_hr') && actor.clientId ? { clientId: actor.clientId } : {}),
          },
        });
        if (!rec) return null;

        return tx.attendanceLog.upsert({
          where: { recordId_workDate: { recordId: rec.id, workDate: req.body.workDate } },
          update: {
            shift: req.body.shift,
            status: req.body.status,
            locationText: req.body.locationText,
            verifiedById: actor.id,
          },
          create: {
            id: uuidv7(),
            agencyId,
            recordId: rec.id,
            clientId: rec.clientId,
            workerId: rec.workerId,
            workDate: req.body.workDate,
            shift: req.body.shift,
            status: req.body.status,
            source: 'supervisor',
            checkInAt: req.body.status === 'present' || req.body.status === 'half_day' ? now : null,
            locationText: req.body.locationText ?? null,
            verifiedById: actor.id,
            createdBy: actor.id,
          },
        });
      });

      if (!saved) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Confirmed worker record not found.' } });
      }

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: 'attendance.marked',
        entity: 'AttendanceLog',
        entityId: saved.id,
        after: { workDate: saved.workDate, shift: saved.shift, status: saved.status },
        ip: getClientIp(req),
      });

      return reply.status(201).send(saved);
    },
  );

  typed.get(
    '/api/v1/phase2/attendance/export.xlsx',
    {
      preHandler: [requireAuth()],
      schema: {
        querystring: z.object({
          clientId: z.string().optional(),
          month: z.string().regex(/^\d{4}-\d{2}$/),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId;
      if (!agencyId) return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Agency context required.' } });

      const scope = resolveClientScope(actor, req.query.clientId);
      if (scope.forbidden) return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Client scope violation.' } });

      const logs = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.attendanceLog.findMany({
          where: {
            ...(scope.clientId ? { clientId: scope.clientId } : {}),
            workDate: { startsWith: req.query.month },
          },
          include: {
            client: { select: { name: true } },
            record: {
              select: {
                employeeCode: true,
                personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true } },
              },
            },
          },
          orderBy: [{ workDate: 'asc' }],
        }),
      );

      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet(`Attendance ${req.query.month}`);
      ws.columns = [
        { header: 'Employee Code', key: 'code', width: 16 },
        { header: 'Worker Name', key: 'name', width: 24 },
        { header: 'Client', key: 'client', width: 22 },
        { header: 'Date', key: 'date', width: 14 },
        { header: 'Shift', key: 'shift', width: 12 },
        { header: 'Status', key: 'status', width: 12 },
        { header: 'Source', key: 'source', width: 12 },
      ];
      ws.getRow(1).font = { bold: true };
      for (const l of logs) {
        ws.addRow({
          code: l.record.employeeCode ?? '',
          name: l.record.personalDetails[0]?.name ?? 'Worker',
          client: l.client.name,
          date: l.workDate,
          shift: l.shift,
          status: l.status,
          source: l.source,
        });
      }
      const buf = Buffer.from(await wb.xlsx.writeBuffer());
      return reply
        .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .header('Content-Disposition', `attachment; filename="saathi-attendance-${req.query.month}.xlsx"`)
        .send(buf);
    },
  );

  // -------------------------------------------------------------------------
  // 2. Leave Requests
  // -------------------------------------------------------------------------
  typed.get(
    '/api/v1/phase2/leaves',
    {
      preHandler: [requireAuth()],
      schema: {
        querystring: z.object({
          clientId: z.string().optional(),
          status: z.enum(['pending', 'approved', 'rejected', 'all']).default('all'),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId;
      if (!agencyId) return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Agency context required.' } });

      const scope = resolveClientScope(actor, req.query.clientId);
      if (scope.forbidden) return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Client scope violation.' } });

      const leaves = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.leaveRequest.findMany({
          where: {
            ...(scope.clientId ? { clientId: scope.clientId } : {}),
            ...(req.query.status !== 'all' ? { status: req.query.status } : {}),
          },
          include: {
            client: { select: { name: true } },
            record: {
              select: {
                employeeCode: true,
                personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true } },
              },
            },
          },
          orderBy: { createdAt: 'desc' },
          take: 100,
        }),
      );

      return {
        items: leaves.map((lv) => ({
          id: lv.id,
          recordId: lv.recordId,
          employeeCode: lv.record.employeeCode ?? '—',
          workerName: lv.record.personalDetails[0]?.name ?? 'Worker',
          clientName: lv.client.name,
          fromDate: lv.fromDate,
          toDate: lv.toDate,
          leaveType: lv.leaveType,
          reason: lv.reason,
          status: lv.status,
          decisionNote: lv.decisionNote,
          createdAt: lv.createdAt.toISOString(),
        })),
      };
    },
  );

  typed.post(
    '/api/v1/phase2/leaves/:id/decide',
    {
      preHandler: [requireAuth()],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({
          decision: z.enum(['approved', 'rejected']),
          note: z.string().max(300).optional(),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId;
      if (!agencyId) return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Agency context required.' } });
      if (!actor.roles.some((r) => ['admin', 'hr', 'client_hr'].includes(r))) {
        return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Insufficient role.' } });
      }

      const now = new Date();
      const decided = await withAgencyTx(prisma, agencyId, async (tx) => {
        const lv = await tx.leaveRequest.findFirst({
          where: {
            id: req.params.id,
            ...(actor.roles.includes('client_hr') && actor.clientId ? { clientId: actor.clientId } : {}),
          },
          include: { worker: true },
        });
        if (!lv) return null;

        const updated = await tx.leaveRequest.update({
          where: { id: lv.id },
          data: {
            status: req.body.decision,
            decidedById: actor.id,
            decidedAt: now,
            decisionNote: req.body.note?.trim() ?? null,
          },
        });

        if (req.body.decision === 'approved') {
          await tx.attendanceLog.upsert({
            where: { recordId_workDate: { recordId: lv.recordId, workDate: lv.fromDate } },
            update: { status: 'leave', verifiedById: actor.id },
            create: {
              id: uuidv7(),
              agencyId,
              recordId: lv.recordId,
              clientId: lv.clientId,
              workerId: lv.workerId,
              workDate: lv.fromDate,
              shift: 'general',
              status: 'leave',
              source: 'supervisor',
              verifiedById: actor.id,
              createdBy: actor.id,
            },
          });
        }

        return { updated, workerPhone: lv.worker.phone };
      });

      if (!decided) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Leave request not found.' } });

      const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId, status: 'active' } });
      if (waNum) {
        const text =
          req.body.decision === 'approved'
            ? `✓ आपकी छुट्टी (${decided.updated.fromDate} से ${decided.updated.toDate}) मंज़ूर हो गई है।`
            : `आपकी छुट्टी (${decided.updated.fromDate}) मंज़ूर नहीं हो पाई। कारण: ${req.body.note ?? 'सुपरवाइज़र से संपर्क करें'}`;
        await channel.send(decided.workerPhone, { kind: 'text', body: text }, { phoneNumberId: waNum.phoneNumberId, agencyId });
      }

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: `leave.${req.body.decision}`,
        entity: 'LeaveRequest',
        entityId: decided.updated.id,
        after: { status: req.body.decision, note: req.body.note },
        ip: getClientIp(req),
      });

      return { ok: true, id: decided.updated.id, status: decided.updated.status };
    },
  );

  // -------------------------------------------------------------------------
  // 3. Grievances & POSH (Confidential, HR/Admin only)
  // -------------------------------------------------------------------------
  typed.get(
    '/api/v1/phase2/grievances',
    {
      preHandler: [requirePermission('queries:manage')],
      schema: {
        querystring: z.object({
          status: z.enum(['open', 'investigating', 'resolved', 'closed', 'all']).default('all'),
          isPosh: z.enum(['true', 'false']).optional(),
        }),
      },
    },
    async (req) => {
      const agencyId = req.auth!.actor.agencyId!;
      const rows = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.grievanceCase.findMany({
          where: {
            ...(req.query.status !== 'all' ? { status: req.query.status } : {}),
            ...(req.query.isPosh ? { isPosh: req.query.isPosh === 'true' } : {}),
          },
          include: {
            client: { select: { name: true } },
            worker: { select: { phone: true } },
            record: {
              select: {
                employeeCode: true,
                personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true } },
              },
            },
          },
          orderBy: [{ isPosh: 'desc' }, { createdAt: 'desc' }],
          take: 100,
        }),
      );

      const now = Date.now();
      return {
        items: rows.map((g) => ({
          id: g.id,
          ticketNumber: g.ticketNumber,
          clientName: g.client.name,
          category: g.category,
          isPosh: g.isPosh,
          anonymous: g.anonymous,
          workerName: g.anonymous ? 'Anonymous Worker' : (g.record?.personalDetails[0]?.name ?? 'Worker'),
          mobileMasked: g.anonymous ? 'Hidden (Anonymous)' : maskMobile(g.worker.phone),
          employeeCode: g.anonymous ? '—' : (g.record?.employeeCode ?? '—'),
          description: g.description,
          status: g.status,
          resolutionNote: g.resolutionNote,
          slaBreached: !g.resolvedAt && now > g.slaDueAt.getTime(),
          slaDueAt: g.slaDueAt.toISOString(),
          createdAt: g.createdAt.toISOString(),
        })),
      };
    },
  );

  typed.post(
    '/api/v1/phase2/grievances/:id/update',
    {
      preHandler: [requirePermission('queries:manage')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({
          status: z.enum(['investigating', 'resolved', 'closed']),
          resolutionNote: z.string().min(2).max(1000),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      const now = new Date();

      const updated = await withAgencyTx(prisma, agencyId, async (tx) => {
        const g = await tx.grievanceCase.findUnique({ where: { id: req.params.id }, include: { worker: true } });
        if (!g) return null;
        const row = await tx.grievanceCase.update({
          where: { id: g.id },
          data: {
            status: req.body.status,
            assigneeId: actor.id,
            resolutionNote: req.body.resolutionNote.trim(),
            ...(req.body.status === 'resolved' || req.body.status === 'closed' ? { resolvedAt: now } : {}),
          },
        });
        return { row, workerPhone: g.worker.phone };
      });

      if (!updated) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Grievance not found.' } });

      const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId, status: 'active' } });
      if (waNum && (req.body.status === 'resolved' || req.body.status === 'closed')) {
        await channel.send(
          updated.workerPhone,
          {
            kind: 'text',
            body: `आपकी शिकायत (${updated.row.ticketNumber}) पर कार्रवाई पूरी हो गई है।\nनोट: ${req.body.resolutionNote.trim()}`,
          },
          { phoneNumberId: waNum.phoneNumberId, agencyId },
        );
      }

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: 'grievance.updated',
        entity: 'GrievanceCase',
        entityId: updated.row.id,
        after: { ticketNumber: updated.row.ticketNumber, status: req.body.status, isPosh: updated.row.isPosh },
        ip: getClientIp(req),
      });

      return { ok: true, id: updated.row.id, status: updated.row.status };
    },
  );

  // -------------------------------------------------------------------------
  // 4. Day 1 / 7 / 30 Check-ins & Safety Quiz
  // -------------------------------------------------------------------------
  typed.get(
    '/api/v1/phase2/checkins',
    {
      preHandler: [requireAuth()],
      schema: {
        querystring: z.object({
          clientId: z.string().optional(),
          milestone: z.enum(['day_1', 'day_7', 'day_30', 'safety_quiz']).optional(),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId;
      if (!agencyId) return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Agency context required.' } });

      const scope = resolveClientScope(actor, req.query.clientId);
      if (scope.forbidden) return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Client scope violation.' } });

      const items = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.checkInSurvey.findMany({
          where: {
            ...(scope.clientId ? { clientId: scope.clientId } : {}),
            ...(req.query.milestone ? { milestone: req.query.milestone } : {}),
          },
          include: {
            client: { select: { name: true } },
            record: {
              select: {
                employeeCode: true,
                personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true } },
              },
            },
          },
          orderBy: { sentAt: 'desc' },
          take: 100,
        }),
      );

      return {
        items: items.map((c) => ({
          id: c.id,
          recordId: c.recordId,
          employeeCode: c.record.employeeCode ?? '—',
          workerName: c.record.personalDetails[0]?.name ?? 'Worker',
          clientName: c.client.name,
          milestone: c.milestone,
          status: c.status,
          rating: c.rating,
          safetyScore: c.safetyScore,
          feedback: c.feedback,
          sentAt: c.sentAt.toISOString(),
          completedAt: c.completedAt?.toISOString() ?? null,
        })),
      };
    },
  );

  typed.post(
    '/api/v1/phase2/checkins/send',
    {
      preHandler: [requirePermission('queries:manage')],
      schema: {
        body: z.object({
          recordId: z.string(),
          milestone: z.enum(['day_1', 'day_7', 'day_30', 'safety_quiz']),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;

      const survey = await withAgencyTx(prisma, agencyId, async (tx) => {
        const rec = await tx.onboardingRecord.findFirst({
          where: { id: req.body.recordId, status: 'confirmed' },
          include: { worker: true, client: true, personalDetails: { orderBy: { version: 'desc' }, take: 1 } },
        });
        if (!rec) return null;

        const row = await tx.checkInSurvey.upsert({
          where: { recordId_milestone: { recordId: rec.id, milestone: req.body.milestone } },
          update: { sentAt: new Date() },
          create: {
            id: uuidv7(),
            agencyId,
            recordId: rec.id,
            clientId: rec.clientId,
            workerId: rec.workerId,
            milestone: req.body.milestone,
            status: 'sent',
            createdBy: actor.id,
          },
        });
        return { row, rec };
      });

      if (!survey) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Confirmed worker record not found.' } });
      }

      const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId, status: 'active' } });
      if (waNum) {
        const name = survey.rec.personalDetails[0]?.name ?? 'जी';
        const isQuiz = req.body.milestone === 'safety_quiz';
        await channel.send(
          survey.rec.worker.phone,
          isQuiz
            ? {
                kind: 'buttons',
                body: `🦺 सुरक्षा प्रश्नोत्तरी (Safety Quiz) · ${survey.rec.client.name}\nफ़ैक्ट्री में मशीन चलाने से पहले सबसे ज़रूरी क्या है?`,
                buttons: [
                  { id: `safety:ppe:${survey.row.id}`, title: 'हेलमेट/दस्ताने पहनें' },
                  { id: `safety:skip:${survey.row.id}`, title: 'सीधे शुरू करें' },
                ],
              }
            : {
                kind: 'buttons',
                body: `नमस्ते ${name}! ${survey.rec.client.name} में काम कैसा चल रहा है? (${req.body.milestone.replace('_', ' ').toUpperCase()})`,
                buttons: [
                  { id: `checkin:5:${survey.row.id}`, title: '😊 बहुत अच्छा (5)' },
                  { id: `checkin:3:${survey.row.id}`, title: '😐 ठीक है (3)' },
                  { id: `checkin:1:${survey.row.id}`, title: '😟 मदद चाहिए (1)' },
                ],
              },
          { phoneNumberId: waNum.phoneNumberId, agencyId },
        );
      }

      return reply.status(201).send({ ok: true, id: survey.row.id, milestone: survey.row.milestone });
    },
  );
}
