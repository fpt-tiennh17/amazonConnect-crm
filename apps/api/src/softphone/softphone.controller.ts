import { Controller, Get } from '@nestjs/common';
import { Permission, type SoftphoneConfig } from '@crm/shared';
import { asc } from 'drizzle-orm';
import { CurrentPrincipal, RequirePermissions } from '../auth/decorators';
import { loadConfig } from '../config/config';
import type { Principal } from '../context/request-context';
import { TenantDb } from '../db/tenant-db.service';
import { connectInstances } from '../db/schema';

@Controller('softphone')
export class SoftphoneController {
  constructor(private readonly tenantDb: TenantDb) {}

  /** What the embedded CCP needs. The first instance (by name) is used in P1. */
  @Get('config')
  @RequirePermissions(Permission.SoftphoneUse)
  async config(@CurrentPrincipal() p: Principal): Promise<SoftphoneConfig> {
    const [instance] = await this.tenantDb.run((tx) =>
      tx
        .select({
          id: connectInstances.id,
          name: connectInstances.name,
          region: connectInstances.region,
          ccpUrl: connectInstances.ccpUrl,
          ssoLoginUrl: connectInstances.ssoLoginUrl,
        })
        .from(connectInstances)
        .orderBy(asc(connectInstances.name))
        .limit(1),
    );
    return {
      instance: instance ?? null,
      simulatorEnabled: loadConfig().CRM_ENABLE_CCP_SIMULATOR,
      defaultCountry: p.tenant.defaultCountry,
    };
  }
}
