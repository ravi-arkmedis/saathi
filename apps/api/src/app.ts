import crypto from 'node:crypto';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import type { AdapterRegistry } from '@saathi/adapters';
import { FakeEmailAdapter, FakeSmsAdapter, createAdaptersFromEnv } from '@saathi/adapters';
import { renderTemplateBody } from '@saathi/bot';
import type { InboundContent, OutboundMessage, WhatsAppChannelAdapter } from '@saathi/channels';
import { MetaCloudApiAdapter, SimulatorChannelAdapter, verifyMetaWebhookSignature } from '@saathi/channels';
import {
  decryptColumn,
  generateOtpCode,
  generateSecureToken,
  hashLookupToken,
  hashSaltedSecret,
  maskMobile,
  normaliseIndianMobile,
  requiresTotpMfa,
  uuidv7,
  verifySaltedSecret,
  verifyTotpCode,
} from '@saathi/core';
import type { Role } from '@saathi/core';
import { createRuntimePrismaClient, withPlatformTx } from '@saathi/db';
import type { PrismaClient } from '@saathi/db';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getClientIp, writeAuditLog } from './audit.js';
import {
  SESSION_ABSOLUTE_MS,
  SESSION_COOKIE_NAME,
  loadSessionContext,
  requireAuth,
  requirePermission,
} from './authMiddleware.js';
import { processInboundWhatsAppMessage } from './inboundProcessor.js';
import { registerApprovalAndRecordRoutes } from './routes/approvals.js';
import { registerChangeRequestRoutes } from './routes/changeRequests.js';
import { registerClientPortalRoutes } from './routes/clientPortal.js';
import { registerDashboardRoutes } from './routes/dashboard.js';
import { registerPayslipRoutes } from './routes/payslips.js';
import { registerPhase2Routes } from './routes/phase2.js';
import { registerPlatformRoutes } from './routes/platform.js';
import { registerQueryRoutes } from './routes/queries.js';
import { registerRecruiterRoutes } from './routes/recruiter.js';
import { registerReviewRoutes } from './routes/review.js';
import { registerSetupRoutes } from './routes/setup.js';
import { registerSigningRoutes } from './routes/signing.js';

export interface BuildAppOptions {
  prisma?: PrismaClient;
  adapters?: AdapterRegistry;
  channel?: WhatsAppChannelAdapter;
  env?: NodeJS.ProcessEnv;
  logger?: boolean;
}

const OTP_EXPIRY_MS = 5 * 60 * 1000; // 5 min (US-101)
const OTP_RESEND_COOLDOWN_MS = 30 * 1000; // 30 s (US-101)
const OTP_MAX_WRONG = 5; // 5 wrong -> lock 15 min (US-101)
const OTP_LOCK_MS = 15 * 60 * 1000;

