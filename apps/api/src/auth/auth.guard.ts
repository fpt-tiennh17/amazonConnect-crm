import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hasPermission, knownRoles, TENANT_HEADER, tenantSlugsFromGroups, type Permission } from '@crm/shared';
import type { Request } from 'express';
import { setPrincipal } from '../context/request-context';
import { TenantsService } from '../tenants/tenants.service';
import { UsersService } from '../users/users.service';
import { IS_PUBLIC, REQUIRED_PERMISSIONS } from './decorators';
import { OidcService } from './oidc.service';

/**
 * Global guard: authenticates the bearer token, resolves the active tenant,
 * provisions the user row and enforces @RequirePermissions.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly oidc: OidcService,
    private readonly tenants: TenantsService,
    private readonly users: UsersService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest<Request>();
    const token = extractBearer(req.header('authorization'));
    if (!token) throw new UnauthorizedException('Missing bearer token');

    let claims;
    try {
      claims = await this.oidc.verify(token);
    } catch (err) {
      this.logger.debug(`Token rejected: ${(err as Error).message}`);
      throw new UnauthorizedException('Invalid or expired token');
    }

    const roles = knownRoles(claims.realm_access?.roles);
    const memberOf = tenantSlugsFromGroups(claims.groups);
    const requested = req.header(TENANT_HEADER)?.trim().toLowerCase() || undefined;
    const slug = requested ?? memberOf[0];
    if (!slug || !memberOf.includes(slug)) {
      throw new ForbiddenException('User is not a member of the requested tenant');
    }

    const tenant = await this.tenants.findActiveBySlug(slug);
    if (!tenant) throw new ForbiddenException('Tenant is not provisioned or is suspended');

    const email = claims.email ?? null;
    const displayName = claims.name ?? claims.preferred_username ?? null;
    const userId = await this.users.syncFromToken(tenant.id, { sub: claims.sub, email, displayName, roles });

    setPrincipal({
      userId,
      sub: claims.sub,
      email,
      displayName,
      roles,
      tenant: {
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        defaultCountry: tenant.defaultCountry,
        timezone: tenant.timezone,
      },
      tenants: memberOf,
    });

    const required = this.reflector.getAllAndOverride<Permission[] | undefined>(REQUIRED_PERMISSIONS, targets) ?? [];
    const missing = required.filter((p) => !hasPermission(roles, p));
    if (missing.length) throw new ForbiddenException(`Missing permission: ${missing.join(', ')}`);

    return true;
  }
}

export function extractBearer(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, value] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && value ? value : null;
}
