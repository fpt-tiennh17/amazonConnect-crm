import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { hasPermission, Permission } from '@crm/shared';
import { Audit, CurrentPrincipal, RequirePermissions } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import type { Principal } from '../context/request-context';
import { dispositionInput, DispositionsService, type DispositionInputParsed } from './dispositions.service';

@Controller('dispositions')
export class DispositionsController {
  constructor(private readonly service: DispositionsService) {}

  /** Active outcomes for agents; `?all=1` also returns inactive ones to admins. */
  @Get()
  @RequirePermissions(Permission.InteractionRead)
  list(@Query('all') all: string | undefined, @CurrentPrincipal() p: Principal) {
    const includeInactive = all === '1' && hasPermission(p.roles, Permission.DispositionManage);
    return this.service.list(includeInactive);
  }

  @Post()
  @RequirePermissions(Permission.DispositionManage)
  @Audit('disposition.create', 'disposition')
  create(@Body(new ZodPipe(dispositionInput)) body: DispositionInputParsed) {
    return this.service.create(body);
  }

  @Put(':id')
  @RequirePermissions(Permission.DispositionManage)
  @Audit('disposition.update', 'disposition')
  update(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(dispositionInput)) body: DispositionInputParsed) {
    return this.service.update(id, body);
  }
}
