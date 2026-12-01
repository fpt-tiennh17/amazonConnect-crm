import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { Permission } from '@crm/shared';
import { Audit, RequirePermissions } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import {
  adminUserCreateInput,
  adminUserUpdateInput,
  tenantCreateInput,
  tenantUpdateInput,
  type AdminUserCreateParsed,
  type AdminUserUpdateParsed,
  type TenantCreateParsed,
  type TenantUpdateParsed,
} from './admin.schema';
import { AdminUsersService } from './admin-users.service';
import { PlatformTenantsService } from './platform-tenants.service';

/** Users of the current tenant (Keycloak accounts in the tenant's group). */
@Controller('admin/users')
export class AdminUsersController {
  constructor(private readonly service: AdminUsersService) {}

  @Get()
  @RequirePermissions(Permission.UserManage)
  list() {
    return this.service.list();
  }

  @Post()
  @RequirePermissions(Permission.UserManage)
  @Audit('user.create', 'user')
  create(@Body(new ZodPipe(adminUserCreateInput)) body: AdminUserCreateParsed) {
    return this.service.create(body);
  }

  @Patch(':id')
  @RequirePermissions(Permission.UserManage)
  @Audit('user.update', 'user')
  update(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(adminUserUpdateInput)) body: AdminUserUpdateParsed) {
    return this.service.update(id, body);
  }

  @Post(':id/reset-password')
  @RequirePermissions(Permission.UserManage)
  @Audit('user.reset_password', 'user')
  resetPassword(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.service.resetPassword(id);
  }
}

/** Platform operators only (platform_admin). */
@Controller('platform/tenants')
export class PlatformTenantsController {
  constructor(private readonly service: PlatformTenantsService) {}

  @Get()
  @RequirePermissions(Permission.TenantManage)
  list() {
    return this.service.list();
  }

  @Post()
  @RequirePermissions(Permission.TenantManage)
  @Audit('tenant.create', 'tenant')
  create(@Body(new ZodPipe(tenantCreateInput)) body: TenantCreateParsed) {
    return this.service.create(body);
  }

  @Patch(':id')
  @RequirePermissions(Permission.TenantManage)
  @Audit('tenant.update', 'tenant')
  update(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(tenantUpdateInput)) body: TenantUpdateParsed) {
    return this.service.update(id, body);
  }
}
