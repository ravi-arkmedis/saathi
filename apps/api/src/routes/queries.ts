import type { WhatsAppChannelAdapter } from '@saathi/channels';
import { maskMobile } from '@saathi/core';
import type { PrismaClient } from '@saathi/db';
import { withAgencyTx } from '@saathi/db';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getClientIp, writeAuditLog } from '../audit.js';
import { requirePermission } from '../authMiddleware.js';

interface QueryMessageEntry {
  by: 'worker' | 'hr';
  text: string;
  at: string;
  actorId?: string;
}

export function registerQueryRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  channel: WhatsAppChannelAdapter,
) {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // GET /api/v1/queries?status= (US-901, Section 13.4)
  typed.get(
    '/api/v1/queries',
    {
      preHandler: [requirePermission('queries:manage')],
      schema: { querystring: z.object({ status: z.string().optional() }) },
    },
    async (req) => {
      const agencyId = req.auth!.actor.agencyId!;
      const queries = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.query.findMany({
          where: { ...(req.query.status && req.query.status !== 'all' ? { status: req.query.status } : {}) },
          include: { worker: { select: { phone: true, language: true } } },
          orderBy: { openedAt: 'asc' },
        }),
      );

      const links = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.workerAgencyLink.findMany({ where: { workerId: { in: queries.map((q) => q.workerId) } } }),
      );
      const linkMap = new Map(links.map((l) => [l.workerId, l.displayName]));
      const now = Date.now();

      return {
        items: queries.map((q) => {
          const waitingHours = Math.floor((now - q.openedAt.getTime()) / (3600 * 1000));
          return {
            id: q.id,
            recordId: q.recordId,
            workerName: linkMap.get(q.workerId) ?? maskMobile(q.worker.phone),
            mobileMasked: maskMobile(q.worker.phone),
            topic: q.topic,
            status: q.status,
            assigneeId: q.assigneeId,
            messages: (q.messages as unknown as QueryMessageEntry[]) ?? [],
            openedAt: q.openedAt.toISOString(),
            closedAt: q.closedAt?.toISOString() ?? null,
            waitingHours,
            slaBreached: q.status !== 'closed' && q.status !== 'answered' && waitingHours >= 24,
          };
        }),
      };
    },
  );

  typed.get(
    '/api/v1/queries/:id',
    {
      preHandler: [requirePermission('queries:manage')],
      schema: { params: z.object({ id: z.string() }) },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const q = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.query.findUnique({ where: { id: req.params.id }, include: { worker: { select: { phone: true } } } }),
      );
      if (!q) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Query not found.' } });
      return {
        id: q.id,
        topic: q.topic,
        status: q.status,
        assigneeId: q.assigneeId,
        mobileMasked: maskMobile(q.worker.phone),
        messages: q.messages,
        openedAt: q.openedAt.toISOString(),
        closedAt: q.closedAt?.toISOString() ?? null,
      };
    },
  );

  typed.post(
    '/api/v1/queries/:id/assign',
    {
      preHandler: [requirePermission('queries:manage')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({ assigneeId: z.string().optional() }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      const assigneeId = req.body.assigneeId ?? actor.id;
      const updated = await withAgencyTx(prisma, agencyId, async (tx) => {
        const q = await tx.query.findUnique({ where: { id: req.params.id } });
        if (!q) return null;
        return tx.query.update({
          where: { id: q.id },
          data: { assigneeId, status: q.status === 'open' ? 'assigned' : q.status },
        });
      });
      if (!updated) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Query not found.' } });
      return { ok: true, id: updated.id, assigneeId: updated.assigneeId, status: updated.status };
    },
  );

  typed.post(
    '/api/v1/queries/:id/reply',
    {
      preHandler: [requirePermission('queries:manage')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({ text: z.string().min(1).max(1000) }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      const now = new Date().toISOString();

      const updated = await withAgencyTx(prisma, agencyId, async (tx) => {
        const q = await tx.query.findUnique({
          where: { id: req.params.id },
          include: { worker: { select: { phone: true } } },
        });
        if (!q) return null;
        const msgs = [...((q.messages as unknown as QueryMessageEntry[]) ?? []), { by: 'hr' as const, text: req.body.text.trim(), at: now, actorId: actor.id }];
        const next = await tx.query.update({
          where: { id: q.id },
          data: { status: 'answered', assigneeId: q.assigneeId ?? actor.id, messages: msgs as unknown as object },
        });
        return { next, workerPhone: q.worker.phone };
      });

      if (!updated) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Query not found.' } });

      const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId, status: 'active' } });
      if (waNum) {
        await channel.send(
          updated.workerPhone,
          { kind: 'text', body: `OM HR: ${req.body.text.trim()}` },
          { phoneNumberId: waNum.phoneNumberId, agencyId },
        );
      }

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: 'query.replied',
        entity: 'Query',
        entityId: updated.next.id,
        ip: getClientIp(req),
      });

      return { ok: true, id: updated.next.id, status: updated.next.status };
    },
  );

  typed.post(
    '/api/v1/queries/:id/close',
    {
      preHandler: [requirePermission('queries:manage')],
      schema: { params: z.object({ id: z.string() }) },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      const now = new Date();

      const updated = await withAgencyTx(prisma, agencyId, async (tx) => {
        const q = await tx.query.findUnique({
          where: { id: req.params.id },
          include: { worker: { select: { phone: true } } },
        });
        if (!q) return null;
        const next = await tx.query.update({ where: { id: q.id }, data: { status: 'closed', closedAt: now } });
        return { next, workerPhone: q.worker.phone };
      });
      if (!updated) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Query not found.' } });

      const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId, status: 'active' } });
      if (waNum) {
        await channel.send(
          updated.workerPhone,
          { kind: 'text', body: 'आपका प्रश्न बंद कर दिया गया है ✓ अगर कोई और सवाल हो तो "मेनू" लिखें।' },
          { phoneNumberId: waNum.phoneNumberId, agencyId },
        );
      }

      return { ok: true, id: updated.next.id, status: 'closed' };
    },
  );
}
