import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Permission } from '@crm/shared';
import { z } from 'zod';
import { Audit, RequirePermissions } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import {
  campaignContactsQuery,
  campaignImport,
  campaignInput,
  campaignSegmentImport,
  dncImport,
  dncInput,
  type CampaignContactsQuery,
  type CampaignImportParsed,
  type CampaignInputParsed,
} from './campaign.schema';
import { CampaignsService } from './campaigns.service';

const statusAction = z.object({ action: z.enum(['start', 'pause', 'complete']) });

@Controller('campaigns')
export class CampaignsController {
  constructor(private readonly campaigns: CampaignsService) {}

  @Get()
  @RequirePermissions(Permission.CampaignManage)
  list() {
    return this.campaigns.list();
  }

  /** Agent: running preview campaigns and the contact they hold. */
  @Get('work')
  @RequirePermissions(Permission.CampaignWork)
  work() {
    return this.campaigns.workList();
  }

  /** Agent: which dispositions schedule another call (to offer a callback time). */
  @Get(':id/retry-codes')
  @RequirePermissions(Permission.CampaignWork)
  retryCodes(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.campaigns.retryCodes(id);
  }

  @Get(':id')
  @RequirePermissions(Permission.CampaignManage)
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.campaigns.get(id);
  }

  @Post()
  @RequirePermissions(Permission.CampaignManage)
  @Audit('campaign.create', 'campaign')
  create(@Body(new ZodPipe(campaignInput)) body: CampaignInputParsed) {
    return this.campaigns.create(body);
  }

  @Put(':id')
  @RequirePermissions(Permission.CampaignManage)
  @Audit('campaign.update', 'campaign')
  update(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(campaignInput)) body: CampaignInputParsed) {
    return this.campaigns.update(id, body);
  }

  @Delete(':id')
  @RequirePermissions(Permission.CampaignManage)
  @Audit('campaign.delete', 'campaign')
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.campaigns.remove(id);
  }

  @Post(':id/status')
  @RequirePermissions(Permission.CampaignManage)
  @Audit('campaign.status', 'campaign')
  setStatus(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(statusAction)) body: z.infer<typeof statusAction>) {
    return this.campaigns.setStatus(id, body.action);
  }

  @Get(':id/contacts')
  @RequirePermissions(Permission.CampaignManage)
  contacts(@Param('id', new ParseUUIDPipe()) id: string, @Query(new ZodPipe(campaignContactsQuery)) q: CampaignContactsQuery) {
    return this.campaigns.contacts(id, q);
  }

  @Post(':id/contacts')
  @RequirePermissions(Permission.CampaignManage)
  @Audit('campaign.import', 'campaign')
  importRows(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(campaignImport)) body: CampaignImportParsed) {
    return this.campaigns.importRows(id, body);
  }

  @Post(':id/contacts/segment')
  @RequirePermissions(Permission.CampaignManage)
  @Audit('campaign.import_segment', 'campaign')
  importSegment(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(campaignSegmentImport)) body: z.infer<typeof campaignSegmentImport>,
  ) {
    return this.campaigns.importSegment(id, body.segment);
  }

  /** Agent: reserve the next contact of a preview campaign. */
  @Post(':id/next')
  @RequirePermissions(Permission.CampaignWork)
  next(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.campaigns.next(id).then((contact) => ({ contact }));
  }
}

@Controller('campaign-contacts')
export class CampaignContactsController {
  constructor(private readonly campaigns: CampaignsService) {}

  @Post(':id/dial')
  @RequirePermissions(Permission.CampaignWork)
  @Audit('campaign.dial', 'campaign_contact')
  dial(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.campaigns.dial(id);
  }

  @Post(':id/skip')
  @RequirePermissions(Permission.CampaignWork)
  skip(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.campaigns.skip(id);
  }

  @Post(':id/cancel')
  @RequirePermissions(Permission.CampaignManage)
  @Audit('campaign.contact_cancel', 'campaign_contact')
  cancel(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.campaigns.cancelContact(id);
  }
}

const dncListQuery = z.object({ q: z.string().trim().max(30).optional(), offset: z.coerce.number().int().min(0).default(0) });

@Controller('dnc')
export class DncController {
  constructor(private readonly campaigns: CampaignsService) {}

  @Get()
  @RequirePermissions(Permission.CampaignManage)
  list(@Query(new ZodPipe(dncListQuery)) q: z.infer<typeof dncListQuery>) {
    return this.campaigns.dncList(q.q, q.offset);
  }

  @Post()
  @RequirePermissions(Permission.CampaignManage)
  @Audit('dnc.add', 'dnc')
  add(@Body(new ZodPipe(dncInput)) body: z.infer<typeof dncInput>) {
    return this.campaigns.addDnc(body.phone, body.reason);
  }

  @Post('import')
  @RequirePermissions(Permission.CampaignManage)
  @Audit('dnc.import', 'dnc')
  importList(@Body(new ZodPipe(dncImport)) body: z.infer<typeof dncImport>) {
    return this.campaigns.importDnc(body.phones);
  }

  @Delete(':phone')
  @RequirePermissions(Permission.CampaignManage)
  @Audit('dnc.remove', 'dnc')
  remove(@Param('phone') phone: string) {
    return this.campaigns.removeDnc(phone);
  }
}
