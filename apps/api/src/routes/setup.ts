import {
  assertDistinctApprovers,
  generateSecureToken,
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
import { generateRecruiterPosterPdf } from '../services/pdf.js';

const DocTypeSchema = z.enum([
  'aadhaar',
  'pan',
  'marksheet_10',
  'marksheet_12',
  'bank',
  'photo',
  'driving_licence',
]);

const ConsentMethodSchema = z.enum(['otp', 'drawn_signature', 'aadhaar_esign']);
const RoleSchema = z.enum(['admin', 'hr', 'approver', 'payroll', 'recruiter', 'client_hr']);

export function registerSetupRoutes(app: FastifyInstance, prisma: PrismaClient) {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // -------------------------------------------------------------------------
  // Companies (US-102)
  // -------------------------------------------------------------------------
  typed.get('/api/v1/companies', { preHandler: [requirePermission('setup:manage_clients')] }, async (req) => {
    const agencyId = req.auth!.actor.agencyId!;
    const companies = await withAgencyTx(prisma, agencyId, (tx) =>
      tx.company.findMany({
        include: { _count: { select: { clients: true } } },
        orderBy: { name: 'asc' },
      }),
    );
    return {
      items: companies.map((c) => ({
        id: c.id,
        name: c.name,
        status: c.status,
        clientCount: c._count.clients,
      })),
    };
  });

  typed.post(
    '/api/v1/companies',
    {
      preHandler: [requirePermission('setup:manage_clients')],
      schema: { body: z.object({ name: z.string().min(2).max(120) }) },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const company = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.company.create({
          data: { id: uuidv7(), agencyId, name: req.body.name.trim(), createdBy: req.auth!.actor.id },
        }),
      );
      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: req.auth!.actor.id,
        action: 'company.created',
        entity: 'Company',
        entityId: company.id,
        after: { name: company.name },
        ip: getClientIp(req),
      });
      return reply.status(201).send(company);
    },
  );

  typed.patch(
    '/api/v1/companies/:id',
    {
      preHandler: [requirePermission('setup:manage_clients')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({
          name: z.string().min(2).max(120).optional(),
          status: z.enum(['active', 'inactive']).optional(),
        }),
      },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const updated = await withAgencyTx(prisma, agencyId, async (tx) => {
        const existing = await tx.company.findUnique({ where: { id: req.params.id } });
        if (!existing) return null;
        return tx.company.update({ where: { id: existing.id }, data: req.body });
      });
      if (!updated) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Company not found.' } });
      }
      return updated;
    },
  );

  // -------------------------------------------------------------------------
  // Clients & Control Panel (US-102, US-103, US-104, US-105)
  // -------------------------------------------------------------------------
  typed.get(
    '/api/v1/clients',
    {
      preHandler: [requirePermission('records:view_in_progress')],
      schema: {
        querystring: z.object({
          companyId: z.string().optional(),
          q: z.string().optional(),
          limit: z.coerce.number().int().min(1).max(100).default(50),
        }),
      },
    },
    async (req) => {
      const actor = req.auth!.actor;
      const agencyId = actor.agencyId!;
      const startOfMonth = new Date();
      startOfMonth.setDate(1);
      startOfMonth.setHours(0, 0, 0, 0);

      const clients = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.client.findMany({
          where: {
            ...(req.query.companyId ? { companyId: req.query.companyId } : {}),
            ...(actor.clientId ? { id: actor.clientId } : {}),
            ...(actor.clientScope.length > 0 && !actor.roles.includes('admin') && !actor.roles.includes('hr') && !actor.roles.includes('payroll')
              ? { id: { in: actor.clientScope } }
              : {}),
            ...(req.query.q
              ? {
                  OR: [
                    { name: { contains: req.query.q, mode: 'insensitive' } },
                    { codePrefix: { contains: req.query.q, mode: 'insensitive' } },
                    { location: { contains: req.query.q, mode: 'insensitive' } },
                  ],
                }
              : {}),
          },
          include: {
            company: { select: { id: true, name: true } },
            documentRules: { where: { required: true }, orderBy: { order: 'asc' } },
            formRules: { include: { formTemplate: true }, orderBy: { order: 'asc' } },
            recruiterClients: { where: { active: true } },
            records: {
              where: { status: 'confirmed', confirmedAt: { gte: startOfMonth } },
              select: { id: true },
            },
          },
          orderBy: { codePrefix: 'asc' },
          take: req.query.limit,
        }),
      );

      return {
        items: clients.map((cl) => ({
          id: cl.id,
          companyId: cl.companyId,
          companyName: cl.company.name,
          name: cl.name,
          location: cl.location,
          codePrefix: cl.codePrefix,
          nextCodeNumber: cl.nextCodeNumber,
          codePrefixLocked: cl.codePrefixLocked,
          payslipDay: cl.payslipDay,
          monthEndDay: cl.monthEndDay,
          clientHrEmails: cl.clientHrEmails,
          payrollHeadUserId: cl.payrollHeadUserId,
          approverStep1UserId: cl.approverStep1UserId,
          approverStep2UserId: cl.approverStep2UserId,
          googleSheetEnabled: cl.googleSheetEnabled,
          salaryStructureEnabled: cl.salaryStructureEnabled,
          reportingInfo: cl.reportingInfo,
          status: cl.status,
          documentsAsked: cl.documentRules.map((d) => d.docType),
          formMethods: cl.formRules.map((f) => ({
            formTemplateId: f.formTemplateId,
            formName: f.formTemplate.name,
            consentMethod: f.consentMethod,
            order: f.order,
          })),
          recruiterCount: cl.recruiterClients.length,
          joinedThisMonth: cl.records.length,
        })),
      };
    },
  );

  typed.get(
    '/api/v1/clients/:id',
    {
      preHandler: [requirePermission('setup:manage_clients')],
      schema: { params: z.object({ id: z.string() }) },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const client = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.client.findUnique({
          where: { id: req.params.id },
          include: {
            company: true,
            documentRules: { orderBy: { order: 'asc' } },
            formRules: { include: { formTemplate: true }, orderBy: { order: 'asc' } },
            recruiterClients: { include: { recruiter: { select: { id: true, name: true, mobile: true } } } },
          },
        }),
      );
      if (!client) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Client not found.' } });
      }
      const clientHrUsers = await prisma.user.findMany({
        where: { agencyId, clientId: client.id, roles: { has: 'client_hr' } },
        select: { id: true, name: true, mobile: true, email: true, status: true },
      });
      return {
        ...client,
        clientHrUsers: clientHrUsers.map((u) => ({ ...u, mobileMasked: maskMobile(u.mobile) })),
      };
    },
  );

  typed.post(
    '/api/v1/clients',
    {
      preHandler: [requirePermission('setup:manage_clients')],
      schema: {
        body: z.object({
          companyId: z.string(),
          name: z.string().min(2).max(120),
          location: z.string().min(2).max(120),
          codePrefix: z.string().regex(/^[A-Z0-9]{2,10}$/, 'Code prefix must be 2-10 uppercase alphanumeric chars'),
          nextCodeNumber: z.number().int().min(1).default(1),
          payslipDay: z.number().int().min(1).max(28),
          monthEndDay: z.number().int().min(1).max(31).default(31),
          clientHrEmails: z.array(z.string().email()).min(1).max(5),
          payrollHeadUserId: z.string(),
          approverStep1UserId: z.string(),
          approverStep2UserId: z.string(),
          googleSheetEnabled: z.boolean().default(false),
          salaryStructureEnabled: z.boolean().default(false),
          reportingInfo: z.record(z.unknown()).default({}),
        }),
      },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      try {
        assertDistinctApprovers(req.body.approverStep1UserId, req.body.approverStep2UserId);
      } catch (err) {
        return reply.status(400).send({
          error: { code: 'SAME_APPROVER', message: (err as Error).message, field: 'approverStep2UserId' },
        });
      }

      const created = await withAgencyTx(prisma, agencyId, async (tx) => {
        const client = await tx.client.create({
          data: {
            id: uuidv7(),
            agencyId,
            companyId: req.body.companyId,
            name: req.body.name.trim(),
            location: req.body.location.trim(),
            codePrefix: req.body.codePrefix.toUpperCase(),
            nextCodeNumber: req.body.nextCodeNumber,
            payslipDay: req.body.payslipDay,
            monthEndDay: req.body.monthEndDay,
            clientHrEmails: req.body.clientHrEmails,
            payrollHeadUserId: req.body.payrollHeadUserId,
            approverStep1UserId: req.body.approverStep1UserId,
            approverStep2UserId: req.body.approverStep2UserId,
            googleSheetEnabled: req.body.googleSheetEnabled,
            salaryStructureEnabled: req.body.salaryStructureEnabled,
            reportingInfo: req.body.reportingInfo as object,
            sheetTabName: `${req.body.codePrefix.toUpperCase()} ${req.body.name.trim()}`,
            createdBy: req.auth!.actor.id,
          },
        });

        // Default required documents: Aadhaar (#1) + Bank (#2) per US-103
        await tx.clientDocumentRule.createMany({
          data: [
            { id: uuidv7(), agencyId, clientId: client.id, docType: 'aadhaar', required: true, order: 1 },
            { id: uuidv7(), agencyId, clientId: client.id, docType: 'bank', required: true, order: 2 },
          ],
        });
        return client;
      });

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: req.auth!.actor.id,
        action: 'client.created',
        entity: 'Client',
        entityId: created.id,
        after: { name: created.name, codePrefix: created.codePrefix },
        ip: getClientIp(req),
      });

      return reply.status(201).send(created);
    },
  );

  typed.patch(
    '/api/v1/clients/:id',
    {
      preHandler: [requirePermission('setup:manage_clients')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({
          name: z.string().min(2).max(120).optional(),
          location: z.string().min(2).max(120).optional(),
          codePrefix: z.string().regex(/^[A-Z0-9]{2,10}$/).optional(),
          nextCodeNumber: z.number().int().min(1).optional(),
          payslipDay: z.number().int().min(1).max(28).optional(),
          monthEndDay: z.number().int().min(1).max(31).optional(),
          clientHrEmails: z.array(z.string().email()).min(1).max(5).optional(),
          payrollHeadUserId: z.string().optional(),
          approverStep1UserId: z.string().optional(),
          approverStep2UserId: z.string().optional(),
          googleSheetEnabled: z.boolean().optional(),
          salaryStructureEnabled: z.boolean().optional(),
          reportingInfo: z.record(z.unknown()).optional(),
          status: z.enum(['active', 'inactive']).optional(),
        }),
      },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const existing = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.client.findUnique({ where: { id: req.params.id } }),
      );
      if (!existing) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Client not found.' } });
      }

      // US-102 / US-105: codePrefix is immutable after first employee code is issued
      if (
        existing.codePrefixLocked &&
        ((req.body.codePrefix && req.body.codePrefix !== existing.codePrefix) ||
          (req.body.nextCodeNumber !== undefined && req.body.nextCodeNumber !== existing.nextCodeNumber))
      ) {
        return reply.status(400).send({
          error: {
            code: 'CODE_SERIES_LOCKED',
            message: 'Employee code prefix and sequence cannot be modified after first code issue.',
            field: 'codePrefix',
          },
        });
      }

      const step1 = req.body.approverStep1UserId ?? existing.approverStep1UserId;
      const step2 = req.body.approverStep2UserId ?? existing.approverStep2UserId;
      try {
        assertDistinctApprovers(step1, step2);
      } catch (err) {
        return reply.status(400).send({
          error: { code: 'SAME_APPROVER', message: (err as Error).message, field: 'approverStep2UserId' },
        });
      }

      const updated = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.client.update({
          where: { id: existing.id },
          data: {
            ...req.body,
            ...(req.body.reportingInfo ? { reportingInfo: req.body.reportingInfo as object } : {}),
          },
        }),
      );

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: req.auth!.actor.id,
        action: 'client.updated',
        entity: 'Client',
        entityId: updated.id,
        before: { payslipDay: existing.payslipDay, status: existing.status },
        after: { payslipDay: updated.payslipDay, status: updated.status },
        ip: getClientIp(req),
      });

      return updated;
    },
  );

  // PUT /clients/:id/document-rules (US-103: 2-4 required, Aadhaar & bank locked on, Aadhaar always first)
  typed.put(
    '/api/v1/clients/:id/document-rules',
    {
      preHandler: [requirePermission('setup:manage_clients')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({
          rules: z.array(
            z.object({
              docType: DocTypeSchema,
              required: z.boolean(),
              order: z.number().int().min(1).max(7),
            }),
          ),
        }),
      },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const requiredRules = req.body.rules.filter((r) => r.required).sort((a, b) => a.order - b.order);

      if (requiredRules.length < 2 || requiredRules.length > 4) {
        return reply.status(400).send({
          error: { code: 'INVALID_DOC_COUNT', message: 'Pick between 2 and 4 required documents.' },
        });
      }
      const aadhaarRule = requiredRules.find((r) => r.docType === 'aadhaar');
      const bankRule = requiredRules.find((r) => r.docType === 'bank');
      if (!aadhaarRule || !bankRule) {
        return reply.status(400).send({
          error: { code: 'LOCKED_DOCS_REQUIRED', message: 'Aadhaar and Bank details are always required.' },
        });
      }
      if (requiredRules[0]?.docType !== 'aadhaar') {
        return reply.status(400).send({
          error: { code: 'AADHAAR_MUST_BE_FIRST', message: 'Aadhaar must always be first in document order.' },
        });
      }

      const saved = await withAgencyTx(prisma, agencyId, async (tx) => {
        await tx.clientDocumentRule.deleteMany({ where: { clientId: req.params.id } });
        await tx.clientDocumentRule.createMany({
          data: req.body.rules.map((r) => ({
            id: uuidv7(),
            agencyId,
            clientId: req.params.id,
            docType: r.docType,
            required: r.required,
            order: r.order,
            extraQuestions:
              r.docType === 'marksheet_10' || r.docType === 'marksheet_12'
                ? { askYearAndPercent: true }
                : undefined,
          })),
        });
        return tx.clientDocumentRule.findMany({
          where: { clientId: req.params.id },
          orderBy: { order: 'asc' },
        });
      });

      return { items: saved };
    },
  );

  // PUT /clients/:id/form-rules (US-104)
  typed.put(
    '/api/v1/clients/:id/form-rules',
    {
      preHandler: [requirePermission('setup:manage_clients')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({
          rules: z.array(
            z.object({
              formTemplateId: z.string(),
              consentMethod: ConsentMethodSchema,
              order: z.number().int().min(1),
            }),
          ),
        }),
      },
    },
    async (req) => {
      const agencyId = req.auth!.actor.agencyId!;
      const saved = await withAgencyTx(prisma, agencyId, async (tx) => {
        await tx.clientFormRule.deleteMany({ where: { clientId: req.params.id } });
        await tx.clientFormRule.createMany({
          data: req.body.rules.map((r) => ({
            id: uuidv7(),
            agencyId,
            clientId: req.params.id,
            formTemplateId: r.formTemplateId,
            consentMethod: r.consentMethod,
            order: r.order,
          })),
        });
        return tx.clientFormRule.findMany({
          where: { clientId: req.params.id },
          include: { formTemplate: true },
          orderBy: { order: 'asc' },
        });
      });
      return { items: saved };
    },
  );

  // Form templates list
  typed.get('/api/v1/form-templates', { preHandler: [requirePermission('setup:manage_clients')] }, async (req) => {
    const agencyId = req.auth!.actor.agencyId!;
    const items = await withAgencyTx(prisma, agencyId, (tx) =>
      tx.formTemplate.findMany({ where: { active: true }, orderBy: { name: 'asc' } }),
    );
    return { items };
  });

  // -------------------------------------------------------------------------
  // Users & Roles (US-108 + Client HR invites)
  // -------------------------------------------------------------------------
  typed.get('/api/v1/users', { preHandler: [requirePermission('setup:manage_users')] }, async (req) => {
    const agencyId = req.auth!.actor.agencyId!;
    const users = await prisma.user.findMany({
      where: { agencyId },
      orderBy: { name: 'asc' },
    });
    return {
      items: users.map((u) => ({
        id: u.id,
        name: u.name,
        mobileMasked: maskMobile(u.mobile),
        email: u.email,
        roles: u.roles,
        clientScope: u.clientScope,
        clientId: u.clientId,
        managesTeam: u.managesTeam,
        managerId: u.managerId,
        mfaEnabled: u.mfaEnabled,
        status: u.status,
      })),
    };
  });

  typed.post(
    '/api/v1/users',
    {
      preHandler: [requirePermission('setup:manage_users')],
      schema: {
        body: z.object({
          name: z.string().min(2).max(120),
          mobile: z.string().min(10).max(20),
          email: z.string().email().optional(),
          roles: z.array(RoleSchema).min(1),
          clientScope: z.array(z.string()).default([]),
          clientId: z.string().nullable().optional(),
          managesTeam: z.boolean().default(false),
          managerId: z.string().nullable().optional(),
        }),
      },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const mobile = normaliseIndianMobile(req.body.mobile);
      if (!mobile) {
        return reply.status(400).send({ error: { code: 'INVALID_MOBILE', message: 'Invalid Indian mobile number.' } });
      }
      if (req.body.roles.includes('client_hr') && !req.body.clientId) {
        return reply.status(400).send({
          error: { code: 'CLIENT_REQUIRED', message: 'Client HR user must be tied to exactly one client.' },
        });
      }

      const user = await prisma.user.create({
        data: {
          id: uuidv7(),
          agencyId,
          name: req.body.name.trim(),
          mobile,
          email: req.body.email ?? null,
          roles: req.body.roles,
          clientScope: req.body.clientId ? [req.body.clientId] : req.body.clientScope,
          clientId: req.body.clientId ?? null,
          managesTeam: req.body.managesTeam,
          managerId: req.body.managerId ?? null,
          status: 'active',
          createdBy: req.auth!.actor.id,
        },
      });

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: req.auth!.actor.id,
        action: 'user.created',
        entity: 'User',
        entityId: user.id,
        after: { roles: user.roles, clientId: user.clientId },
        ip: getClientIp(req),
      });

      return reply.status(201).send({
        id: user.id,
        name: user.name,
        mobileMasked: maskMobile(user.mobile),
        roles: user.roles,
        clientId: user.clientId,
        status: user.status,
      });
    },
  );

  typed.patch(
    '/api/v1/users/:id',
    {
      preHandler: [requirePermission('setup:manage_users')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({
          name: z.string().min(2).max(120).optional(),
          roles: z.array(RoleSchema).min(1).optional(),
          clientScope: z.array(z.string()).optional(),
          managesTeam: z.boolean().optional(),
          managerId: z.string().nullable().optional(),
          status: z.enum(['active', 'invited', 'inactive']).optional(),
        }),
      },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const existing = await prisma.user.findFirst({ where: { id: req.params.id, agencyId } });
      if (!existing) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'User not found.' } });
      }
      const updated = await prisma.user.update({ where: { id: existing.id }, data: req.body });

      // US-106: Deactivating a recruiter reassigns their open records to their manager
      if (req.body.status === 'inactive' && existing.roles.includes('recruiter') && existing.managerId) {
        await withAgencyTx(prisma, agencyId, (tx) =>
          tx.onboardingRecord.updateMany({
            where: {
              recruiterId: existing.id,
              status: { notIn: ['confirmed', 'closed'] },
            },
            data: { recruiterId: existing.managerId },
          }),
        );
      }

      await writeAuditLog(prisma, {
        agencyId,
        actorType: 'user',
        actorId: req.auth!.actor.id,
        action: 'user.updated',
        entity: 'User',
        entityId: updated.id,
        before: { roles: existing.roles, status: existing.status },
        after: { roles: updated.roles, status: updated.status },
        ip: getClientIp(req),
      });

      return { id: updated.id, name: updated.name, roles: updated.roles, status: updated.status };
    },
  );

  // -------------------------------------------------------------------------
  // Recruiters & QR Codes (US-106, US-107, S04)
  // -------------------------------------------------------------------------
  typed.get('/api/v1/recruiters', { preHandler: [requirePermission('setup:manage_users')] }, async (req) => {
    const agencyId = req.auth!.actor.agencyId!;
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    const recruiters = await prisma.user.findMany({
      where: { agencyId, roles: { has: 'recruiter' } },
      orderBy: { name: 'asc' },
    });
    const managerMap = new Map(recruiters.map((u) => [u.id, u.name]));

    const details = await withAgencyTx(prisma, agencyId, async (tx) => {
      const rcs = await tx.recruiterClient.findMany({
        where: { active: true },
        include: { client: { select: { id: true, name: true, codePrefix: true } } },
      });
      const records = await tx.onboardingRecord.findMany({
        select: { recruiterId: true, status: true, confirmedAt: true },
      });
      return { rcs, records };
    });

    return {
      items: recruiters.map((r) => {
        const assigned = details.rcs.filter((rc) => rc.recruiterId === r.id);
        const ownRecs = details.records.filter((rec) => rec.recruiterId === r.id);
        return {
          id: r.id,
          name: r.name,
          mobileMasked: maskMobile(r.mobile),
          managesTeam: r.managesTeam,
          managerId: r.managerId,
          managerName: r.managerId ? (managerMap.get(r.managerId) ?? null) : null,
          status: r.status,
          clients: assigned.map((rc) => ({
            recruiterClientId: rc.id,
            clientId: rc.clientId,
            clientName: rc.client.name,
            codePrefix: rc.client.codePrefix,
            shortCode: rc.shortCode,
            joinCode: `${rc.client.codePrefix}-${rc.shortCode}`,
            qrToken: rc.qrToken,
          })),
          joinedThisMonth: ownRecs.filter(
            (x) => x.status === 'confirmed' && x.confirmedAt && x.confirmedAt >= startOfMonth,
          ).length,
          pendingNow: ownRecs.filter((x) => x.status !== 'confirmed' && x.status !== 'closed').length,
        };
      }),
    };
  });

  typed.post(
    '/api/v1/recruiters/:id/clients',
    {
      preHandler: [requirePermission('setup:manage_users')],
      schema: {
        params: z.object({ id: z.string() }),
        body: z.object({
          clientId: z.string(),
          shortCode: z.string().regex(/^[A-Z0-9]{2,6}$/),
        }),
      },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const created = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.recruiterClient.create({
          data: {
            id: uuidv7(),
            agencyId,
            recruiterId: req.params.id,
            clientId: req.body.clientId,
            shortCode: req.body.shortCode.toUpperCase(),
            qrToken: `qr_${generateSecureToken(12)}`,
            active: true,
          },
        }),
      );
      return reply.status(201).send(created);
    },
  );

  typed.post(
    '/api/v1/recruiter-clients/:id/regenerate-qr',
    {
      preHandler: [requirePermission('setup:manage_users')],
      schema: { params: z.object({ id: z.string() }) },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const updated = await withAgencyTx(prisma, agencyId, async (tx) => {
        const existing = await tx.recruiterClient.findUnique({ where: { id: req.params.id } });
        if (!existing) return null;
        return tx.recruiterClient.update({
          where: { id: existing.id },
          data: { qrToken: `qr_${generateSecureToken(12)}` },
        });
      });
      if (!updated) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Recruiter-client mapping not found.' } });
      }
      return updated;
    },
  );

  typed.get(
    '/api/v1/recruiter-clients/:id/poster.pdf',
    {
      preHandler: [requirePermission('setup:manage_users')],
      schema: { params: z.object({ id: z.string() }) },
    },
    async (req, reply) => {
      const agencyId = req.auth!.actor.agencyId!;
      const rc = await withAgencyTx(prisma, agencyId, (tx) =>
        tx.recruiterClient.findUnique({
          where: { id: req.params.id },
          include: { client: true, recruiter: true },
        }),
      );
      if (!rc) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Mapping not found.' } });
      }
      const agency = await prisma.agency.findUnique({ where: { id: agencyId } });
      const waNum = await prisma.whatsAppNumber.findFirst({ where: { agencyId, status: 'active' } });
      const digits = (waNum?.displayNumber ?? '+919000010000').replace(/\D/g, '');
      const joinCode = `${rc.client.codePrefix}-${rc.shortCode}`;
      const waLink = `https://wa.me/${digits}?text=${encodeURIComponent(`JOIN ${joinCode}`)}`;

      const pdf = await generateRecruiterPosterPdf({
        agencyName: agency?.name ?? 'OM Group',
        clientName: rc.client.name,
        location: rc.client.location,
        recruiterName: rc.recruiter.name,
        joinCode,
        waDisplayNumber: waNum?.displayNumber ?? '+91 90000 10000',
        waLink,
      });

      return reply
        .header('Content-Type', 'application/pdf')
        .header('Content-Disposition', `inline; filename="${joinCode}-poster.pdf"`)
        .send(pdf);
    },
  );
}