export async function buildApp(options: BuildAppOptions = {}) {
  const env = options.env ?? process.env;
  const isProd = env.NODE_ENV === 'production';

  const prisma = options.prisma ?? createRuntimePrismaClient(env.DATABASE_APP_URL ?? env.DATABASE_URL);
  const adapters = options.adapters ?? createAdaptersFromEnv(env);
  const simulator = new SimulatorChannelAdapter();
  const channel: WhatsAppChannelAdapter =
    options.channel ?? (env.WA_PROVIDER === 'cloud_api' ? new MetaCloudApiAdapter() : simulator);

  const app = Fastify({
    logger: options.logger ?? {
      level: env.LOG_LEVEL ?? 'info',
      redact: [
        'req.headers.cookie',
        'req.headers.authorization',
        'body.code',
        'body.password',
        'body.imageBase64',
        'body.documentBase64',
      ],
    },
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(cors, {
    origin: true,
    credentials: true,
  });
  await app.register(cookie, {
    secret: env.SESSION_SECRET ?? 'dev-session-secret-change-in-production-32chars',
  });

  // Rate-limit bucket for auth endpoints (5/min/IP+mobile per SPEC 16.1)
  const authRateBuckets = new Map<string, number[]>();
  const checkAuthRateLimit = (key: string): boolean => {
    const now = Date.now();
    const recent = (authRateBuckets.get(key) ?? []).filter((ts) => now - ts < 60_000);
    if (recent.length >= 5) return false;
    recent.push(now);
    authRateBuckets.set(key, recent);
    return true;
  };

  // Attach session context on every request if cookie present
  app.addHook('preHandler', async (req) => {
    req.auth = (await loadSessionContext(prisma, req)) ?? undefined;
  });

  // -------------------------------------------------------------------------
  // Health Check
  // -------------------------------------------------------------------------
  app.get('/health', async () => {
    await prisma.$queryRaw`SELECT 1`;
    return { ok: true, service: 'saathi-api', provider: channel.providerName };
  });

  // -------------------------------------------------------------------------
  // Auth Endpoints (US-101: Mobile OTP + TOTP 2FA + Session Cookie)
  // -------------------------------------------------------------------------
  app.post(
    '/api/v1/auth/otp/request',
    {
      schema: {
        body: z.object({
          mobile: z.string().min(10).max(20),
        }),
      },
    },
    async (req, reply) => {
      const mobile = normaliseIndianMobile(req.body.mobile);
      if (!mobile) {
        return reply.status(400).send({
          error: { code: 'INVALID_MOBILE', message: 'Enter a valid 10-digit Indian mobile number.', field: 'mobile' },
        });
      }

      const ip = getClientIp(req);
      if (!checkAuthRateLimit(`${ip}:${mobile}`)) {
        return reply.status(429).send({
          error: { code: 'RATE_LIMITED', message: 'Too many OTP requests. Please wait a minute.' },
        });
      }

      const user = await prisma.user.findFirst({
        where: { mobile, status: { in: ['active', 'invited'] } },
      });

      if (!user) {
        await writeAuditLog(prisma, {
          agencyId: null,
          actorType: 'system',
          action: 'auth.otp_request_unregistered',
          entity: 'User',
          after: { mobileMasked: maskMobile(mobile) },
          ip,
        });
        return reply.status(404).send({
          error: { code: 'USER_NOT_SETUP', message: "This number isn't set up. Ask your admin." },
        });
      }

      // Check existing challenge for lock or resend cooldown
      const latest = await prisma.otpChallenge.findFirst({
        where: { purpose: 'staff_login', target: mobile, consumedAt: null },
        orderBy: { createdAt: 'desc' },
      });
      const now = Date.now();
      if (latest?.lockedUntil && latest.lockedUntil.getTime() > now) {
        return reply.status(429).send({
          error: { code: 'OTP_LOCKED', message: 'Too many wrong attempts. Try again in 15 minutes.' },
        });
      }
      if (latest && now - latest.lastSentAt.getTime() < OTP_RESEND_COOLDOWN_MS) {
        return reply.status(429).send({
          error: { code: 'OTP_COOLDOWN', message: 'Please wait 30 seconds before requesting another code.' },
        });
      }

      const code = generateOtpCode();
      const codeHash = hashSaltedSecret(code);
      await prisma.otpChallenge.create({
        data: {
          id: uuidv7(),
          agencyId: user.agencyId,
          purpose: 'staff_login',
          target: mobile,
          codeHash,
          expiresAt: new Date(now + OTP_EXPIRY_MS),
          lastSentAt: new Date(now),
        },
      });

      // Deliver via SMS + WhatsApp template (US-101)
      await adapters.sms.sendOtp(mobile, code, 'staff_login');
      const waNum = user.agencyId
        ? await prisma.whatsAppNumber.findFirst({ where: { agencyId: user.agencyId, status: 'active' } })
        : null;
      if (waNum) {
        await channel.send(
          mobile,
          {
            kind: 'template',
            name: 'staff_signin_otp',
            language: user.language,
            params: { code },
            renderedText: renderTemplateBody('staff_signin_otp', user.language, { code }),
          },
          { phoneNumberId: waNum.phoneNumberId, agencyId: user.agencyId ?? undefined },
        );
      }

      await writeAuditLog(prisma, {
        agencyId: user.agencyId,
        actorType: 'user',
        actorId: user.id,
        action: 'auth.otp_requested',
        entity: 'User',
        entityId: user.id,
        after: { mobileMasked: maskMobile(mobile) },
        ip,
      });

      return { ok: true, message: 'Code sent by SMS and WhatsApp', expiresInSeconds: 300 };
    },
  );

  app.post(
    '/api/v1/auth/otp/verify',
    {
      schema: {
        body: z.object({
          mobile: z.string().min(10).max(20),
          code: z.string().regex(/^\d{6}$/, 'OTP must be 6 digits'),
        }),
      },
    },
    async (req, reply) => {
      const mobile = normaliseIndianMobile(req.body.mobile);
      const ip = getClientIp(req);
      if (!mobile) {
        return reply.status(400).send({
          error: { code: 'INVALID_MOBILE', message: 'Invalid mobile number.' },
        });
      }

      const user = await prisma.user.findFirst({ where: { mobile, status: 'active' } });
      const challenge = await prisma.otpChallenge.findFirst({
        where: { purpose: 'staff_login', target: mobile, consumedAt: null },
        orderBy: { createdAt: 'desc' },
      });

      const now = Date.now();
      if (!user || !challenge) {
        return reply.status(401).send({
          error: { code: 'INVALID_OTP', message: 'Invalid or expired code.' },
        });
      }

      if (challenge.lockedUntil && challenge.lockedUntil.getTime() > now) {
        return reply.status(429).send({
          error: { code: 'OTP_LOCKED', message: 'Account temporarily locked for 15 minutes.' },
        });
      }

      if (challenge.expiresAt.getTime() <= now) {
        return reply.status(401).send({
          error: { code: 'OTP_EXPIRED', message: 'Code expired. Request a new code.' },
        });
      }

      const valid = verifySaltedSecret(req.body.code, challenge.codeHash);
      if (!valid) {
        const nextAttempts = challenge.attempts + 1;
        const lockedUntil = nextAttempts >= OTP_MAX_WRONG ? new Date(now + OTP_LOCK_MS) : null;
        await prisma.otpChallenge.update({
          where: { id: challenge.id },
          data: { attempts: nextAttempts, lockedUntil },
        });
        await writeAuditLog(prisma, {
          agencyId: user.agencyId,
          actorType: 'user',
          actorId: user.id,
          action: 'auth.otp_failed',
          entity: 'User',
          entityId: user.id,
          after: { attempts: nextAttempts, locked: Boolean(lockedUntil) },
          ip,
        });
        return reply.status(lockedUntil ? 429 : 401).send({
          error: {
            code: lockedUntil ? 'OTP_LOCKED' : 'INVALID_OTP',
            message: lockedUntil
              ? 'Too many wrong attempts. Locked for 15 minutes.'
              : 'Incorrect code. Please try again.',
          },
        });
      }

      await prisma.otpChallenge.update({
        where: { id: challenge.id },
        data: { consumedAt: new Date(now) },
      });

      const roles = user.roles as Role[];
      const mfaRequired = requiresTotpMfa(roles);
      const rawSessionToken = generateSecureToken(32);

      await prisma.session.create({
        data: {
          id: uuidv7(),
          userId: user.id,
          agencyId: user.agencyId,
          tokenHash: hashLookupToken(rawSessionToken),
          mfaVerified: !mfaRequired,
          lastActiveAt: new Date(now),
          expiresAt: new Date(now + SESSION_ABSOLUTE_MS),
          ip,
          userAgent: req.headers['user-agent']?.slice(0, 255),
        },
      });

      reply.setCookie(SESSION_COOKIE_NAME, rawSessionToken, {
        httpOnly: true,
        secure: isProd,
        sameSite: 'lax',
        path: '/',
        maxAge: SESSION_ABSOLUTE_MS / 1000,
      });

      await writeAuditLog(prisma, {
        agencyId: user.agencyId,
        actorType: roles.includes('platform_admin') ? 'platform_admin' : 'user',
        actorId: user.id,
        action: 'auth.otp_verified',
        entity: 'User',
        entityId: user.id,
        after: { mfaRequired },
        ip,
      });

      return {
        ok: true,
        mfaRequired,
        user: {
          id: user.id,
          name: user.name,
          agencyId: user.agencyId,
          roles,
          clientId: user.clientId,
          language: user.language,
        },
      };
    },
  );

  app.post(
    '/api/v1/auth/totp/verify',
    {
      preHandler: [requireAuth({ allowPendingMfa: true })],
      schema: {
        body: z.object({
          code: z.string().regex(/^\d{6}$/, 'TOTP code must be 6 digits'),
        }),
      },
    },
    async (req, reply) => {
      const auth = req.auth!;
      const ip = getClientIp(req);
      const user = await prisma.user.findUnique({ where: { id: auth.actor.id } });
      if (!user || !user.totpSecret) {
        return reply.status(400).send({
          error: { code: 'TOTP_NOT_CONFIGURED', message: 'TOTP 2FA is not set up for this user.' },
        });
      }

      const secret = decryptColumn(user.totpSecret);
      const ok = verifyTotpCode(req.body.code, secret);
      if (!ok) {
        await writeAuditLog(prisma, {
          agencyId: user.agencyId,
          actorType: 'user',
          actorId: user.id,
          action: 'auth.totp_failed',
          entity: 'User',
          entityId: user.id,
          ip,
        });
        return reply.status(401).send({
          error: { code: 'INVALID_TOTP', message: 'Invalid authenticator code.' },
        });
      }

      await prisma.session.update({
        where: { id: auth.sessionId },
        data: { mfaVerified: true },
      });

      await writeAuditLog(prisma, {
        agencyId: user.agencyId,
        actorType: auth.actor.roles.includes('platform_admin') ? 'platform_admin' : 'user',
        actorId: user.id,
        action: 'auth.totp_verified',
        entity: 'User',
        entityId: user.id,
        ip,
      });

      return { ok: true, mfaVerified: true };
    },
  );

  app.post('/api/v1/auth/logout', { preHandler: [requireAuth({ allowPendingMfa: true })] }, async (req, reply) => {
    const auth = req.auth!;
    await prisma.session.update({
      where: { id: auth.sessionId },
      data: { revokedAt: new Date() },
    });
    reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    await writeAuditLog(prisma, {
      agencyId: auth.actor.agencyId,
      actorType: auth.actor.roles.includes('platform_admin') ? 'platform_admin' : 'user',
      actorId: auth.actor.id,
      action: 'auth.logout',
      entity: 'Session',
      entityId: auth.sessionId,
      ip: getClientIp(req),
    });
    return { ok: true };
  });

  app.get('/api/v1/me', { preHandler: [requireAuth({ allowPendingMfa: true })] }, async (req) => {
    const auth = req.auth!;
    return {
      user: {
        id: auth.actor.id,
        name: auth.userName,
        mobileMasked: maskMobile(auth.mobile),
        agencyId: auth.actor.agencyId,
        roles: auth.actor.roles,
        clientId: auth.actor.clientId,
        clientScope: auth.actor.clientScope,
        managesTeam: auth.actor.managesTeam,
        language: auth.language,
      },
      mfaRequired: auth.mfaRequired,
      mfaVerified: auth.mfaVerified,
    };
  });

  // -------------------------------------------------------------------------
  // Audit Log Endpoint (US-705, Admin-only, agency-scoped)
  // -------------------------------------------------------------------------
  app.get(
    '/api/v1/audit',
    {
      preHandler: [requirePermission('audit:view')],
      schema: {
        querystring: z.object({
          entity: z.string().optional(),
          action: z.string().optional(),
          limit: z.coerce.number().int().min(1).max(100).default(50),
        }),
      },
    },
    async (req) => {
      const agencyId = req.auth!.actor.agencyId!;
      const rows = await prisma.auditLog.findMany({
        where: {
          agencyId,
          ...(req.query.entity ? { entity: req.query.entity } : {}),
          ...(req.query.action ? { action: req.query.action } : {}),
        },
        orderBy: { at: 'desc' },
        take: req.query.limit,
      });

      return {
        items: rows.map((r) => ({
          id: r.id.toString(),
          actorType: r.actorType,
          actorId: r.actorId,
          action: r.action,
          entity: r.entity,
          entityId: r.entityId,
          before: r.before,
          after: r.after,
          ip: r.ip,
          at: r.at.toISOString(),
        })),
      };
    },
  );

  // -------------------------------------------------------------------------
  // Platform Health (US-707, platform_admin only)
  // -------------------------------------------------------------------------
  app.get(
    '/api/v1/platform/health',
    { preHandler: [requirePermission('platform:manage')] },
    async () => {
      const recentCalls = await prisma.integrationCall.findMany({
        orderBy: { at: 'desc' },
        take: 100,
      });
      const agencies = await withPlatformTx(prisma, (tx) => tx.agency.findMany());
      return {
        ok: true,
        agencyCount: agencies.length,
        recentIntegrationCalls: recentCalls,
      };
    },
  );

  // -------------------------------------------------------------------------
  // Milestones 2–7 Business Routes
  // -------------------------------------------------------------------------
  registerSetupRoutes(app, prisma);
  registerRecruiterRoutes(app, prisma, channel, adapters);
  registerReviewRoutes(app, prisma, channel, adapters);
  registerApprovalAndRecordRoutes(app, prisma, channel);
  registerSigningRoutes(app, prisma, adapters, channel);
  registerClientPortalRoutes(app, prisma, adapters, channel);
  registerDashboardRoutes(app, prisma);
  registerChangeRequestRoutes(app, prisma, adapters, channel);
  registerQueryRoutes(app, prisma, channel);
  registerPayslipRoutes(app, prisma, adapters, channel);
  registerPlatformRoutes(app, prisma);
  registerPhase2Routes(app, prisma, channel);

  // -------------------------------------------------------------------------
  // WhatsApp Cloud API Webhook (SPEC Section 7.1)
  // -------------------------------------------------------------------------
  app.get(
    '/api/v1/webhooks/whatsapp',
    {
      schema: {
        querystring: z.object({
          'hub.mode': z.string().optional(),
          'hub.verify_token': z.string().optional(),
          'hub.challenge': z.string().optional(),
        }),
      },
    },
    async (req, reply) => {
      const verifyToken = env.WA_VERIFY_TOKEN ?? 'dev-wa-verify-token';
      if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === verifyToken) {
        return reply.type('text/plain').send(req.query['hub.challenge'] ?? '');
      }
      return reply.status(403).send({ error: { code: 'FORBIDDEN', message: 'Invalid verify token' } });
    },
  );

  app.post('/api/v1/webhooks/whatsapp', async (req, reply) => {
    const appSecret = env.WA_APP_SECRET ?? 'dev-wa-app-secret';
    const sig = req.headers['x-hub-signature-256'] as string | undefined;
    const rawBuf = Buffer.from(JSON.stringify(req.body ?? {}));

    if (isProd && !verifyMetaWebhookSignature(rawBuf, sig, appSecret)) {
      return reply.status(401).send({ error: { code: 'INVALID_SIGNATURE', message: 'Invalid webhook signature' } });
    }

    const parser = new MetaCloudApiAdapter();
    const messages = parser.parseWebhook(req.body);
    for (const m of messages) {
      await processInboundWhatsAppMessage(m, { prisma, channel, adapters, uidaiCertPem: env.UIDAI_CERT_PEM });
    }
    return { ok: true, processed: messages.length };
  });

  // -------------------------------------------------------------------------
  // Dev/Staging WhatsApp Simulator & Dev Mailbox (SPEC 12.9 — disabled in prod)
  // -------------------------------------------------------------------------
  if (!isProd) {
    app.get('/api/v1/dev/simulator/numbers', async () => {
      const numbers = await prisma.whatsAppNumber.findMany({
        include: { agency: { select: { id: true, name: true } } },
      });
      return {
        numbers: numbers.map((n) => ({
          id: n.id,
          phoneNumberId: n.phoneNumberId,
          displayNumber: n.displayNumber,
          displayName: n.displayName,
          agencyId: n.agencyId,
          agencyName: n.agency?.name ?? 'Shared Saathi',
        })),
        clockIso: simulator.now().toISOString(),
      };
    });

    app.get(
      '/api/v1/dev/simulator/threads',
      {
        schema: {
          querystring: z.object({
            phoneNumberId: z.string().default('sim_phone_om_001'),
            phone: z.string().optional(),
          }),
        },
      },
      async (req) => {
        const phones = simulator.listPhones(req.query.phoneNumberId);
        const messages = req.query.phone
          ? simulator.getThread(req.query.phoneNumberId, req.query.phone)
          : [];
        return { phones, messages, clockIso: simulator.now().toISOString() };
      },
    );

    app.post(
      '/api/v1/dev/simulator/inbound',
      {
        schema: {
          body: z.object({
            phoneNumberId: z.string().default('sim_phone_om_001'),
            fromPhone: z.string().min(10),
            kind: z.enum(['text', 'button_reply', 'list_reply', 'image', 'document', 'audio']),
            text: z.string().optional(),
            id: z.string().optional(),
            title: z.string().optional(),
            mimeType: z.string().optional(),
            filename: z.string().optional(),
            base64Data: z.string().optional(),
          }),
        },
      },
      async (req, reply) => {
        const fromPhone = normaliseIndianMobile(req.body.fromPhone) ?? req.body.fromPhone;
        let content: InboundContent;
        const mediaId = `sim_media_${crypto.randomUUID()}`;
        const buf = req.body.base64Data ? Buffer.from(req.body.base64Data, 'base64') : undefined;

        switch (req.body.kind) {
          case 'text':
            content = { kind: 'text', text: req.body.text ?? '' };
            break;
          case 'button_reply':
            content = { kind: 'button_reply', id: req.body.id ?? '', title: req.body.title ?? '' };
            break;
          case 'list_reply':
            content = { kind: 'list_reply', id: req.body.id ?? '', title: req.body.title ?? '' };
            break;
          case 'image':
            content = {
              kind: 'image',
              mediaId,
              mimeType: req.body.mimeType ?? 'image/png',
              caption: req.body.filename ?? req.body.text,
              inlineBuffer: buf,
            };
            break;
          case 'document':
            content = {
              kind: 'document',
              mediaId,
              mimeType: req.body.mimeType ?? 'application/pdf',
              filename: req.body.filename ?? 'upload.pdf',
              inlineBuffer: buf,
            };
            break;
          case 'audio':
            content = {
              kind: 'audio',
              mediaId,
              mimeType: req.body.mimeType ?? 'audio/ogg',
              inlineBuffer: buf,
            };
            break;
        }

        const normalized = {
          waMessageId: `sim_in_${crypto.randomUUID()}`,
          phoneNumberId: req.body.phoneNumberId,
          fromPhone,
          timestamp: simulator.now(),
          content,
        };

        // Record inbound in simulator history & stream SSE
        simulator.recordInbound(normalized);

        const result = await processInboundWhatsAppMessage(normalized, {
          prisma,
          channel: simulator,
          adapters,
          uidaiCertPem: env.UIDAI_CERT_PEM,
        });

        return reply.send({
          ok: true,
          ...result,
          thread: simulator.getThread(req.body.phoneNumberId, fromPhone),
        });
      },
    );

    app.post(
      '/api/v1/dev/simulator/clock',
      {
        schema: {
          body: z.object({
            advanceHours: z.number().min(-720).max(720).optional(),
            reset: z.boolean().optional(),
            phoneNumberId: z.string().default('sim_phone_om_001'),
            phone: z.string().optional(),
          }),
        },
      },
      async (req) => {
        if (req.body.reset) {
          simulator.resetClock();
        } else if (req.body.advanceHours) {
          simulator.advanceClockHours(req.body.advanceHours);
          // Emit reminder template if worker phone is active & jump >= 4h (SPEC 12.6 & 12.9)
          if (req.body.phone && req.body.advanceHours >= 4) {
            const label =
              req.body.advanceHours >= 72
                ? '72h — marked Not Replying (आधार फ़ोटो)'
                : `${req.body.advanceHours}h reminder (आधार फ़ोटो)`;
            await simulator.send(
              req.body.phone,
              {
                kind: 'template',
                name: 'resume_reminder',
                language: 'hi',
                params: { name: 'सुनील', pending_item: label },
                renderedText: renderTemplateBody('resume_reminder', 'hi', {
                  name: 'सुनील',
                  pending_item: label,
                }),
              },
              { phoneNumberId: req.body.phoneNumberId },
            );
          }
        }
        return { ok: true, clockIso: simulator.now().toISOString() };
      },
    );

    app.post(
      '/api/v1/dev/simulator/trigger-alert',
      {
        schema: {
          body: z.object({
            phoneNumberId: z.string().default('sim_phone_om_001'),
            recruiterPhone: z.string().default('+919000000009'),
            kind: z.enum(['recruiter_pending', 'manager_rollup']).default('recruiter_pending'),
          }),
        },
      },
      async (req) => {
        const msg: OutboundMessage =
          req.body.kind === 'recruiter_pending'
            ? {
                kind: 'template' as const,
                name: 'recruiter_pending',
                language: 'hi' as const,
                params: {
                  recruiter: 'मनोज शर्मा',
                  count: '3',
                  list: '1. गोपाल दास · PAN बाकी · 6 दिन ⚠️\n2. राकेश पासवान · आधार जांच · 2 दिन\n3. इमरान शेख · बैंक विवरण · 1 दिन',
                },
                renderedText: renderTemplateBody('recruiter_pending', 'hi', {
                  recruiter: 'मनोज शर्मा',
                  count: '3',
                  list: '1. गोपाल दास · PAN बाकी · 6 दिन ⚠️\n2. राकेश पासवान · आधार जांच · 2 दिन\n3. इमरान शेख · बैंक विवरण · 1 दिन',
                }),
              }
            : {
                kind: 'template' as const,
                name: 'manager_rollup',
                language: 'hi' as const,
                params: {
                  manager: 'प्रिया नायर',
                  lines: '• मनोज शर्मा: 3 पेंडिंग (1 ⚠️)\n• समीर खान: 2 पेंडिंग (0 ⚠️)',
                  totals: '5 पेंडिंग · आज 2 कन्फ़र्म',
                },
                renderedText: renderTemplateBody('manager_rollup', 'hi', {
                  manager: 'प्रिया नायर',
                  lines: '• मनोज शर्मा: 3 पेंडिंग (1 ⚠️)\n• समीर खान: 2 पेंडिंग (0 ⚠️)',
                  totals: '5 पेंडिंग · आज 2 कन्फ़र्म',
                }),
              };

        await simulator.send(req.body.recruiterPhone, msg, {
          phoneNumberId: req.body.phoneNumberId,
        });
        return { ok: true };
      },
    );

    app.get('/api/v1/dev/simulator/stream', async (req, reply) => {
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': req.headers.origin ?? '*',
        'Access-Control-Allow-Credentials': 'true',
      });
      reply.raw.write(`event: connected\ndata: ${JSON.stringify({ clockIso: simulator.now().toISOString() })}\n\n`);

      const unsub = simulator.subscribe((ev) => {
        reply.raw.write(`event: message\ndata: ${JSON.stringify(ev)}\n\n`);
      });

      const heartbeat = setInterval(() => {
        reply.raw.write(': keepalive\n\n');
      }, 20_000);

      req.raw.on('close', () => {
        clearInterval(heartbeat);
        unsub();
      });

      return reply;
    });

    app.get('/api/v1/dev/mailbox', async () => {
      const emails = adapters.email instanceof FakeEmailAdapter ? adapters.email.sent : [];
      const sms = adapters.sms instanceof FakeSmsAdapter ? adapters.sms.sent : [];
      return {
        items: [...sms, ...emails].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
      };
    });
  }

  return { app, prisma, adapters, simulator };
}
