import { Prisma, PrismaClient } from '@prisma/client';

/**
 * Every Prisma model that carries a non-null `agency_id` and must NEVER be
 * queried or mutated without an explicit agencyId context (SPEC Section 5).
 */
export const AGENCY_SCOPED_MODELS = new Set<string>([
  'Company',
  'Client',
  'ClientDocumentRule',
  'FormTemplate',
  'ClientFormRule',
  'RecruiterClient',
  'WorkerAgencyLink',
  'OnboardingRecord',
  'PersonalDetails',
  'BankDetails',
  'DocumentItem',
  'FormAcceptance',
  'Approval',
  'ReviewCase',
  'ConsentRecord',
  'ChangeRequest',
  'Payslip',
  'Conversation',
  'SigningLink',
  'Query',
  'ClientNotificationEmail',
  'AttendanceLog',
  'LeaveRequest',
  'GrievanceCase',
  'CheckInSurvey',
]);

/**
 * Models where `agencyId` is nullable (e.g. `User` for platform_admin, `WhatsAppNumber` for shared number)
 * and must still be scoped when accessed in an agency context.
 */
export const AGENCY_OPTIONAL_MODELS = new Set<string>([
  'WhatsAppNumber',
  'User',
  'Session',
  'MessageLog',
  'OtpChallenge',
  'AuditLog',
  'OutboxEvent',
  'ProcessedWebhookMessage',
]);

export class TenancyViolationError extends Error {
  readonly code = 'TENANCY_VIOLATION';
  constructor(message: string) {
    super(message);
    this.name = 'TenancyViolationError';
  }
}

function assertValidAgencyId(agencyId: string): void {
  if (!agencyId || typeof agencyId !== 'string' || agencyId.trim().length === 0) {
    throw new TenancyViolationError('Missing required agencyId for scoped database access.');
  }
}

function ensureNoCrossAgencyFilter(where: Record<string, unknown> | undefined, agencyId: string): void {
  if (!where) return;
  if ('agencyId' in where && where.agencyId !== undefined && where.agencyId !== agencyId) {
    throw new TenancyViolationError(
      `Cross-agency query blocked: attempted to query agencyId=${String(where.agencyId)} inside agency=${agencyId}.`,
    );
  }
}

/**
 * Creates a Prisma extension that strictly enforces `agencyId` on every query
 * and mutation against agency-scoped models (Layer 1 tenancy guard, SPEC Section 5).
 *
 * For queries executed inside an agency request, pair with `withAgencyTx` which
 * sets PostgreSQL `SET LOCAL app.agency_id` so Postgres RLS acts as Layer 2.
 */
export function createScopedPrisma(prisma: PrismaClient, agencyId: string) {
  assertValidAgencyId(agencyId);

  return prisma.$extends({
    name: 'saathi-tenancy-guard',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const runQuery = query as (a: unknown) => Promise<unknown>;

          const isStrict = AGENCY_SCOPED_MODELS.has(model);
          const isOptional = AGENCY_OPTIONAL_MODELS.has(model);

          if (!isStrict && !isOptional) {
            return runQuery(args);
          }

          const mutableArgs = (args ?? {}) as Record<string, unknown>;

          if (
            operation === 'findMany' ||
            operation === 'findFirst' ||
            operation === 'findFirstOrThrow' ||
            operation === 'count' ||
            operation === 'aggregate' ||
            operation === 'groupBy' ||
            operation === 'updateMany' ||
            operation === 'deleteMany'
          ) {
            const where = (mutableArgs.where as Record<string, unknown> | undefined) ?? {};
            ensureNoCrossAgencyFilter(where, agencyId);
            mutableArgs.where = { ...where, agencyId };
            return runQuery(mutableArgs);
          }

          if (operation === 'findUnique' || operation === 'findUniqueOrThrow') {
            const result = await runQuery(mutableArgs);
            if (
              result &&
              typeof result === 'object' &&
              'agencyId' in result &&
              (result as { agencyId?: string | null }).agencyId !== agencyId
            ) {
              if (operation === 'findUniqueOrThrow') {
                throw new TenancyViolationError(`Record not found in agency ${agencyId}.`);
              }
              return null;
            }
            return result;
          }

          if (operation === 'create') {
            const data = (mutableArgs.data as Record<string, unknown> | undefined) ?? {};
            if ('agencyId' in data && data.agencyId !== undefined && data.agencyId !== agencyId) {
              throw new TenancyViolationError(
                `Cross-agency write blocked on ${model}: expected agencyId=${agencyId}.`,
              );
            }
            mutableArgs.data = { ...data, agencyId };
            return runQuery(mutableArgs);
          }

          if (operation === 'createMany' || operation === 'createManyAndReturn') {
            const data = mutableArgs.data;
            if (Array.isArray(data)) {
              mutableArgs.data = data.map((row: Record<string, unknown>) => {
                if ('agencyId' in row && row.agencyId !== undefined && row.agencyId !== agencyId) {
                  throw new TenancyViolationError(
                    `Cross-agency bulk write blocked on ${model}: expected agencyId=${agencyId}.`,
                  );
                }
                return { ...row, agencyId };
              });
            } else if (data && typeof data === 'object') {
              const row = data as Record<string, unknown>;
              if ('agencyId' in row && row.agencyId !== undefined && row.agencyId !== agencyId) {
                throw new TenancyViolationError(
                  `Cross-agency write blocked on ${model}: expected agencyId=${agencyId}.`,
                );
              }
              mutableArgs.data = { ...row, agencyId };
            }
            return runQuery(mutableArgs);
          }

          if (operation === 'update' || operation === 'delete') {
            const where = (mutableArgs.where as Record<string, unknown> | undefined) ?? {};
            ensureNoCrossAgencyFilter(where, agencyId);
            // Attach agencyId filter to unique where (Prisma 5/6 supports additional non-unique filters in update/delete where)
            mutableArgs.where = { ...where, agencyId };
            return runQuery(mutableArgs);
          }

          if (operation === 'upsert') {
            const where = (mutableArgs.where as Record<string, unknown> | undefined) ?? {};
            ensureNoCrossAgencyFilter(where, agencyId);
            const create = (mutableArgs.create as Record<string, unknown> | undefined) ?? {};
            mutableArgs.create = { ...create, agencyId };
            return runQuery(mutableArgs);
          }

          return runQuery(mutableArgs);
        },
      },
    },
  });
}

