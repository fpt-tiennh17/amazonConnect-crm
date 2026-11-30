import { Controller, Get } from '@nestjs/common';
import { permissionsFor, type MeResponse } from '@crm/shared';
import { CurrentPrincipal } from '../auth/decorators';
import type { Principal } from '../context/request-context';

@Controller('me')
export class MeController {
  @Get()
  me(@CurrentPrincipal() p: Principal): MeResponse {
    return {
      user: { id: p.userId, email: p.email, displayName: p.displayName },
      tenant: p.tenant,
      tenants: p.tenants,
      roles: p.roles,
      permissions: permissionsFor(p.roles),
    };
  }
}
