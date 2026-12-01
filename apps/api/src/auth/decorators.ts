import { createParamDecorator, SetMetadata } from '@nestjs/common';
import type { Permission } from '@crm/shared';
import { requirePrincipal, type Principal } from '../context/request-context';

export const IS_PUBLIC = 'crm:isPublic';
export const REQUIRED_PERMISSIONS = 'crm:requiredPermissions';
export const AUDIT_META = 'crm:audit';
export const AUDIT_SKIP = 'crm:auditSkip';

/** Opt a route out of authentication (health checks only). Everything else is authenticated by default. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** All listed permissions are required. */
export const RequirePermissions = (...permissions: Permission[]) => SetMetadata(REQUIRED_PERMISSIONS, permissions);

export interface AuditMeta {
  action: string;
  targetType?: string;
}

/**
 * Names the audit event for a route. Mutating requests (POST/PUT/PATCH/DELETE) are
 * always audited; use this to give them a stable action name or to audit a read.
 */
export const Audit = (action: string, targetType?: string) =>
  SetMetadata(AUDIT_META, { action, targetType } satisfies AuditMeta);

/** Opt a mutating route out of auditing. Only for high-frequency, non-sensitive writes (heartbeats). */
export const SkipAudit = () => SetMetadata(AUDIT_SKIP, true);

export const CurrentPrincipal = createParamDecorator((): Principal => requirePrincipal());
