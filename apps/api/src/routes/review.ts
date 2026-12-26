import type { AdapterRegistry } from '@saathi/adapters';
import { renderTemplateBody } from '@saathi/bot';
import type { Lang, WhatsAppChannelAdapter } from '@saathi/channels';
import { maskMobile } from '@saathi/core';
import type { PrismaClient } from '@saathi/db';
import { withAgencyTx } from '@saathi/db';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getClientIp, writeAuditLog } from '../audit.js';
import { requirePermission } from '../authMiddleware.js';

export function registerReviewRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  channel: WhatsAppChannelAdapter,
  adapters?: AdapterRegistry,
) {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // GET /api/v1/review-cases?type=&status= (US-310, S16, oldest first)
  typed.get(
    '/api/v1/review-cases',
    {
      preHandler: [requirePermission('review:decide')],
      schema: {
        querystring: z.object({
          type: z
            .enum(['bank_name_mismatch', 'unreadable_document', 'aadhaar_unverified', 'voice_consent'])
            .optional(),
          status: z.enum(['open', 'decided', 'all']).default('open'),
        }),
      },
    },
    async (req) => {
      const agencyId = req.auth!.actor.agencyId!;
      const cases = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.reviewCase.findMany({
          where: {
            ...(req.query.type ? { type: req.query.type } : {}),
            ...(req.query.status === 'open'
              ? { decidedAt: null }
              : req.query.status === 'decided'
                ? { decidedAt: { not: null } }
                : {}),
          },
          include: {
            record: {
              include: {
                client: { select: { id: true, name: true, codePrefix: true } },
                worker: { select: { phone: true } },
                personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true } },
                bankDetails: { orderBy: { version: 'desc' }, take: 1 },
              },
            },
          },
          orderBy: { openedAt: 'asc' }, // Oldest first per US-310
        }),
      );

      const now = Date.now();
      return {
        items: cases.map((rc) => {
          const bank = rc.record.bankDetails[0];
          const waitingMinutes = Math.floor((now - rc.openedAt.getTime()) / 60000);
          return {
            id: rc.id,
            recordId: rc.recordId,
            type: rc.type,
            workerName: rc.record.personalDetails[0]?.name ?? maskMobile(rc.record.worker.phone),
            clientName: rc.record.client.name,
            codePrefix: rc.record.client.codePrefix,
            openedAt: rc.openedAt.toISOString(),
            waitingMinutes,
            slaBreached: !rc.decidedAt && waitingMinutes > 240, // 4 working hour SLA
            decision: rc.decision,
            note: rc.note,
            decidedAt: rc.decidedAt?.toISOString() ?? null,
            payload: rc.payload,
            bankSummary: bank
              ? {
                  bankName: bank.bankName,
                  ifsc: bank.ifsc,
                  last4: bank.last4,
                  holderNameTyped: bank.holderNameTyped,
                  holderNameBank: bank.holderNameBank,
                  matchScore: bank.matchScore,
                }
              : null,
          };
        }),
      };
    },
  );

  typed.get(
    '/api/v1/review-cases/:id',
    {
      preHandler: [requirePermission('review:decide')],
      schema: { params: z.object({ id: z.string() }) },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const rc = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.reviewCase.findUnique({
          where: { id: req.params.id },
          include: {
            record: {
              include: {
                client: true,
                worker: { select: { phone: true, language: true } },
                personalDetails: { orderBy: { version: 'desc' }, take: 1 },
                bankDetails: { orderBy: { version: 'desc' }, take: 1 },
                documentItems: true,
              },
            },
          },
        }),
      );
      if (!rc) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Review case not found.' } });
      }
      return {
        id: rc.id,
        recordId: rc.recordId,
        type: rc.type,
        openedAt: rc.openedAt.toISOString(),
        decision: rc.decision,
        note: rc.note,
        decidedAt: rc.decidedAt?.toISOString() ?? null,
        payload: rc.payload,
        workerName: rc.record.personalDetails[0]?.name ?? maskMobile(rc.record.worker.phone),
        mobileMasked: maskMobile(rc.record.worker.phone),
        clientName: rc.record.client.name,
        bank: rc.record.bankDetails[0]
          ? {
              last4: rc.record.bankDetails[0].last4,
              ifsc: rc.record.bankDetails[0].ifsc,
              bankName: rc.record.bankDetails[0].bankName,
              holderNameBank: rc.record.bankDetails[0].holderNameBank,
              matchScore: rc.record.bankDetails[0].matchScore,
            }
          : null,
      };
    },
  );

  // POST /api/v1/review-cases/:id/decide (US-310, S16)
  typed.post(
    '/api/v1/review-cases/:id/decide',
    {
      preHandler: [requirePermission('review:decide')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({
          decision: z.enum(['accept', 'ask_another', 'call', 'reject']),
          note: z.string().min(2).max(500),
          fields: z.record(z.string()).optional(),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      const now = new Date();

      const result = await withAgencyTx(prisma, agencyId, async (tx) => {
        const rc = await tx.reviewCase.findUnique({
          where: { id: req.params.id },
          include: {
            record: {
              include: {
                worker: true,
                personalDetails: { orderBy: { version: 'desc' }, take: 1 },
              },
            },
          },
        });
        if (!rc) return null;
        if (rc.decidedAt) {
          throw new Error('Review case has already been decided.');
        }

        const updatedCase = await tx.reviewCase.update({
          where: { id: rc.id },
          data: {
            decision: req.body.decision,
            note: req.body.note.trim(),
            decidedById: actor.id,
            decidedAt: now,
          },
        });

        const remainingOpen = await tx.reviewCase.count({
          where: { recordId: rc.recordId, decidedAt: null },
        });

        let nextRecordStatus = rc.record.status;
        let closedReason: string | undefined;
        let nextStep: string | undefined;
        if (remainingOpen === 0) {
          if (rc.type === 'voice_consent') {
            if (req.body.decision === 'accept') {
              nextRecordStatus = 'collecting_documents';
              nextStep = 'doc:aadhaar_photo';
            } else if (req.body.decision === 'reject') {
              nextRecordStatus = 'closed';
              closedReason = 'voice_consent_rejected';
            }
          } else if (req.body.decision === 'accept') {
            nextRecordStatus = 'forms_pending';
            nextStep = 'forms:send';
          } else if (req.body.decision === 'ask_another') {
            nextRecordStatus = 'collecting_documents';
            nextStep = 'bank:details';
          }
          await tx.onboardingRecord.update({
            where: { id: rc.recordId },
            data: {
              status: nextRecordStatus,
              ...(nextStep ? { currentStep: nextStep } : {}),
              ...(closedReason ? { closedReason } : {}),
            },
          });
        }

        return { updatedCase, remainingOpen, nextRecordStatus, record: rc.record };
      });

      if (!result) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Review case not found.' } });
      }

      // Notify worker on WhatsApp with review_update template
      const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId, status: 'active' } });
      if (waNum) {
        const lang = (result.record.worker.language ?? 'hi') as Lang;
        const workerName = result.record.personalDetails[0]?.name ?? 'Worker';
        const outcome = req.body.decision === 'accept' ? 'Accepted ✓' : 'Action needed';
        const nextStep =
          req.body.decision === 'accept'
            ? 'Joining forms ready'
            : 'Please send another account/document photo';
        const params = { name: workerName, outcome, next_step: nextStep };
        await channel.send(
          result.record.worker.phone,
          {
            kind: 'template',
            name: 'review_update',
            language: lang,
            params,
            renderedText: renderTemplateBody('review_update', lang, params),
          },
          { phoneNumberId: waNum.phoneNumberId, agencyId },
        );
      }

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: 'review_case.decided',
        entity: 'ReviewCase',
        entityId: result.updatedCase.id,
        after: {
          decision: req.body.decision,
          note: req.body.note,
          nextRecordStatus: result.nextRecordStatus,
        },
        ip: getClientIp(req),
      });

      return {
        ok: true,
        id: result.updatedCase.id,
        decision: req.body.decision,
        remainingOpenCases: result.remainingOpen,
        recordStatus: result.nextRecordStatus,
      };
    },
  );

  // GET /api/v1/review-cases/:id/media/:n — Short-lived media download for voice consent or non-Aadhaar docs (SPEC 11)
  typed.get(
    '/api/v1/review-cases/:id/media/:n',
    {
      preHandler: [requirePermission('review:view_photos')],
      schema: {
        params: z.object({ id: z.string(), n: z.coerce.number().int().min(0).max(5) }),
      },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const rc = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.reviewCase.findUnique({
          where: { id: req.params.id },
          include: { record: { include: { documentItems: true } } },
        }),
      );
      if (!rc) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Review case not found.' } });
      }
      if (rc.type === 'aadhaar_unverified') {
        return reply.status(403).send({
          error: { code: 'AADHAAR_MEDIA_FORBIDDEN', message: 'Aadhaar images are never stored or served.' },
        });
      }

      const payload = (rc.payload ?? {}) as Record<string, unknown>;
      let key: string | null = null;
      let contentType = 'application/octet-stream';

      if (rc.type === 'voice_consent' && typeof payload.voiceFileKey === 'string') {
        key = payload.voiceFileKey;
        contentType = 'audio/ogg';
      } else {
        const photos = rc.record.documentItems
          .filter((d) => d.docType !== 'aadhaar' && d.photoKey)
          .map((d) => d.photoKey!);
        key = photos[req.params.n] ?? null;
        contentType = 'image/jpeg';
      }

      if (!key || !adapters) {
        return reply.status(404).send({ error: { code: 'NO_MEDIA', message: 'No media stored for this review case.' } });
      }

      const buf = await adapters.storage.get(key);
      if (!buf) {
        return reply.status(404).send({ error: { code: 'MEDIA_EXPIRED', message: 'Media file was already purged.' } });
      }
      return reply
        .header('Content-Type', contentType)
        .header('Cache-Control', 'private, max-age=60')
        .send(buf);
    },
  );
}
