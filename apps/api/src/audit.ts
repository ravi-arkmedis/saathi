import type { PrismaClient } from '@saathi/db';
import type { FastifyRequest } from 'fastify';

export interface AuditEntryInput {
  agencyId: string | null;
  actorType: 'user' | 'worker' | 'system' | 'platform_admin';
  actorId?: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  ip?: string | null;
}

/**
 * Append-only audit writer (SPEC US-705 & Section 17).
 * Callers must pass only masked values in `before` and `after`.
 */
export async function writeAuditLog(prisma: PrismaClient, entry: AuditEntryInput): Promise<void> {
  await prisma.auditLog.create({
    data: {
      agencyId: entry.agencyId,
      actorType: entry.actorType,
      actorId: entry.actorId ?? null,
      action: entry.action,
      entity: entry.entity,
      entityId: entry.entityId ?? null,
      before: entry.before ? (entry.before as object) : undefined,
      after: entry.after ? (entry.after as object) : undefined,
      ip: entry.ip ?? null,
    },
  });
}

export function getClientIp(req: FastifyRequest): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0]!.trim();
  }
  return req.ip;
}
