import type { AdapterRegistry } from '@saathi/adapters';
import type { WhatsAppChannelAdapter } from '@saathi/channels';
import { hashLookupToken, maskMobile } from '@saathi/core';
import type { PrismaClient } from '@saathi/db';
import { withAgencyTx } from '@saathi/db';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getClientIp, writeAuditLog } from '../audit.js';
import { generateMergedFormPdf, stampDrawnSignatureOnPdf } from '../services/pdf.js';

export function registerSigningRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  adapters: AdapterRegistry,
  channel: WhatsAppChannelAdapter,
) {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  async function lookupSigningLinkByHash(tokenHash: string) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.signing_token_hash', ${tokenHash}, true)`;
      const rows = await tx.$queryRaw<
        Array<{
          id: string;
          agency_id: string;
          record_id: string;
          form_acceptance_id: string;
          expires_at: Date;
          used_at: Date | null;
        }>
      >`SELECT id, agency_id, record_id, form_acceptance_id, expires_at, used_at FROM signing_links WHERE token_hash = ${tokenHash} LIMIT 1`;
      return rows[0] ?? null;
    });
  }

  // GET /api/v1/sign/:token — Single-use signing link metadata (US-403, S19)
  typed.get(
    '/api/v1/sign/:token',
    { schema: { params: z.object({ token: z.string().min(16) }) } },
    async (req, reply) => {
      const tokenHash = hashLookupToken(req.params.token);
      const row = await lookupSigningLinkByHash(tokenHash);
      if (!row) {
        return reply.status(404).send({ error: { code: 'INVALID_LINK', message: 'Signing link not found.' } });
      }
      if (row.used_at) {
        return reply.status(410).send({ error: { code: 'LINK_USED', message: 'This signing link has already been used.' } });
      }
      if (row.expires_at.getTime() <= Date.now()) {
        return reply.status(410).send({ error: { code: 'LINK_EXPIRED', message: 'This signing link has expired.' } });
      }

      const detail = await withAgencyTx(prisma, row.agency_id, async (tx) => {
        const fa = await tx.formAcceptance.findUnique({ where: { id: row.form_acceptance_id } });
        const rec = await tx.onboardingRecord.findUnique({
          where: { id: row.record_id },
          include: {
            agency: { select: { name: true } },
            client: { select: { name: true } },
            personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true } },
            formAcceptances: true,
          },
        });
        const tpl = fa ? await tx.formTemplate.findUnique({ where: { id: fa.formTemplateId } }) : null;
        return { fa, rec, tpl };
      });

      if (!detail.fa || !detail.rec || !detail.tpl) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Form not found.' } });
      }

      return {
        agencyName: detail.rec.agency.name,
        clientName: detail.rec.client.name,
        workerName: detail.rec.personalDetails[0]?.name ?? 'Worker',
        formName: detail.tpl.name,
        formVersion: detail.fa.formVersion,
        stepNumber: detail.rec.formAcceptances.filter((f) => f.status === 'accepted').length + 1,
        totalForms: Math.max(1, detail.rec.formAcceptances.length),
        declarationText: `मैं, ${detail.rec.personalDetails[0]?.name ?? 'कामगार'}, घोषणा करता हूँ कि ऊपर दी गई जानकारी सही है और मैंने ${detail.tpl.name} पढ़/सुन लिया है।`,
        expiresAt: row.expires_at.toISOString(),
      };
    },
  );

  // POST /api/v1/sign/:token — Submit drawn PNG signature (US-403, S19)
  typed.post(
    '/api/v1/sign/:token',
    {
      schema: {
        params: z.object({ token: z.string().min(16) }),
        body: z.object({
          signaturePng: z.string().min(20),
          accepted: z.literal(true),
          pointCount: z.number().int().min(20, 'Signature must have at least 20 drawn points.'),
        }),
      },
    },
    async (req, reply) => {
      const tokenHash = hashLookupToken(req.params.token);
      const link = await lookupSigningLinkByHash(tokenHash);
      if (!link) {
        return reply.status(404).send({ error: { code: 'INVALID_LINK', message: 'Signing link not found.' } });
      }
      if (link.used_at || link.expires_at.getTime() <= Date.now()) {
        return reply.status(410).send({ error: { code: 'LINK_EXPIRED', message: 'Signing link is expired or already used.' } });
      }

      const now = new Date();
      const ip = getClientIp(req);
      const userAgent = req.headers['user-agent']?.slice(0, 255) ?? '';

      const outcome = await withAgencyTx(prisma, link.agency_id, async (tx) => {
        const fa = await tx.formAcceptance.findUnique({ where: { id: link.form_acceptance_id } });
        const rec = await tx.onboardingRecord.findUnique({
          where: { id: link.record_id },
          include: {
            agency: true,
            client: true,
            worker: true,
            personalDetails: { orderBy: { version: 'desc' }, take: 1 },
          },
        });
        const tpl = fa ? await tx.formTemplate.findUnique({ where: { id: fa.formTemplateId } }) : null;
        if (!fa || !rec || !tpl) throw new Error('FormAcceptance or record missing');

        const workerName = rec.personalDetails[0]?.name ?? 'Worker';
        const { pdf } = await generateMergedFormPdf({
          agencyName: rec.agency.name,
          clientName: rec.client.name,
          formName: tpl.name,
          formVersion: fa.formVersion,
          workerName,
          mobileMasked: maskMobile(rec.worker.phone),
          joiningDate: now.toISOString().slice(0, 10),
        });

        const stamped = await stampDrawnSignatureOnPdf(pdf, req.body.signaturePng, {
          workerName,
          signedAtIso: now.toISOString(),
          ip,
        });

        const sigKey = `signatures/${link.agency_id}/${rec.id}/${fa.id}.png`;
        const signedPdfKey = `signed-forms/${link.agency_id}/${rec.id}/${fa.id}.pdf`;
        await adapters.storage.put(sigKey, Buffer.from(req.body.signaturePng.replace(/^data:image\/png;base64,/, ''), 'base64'), 'image/png');
        await adapters.storage.put(signedPdfKey, stamped, 'application/pdf');

        await tx.signingLink.update({ where: { id: link.id }, data: { usedAt: now } });
        await tx.formAcceptance.update({
          where: { id: fa.id },
          data: {
            status: 'accepted',
            acceptedAt: now,
            signatureKey: sigKey,
            signedPdfKey,
            ip,
            userAgent,
          },
        });

        // Check if all required client forms are now accepted -> advance record to awaiting_approval_1
        const pendingForms = await tx.formAcceptance.count({
          where: { recordId: rec.id, status: { not: 'accepted' } },
        });
        let allAccepted = false;
        if (pendingForms === 0) {
          allAccepted = true;
          await tx.onboardingRecord.update({
            where: { id: rec.id },
            data: { status: 'awaiting_approval_1', currentStep: 'wait:approval' },
          });
          await tx.conversation.updateMany({
            where: { workerId: rec.workerId },
            data: { step: 'wait:approval' },
          });
        }

        return { rec, tpl, allAccepted };
      });

      const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId: link.agency_id, status: 'active' } });
      if (waNum) {
        await channel.send(
          outcome.rec.worker.phone,
          {
            kind: 'text',
            body: outcome.allAccepted
              ? `✓ ${outcome.tpl.name} पर आपके हस्ताक्षर मिल गए! सभी फ़ॉर्म पूरे हो गए — अब OM की टीम स्वीकृति के लिए जांच रही है।`
              : `✓ ${outcome.tpl.name} पर आपके हस्ताक्षर मिल गए!`,
          },
          { phoneNumberId: waNum.phoneNumberId, agencyId: link.agency_id },
        );
      }

      await writeAuditLog(prisma, {
        agencyId: link.agency_id,
        actorType: 'worker',
        actorId: outcome.rec.workerId,
        action: 'form.drawn_signature_accepted',
        entity: 'FormAcceptance',
        entityId: link.form_acceptance_id,
        after: { formName: outcome.tpl.name, allAccepted: outcome.allAccepted },
        ip,
      });

      return { ok: true, signedAt: now.toISOString(), allAccepted: outcome.allAccepted };
    },
  );
}