/**
 * Unscoped safety guard: throws immediately if someone tries to query a strict
 * agency-scoped model using an unguarded client without `agencyId` in `where`.
 */
export function createGuardedBasePrisma(prisma: PrismaClient) {
  return prisma.$extends({
    name: 'saathi-require-agency-scope',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const runQuery = query as (a: unknown) => Promise<unknown>;
          if (!AGENCY_SCOPED_MODELS.has(model)) {
            return runQuery(args);
          }

          const a = (args ?? {}) as Record<string, unknown>;
          const where = a.where as Record<string, unknown> | undefined;
          const data = a.data as Record<string, unknown> | Array<Record<string, unknown>> | undefined;

          if (
            operation === 'findMany' ||
            operation === 'findFirst' ||
            operation === 'findFirstOrThrow' ||
            operation === 'count' ||
            operation === 'aggregate' ||
            operation === 'groupBy' ||
            operation === 'updateMany' ||
            operation === 'deleteMany' ||
            operation === 'update' ||
            operation === 'delete'
          ) {
            if (!where || typeof where.agencyId !== 'string' || where.agencyId.length === 0) {
              throw new TenancyViolationError(
                `Unscoped ${model}.${operation} blocked: use createScopedPrisma(prisma, agencyId) or withAgencyTx().`,
              );
            }
          } else if (operation === 'create') {
            if (!data || Array.isArray(data) || typeof data.agencyId !== 'string') {
              throw new TenancyViolationError(
                `Unscoped ${model}.create blocked: agencyId is required.`,
              );
            }
          }

          return runQuery(args);
        },
      },
    },
  });
}

export type ScopedPrismaClient = ReturnType<typeof createScopedPrisma>;

/**
 * Execute a callback inside a PostgreSQL transaction where `app.agency_id` is
 * set via `set_config(..., true)` (transaction-local) so PostgreSQL Row-Level
 * Security (Layer 2) enforces tenant isolation in addition to Prisma scoping.
 */
export async function withAgencyTx<T>(
  prisma: PrismaClient,
  agencyId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  assertValidAgencyId(agencyId);
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.agency_id', ${agencyId}, true)`;
      await tx.$executeRaw`SELECT set_config('app.platform_bypass', 'off', true)`;
      return fn(tx);
    },
    { maxWait: 15_000, timeout: 15_000 },
  );
}

/**
 * Execute an audited platform-admin transaction (only for Agency, WhatsAppNumber,
 * Health/IntegrationCall — worker personal-data tables NEVER honor platform_bypass).
 */
export async function withPlatformTx<T>(
  prisma: PrismaClient,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.agency_id', '', true)`;
      await tx.$executeRaw`SELECT set_config('app.platform_bypass', 'on', true)`;
      return fn(tx);
    },
    { maxWait: 15_000, timeout: 15_000 },
  );
}
