import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AdminUsersController, PlatformTenantsController } from './admin/admin.controller';
import { AdminUsersService } from './admin/admin-users.service';
import { KeycloakAdminClient } from './admin/keycloak-admin.client';
import { PlatformTenantsService } from './admin/platform-tenants.service';
import { SystemController } from './admin/system.controller';
import { AuditController } from './audit/audit.controller';
import { ComplianceController } from './compliance/compliance.controller';
import { ComplianceService } from './compliance/compliance.service';
import { KbController } from './kb/kb.controller';
import { KbService } from './kb/kb.service';
import { MessengerInboxController, MessengerPagesController, MessengerWebhookController } from './messenger/messenger.controller';
import { MessengerService } from './messenger/messenger.service';
import { ZnsController } from './zalo/zns.controller';
import { ZnsService } from './zalo/zns.service';
import { AuditInterceptor } from './audit/audit.interceptor';
import { AuditService } from './audit/audit.service';
import { AuthGuard } from './auth/auth.guard';
import { OidcService } from './auth/oidc.service';
import { CampaignContactsController, CampaignsController, DncController } from './campaigns/campaigns.controller';
import { CampaignsService } from './campaigns/campaigns.service';
import { CasesController } from './cases/cases.controller';
import { ChannelsController } from './channels/channels.controller';
import { ChannelsService } from './channels/channels.service';
import { CasesService } from './cases/cases.service';
import { ConnectInstancesController } from './connect-instances/connect-instances.controller';
import { ConnectInstancesService } from './connect-instances/connect-instances.service';
import { ConnectivityService } from './connect-instances/connectivity.service';
import { CustomersController } from './customers/customers.controller';
import { CustomersService } from './customers/customers.service';
import { DashboardController } from './dashboard/dashboard.controller';
import { DashboardService } from './dashboard/dashboard.service';
import { DbModule } from './db/db.module';
import { DispositionsController } from './dispositions/dispositions.controller';
import { DispositionsService } from './dispositions/dispositions.service';
import { HealthController } from './health/health.controller';
import { InteractionsController } from './interactions/interactions.controller';
import { InteractionsService } from './interactions/interactions.service';
import { ContactLensService } from './qa/contact-lens.service';
import { QaController } from './qa/qa.controller';
import { QaService } from './qa/qa.service';
import { RecordingsController } from './recordings/recordings.controller';
import { ReportsController } from './reports/reports.controller';
import { ReportsService } from './reports/reports.service';
import { ZaloAccountsService } from './zalo/zalo-accounts.service';
import {
  ZaloAccountsController,
  ZaloInboxController,
  ZaloOAuthController,
  ZaloWebhookController,
} from './zalo/zalo.controller';
import { ZaloInboxService } from './zalo/zalo-inbox.service';
import { SoftphoneController } from './softphone/softphone.controller';
import { TenantsService } from './tenants/tenants.service';
import { MeController } from './users/me.controller';
import { NotificationsController } from './notifications/notifications.controller';
import { NotificationsService } from './notifications/notifications.service';
import { UsersService } from './users/users.service';

@Module({
  imports: [DbModule],
  controllers: [
    HealthController,
    MeController,
    AuditController,
    ConnectInstancesController,
    SoftphoneController,
    CustomersController,
    DispositionsController,
    InteractionsController,
    CasesController,
    RecordingsController,
    DashboardController,
    CampaignsController,
    CampaignContactsController,
    DncController,
    ChannelsController,
    NotificationsController,
    AdminUsersController,
    PlatformTenantsController,
    SystemController,
    ReportsController,
    QaController,
    ZaloAccountsController,
    ZaloOAuthController,
    ZaloWebhookController,
    ZaloInboxController,
    ComplianceController,
    KbController,
    ZnsController,
    MessengerPagesController,
    MessengerWebhookController,
    MessengerInboxController,
  ],
  providers: [
    OidcService,
    TenantsService,
    UsersService,
    AuditService,
    ConnectInstancesService,
    ConnectivityService,
    CustomersService,
    DispositionsService,
    InteractionsService,
    CasesService,
    DashboardService,
    CampaignsService,
    ChannelsService,
    NotificationsService,
    KeycloakAdminClient,
    AdminUsersService,
    PlatformTenantsService,
    ReportsService,
    QaService,
    ContactLensService,
    ZaloAccountsService,
    ZaloInboxService,
    ComplianceService,
    KbService,
    ZnsService,
    MessengerService,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
})
export class AppModule {}
