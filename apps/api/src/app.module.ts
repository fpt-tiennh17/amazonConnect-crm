import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AuditController } from './audit/audit.controller';
import { AuditInterceptor } from './audit/audit.interceptor';
import { AuditService } from './audit/audit.service';
import { AuthGuard } from './auth/auth.guard';
import { OidcService } from './auth/oidc.service';
import { ConnectInstancesController } from './connect-instances/connect-instances.controller';
import { ConnectInstancesService } from './connect-instances/connect-instances.service';
import { DbModule } from './db/db.module';
import { HealthController } from './health/health.controller';
import { TenantsService } from './tenants/tenants.service';
import { MeController } from './users/me.controller';
import { UsersService } from './users/users.service';

@Module({
  imports: [DbModule],
  controllers: [HealthController, MeController, AuditController, ConnectInstancesController],
  providers: [
    OidcService,
    TenantsService,
    UsersService,
    AuditService,
    ConnectInstancesService,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
})
export class AppModule {}
