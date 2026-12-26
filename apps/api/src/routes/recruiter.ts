import type { AdapterRegistry } from '@saathi/adapters';
import { renderTemplateBody } from '@saathi/bot';
import type { Lang, WhatsAppChannelAdapter } from '@saathi/channels';
import {
  generateOtpCode,
  hashSaltedSecret,
  maskMobile,
  normaliseIndianMobile,
  uuidv7,
} from '@saathi/core';
import type { PrismaClient } from '@saathi/db';
import { withAgencyTx } from '@saathi/db';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getClientIp, writeAuditLog } from '../audit.js';
import { requirePermission } from '../authMiddleware.js';

const ASSIST_OTP_EXPIRY_MS = 15 * 60 * 1000; // 15 min (Rule 10.2.2)
const ASSIST_OTP_RESEND_COOLDOWN_MS = 60 * 1000; // 60 s
const ASSIST_OTP_MAX_RESENDS = 3;
const RECRUITER_POSITION_EDIT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 7 days (US-503)

const STEP_LABELS_EN: Record<string, string> = {
  assist_otp_wait: 'Waiting for worker OTP',
  choose_language: 'Choosing language',
  consent: 'Data-use consent',
  'doc:aadhaar_photo': 'Aadhaar photo',
  'doc:eaadhaar_pdf': 'e-Aadhaar PDF',
  'doc:pan_photo': 'PAN card photo',
  'doc:marksheet_photo': 'Marksheet photo',
  'q:father_name': 'Personal details',
  'bank:details': 'Bank details',
  'forms:send': 'Joining forms',
  'wait:approval': 'Waiting on OM approval',
  sent_back_fix: 'Needs correction',
  summary: 'Final summary check',
  onboarded: 'Confirmed',
};

