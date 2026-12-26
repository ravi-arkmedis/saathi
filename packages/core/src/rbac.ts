// ---------------------------------------------------------------------------
// RBAC Permissions Matrix (SPEC Section 3 & 3.1)
// ---------------------------------------------------------------------------

export type Role =
  | 'admin'
  | 'hr'
  | 'approver'
  | 'payroll'
  | 'recruiter'
  | 'client_hr'
  | 'platform_admin';

export type Permission =
  | 'setup:manage_clients'
  | 'setup:manage_users'
  | 'recruiter:add_worker'
  | 'recruiter:view_recruits'
  | 'records:view_in_progress'
  | 'records:view_sensitive'
  | 'review:view_photos'
  | 'review:decide'
  | 'approval:approve'
  | 'approval:send_back'
  | 'change_request:step1'
  | 'change_request:step2'
  | 'payslips:manage'
  | 'statutory:enter_uan_esic'
  | 'queries:manage'
  | 'dashboard:view'
  | 'exports:excel'
  | 'audit:view'
  | 'platform:manage';

export interface AuthActor {
  id: string;
  agencyId: string | null;
  roles: Role[];
  clientScope: string[];
  clientId: string | null;
  managesTeam: boolean;
}

export interface AccessContext {
  targetAgencyId?: string | null;
  clientId?: string;
  recordStatus?: string;
  recruiterId?: string;
  teamRecruiterIds?: string[];
  clientApproverStep1UserId?: string;
  clientApproverStep2UserId?: string;
  approvalStep?: 1 | 2;
}

/**
 * Returns true if the user's roles mandate TOTP 2FA (SPEC Section 3 & US-101):
 * Admin, Payroll, Approver, and Platform Admin require TOTP.
 */
export function requiresTotpMfa(roles: readonly Role[]): boolean {
  return roles.some(
    (r) => r === 'admin' || r === 'payroll' || r === 'approver' || r === 'platform_admin',
  );
}

/**
 * Ensures step-1 and step-2 approvers are never the same user (SPEC 3.1 & 10.2.12).
 */
export function assertDistinctApprovers(step1UserId: string, step2UserId: string): void {
  if (!step1UserId || !step2UserId) {
    throw new Error('Both step-1 and step-2 approvers are required.');
  }
  if (step1UserId === step2UserId) {
    throw new Error('Step-1 and step-2 approvers must be two different users.');
  }
}

function hasRole(actor: AuthActor, role: Role): boolean {
  return actor.roles.includes(role);
}

function inClientScope(actor: AuthActor, clientId?: string): boolean {
  if (!clientId) return true;
  if (hasRole(actor, 'client_hr')) {
    return actor.clientId === clientId;
  }
  if (actor.clientScope.length === 0) return true;
  return actor.clientScope.includes(clientId);
}

/**
 * Authoritative server-side RBAC check implementing SPEC Section 3.1.
 */
export function hasPermission(
  actor: AuthActor,
  permission: Permission,
  ctx: AccessContext = {},
): boolean {
  // Platform admin manages platform only and can NEVER access worker personal data
  if (permission === 'platform:manage') {
    return hasRole(actor, 'platform_admin');
  }

  // Enforce agency boundary for all non-platform permissions
  if (ctx.targetAgencyId && actor.agencyId !== ctx.targetAgencyId) {
    return false;
  }

  // Platform admin cannot access any agency worker/business endpoints
  if (hasRole(actor, 'platform_admin') && actor.roles.length === 1) {
    return false;
  }

  switch (permission) {
    case 'setup:manage_clients':
    case 'setup:manage_users':
    case 'audit:view':
      return hasRole(actor, 'admin');

    case 'recruiter:add_worker':
      return hasRole(actor, 'recruiter') && inClientScope(actor, ctx.clientId);

    case 'recruiter:view_recruits':
      if (!hasRole(actor, 'recruiter')) return false;
      if (!ctx.recruiterId) return true;
      if (ctx.recruiterId === actor.id) return true;
      if (actor.managesTeam && ctx.teamRecruiterIds?.includes(ctx.recruiterId)) return true;
      return false;

    case 'records:view_in_progress':
      if (hasRole(actor, 'admin') || hasRole(actor, 'hr') || hasRole(actor, 'payroll')) {
        return true;
      }
      if (hasRole(actor, 'approver') && inClientScope(actor, ctx.clientId)) return true;
      if (hasRole(actor, 'recruiter')) {
        if (!ctx.recruiterId || ctx.recruiterId === actor.id) return true;
        if (actor.managesTeam && ctx.teamRecruiterIds?.includes(ctx.recruiterId)) return true;
      }
      if (hasRole(actor, 'client_hr')) {
        return Boolean(ctx.clientId && actor.clientId === ctx.clientId);
      }
      return false;

    case 'records:view_sensitive':
      if (hasRole(actor, 'admin') || hasRole(actor, 'hr') || hasRole(actor, 'payroll')) {
        return true;
      }
      if (hasRole(actor, 'approver') && inClientScope(actor, ctx.clientId)) {
        return true;
      }
      // Client HR can view sensitive details ONLY for confirmed records of their own client (SPEC 3.1, 10.2.15)
      if (hasRole(actor, 'client_hr')) {
        return Boolean(
          ctx.clientId && actor.clientId === ctx.clientId && ctx.recordStatus === 'confirmed',
        );
      }
      return false;

    case 'review:view_photos':
    case 'review:decide':
    case 'queries:manage':
      return hasRole(actor, 'admin') || hasRole(actor, 'hr');

    case 'approval:approve':
    case 'approval:send_back': {
      if (!hasRole(actor, 'approver')) return false;
      if (ctx.approvalStep === 1) {
        return ctx.clientApproverStep1UserId === actor.id;
      }
      if (ctx.approvalStep === 2) {
        return (
          ctx.clientApproverStep2UserId === actor.id &&
          ctx.clientApproverStep1UserId !== actor.id
        );
      }
      return (
        ctx.clientApproverStep1UserId === actor.id || ctx.clientApproverStep2UserId === actor.id
      );
    }

    case 'change_request:step1':
      return hasRole(actor, 'approver') && ctx.clientApproverStep1UserId === actor.id;

    case 'change_request:step2':
      return hasRole(actor, 'payroll');

    case 'payslips:manage':
      return hasRole(actor, 'payroll');

    case 'statutory:enter_uan_esic':
      if (hasRole(actor, 'admin') || hasRole(actor, 'hr') || hasRole(actor, 'payroll')) {
        return true;
      }
      if (hasRole(actor, 'client_hr')) {
        return Boolean(ctx.clientId && actor.clientId === ctx.clientId);
      }
      return false;

    case 'dashboard:view':
      if (hasRole(actor, 'admin') || hasRole(actor, 'hr') || hasRole(actor, 'payroll')) {
        return true;
      }
      if (hasRole(actor, 'approver')) return inClientScope(actor, ctx.clientId);
      if (hasRole(actor, 'recruiter') && actor.managesTeam) return true;
      if (hasRole(actor, 'client_hr')) {
        return !ctx.clientId || actor.clientId === ctx.clientId;
      }
      return false;

    case 'exports:excel':
      if (hasRole(actor, 'admin') || hasRole(actor, 'hr') || hasRole(actor, 'payroll')) {
        return true;
      }
      if (hasRole(actor, 'client_hr')) {
        return Boolean(ctx.clientId && actor.clientId === ctx.clientId);
      }
      return false;

    default:
      return false;
  }
}
