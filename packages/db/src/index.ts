import { PrismaClient } from '@prisma/client';

export { PrismaClient, Prisma } from '@prisma/client';
export * from '@prisma/client';
export {
  AGENCY_SCOPED_MODELS,
  AGENCY_OPTIONAL_MODELS,
  TenancyViolationError,
  createScopedPrisma,
  createGuardedBasePrisma,
  withAgencyTx,
  withPlatformTx,
} from './tenancy.js';
export type { ScopedPrismaClient } from './tenancy.js';

/**
 * Create a runtime Prisma client using DATABASE_APP_URL (non-superuser RLS role)
 * when set, falling back to DATABASE_URL for migrations/tools.
 */
export function createRuntimePrismaClient(url?: string): PrismaClient {
  const datasourceUrl = url ?? process.env.DATABASE_APP_URL ?? process.env.DATABASE_URL;
  return new PrismaClient(
    datasourceUrl
      ? {
          datasources: { db: { url: datasourceUrl } },
        }
      : undefined,
  );
}