export function registerRecruiterRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  channel: WhatsAppChannelAdapter,
  adapters: AdapterRegistry,
) {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // -------------------------------------------------------------------------
  // POST /api/v1/recruiter/workers — Assisted Joining (US-203, S06)
  // -------------------------------------------------------------------------
  typed.post(
    '/api/v1/recruiter/workers',
    {
      preHandler: [requirePermission('recruiter:add_worker')],
      schema: {
        body: z.object({
          clientId: z.string(),
          phone: z.string().min(10).max(20),
          name: z.string().min(2).max(120),
          language: z.enum(['hi', 'or', 'bn', 'en']).default('hi'),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      const mobile = normaliseIndianMobile(req.body.phone);
      if (!mobile) {
        return reply.status(400).send({
          error: { code: 'INVALID_MOBILE', message: 'Enter a valid 10-digit Indian mobile number.', field: 'phone' },
        });
      }

      if (actor.clientScope.length > 0 && !actor.clientScope.includes(req.body.clientId)) {
        return reply.status(403).send({
          error: { code: 'CLIENT_NOT_ASSIGNED', message: 'You are not assigned to this client.' },
        });
      }

      const client = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.client.findUnique({ where: { id: req.body.clientId } }),
      );
      if (!client || client.status !== 'active') {
        return reply.status(404).send({ error: { code: 'CLIENT_NOT_FOUND', message: 'Active client not found.' } });
      }

      const worker = await prisma.worker.upsert({
        where: { phone: mobile },
        update: { language: req.body.language },
        create: { id: uuidv7(), phone: mobile, language: req.body.language },
      });

      // Rule 10.2.1: One active record per (agency, worker, client)
      const existing = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.onboardingRecord.findFirst({
          where: {
            workerId: worker.id,
            clientId: client.id,
            status: { notIn: ['closed'] },
          },
        }),
      );

      if (existing) {
        return reply.status(200).send({
          existing: true,
          recordId: existing.id,
          status: existing.status,
          currentStep: existing.currentStep,
          mobileMasked: maskMobile(mobile),
        });
      }

      const code = generateOtpCode();
      const now = new Date();
      const expiresAt = new Date(now.getTime() + ASSIST_OTP_EXPIRY_MS);
      const recordId = uuidv7();

      await withAgencyTx(prisma, agencyId, async (tx) => {
        await tx.workerAgencyLink.upsert({
          where: { agencyId_workerId: { agencyId, workerId: worker.id } },
          update: { displayName: req.body.name.trim() },
          create: { id: uuidv7(), agencyId, workerId: worker.id, displayName: req.body.name.trim() },
        });

        await tx.onboardingRecord.create({
          data: {
            id: recordId,
            agencyId,
            workerId: worker.id,
            clientId: client.id,
            recruiterId: actor.id,
            route: 'assisted',
            status: 'started',
            currentStep: 'assist_otp_wait',
            pendingSince: now,
            createdBy: actor.id,
          },
        });
      });

      await prisma.otpChallenge.create({
        data: {
          id: uuidv7(),
          agencyId,
          purpose: 'assist',
          target: `${recordId}:${mobile}`,
          codeHash: hashSaltedSecret(code),
          expiresAt,
          lastSentAt: now,
          createdBy: actor.id,
        },
      });

      const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId, status: 'active' } });
      if (waNum) {
        const spacedCode = `${code.slice(0, 3)} ${code.slice(3)}`;
        const params = {
          recruiter: req.auth!.userName,
          client: client.name,
          location: client.location,
          code: spacedCode,
        };
        await channel.send(
          mobile,
          {
            kind: 'template',
            name: 'assist_otp',
            language: req.body.language as Lang,
            params,
            renderedText: renderTemplateBody('assist_otp', req.body.language as Lang, params),
          },
          { phoneNumberId: waNum.phoneNumberId, agencyId },
        );
      }

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: 'recruiter.worker_added',
        entity: 'OnboardingRecord',
        entityId: recordId,
        after: { clientId: client.id, route: 'assisted', mobileMasked: maskMobile(mobile) },
        ip: getClientIp(req),
      });

      return reply.status(201).send({
        existing: false,
        recordId,
        status: 'started',
        otpState: 'waiting',
        expiresAt: expiresAt.toISOString(),
        mobileMasked: maskMobile(mobile),
      });
    },
  );

  // -------------------------------------------------------------------------
  // GET /api/v1/recruiter/records/:id/otp-status (US-205, S08)
  // -------------------------------------------------------------------------
  typed.get(
    '/api/v1/recruiter/records/:id/otp-status',
    {
      preHandler: [requirePermission('recruiter:view_recruits')],
      schema: { params: z.object({ id: z.string() }) },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const record = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.onboardingRecord.findUnique({
          where: { id: req.params.id },
          include: { worker: true, client: { select: { name: true } } },
        }),
      );
      if (!record) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Record not found.' } });
      }

      const challenge = await prisma.otpChallenge.findFirst({
        where: { agencyId, purpose: 'assist', target: `${record.id}:${record.worker.phone}` },
        orderBy: { createdAt: 'desc' },
      });

      const now = Date.now();
      let otpState: 'waiting' | 'matched' | 'expired' | 'locked' = 'waiting';
      if (record.status !== 'started' || challenge?.consumedAt) {
        otpState = 'matched';
      } else if (challenge?.lockedUntil && challenge.lockedUntil.getTime() > now) {
        otpState = 'locked';
      } else if (!challenge || challenge.expiresAt.getTime() <= now) {
        otpState = 'expired';
      }

      const remainingSeconds =
        otpState === 'waiting' && challenge
          ? Math.max(0, Math.floor((challenge.expiresAt.getTime() - now) / 1000))
          : 0;

      return {
        recordId: record.id,
        clientName: record.client.name,
        mobileMasked: maskMobile(record.worker.phone),
        otpState,
        remainingSeconds,
        resendCount: challenge?.resendCount ?? 0,
        maxResends: ASSIST_OTP_MAX_RESENDS,
        recordStatus: record.status,
      };
    },
  );

  // -------------------------------------------------------------------------
  // POST /api/v1/recruiter/records/:id/resend-otp (Rule 10.2.2)
  // -------------------------------------------------------------------------
  typed.post(
    '/api/v1/recruiter/records/:id/resend-otp',
    {
      preHandler: [requirePermission('recruiter:add_worker')],
      schema: { params: z.object({ id: z.string() }) },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const record = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.onboardingRecord.findUnique({
          where: { id: req.params.id },
          include: { worker: true, client: true },
        }),
      );
      if (!record || record.status !== 'started') {
        return reply.status(400).send({ error: { code: 'NOT_WAITING', message: 'Record is not awaiting OTP.' } });
      }

      const target = `${record.id}:${record.worker.phone}`;
      const latest = await prisma.otpChallenge.findFirst({
        where: { agencyId, purpose: 'assist', target },
        orderBy: { createdAt: 'desc' },
      });
      const now = Date.now();
      if (latest?.lockedUntil && latest.lockedUntil.getTime() > now) {
        return reply.status(429).send({ error: { code: 'OTP_LOCKED', message: 'OTP locked for 30 minutes.' } });
      }
      if (latest && now - latest.lastSentAt.getTime() < ASSIST_OTP_RESEND_COOLDOWN_MS) {
        return reply.status(429).send({ error: { code: 'COOLDOWN', message: 'Wait 60 seconds before resending.' } });
      }
      const nextResendCount = (latest?.resendCount ?? 0) + 1;
      if (nextResendCount > ASSIST_OTP_MAX_RESENDS) {
        return reply.status(429).send({ error: { code: 'MAX_RESENDS', message: 'Maximum 3 OTP resends reached.' } });
      }

      const code = generateOtpCode();
      const expiresAt = new Date(now + ASSIST_OTP_EXPIRY_MS);
      await prisma.otpChallenge.create({
        data: {
          id: uuidv7(),
          agencyId,
          purpose: 'assist',
          target,
          codeHash: hashSaltedSecret(code),
          expiresAt,
          resendCount: nextResendCount,
          lastSentAt: new Date(now),
        },
      });

      const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId, status: 'active' } });
      if (waNum) {
        const lang = (record.worker.language ?? 'hi') as Lang;
        const params = {
          recruiter: req.auth!.userName,
          client: record.client.name,
          location: record.client.location,
          code: `${code.slice(0, 3)} ${code.slice(3)}`,
        };
        await channel.send(
          record.worker.phone,
          {
            kind: 'template',
            name: 'assist_otp',
            language: lang,
            params,
            renderedText: renderTemplateBody('assist_otp', lang, params),
          },
          { phoneNumberId: waNum.phoneNumberId, agencyId },
        );
      }

      return { ok: true, resendCount: nextResendCount, expiresAt: expiresAt.toISOString() };
    },
  );

  // -------------------------------------------------------------------------
  // GET /api/v1/recruiter/recruits — My Recruits (US-502, S25)
  // -------------------------------------------------------------------------
  typed.get(
    '/api/v1/recruiter/recruits',
    {
      preHandler: [requirePermission('recruiter:view_recruits')],
      schema: { querystring: z.object({ month: z.string().optional() }) },
    },
    async (req) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;

      let recruiterIds = [actor.id];
      if (actor.managesTeam) {
        const team = await prisma.user.findMany({
          where: { agencyId, managerId: actor.id },
          select: { id: true },
        });
        recruiterIds = [actor.id, ...team.map((t) => t.id)];
      }

      const records = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.onboardingRecord.findMany({
          where: { recruiterId: { in: recruiterIds } },
          include: {
            client: { select: { id: true, name: true, codePrefix: true } },
            worker: { select: { id: true, phone: true } },
            personalDetails: { orderBy: { version: 'desc' }, take: 1, select: { name: true } },
          },
          orderBy: { updatedAt: 'desc' },
        }),
      );

      const links = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.workerAgencyLink.findMany({ where: { workerId: { in: records.map((r) => r.workerId) } } }),
      );
      const linkMap = new Map(links.map((l) => [l.workerId, l.displayName]));

      const now = Date.now();
      // Never return PAN, bank, DOB, or address to recruiters (SPEC 3.1 & US-502)
      const items = records.map((r) => {
        const name = r.personalDetails[0]?.name ?? linkMap.get(r.workerId) ?? maskMobile(r.worker.phone);
        const daysSinceReply = r.lastWorkerReplyAt
          ? Math.floor((now - r.lastWorkerReplyAt.getTime()) / (24 * 60 * 60 * 1000))
          : 0;
        const group: 'needs_you' | 'waiting_on_om' | 'confirmed' =
          r.status === 'confirmed'
            ? 'confirmed'
            : r.status === 'awaiting_approval_1' || r.status === 'awaiting_approval_2' || r.status === 'in_review'
              ? 'waiting_on_om'
              : 'needs_you';

        return {
          id: r.id,
          name,
          phone: r.worker.phone, // Needed for Call button (tel: dialer per US-502)
          clientId: r.clientId,
          clientName: r.client.name,
          codePrefix: r.client.codePrefix,
          employeeCode: r.employeeCode,
          status: r.status,
          stepLabel: STEP_LABELS_EN[r.currentStep] ?? r.currentStep,
          group,
          notReplying: Boolean(r.notReplyingSince),
          daysSinceReply,
          position: r.position,
          monthlySalary: r.monthlySalary,
          confirmedAt: r.confirmedAt?.toISOString() ?? null,
        };
      });

      return {
        counters: {
          started: items.length,
          confirmed: items.filter((i) => i.group === 'confirmed').length,
          pending: items.filter((i) => i.group !== 'confirmed' && i.status !== 'closed').length,
        },
        items,
      };
    },
  );

  // -------------------------------------------------------------------------
  // PATCH /api/v1/recruiter/records/:id — Position & Salary (US-503, S25)
  // -------------------------------------------------------------------------
  typed.patch(
    '/api/v1/recruiter/records/:id',
    {
      preHandler: [requirePermission('recruiter:view_recruits')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({
          position: z.string().min(2).max(100),
          monthlySalary: z.number().int().min(5000).max(100000),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;

      const record = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.onboardingRecord.findUnique({
          where: { id: req.params.id },
          include: { client: true },
        }),
      );
      if (!record) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Record not found.' } });
      }
      if (record.status !== 'confirmed' || !record.confirmedAt) {
        return reply.status(400).send({
          error: { code: 'NOT_CONFIRMED', message: 'Position and salary can only be added after confirmation.' },
        });
      }

      const isHrOrAdmin = actor.roles.includes('admin') || actor.roles.includes('hr');
      if (!isHrOrAdmin && Date.now() - record.confirmedAt.getTime() > RECRUITER_POSITION_EDIT_WINDOW_MS) {
        return reply.status(403).send({
          error: { code: 'EDIT_WINDOW_CLOSED', message: 'Recruiters can edit position/salary only within 7 days of confirmation.' },
        });
      }

      const updated = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.onboardingRecord.update({
          where: { id: record.id },
          data: { position: req.body.position.trim(), monthlySalary: req.body.monthlySalary },
        }),
      );

      if (record.client.googleSheetEnabled && record.employeeCode && record.client.sheetTabName) {
        await adapters.sheets.updateRowByKey(
          record.client.companyId,
          record.client.sheetTabName,
          'Employee code',
          record.employeeCode,
          { Position: updated.position ?? '', Salary: updated.monthlySalary ?? 0 },
        );
      }

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: 'record.position_salary_updated',
        entity: 'OnboardingRecord',
        entityId: record.id,
        after: { position: updated.position, monthlySalary: updated.monthlySalary },
        ip: getClientIp(req),
      });

      return { id: updated.id, position: updated.position, monthlySalary: updated.monthlySalary };
    },
  );

  // POST /api/v1/recruiter/records/:id/voice-consent — Record 5-60s voice consent for no-phone worker (US-206, S08, Rule 10.2.21)
  typed.post(
    '/api/v1/recruiter/records/:id/voice-consent',
    {
      preHandler: [requirePermission('recruiter:add_worker')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({
          audioBase64: z.string().min(16),
          mimeType: z.string().default('audio/ogg'),
          durationSec: z.number().int().min(5, 'Recording must be at least 5 seconds.').max(60, 'Recording must be at most 60 seconds.'),
          scriptLang: z.enum(['hi', 'or', 'bn', 'en']).default('hi'),
        }),
      },
    },
    async (req, reply) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      const now = new Date();

      const record = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.onboardingRecord.findUnique({
          where: { id: req.params.id },
          include: {
            client: true,
            agency: true,
            personalDetails: { orderBy: { version: 'desc' }, take: 1 },
          },
        }),
      );
      if (!record) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Record not found.' } });
      }
      if (!['started', 'consent_pending_review'].includes(record.status)) {
        return reply.status(400).send({
          error: { code: 'INVALID_STATUS', message: `Voice consent cannot be recorded in status ${record.status}.` },
        });
      }

      const audioBuf = Buffer.from(req.body.audioBase64.replace(/^data:audio\/[a-z0-9.+-]+;base64,/i, ''), 'base64');
      if (audioBuf.length > 5 * 1024 * 1024) {
        return reply.status(400).send({ error: { code: 'FILE_TOO_LARGE', message: 'Voice consent audio must be <= 5 MB.' } });
      }

      const voiceFileKey = `voice-consent/${agencyId}/${record.id}/${uuidv7()}.ogg`;
      await adapters.storage.put(voiceFileKey, audioBuf, req.body.mimeType);

      const workerName = record.personalDetails[0]?.name ?? 'Worker';
      const scriptText =
        req.body.scriptLang === 'en'
          ? `I, ${workerName}, consent to ${record.agency.consentEntityName} collecting and sharing my onboarding details with ${record.client.name} for employment.`
          : `मैं ${workerName}, ${record.agency.consentEntityName} को ${record.client.name} में नौकरी की जॉइनिंग के लिए मेरी जानकारी लेने और साझा करने की सहमति देता/देती हूँ।`;

      const { reviewCaseId } = await withAgencyTx(prisma, agencyId, async (tx) => {
        await tx.onboardingRecord.update({
          where: { id: record.id },
          data: {
            route: 'voice_consent',
            assistedViaRecruiterPhone: true,
            status: 'consent_pending_review',
            currentStep: 'consent_pending_review',
          },
        });
        await tx.consentRecord.create({
          data: {
            id: uuidv7(),
            agencyId,
            recordId: record.id,
            type: 'voice',
            method: 'voice_recording',
            textVersion: 'v1.0',
            evidence: {
              voiceFileKey,
              durationSec: req.body.durationSec,
              scriptLang: req.body.scriptLang,
              recruiterId: actor.id,
            },
            createdBy: actor.id,
          },
        });
        const rc = await tx.reviewCase.create({
          data: {
            id: uuidv7(),
            agencyId,
            recordId: record.id,
            type: 'voice_consent',
            payload: {
              voiceFileKey,
              durationSec: req.body.durationSec,
              scriptLang: req.body.scriptLang,
              scriptText,
              recruiterName: req.auth!.userName,
            },
            createdBy: actor.id,
          },
        });
        return { reviewCaseId: rc.id };
      });

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: actor.id,
        action: 'record.voice_consent_uploaded',
        entity: 'OnboardingRecord',
        entityId: record.id,
        after: { reviewCaseId, durationSec: req.body.durationSec, assistedViaRecruiterPhone: true },
        ip: getClientIp(req),
      });

      return reply.status(201).send({
        ok: true,
        recordId: record.id,
        status: 'consent_pending_review',
        reviewCaseId,
        scriptText,
        uploadedAt: now.toISOString(),
      });
    },
  );
}
