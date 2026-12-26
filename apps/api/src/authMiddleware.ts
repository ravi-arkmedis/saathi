import type { AuthActor, Permission, Role } from '@saathi/core';
import { hashLookupToken, hasPermission, requiresTotpMfa } from '@saathi/core';
import type { PrismaClient } from '@saathi/db';
import type { FastifyReply, FastifyRequest } from 'fastify';

export const SESSION_COOKIE_NAME = 'saathi_session';
export const SESSION_IDLE_MS = 30 * 60 * 1000; // 30 min idle (SPEC US-101, 16.1)
export const SESSION_ABSOLUTE_MS = 12 * 60 * 60 * 1000; // 12 h absolute

export interface AuthenticatedContext {
  sessionId: string;
  actor: AuthActor;
  userName: string;
  mobile: string;
  language: string;
  mfaRequired: boolean;
  mfaVerified: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthenticatedContext;
  }
}

export async function loadSessionContext(
  prisma: PrismaClient,
  req: FastifyRequest,
): Promise<AuthenticatedContext | null> {
  const rawToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (!rawToken) return null;

  const tokenHash = hashLookupToken(rawToken);
  const session = await prisma.session.findUnique({
    where: { tokenHash },
    include: { user: true },
  });

  if (!session || session.revokedAt || session.user.status !== 'active') {
    return null;
  }

  const now = Date.now();
  if (session.expiresAt.getTime() <= now) {
    return null;
  }
  if (now - session.lastActiveAt.getTime() > SESSION_IDLE_MS) {
    await prisma.session.update({
      where: { id: session.id },
      data: { revokedAt: new Date(now) },
    });
    return null;
  }

  await prisma.session.update({
    where: { id: session.id },
    data: { lastActiveAt: new Date(now) },
  });

  const roles = session.user.roles as Role[];
  const mfaRequired = requiresTotpMfa(roles);

  return {
    sessionId: session.id,
    actor: {
      id: session.user.id,
      agencyId: session.user.agencyId,
      roles,
      clientScope: session.user.clientScope,
      clientId: session.user.clientId,
      managesTeam: session.user.managesTeam,
    },
    userName: session.user.name,
    mobile: session.user.mobile,
    language: session.user.language,
    mfaRequired,
    mfaVerified: session.mfaVerified,
  };
}

export function requireAuth(opts: { allowPendingMfa?: boolean } = {}) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.auth) {
      return reply.status(401).send({
        error: { code: 'UNAUTHORIZED', message: 'Authentication required.' },
      });
    }
    if (!opts.allowPendingMfa && req.auth.mfaRequired && !req.auth.mfaVerified) {
      return reply.status(403).send({
        error: { code: 'MFA_REQUIRED', message: 'TOTP verification required before accessing this endpoint.' },
      });
    }
  };
}

export function requirePermission(permission: Permission) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.auth) {
      return reply.status(401).send({
        error: { code: 'UNAUTHORIZED', message: 'Authentication required.' },
      });
    }
    if (req.auth.mfaRequired && !req.auth.mfaVerified) {
      return reply.status(403).send({
        error: { code: 'MFA_REQUIRED', message: 'TOTP verification required.' },
      });
    }
    if (
      !hasPermission(req.auth.actor, permission, {
        targetAgencyId: req.auth.actor.agencyId,
        clientId: req.auth.actor.clientId ?? undefined,
      })
    ) {
      return reply.status(403).send({
        error: { code: 'FORBIDDEN', message: `Missing permission: ${permission}` },
      });
    }
  };
}
