import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { CONSENT_CHANNELS, CONSENT_SOURCES, DNC_SYNC_CHUNK, Permission } from '@crm/shared';
import { z } from 'zod';
import { Audit, RequirePermissions, SkipAudit } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import { ComplianceService } from './compliance.service';

const phone = z.string().trim().min(3).max(40);

const consentInput = z.object({
  phone,
  channel: z.enum(CONSENT_CHANNELS),
  status: z.enum(['granted', 'withdrawn']),
  source: z.enum(CONSENT_SOURCES),
  note: z.string().trim().max(1000).nullish(),
  customerId: z.string().uuid().nullish(),
  interactionId: z.string().uuid().nullish(),
});

const consentImport = z.object({
  rows: z
    .array(z.object({ phone, channel: z.enum(CONSENT_CHANNELS), status: z.enum(['granted', 'withdrawn']) }))
    .min(1)
    .max(50_000),
  note: z.string().trim().max(1000).nullish(),
});

const settingsInput = z.object({ requireMarketingConsent: z.boolean() });

@Controller('compliance')
export class ComplianceController {
  constructor(private readonly compliance: ComplianceService) {}

  @Get('settings')
  @RequirePermissions(Permission.CustomerRead)
  settings() {
    return this.compliance.settings();
  }

  @Put('settings')
  @RequirePermissions(Permission.CampaignManage)
  @Audit('compliance.settings.update', 'tenant')
  setSettings(@Body(new ZodPipe(settingsInput)) b: z.infer<typeof settingsInput>) {
    return this.compliance.setSettings(b);
  }

  @Get('customers/:id/consents')
  @RequirePermissions(Permission.CustomerRead)
  forCustomer(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.compliance.forCustomer(id);
  }

  @Get('consents/lookup')
  @RequirePermissions(Permission.CustomerRead)
  lookup(@Query('phone') phones: string | string[] | undefined) {
    const list = (Array.isArray(phones) ? phones : phones ? [phones] : []).slice(0, 20);
    return this.compliance.forPhones(list);
  }

  @Get('consents/history')
  @RequirePermissions(Permission.CustomerRead)
  history(@Query('phone') p: string) {
    return this.compliance.history(p ?? '');
  }

  @Get('consents')
  @RequirePermissions(Permission.CampaignManage)
  recent(@Query('offset') offset?: string) {
    return this.compliance.recent(Math.max(0, Number(offset) || 0));
  }

  /** Agents record consent given (or withdrawn) during a call; kept as evidence. */
  @Post('consents')
  @RequirePermissions(Permission.CustomerManage)
  @Audit('consent.record', 'consent')
  record(@Body(new ZodPipe(consentInput)) b: z.infer<typeof consentInput>) {
    return this.compliance.record(b);
  }

  @Post('consents/import')
  @RequirePermissions(Permission.CampaignManage)
  @Audit('consent.import', 'consent')
  importConsents(@Body(new ZodPipe(consentImport)) b: z.infer<typeof consentImport>) {
    return this.compliance.import(b.rows, b.note ?? null);
  }

  @Get('dnc-sync')
  @RequirePermissions(Permission.CampaignManage)
  runs() {
    return this.compliance.syncRuns();
  }

  @Post('dnc-sync')
  @RequirePermissions(Permission.CampaignManage)
  @Audit('dnc.national.start', 'dnc_sync')
  start(@Body(new ZodPipe(z.object({ fileName: z.string().max(255).nullish() }))) b: { fileName?: string | null }) {
    return this.compliance.startSync(b.fileName ?? null);
  }

  /** Not audited per chunk: start and finish of the run are. */
  @Post('dnc-sync/:id/chunk')
  @RequirePermissions(Permission.CampaignManage)
  @SkipAudit()
  chunk(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(z.object({ phones: z.array(z.string().max(40)).min(1).max(DNC_SYNC_CHUNK) }))) b: { phones: string[] },
  ) {
    return this.compliance.syncChunk(id, b.phones);
  }

  @Post('dnc-sync/:id/finish')
  @RequirePermissions(Permission.CampaignManage)
  @Audit('dnc.national.finish', 'dnc_sync')
  finish(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.compliance.finishSync(id);
  }

  @Post('dnc-sync/:id/abandon')
  @RequirePermissions(Permission.CampaignManage)
  @Audit('dnc.national.abandon', 'dnc_sync')
  abandon(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.compliance.abandonSync(id);
  }
}
