import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Permission, type SlaPolicy, type SlaSettings } from '@crm/shared';
import { z } from 'zod';
import { Audit, RequirePermissions } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import {
  caseCommentInput,
  caseCreateInput,
  caseLinkInput,
  caseListQuery,
  caseUpdateInput,
  slaPoliciesInput,
  slaSettingsInput,
  type CaseCreateParsed,
  type CaseListParsed,
  type CaseUpdateParsed,
} from './case.schema';
import { CasesService } from './cases.service';

@Controller('cases')
export class CasesController {
  constructor(private readonly cases: CasesService) {}

  @Get()
  @RequirePermissions(Permission.CaseRead)
  list(@Query(new ZodPipe(caseListQuery)) q: CaseListParsed) {
    return this.cases.list(q);
  }

  @Get('assignees')
  @RequirePermissions(Permission.CaseRead)
  assignees() {
    return this.cases.assignees();
  }

  @Get('sla-policies')
  @RequirePermissions(Permission.CaseRead)
  slaPolicies() {
    return this.cases.slaPolicies();
  }

  @Put('sla-policies')
  @RequirePermissions(Permission.CaseSupervise)
  @Audit('case.sla_policies.update', 'tenant')
  setSlaPolicies(@Body(new ZodPipe(slaPoliciesInput)) body: SlaPolicy[]) {
    return this.cases.setSlaPolicies(body);
  }

  @Get('sla-settings')
  @RequirePermissions(Permission.CaseRead)
  slaSettings() {
    return this.cases.slaSettings();
  }

  @Put('sla-settings')
  @RequirePermissions(Permission.CaseSupervise)
  @Audit('case.sla_settings.update', 'tenant')
  setSlaSettings(@Body(new ZodPipe(slaSettingsInput)) body: SlaSettings) {
    return this.cases.setSlaSettings(body);
  }

  @Get(':id')
  @RequirePermissions(Permission.CaseRead)
  @Audit('case.view', 'case')
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.cases.get(id);
  }

  @Post()
  @RequirePermissions(Permission.CaseManage)
  @Audit('case.create', 'case')
  create(@Body(new ZodPipe(caseCreateInput)) body: CaseCreateParsed) {
    return this.cases.create(body);
  }

  @Put(':id')
  @RequirePermissions(Permission.CaseManage)
  @Audit('case.update', 'case')
  update(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(caseUpdateInput)) body: CaseUpdateParsed) {
    return this.cases.update(id, body);
  }

  @Post(':id/comments')
  @RequirePermissions(Permission.CaseManage)
  @Audit('case.comment', 'case')
  comment(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(caseCommentInput)) body: z.infer<typeof caseCommentInput>,
  ) {
    return this.cases.comment(id, body.body);
  }

  @Post(':id/interactions')
  @RequirePermissions(Permission.CaseManage)
  @Audit('case.link_interaction', 'case')
  link(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(caseLinkInput)) body: z.infer<typeof caseLinkInput>,
  ) {
    return this.cases.link(id, body.interactionId);
  }
}
