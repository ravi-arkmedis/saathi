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
        method: detail.fa.method,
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

  // POST /api/v1/sign/:token/esign — Hand-off to Aadhaar eSign ESP (US-404, S19)
  typed.post(
    '/api/v1/sign/:token/esign',
    {
      schema: { params: z.object({ token: z.string().min(16) }) },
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
      const apiBase = process.env.API_PUBLIC_URL ?? 'http://localhost:4000';
      const callbackUrl = `${apiBase}/api/v1/webhooks/esign/${adapters.esign.name}`;

      const started = await withAgencyTx(prisma, link.agency_id, async (tx) => {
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

        const esp = await adapters.esign.start({ pdf, signerName: workerName, callbackUrl });
        await tx.formAcceptance.update({
          where: { id: fa.id },
          data: { method: 'aadhaar_esign', esignTxnId: esp.txnId, status: 'pending' },
        });
        return { txnId: esp.txnId, redirectUrl: esp.redirectUrl, workerId: rec.workerId, formName: tpl.name };
      });

      await writeAuditLog(prisma, {
        agencyId: link.agency_id,
        actorType: 'worker',
        actorId: started.workerId,
        action: 'form.esign_started',
        entity: 'FormAcceptance',
        entityId: link.form_acceptance_id,
        after: { txnId: started.txnId, provider: adapters.esign.name, formName: started.formName },
        ip: getClientIp(req),
      });

      return { ok: true, txnId: started.txnId, redirectUrl: started.redirectUrl };
    },
  );

  // POST /api/v1/webhooks/esign/:provider — ESP callback completing or failing Aadhaar eSign (US-404)
  typed.post(
    '/api/v1/webhooks/esign/:provider',
    {
      schema: {
        params: z.object({ provider: z.string() }),
        body: z.object({
          txnId: z.string().min(4),
          status: z.enum(['signed', 'failed', 'cancelled']),
          reason: z.string().optional(),
        }),
      },
    },
    async (req, reply) => {
      const { txnId, status, reason } = req.body;

      // Resolve agency_id via narrow RLS policy on form_acceptances.esign_txn_id
      const faLookup = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.esign_txn_id', ${txnId}, true)`;
        const rows = await tx.$queryRaw<Array<{ id: string; agency_id: string; record_id: string }>>`
          SELECT id, agency_id, record_id FROM form_acceptances WHERE esign_txn_id = ${txnId} LIMIT 1
        `;
        return rows[0] ?? null;
      });
      if (!faLookup) {
        return reply.status(404).send({ error: { code: 'UNKNOWN_TXN', message: 'eSign transaction not found.' } });
      }

      const now = new Date();
      const outcome = await withAgencyTx(prisma, faLookup.agency_id, async (tx) => {
        const fa = await tx.formAcceptance.findUnique({ where: { id: faLookup.id } });
        const rec = await tx.onboardingRecord.findUnique({
          where: { id: faLookup.record_id },
          include: { worker: true },
        });
        const tpl = fa ? await tx.formTemplate.findUnique({ where: { id: fa.formTemplateId } }) : null;
        if (!fa || !rec || !tpl) throw new Error('FormAcceptance or record missing');

        if (status !== 'signed') {
          await tx.formAcceptance.update({ where: { id: fa.id }, data: { status: 'failed' } });
          return { rec, tpl, accepted: false, allAccepted: false };
        }

        const signedPdf = await adapters.esign.fetchSigned(txnId);
        const signedPdfKey = `signed-forms/${faLookup.agency_id}/${rec.id}/${fa.id}_esign.pdf`;
        await adapters.storage.put(signedPdfKey, signedPdf, 'application/pdf');

        await tx.formAcceptance.update({
          where: { id: fa.id },
          data: { status: 'accepted', acceptedAt: now, signedPdfKey },
        });
        await tx.signingLink.updateMany({
          where: { formAcceptanceId: fa.id, usedAt: null },
          data: { usedAt: now },
        });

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

        return { rec, tpl, accepted: true, allAccepted };
      });

      const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId: faLookup.agency_id, status: 'active' } });
      if (waNum) {
        if (outcome.accepted) {
          await channel.send(
            outcome.rec.worker.phone,
            {
              kind: 'text',
              body: outcome.allAccepted
                ? `✓ ${outcome.tpl.name} पर आधार eSign पूरा हो गया! सभी फ़ॉर्म पूरे हो गए — अब OM की टीम स्वीकृति के लिए जांच रही है।`
                : `✓ ${outcome.tpl.name} पर आधार eSign पूरा हो गया!`,
            },
            { phoneNumberId: waNum.phoneNumberId, agencyId: faLookup.agency_id },
          );
        } else {
          await channel.send(
            outcome.rec.worker.phone,
            {
              kind: 'buttons',
              body: `आधार eSign पूरा नहीं हो पाया (${reason ?? status})। कृपया फिर से कोशिश करें या रिक्रूटर से मदद लें।`,
              buttons: [
                { id: 'esign:retry', title: 'फिर से कोशिश करें' },
                { id: 'help:recruiter', title: 'रिक्रूटर से मदद लें' },
              ],
            },
            { phoneNumberId: waNum.phoneNumberId, agencyId: faLookup.agency_id },
          );
        }
      }

      await writeAuditLog(prisma, {
        agencyId: faLookup.agency_id,
        actorType: 'system',
        actorId: req.params.provider,
        action: outcome.accepted ? 'form.esign_accepted' : 'form.esign_failed',
        entity: 'FormAcceptance',
        entityId: faLookup.id,
        after: { txnId, status, reason, allAccepted: outcome.allAccepted },
        ip: getClientIp(req),
      });

      return { ok: true, accepted: outcome.accepted, allAccepted: outcome.allAccepted };
    },
  );

  // Dev-only interactive fake Aadhaar eSign completion page
  if (process.env.NODE_ENV !== 'production') {
    app.get<{ Params: { txnId: string } }>('/dev/fake-esign/:txnId', async (req, reply) => {
      const txnId = req.params.txnId.replace(/[^a-zA-Z0-9_-]/g, '');
      const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Saathi Fake Aadhaar eSign</title>
<style>body{font-family:system-ui,sans-serif;background:#f3f5f2;padding:24px;color:#11201a}.card{max-width:440px;margin:40px auto;background:#fff;border:1px solid #dde4df;border-radius:16px;padding:24px}button{padding:12px 16px;border-radius:10px;border:none;font-weight:700;cursor:pointer;margin-right:8px}.ok{background:#075e54;color:#fff}.bad{background:#fdebe3;color:#a8360a}</style></head>
<body><div class="card"><h2>Dev Fake Aadhaar eSign</h2><p>Transaction: <code>${txnId}</code></p><p>Simulates ESP OTP verification and signed PDF callback (US-404).</p>
<button class="ok" onclick="done('signed')">Complete eSign ✓</button><button class="bad" onclick="done('cancelled')">Cancel</button>
<p id="msg" style="margin-top:16px;font-weight:600"></p>
<script>async function done(status){const r=await fetch('/api/v1/webhooks/esign/fake-esign',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({txnId:'${txnId}',status})});const j=await r.json();document.getElementById('msg').textContent=j.accepted?'✓ Signed! You may return to WhatsApp.':'Cancelled — retry sent on WhatsApp.';}</script>
</div></body></html>`;
      return reply.type('text/html; charset=utf-8').send(html);
    });
  }
}
