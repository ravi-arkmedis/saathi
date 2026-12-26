import { encryptColumn, uuidv7 } from '@saathi/core';
import type { PrismaClient } from '@saathi/db';
import { withPlatformTx } from '@saathi/db';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getClientIp, writeAuditLog } from '../audit.js';
import { requirePermission } from '../authMiddleware.js';

export function registerPlatformRoutes(app: FastifyInstance, prisma: PrismaClient) {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // GET /api/v1/platform/agencies (US-709, Section 5)
  typed.get('/api/v1/platform/agencies', { preHandler: [requirePermission('platform:manage')] }, async () => {
    const agencies = await withPlatformTx(prisma, (tx) =>
      tx.agency.findMany({
        include: {
          _count: { select: { companies: true, clients: true, whatsappNumbers: true } },
        },
        orderBy: { createdAt: 'asc' },
      }),
    );
    return {
      items: agencies.map((a) => ({
        id: a.id,
        name: a.name,
        legalName: a.legalName,
        status: a.status,
        consentEntityName: a.consentEntityName,
        defaultLanguage: a.defaultLanguage,
        companyCount: a._count.companies,
        clientCount: a._count.clients,
        whatsappNumberCount: a._count.whatsappNumbers,
      })),
    };
  });

  // POST /api/v1/platform/agencies — Onboard a new agency via configuration only (Section 5)
  typed.post(
    '/api/v1/platform/agencies',
    {
      preHandler: [requirePermission('platform:manage')],
      schema: {
        body: z.object({
          name: z.string().min(2).max(120),
          legalName: z.string().min(2).max(200),
          consentEntityName: z.string().min(2).max(120),
          defaultLanguage: z.enum(['hi', 'or', 'bn', 'en']).default('hi'),
        }),
      },
    },
    async (req, reply) => {
      const agency = await withPlatformTx(prisma, (tx) =>
        tx.agency.create({
          data: {
            id: uuidv7(),
            name: req.body.name.trim(),
            legalName: req.body.legalName.trim(),
            consentEntityName: req.body.consentEntityName.trim(),
            defaultLanguage: req.body.defaultLanguage,
            createdBy: req.auth!.actor.id,
          },
        }),
      );
      await writeAuditLog(prisma, {
        agencyId: null,
        actorType: 'platform_admin',
        actorId: req.auth!.actor.id,
        action: 'platform.agency_created',
        entity: 'Agency',
        entityId: agency.id,
        after: { name: agency.name },
        ip: getClientIp(req),
      });
      return reply.status(201).send(agency);
    },
  );

  // GET /api/v1/platform/whatsapp-numbers
  typed.get('/api/v1/platform/whatsapp-numbers', { preHandler: [requirePermission('platform:manage')] }, async () => {
    const numbers = await prisma.whatsAppNumber.findMany({
      include: { agency: { select: { id: true, name: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return {
      items: numbers.map((n) => ({
        id: n.id,
        agencyId: n.agencyId,
        agencyName: n.agency?.name ?? 'Shared Saathi',
        mode: n.mode,
        wabaId: n.wabaId,
        phoneNumberId: n.phoneNumberId,
        displayNumber: n.displayNumber,
        displayName: n.displayName,
        status: n.status,
      })),
    };
  });

  // POST /api/v1/platform/whatsapp-numbers (stores accessToken AES-256-GCM encrypted)
  typed.post(
    '/api/v1/platform/whatsapp-numbers',
    {
      preHandler: [requirePermission('platform:manage')],
      schema: {
        body: z.object({
          agencyId: z.string().nullable().optional(),
          mode: z.enum(['own', 'shared']).default('own'),
          wabaId: z.string().min(2),
          phoneNumberId: z.string().min(2),
          displayNumber: z.string().min(6),
          displayName: z.string().min(2),
          accessToken: z.string().min(4),
        }),
      },
    },
    async (req, reply) => {
      const created = await prisma.whatsAppNumber.create({
        data: {
          id: uuidv7(),
          agencyId: req.body.agencyId ?? null,
          mode: req.body.mode,
          wabaId: req.body.wabaId,
          phoneNumberId: req.body.phoneNumberId,
          displayNumber: req.body.displayNumber,
          displayName: req.body.displayName,
          accessToken: encryptColumn(req.body.accessToken),
          createdBy: req.auth!.actor.id,
        },
      });
      await writeAuditLog(prisma, {
        agencyId: created.agencyId,
        actorType: 'platform_admin',
        actorId: req.auth!.actor.id,
        action: 'platform.whatsapp_number_added',
        entity: 'WhatsAppNumber',
        entityId: created.id,
        after: { phoneNumberId: created.phoneNumberId, mode: created.mode },
        ip: getClientIp(req),
      });
      return reply.status(201).send({
        id: created.id,
        phoneNumberId: created.phoneNumberId,
        displayName: created.displayName,
        status: created.status,
      });
    },
  );
}
